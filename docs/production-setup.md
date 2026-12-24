# Production Setup Guide

How to configure this application on a production machine. The app is local-first:
the Next.js server and MariaDB run on the same host; MariaDB is never exposed beyond
loopback. Expected load: ≤ 30 concurrent users.

## 1. Prerequisites

| Requirement                 | Notes                                                          |
| --------------------------- | -------------------------------------------------------------- |
| Linux host                  | any modern distro with systemd                                 |
| Node.js ≥ 22                | LTS recommended                                                |
| pnpm 10                     | `corepack enable` (version pinned via `packageManager`)        |
| Docker + Compose v2         | only the `db` service runs in Docker; the app runs on the host |
| Reverse proxy (recommended) | nginx/Caddy for TLS termination (see §6)                       |

## 2. Install & configure

```bash
git clone <repo-url> /opt/alpha-observatory && cd /opt/alpha-observatory
pnpm setup:fresh        # deps + .env (fresh secrets + origin/OAuth/Turnstile prompts) + DB + schema + seed
```

The setup wizard asks for the public origin (written to `AUTH_URL` + `NEXT_PUBLIC_APP_URL`),
the trusted-proxy hop count (`TRUSTED_PROXY_HOPS`), the Google OAuth client ID/secret and
the Turnstile site/secret keys, and records the redirect URI you must register in Google
Cloud Console (`<origin>/api/auth/callback/google`). On a server without interaction (CI,
piped install) it skips the prompts — then edit `.env` manually as shown below.

> **Deleting `.env` on a machine that already ran setup:** MariaDB applies its root/user
> passwords only when the data volume is **first initialised**. If you remove `.env` (fresh
> random secrets) but keep the volume, the container comes back with the OLD credentials and
> every admin step dies with `Access denied for user 'root'@...`. The wizard preflights this
> and stops with the fix: `docker compose down -v && pnpm setup:fresh` (wipes the dev
> database — fine while it holds no real data; back it up first if it does).

Then edit `.env` for production:

```dotenv
NODE_ENV=production

# Google OAuth — redirect URI must match the public origin:
#   https://<your-domain>/api/auth/callback/google
AUTH_GOOGLE_ID="<real client id>"
AUTH_GOOGLE_SECRET="<real client secret>"
AUTH_SECRET="<keep the generated value — rotating it invalidates all sessions>"
AUTH_TRUST_HOST=true
# Canonical public origin — Auth.js builds the OAuth redirect_uri from this.
# REQUIRED when binding 0.0.0.0 (otherwise the bind address leaks into the callback URL).
AUTH_URL="https://<your-domain>"

# Public origin (used for absolute URLs)
NEXT_PUBLIC_APP_URL="https://<your-domain>"

# Anti-bot — REQUIRED: without a real secret the public registration endpoint
# FAILS CLOSED in EVERY environment. The only bypass is the
# explicit local-dev flag ANTIBOT_DEV_BYPASS=1 — NEVER set it on a reachable host.
TURNSTILE_SECRET_KEY="<real secret from Cloudflare Turnstile>"
NEXT_PUBLIC_TURNSTILE_SITE_KEY="<real site key>"

# Trusted-proxy IP contract: set to the number of proxies YOU
# control that append X-Forwarded-For. nginx/Caddy in front → 1; cloudflared tunnel
# → 1; edge + our proxy → 2. With 0/unset (direct exposure, start:lan) the app
# IGNORES X-Forwarded-For/X-Real-IP entirely: client IP is unknown, registration
# rate limits fall back to the per-visitor reg_bucket cookie (looser tier).
TRUSTED_PROXY_HOPS=1
```

**NODE_ENV=production is mandatory on ANY publicly reachable deployment** (tunnel
included). A `next dev` session or `NODE_ENV=development` on a public origin loses
production hardening (CSP nonces, fail-closed defaults). Check it before opening access.

`AVATAR_UPLOAD_DIR` stays commented in the generated `.env` BY DESIGN — the app default
is `storage/avatars` (see `src/features/profile/lib/avatar.ts`); only uncomment to
relocate uploads (e.g. an NVMe mount). `TRUSTED_PROXY_HOPS` IS asked by the wizard
since it changes per deployment (0 direct, 1 behind Caddy/nginx/cloudflared).

Security notes:

- `.env` is gitignored and must stay `chmod 600`, owned by the app user.
- The runtime reads ONLY `DATABASE_URL` (`app_user`: DML, no DDL). Keep
  `MIGRATION_DATABASE_URL` (`app_migrations`) for migrations/seed/backup tooling only.
- MariaDB binds `127.0.0.1:3306` (compose.yaml). Do NOT change this to `0.0.0.0`.
- `pnpm db:bootstrap` verifies the least-privilege grants; re-run it after any
  schema migration (per-table grants are applied to existing tables only).

## 3. Build & run

### 3.0 Low-memory hosts (1 vCPU / 1 GB RAM)

Realistic, measured footprint of THIS app (idle next-server RSS grows ~94 MB after the
first page renders; MariaDB 11.4 RSS ≈ 13 MB idle with the dataset at ~12 MB total):

| Process             | Idle    | Under ≤10 concurrent users |
| ------------------- | ------- | -------------------------- |
| `next start` (node) | ~100 MB | ~250–350 MB                |
| MariaDB (docker)    | ~50 MB  | ~150–250 MB (defaults)     |
| cloudflared / nginx | ~30 MB  | ~50 MB                     |
| OS + sshd + misc    | —       | ~200 MB                    |

Verdict: **1 GB is workable but tight — follow all four items below; 2 GB removes all
doubt.** The dataset (≈12 MB) is fully cacheable in a 64 MB InnoDB pool, so RAM pressure
comes from processes, not data.

1. **Swap (mandatory).** Measured peak RSS of `pnpm build` for THIS app (whole process
   tree, clean build): **~1.4 GB**. On a 1 GB box the build OOMs without swap.
   Note: cloud/minimal Debian images (Hetzner, etc.) ship with **no swap at all** —
   verify first, a netinst install with guided partitioning does have a swap partition:

   ```bash
   swapon --show   # empty output = NO swap active, do the next block
   ```

   2 GB swapfile:

   ```bash
   fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
   echo '/swapfile none swap sw 0 0' >> /etc/fstab
   ```

To watch RAM while building (live process-tree RSS, host usage, swap, peak summary +
CSV samples in `build-stats.csv`):

```bash
pnpm build:watch        # wraps: scripts/build-monitor.sh --profile pnpm build
```

On 1 GB the monitor will visibly show the tree crossing the physical RAM into swap —
that is the moment to have followed this section.

2. **Cap the node heap** (the RUNTIME, not the build — the server idles at ~100 MB RSS)
   so a traffic spike swaps instead of triggering the OOM killer:

   ```bash
   NODE_ENV=production NODE_OPTIONS=--max-old-space-size=384 pnpm start:lan
   ```

3. **Slim MariaDB** (defaults reserve a 128 MB buffer pool + performance_schema). In
   `compose.yaml`, under the `db` service:

   ```yaml
   command: >-
     mariadbd
     --innodb-buffer-pool-size=64M
     --key-buffer-size=8M
     --performance-schema=OFF
     --max-connections=50
   ```

   (The app pool caps at 10 connections anyway — see
   `src/server/db/client.ts` `connectionLimit`.)

4. **Strongly prefer building elsewhere and shipping the artifact** (the 1.4 GB peak
   plus 1 slow vCPU makes an in-place build take many minutes even with swap):

   ```bash
   pnpm build                                   # dev machine
   rsync -az --delete .next/ user@host:~/alpha-observatory-new-app/.next/
   ssh user@host 'cd ~/alpha-observatory-new-app && pnpm install --frozen-lockfile --prod && systemctl restart alpha'
   ```

   `pnpm install` is memory-light; `next build` is not. If you must build on the server,
   keep swap enabled (step 1) and the `NODE_OPTIONS` cap (step 2) exported.

Keep `connectionLimit: 10` in the app and never expose MariaDB beyond loopback (compose
already binds `127.0.0.1`).

```bash
pnpm build
pnpm start            # 127.0.0.1:3000 — behind a reverse proxy (recommended)
# or, for direct LAN exposure without a proxy:
pnpm start:lan        # 0.0.0.0:3000
```

### systemd service (recommended)

Before creating the unit, run `which pnpm` — if Node was installed via **nvm**, pnpm is
NOT under `/usr/bin`; use the reported absolute path (and its directory in `PATH`):

```bash
PNPM="$(command -v pnpm)"        # e.g. /root/.nvm/versions/node/v26.15.1/bin/pnpm
```

`/etc/systemd/system/alpha-observatory.service` (adapt the paths to your user/install):

```ini
[Unit]
Description=Alpha Observatory (Next.js)
After=network-online.target docker.service
Requires=docker.service

[Service]
Type=simple
User=alpha
WorkingDirectory=/opt/alpha-observatory
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/pnpm start    # ← replace with `which pnpm` output (nvm path if applicable)
Restart=on-failure
RestartSec=5
# Watchdog: if the process wedges (alive but unresponsive),
# systemd kills + restarts it. Pair with the health probe below.
WatchdogSec=60

[Install]
WantedBy=multi-user.target
```

Health probe (external watchdog — the app does not sd_notify): a cron/systemd timer
every minute curls the login page with a timeout and restarts the unit on failure:

```bash
curl -fsS --max-time 10 http://127.0.0.1:3000/en/login > /dev/null \
  || systemctl restart alpha-observatory
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now alpha-observatory
```

The DB container has `restart: unless-stopped`, so it comes back with Docker.

## 4. TLS / domain (when ready)

Until a domain exists, LAN access over plain HTTP works (`pnpm start:lan`).
For production with a domain, terminate TLS at a reverse proxy:

```nginx
server {
  listen 443 ssl;
  server_name <your-domain>;
  # ssl_certificate / ssl_certificate_key ... (e.g. Let's Encrypt)

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
  }
}
```

Important:

- `X-Forwarded-For` / `X-Real-IP` are what the app uses for rate limiting and audit
  attribution — the proxy MUST append them, `TRUSTED_PROXY_HOPS` must match the
  number of controlled proxies, and the app must ONLY be reachable through the
  proxy. On direct connections the app ignores both headers entirely (they are
  client-forgeable): IP attribution is then unavailable by design, not spoofable.
- With HTTPS, Auth.js automatically switches to `__Secure-` prefixed cookies.
- Update the Google OAuth redirect URI and `NEXT_PUBLIC_APP_URL` to the https origin.
- CSP is emitted per-request by `src/proxy.ts` (script nonce); do not add a second
  static CSP at the proxy.

## 5. Backups (daily, 30-day retention)

```cron
15 3 * * * cd /opt/alpha-observatory && PATH=/usr/local/bin:/usr/bin:/bin pnpm db:backup >> backups/backup.log 2>&1
```

`pnpm db:backup` dumps via `docker compose exec -T db mariadb-dump --single-transaction`,
gzips into `backups/`, verifies the dump and only then prunes files older than 30 days.
Take a manual backup before every migration and before cutover.

## 6. Schema changes / migrations

```bash
pnpm db:backup                 # always first
pnpm db:generate               # after editing src/server/db/schema.ts
pnpm db:triggers:gen           # regenerate audit triggers if tables/columns changed
pnpm db:migrate                # applies as app_migrations
pnpm db:bootstrap              # re-apply per-table grants to new tables
```

## 7. Legacy data import (optional, one-time)

See README §Legacy data migration and `docs/firebase-mapping.md`. Rehearse on the
staging clone (`pnpm db:staging:up`) before touching the production database.

## 8. Post-deploy checklist

- [ ] `pnpm db:bootstrap` verification: all checks PASS (least privilege proven)
- [ ] If `.env` was regenerated over an existing volume, `docker compose down -v` was run
      first (old root password + new secrets = `Access denied for user 'root'`)
- [ ] Google login works end-to-end; first login lands on /pending-approval
- [ ] First admin bootstrapped: the person logs in once, then `pnpm admin:grant <email>`
      (audited; `pnpm admin:list` confirms; `pnpm admin:revoke <email>` demotes —
      the last active admin is protected)
- [ ] `NODE_ENV=production` in `.env` (mandatory on any public exposure)
- [ ] `TRUSTED_PROXY_HOPS` matches the real proxy chain (1 behind nginx/Caddy/tunnel)
- [ ] `ANTIBOT_DEV_BYPASS` is NOT set
- [ ] Public registration submits (Turnstile keys real; rate limit 5/IP/h behind a
      trusted proxy; per-cookie 30/10min on direct connections)
- [ ] "Sign out everywhere" (profile page) revokes old session cookies
- [ ] CSV export downloads and writes an `export` audit row
- [ ] Security headers present on document responses (CSP nonce, X-Frame-Options DENY)
- [ ] `audit_logs` UPDATE/DELETE rejected for `app_user`
- [ ] Backup cron installed; a test dump restores (`gunzip -c … | mariadb` on a scratch DB)
- [ ] Logs are collected: production emits structured JSON lines (stdout/stderr) via
      the central logger — journald captures them automatically under systemd
