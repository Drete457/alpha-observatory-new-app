# Alpha Observatory

Secure local-first platform: **Next.js 16 (App Router) + Auth.js v5 (Google OAuth) +
Drizzle ORM + MariaDB 11**, with RBAC, DB-trigger audit logging, i18n (EN/IT/ES) and
legacy Firebase data-migration tooling.

- Production deployment guide: [`docs/production-setup.md`](docs/production-setup.md)
- Legacy data mapping (migration tooling): [`docs/firebase-mapping.md`](docs/firebase-mapping.md)
- Weekly AI reporting instructions: [`context/ambits.md`](context/ambits.md)

## Prerequisites

- Node.js ≥ 22 with **pnpm 10** (`packageManager` pinned; `corepack enable` works)
- Docker + Docker Compose (only the `db` service is defined — the app runs on the host)

## Fresh setup (one command)

```bash
git clone <repo-url> && cd alpha-observatory-new-app
pnpm setup:fresh
```

The script installs dependencies, generates `.env` with fresh secrets, then **asks you
interactively** for the public site origin (`AUTH_URL` / `NEXT_PUBLIC_APP_URL`), the Google
OAuth client ID/secret, the Turnstile site/secret keys and an optional first admin e-mail —
values are written into `.env` (on re-runs an existing `.env` is reused: press Enter to keep
each current value; the generated secrets are never overwritten). It then starts the MariaDB
container (loopback-only), creates the least-privilege DB users, applies the schema +
audit triggers and seeds roles/permissions/activity types, and reminds you to register the
`<origin>/api/auth/callback/google` redirect URI in Google Cloud Console.

Non-interactive runs (CI, piped input) skip the prompts and keep placeholders; force with
`SETUP_FRESH_NONINTERACTIVE=1`. You can always edit `.env` later and re-run — the prompts
offer the current values as defaults. Then run `pnpm dev`.

Remember: Google OAuth redirect URI and the Turnstile hostname widget must include the
origin you entered; `NEXT_PUBLIC_*` keys are inlined at build time (`pnpm build` again
after changing them).

### Manual setup (equivalent steps)

```bash
cp .env.example .env   # fill DB_* passwords, AUTH_SECRET, AUTH_GOOGLE_ID/SECRET
docker compose up -d db
pnpm db:bootstrap      # least-privilege users (app_user DML-only + app_migrations DDL)
pnpm db:migrate        # schema + audit triggers (drizzle-kit, MIGRATION_DATABASE_URL)
pnpm db:bootstrap      # re-run: per-table grants incl. audit_logs INSERT/SELECT-only
pnpm db:seed           # roles / permissions / activity types
pnpm dev               # http://localhost:3000
```

Google OAuth: create credentials in Google Cloud Console with redirect URI
`http://localhost:3000/api/auth/callback/google` and set `AUTH_GOOGLE_ID` /
`AUTH_GOOGLE_SECRET` in `.env`. First-ever login is provisioned with the least-privilege
`Read` role, status `inactive`, and lands on the pending-approval page until an admin
activates it (Users module) or approves a public registration (Approvals module).

**Turnstile (REQUIRED for public registration in production)**: create a free widget at
dash.cloudflare.com → Turnstile → Add widget, with the hostname testers use (e.g.
`<LAN-IP>.nip.io`; add `localhost` too if you also test locally). Set
`NEXT_PUBLIC_TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` in `.env`.

- With placeholder/missing keys the registration form **fails closed in production**:
  every submission returns `BOT_DETECTED` ("Security check failed") and the server logs
  `[anti-bot] TURNSTILE_SECRET_KEY missing in production`. Development skips verification.
- The **site key is inlined at build time** (`NEXT_PUBLIC_*`): after changing it you must
  `pnpm build` again, not just restart. The secret key is read at runtime.
- Cloudflare's always-pass test keys (`1x00000000000000000000AA` /
  `1x0000000000000000000000000000000AA`) are for development only — they provide no bot
  protection.

### First admin (bootstrap)

The very first admin cannot be created by the UI (no admin exists yet to approve it).
Log in with Google once (the account is auto-provisioned as inactive), then:

```bash
pnpm admin:grant you@example.com    # Admin + active, audited via DB trigger
```

Ongoing admin management uses the same commands (`admin:grant` / `admin:revoke` /
`admin:list`) or the Users module UI. The LAST active admin can never be demoted or
deleted — grant Admin to someone else first. You can also set `ADMIN_EMAIL` in `.env`
so `pnpm setup:fresh` grants it automatically (after the first login).

Notes on the admin CLI (`scripts/manage-admin.ts`):

- The target account must exist in `users` — i.e. it must have logged in with Google
  at least once (auto-provisioned as inactive/Read).
- `grant` sets role Admin **and** status `active`; `revoke` demotes to Read but keeps
  the account status. Soft-deleted accounts are never touched.
- Every change runs inside an audited transaction (DB triggers write the audit row,
  actor marker `manage-admin-cli`), and revoking the last active admin is refused.
- Emails are normalized (trim + lowercase); unknown emails fail with a clear error.

### Reset to a clean database

To wipe ALL data on a machine and start from an empty database (roles/permissions
re-seeded, no users — everyone logs in fresh and needs approval again):

```bash
pnpm db:backup            # optional: keep a dump first — the next step is destructive
docker compose down -v    # stops MariaDB and DELETES its volume (all data)
pnpm setup:fresh          # recreates container, users, schema, triggers and seed
```

`.env` is never overwritten by `setup:fresh`, so existing secrets/OAuth credentials
survive the reset. The script itself never deletes data; it only refuses to run on a
half-created schema (residue of an old failed migration). If that residue is provably
EMPTY the script offers to wipe and recreate it (non-interactive:
`SETUP_FRESH_WIPE=1 pnpm setup:fresh`); if it contains rows it stops and leaves the
decision to you.

Note: MariaDB applies root/user passwords only when the volume is first created. If you
delete `.env` (fresh random secrets) but keep the old volume, the script's preflight stops
with an `Access denied for user 'root'` explanation — the fix is `docker compose down -v`
then re-run (the volume holds no usable schema in that state anyway).

## Running in production (this machine / LAN)

```bash
pnpm build
NODE_ENV=production pnpm start:lan   # binds 0.0.0.0:3000 — reachable from the LAN
```

To make Google login work from other PCs on the network:

1. Find the host's LAN IP (`ip addr` on Linux, e.g. `192.168.1.50`).
2. Google rejects bare-IP redirect URIs, so use a wildcard-DNS hostname pointing at
   that IP: `<LAN-IP>.nip.io` (no DNS setup needed).
3. In `.env` set the canonical origin (required — otherwise the `0.0.0.0` bind
   address leaks into the OAuth `redirect_uri`):

   ```dotenv
   AUTH_URL="http://<LAN-IP>.nip.io:3000"
   NEXT_PUBLIC_APP_URL="http://<LAN-IP>.nip.io:3000"
   ```

4. In Google Cloud Console → OAuth client → Authorized redirect URIs add
   `http://<LAN-IP>.nip.io:3000/api/auth/callback/google`, and make sure the OAuth
   consent screen has your users listed as test users (or publish the app).
5. Rebuild/restart after `.env` changes (`pnpm build` then `pnpm start:lan`).

Access from any PC on the network: `http://<LAN-IP>.nip.io:3000`. For a real domain
with TLS, systemd and nginx see [`docs/production-setup.md`](docs/production-setup.md).

## Environment variables (`.env`)

Template: [`.env.example`](.env.example). `pnpm setup:fresh` generates `.env` with
random DB passwords and `AUTH_SECRET` (never overwrites an existing file).

| Variable                                      | Purpose                                                               |
| --------------------------------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`                                | runtime connection (`app_user`, DML-only, least privilege)            |
| `MIGRATION_DATABASE_URL`                      | admin connection (`app_migrations`) for migrate/seed/bootstrap/CLI    |
| `DB_ROOT_PASSWORD`, `DB_NAME`                 | MariaDB container + bootstrap inputs                                  |
| `DB_USER` / `DB_PASSWORD`                     | runtime DB user credentials                                           |
| `DB_MIGRATION_USER` / `DB_MIGRATION_PASSWORD` | migration DB user credentials                                         |
| `AUTH_SECRET`                                 | Auth.js JWT/cookie signing secret                                     |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET`       | Google OAuth client credentials                                       |
| `AUTH_URL`                                    | canonical public origin for OAuth redirects (see LAN section)         |
| `AUTH_TRUST_HOST`                             | trust the forwarded host behind proxies (`true`)                      |
| `TURNSTILE_SECRET_KEY`                        | server-side Turnstile verification — REQUIRED in production           |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`              | client widget key — REQUIRED in prod; inlined at build (`pnpm build`) |
| `NEXT_PUBLIC_APP_URL`                         | public app URL used in links                                          |
| `NEXT_PUBLIC_DEFAULT_LOCALE`                  | default locale (`en`)                                                 |
| `ADMIN_EMAIL` (optional)                      | auto-granted by `setup:fresh` after the account's first login         |
| `AVATAR_UPLOAD_DIR` (optional)                | avatar storage dir (default `storage/avatars`, served at runtime)     |
| `TRUSTED_PROXY_HOPS` (optional)               | trusted reverse-proxy count for X-Forwarded-For (default 0 = direct)  |

### Admin dashboard overview

Admins (permission `dashboard.overview`, seeded Admin-only) see an extra overview
section on `/dashboard`: registered users (active/inactive/suspended), pending
registrations, activities total + this UTC month (with participations), reception
entries, new users this month, audit volume, **who is online** (name, email, role,
last seen — 5-minute window fed by a throttled `user_presence` heartbeat written
by the app shell) and an **application health** card (DB connectivity + latency,
uptime, app/Node version, environment, memory). The section polls every 30 s via
a server action that re-checks RBAC on every call. Non-admins see only the
personal dashboard.

### Pre-test security hardening (multi-user round)

- **Public registration can never propose a role**: `role_id` was removed from the
  public schema/payload; approval additionally refuses any legacy `Admin` proposal
  (falls back to least-privilege `Read`). Elevation is an audited Users-module action.
- **Client IP = last X-Forwarded-For hop** (earlier entries are client-forgeable):
  protects the registration rate limit and audit attribution. Behind a reverse proxy
  set `TRUSTED_PROXY_HOPS`.
- **CSP**: production scripts run under a per-request nonce + `'strict-dynamic'` +
  `'report-sample'`. Documents also send
  `Cross-Origin-Opener-Policy: same-origin-allow-popups` and
  `Cross-Origin-Resource-Policy: same-origin` (static chunks: `cross-origin`).
  Trusted Types enforcement was trialed and rolled back: Next 16.4's router still
  writes plain strings to `script.src` on some navigations; revisit on a Next upgrade
  (the app itself has zero HTML sinks — all user content renders as React text).
- **Auth redirects** always use the canonical `AUTH_URL`/`NEXT_PUBLIC_APP_URL` origin
  when configured — request Host/Origin headers can no longer steer them.
- **Known LAN-testing trade-off**: the app is served over plain HTTP for LAN testers,
  so session cookies cannot carry `Secure`/`__Host-` prefixes and HSTS is intentionally
  NOT sent. Before any internet-facing deployment, terminate TLS (reverse proxy) and
  revisit cookie flags + HSTS.

### External access (AI / automation read API)

Application settings (`/administration/settings`) now manage **external access
tokens** instead of the legacy generic key-value store:

- **Generate token** (Admin only): name + description + validity **1–7 days**. The
  server generates a random `aoat_…` token, stores **only its SHA-256 hash**, and
  shows the plaintext **exactly once** — it cannot be recovered later.
- **Delete token**: immediate hard revoke (audited). Expired tokens stop
  authenticating at `expires_at` and are **hard-deleted 3 days after expiry** by a
  lazy purge (runs on admin list views and on auth attempts — no cron needed).
- Every generate/delete/purge writes an audit row (`api_access_tokens`); every
  external read writes an `export` audit row attributed to the token's creator.

#### What the AI can access (and what it can do)

The external API is **read-only**. There is no write path anywhere: the AI can
list and search three datasets, and nothing else. It cannot create, edit, delete,
approve, export CSV, read audit logs, or touch tokens/sessions.

| Endpoint (GET)                      | What it returns                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `/api/external/users?limit=50`      | Registered users: `id, full_name, email, status, role_id, country_id, occupation, contact_type, gender, group_age, created_at` |
| `/api/external/activities?limit=50` | Activities: `id, title, activity_type_id, activity_date, notes, created_at`                                                    |
| `/api/external/countries`           | Full country reference list: `id, name, code, timezone, is_active, users_count`                                                |

Common query parameters (all optional):

- `limit` — page size, 1–100 (default 50; ignored for `countries`, always full list);
- `cursor` — pass the `nextCursor` of the previous response to get the next page
  (`null` = last page);
- `search` — text filter (users: name/email; activities: title; countries: name/code).

Every request needs the header `Authorization: Bearer <token>`. Responses are JSON
`{ success, data, nextCursor, dataset }`. Limits: **60 requests/min per token**;
unknown/expired/revoked tokens → `401`; soft-deleted users are never returned.
Security note: the LAN serves plain HTTP, so the token travels in clear inside the
local network — acceptable for internal testing; terminate TLS before any internet
exposure.

```bash
curl -H "Authorization: Bearer aoat_…" \
  https://your-domain.example/api/external/users?limit=50
```

#### Copy-paste prompt for your AI

Copy the block below into any AI assistant that can make HTTP requests (ChatGPT
with tools, Claude, a local agent, etc.). **Replace the last line with the token
you generated** in Application settings → External access before sending.

```text
You are connected to the Alpha Observatory management app through a read-only
HTTP API. Use it to answer questions about users, activities and countries.

Base URL: https://your-domain.example
Authentication: send the header "Authorization: Bearer <TOKEN>" on EVERY request,
where <TOKEN> is the access token given at the end of this message.

Available endpoints (GET only — the API has no write operations):
1. /api/external/users      → registered users (id, full_name, email, status,
   role_id, country_id, occupation, contact_type, gender, group_age, created_at)
2. /api/external/activities → activities (id, title, activity_type_id,
   activity_date, notes, created_at)
3. /api/external/countries  → country list (id, name, code, timezone, is_active,
   users_count)

Query parameters (optional): limit=1..100 (page size, default 50), search=<text>
(filter), cursor=<nextCursor> (next page). Each JSON response has the shape
{ "success": true, "data": [...], "nextCursor": "..." | null, "dataset": "..." }.
To read ALL rows of a dataset, keep requesting with cursor=nextCursor until
nextCursor is null.

Rules:
- Read only. Never attempt to create, modify or delete anything.
- Stay under 60 requests per minute; if you receive HTTP 429, wait a minute.
- HTTP 401 means the token expired or was revoked — stop and tell me to generate
  a new token in Application settings → External access.
- Treat the data as personal information: only show it to me, do not send it to
  other services.
- When I ask a question, fetch the dataset(s) you need first, then answer based
  on the actual data (cite counts and names from the responses).

My access token (paste yours here, replacing this line):
aoat_REPLACE_WITH_YOUR_TOKEN
```

### Theme (dark mode) & avatars

- **Dark mode**: the app follows the OS light/dark preference by default. The topbar
  switcher (next to the language selector) offers **Light / Dark / System**; the choice
  persists in `localStorage` and is applied before first paint (no flash). Native UI
  (scrollbars, form controls) follows via `color-scheme`.
- **Avatars**: uploads are stored in `storage/avatars/` (gitignored) and served by the
  authenticated route `/api/avatars/<uuid>.<ext>` — visible immediately in production,
  no restart needed. `public/uploads/avatars/` is only a read fallback for legacy files.

### Manual-QA walkthrough (all pages, all functions)

A scripted page-by-page / function-by-function walkthrough (minted E2E session
cookies — no auth code is bypassed; real UI → real actions → DB assertions,
screenshots into `testdata/walkthrough/`) runs with:

```bash
pnpm build
pnpm exec playwright test --config=playwright.walkthrough.config.ts
```

## Scripts

| Command                                            | Purpose                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm setup:fresh`                                 | one-command setup for a fresh clone (see above)                          |
| `pnpm dev` / `pnpm build` / `pnpm start`           | Next.js dev / production build / serve                                   |
| `pnpm start:lan`                                   | production server bound to 0.0.0.0 (reachable from the local network)    |
| `pnpm lint`, `pnpm typecheck`, `pnpm format:check` | quality gates                                                            |
| `pnpm test`                                        | Vitest unit + integration suites (integration needs the DB)              |
| `pnpm test:coverage`                               | Vitest with the 80% line threshold on schemas/services/repos/server code |
| `pnpm test:e2e`                                    | Playwright functional suite (dev server; chromium + firefox)             |
| `pnpm test:a11y`                                   | Playwright accessibility spec (axe-core, chromium)                       |
| `pnpm test:perf`                                   | Playwright CWV spec against a production build (port 3100)               |
| `pnpm db:bootstrap[:dry]`                          | create/grant DB users + verify least privilege                           |
| `pnpm db:generate` / `pnpm db:migrate`             | drizzle-kit schema migration workflow                                    |
| `pnpm db:triggers:gen`                             | regenerate audit-trigger SQL after schema changes                        |
| `pnpm db:seed`                                     | seed RBAC + activity types + 10 starter countries (idempotent)           |
| `pnpm admin:grant <email>`                         | promote an existing account to Admin + active (audited)                  |
| `pnpm admin:revoke <email>`                        | demote an Admin to Read (last active admin is protected)                 |
| `pnpm admin:list`                                  | list current Admin-role accounts                                         |
| `pnpm db:migrate:legacy[:dry]`                     | Firebase export → MariaDB migration (see below)                          |
| `pnpm db:migrate:verify`                           | re-run the 8 post-migration validation checks                            |
| `pnpm db:staging:up` / `:down`                     | clone `app_database` → `app_database_migration` rehearsal sandbox        |
| `pnpm db:backup`                                   | compressed SQL dump into `backups/` + 30-day retention prune             |

## Legacy data migration (Firebase → MariaDB)

Field-by-field mapping: [`docs/firebase-mapping.md`](docs/firebase-mapping.md).

**The scripts never connect to Firebase.** You export the old Firestore collections
to JSON files yourself (one array per collection) into `data/firebase-export/`
(gitignored): `users.json` (required), `activities.json`, `activityParticipants.json`,
`receptionEntries.json`, `pendingRegistrations.json`, `settingsCountries.json`,
`settingsGeneric.json`, `roles.json` (optional — missing files are skipped and noted
in the report). Everything below reads ONLY those local files.

Recommended order, step by step:

```bash
# 1. DRY RUN — reads the JSON files and simulates the whole import IN MEMORY.
#    It does NOT connect to or write ANY database ("zero-DB"). Output: a preview
#    report (rows that would be created, normalizations, errors) at
#    data/migration-report.dry-run.json. Use it to check the export is clean.
pnpm db:migrate:legacy:dry

# 2. STAGING REHEARSAL (optional but recommended) — creates a SECOND database
#    named app_database_migration on the SAME local MariaDB server: a structural
#    clone of app_database (tables + triggers + the same least-privilege grants).
#    Your real data is never touched; the clone starts empty of business rows.
pnpm db:staging:up

# 3. Seed the CLONE (roles/permissions lookups the import needs). The env override
#    points this one command at the clone instead of the real DB.
MIGRATION_DATABASE_URL="mysql://app_migrations:<pw>@127.0.0.1:3306/app_database_migration" \
  pnpm exec tsx scripts/seed.ts

# 4. Run the import against the CLONE first (same env override), inspect the
#    report, and only then run it against the real DB (no override):
MIGRATION_DATABASE_URL="mysql://app_migrations:<pw>@127.0.0.1:3306/app_database_migration" \
  pnpm db:migrate:legacy
pnpm db:migrate:legacy            # real run on app_database

# 5. Re-validate at any time (read-only checks on the target DB):
pnpm db:migrate:verify

# 6. Drop the rehearsal clone when done (refuses any name not ending in _migration):
pnpm db:staging:down
```

`migration_report.json` + `migration-state.json` (firebase-id → uuid maps) land in
`data/`; the state file makes re-runs idempotent and is required for delta re-imports.

## Backups

`pnpm db:backup` writes `backups/<db>-<utc-stamp>.sql.gz` (mariadb-dump inside the
compose container) and prunes files older than 30 days. Install a daily cron entry:

```cron
15 3 * * * cd /path/to/alpha-observatory-new-app && PATH=$HOME/.local/share/pnpm/bin:$PATH pnpm db:backup >> backups/backup.log 2>&1
```

## Testing notes

- Vitest projects: `components` (jsdom) and `node` (unit + DB integration; integration
  suites skip cleanly when `DATABASE_URL` is absent).
- Playwright `pnpm test:e2e` boots `pnpm dev` itself; global setup seeds fixture users
  and mints real Auth.js JWT cookies (OAuth mocked).
- The CWV suite (`pnpm test:perf`) uses `playwright.perf.config.ts` against a
  production build in `.next-perf` (dev-mode timings are meaningless).

## Security posture

HTTP-only SameSite=Lax session cookies; per-request fresh DB status check; CSP with
per-request script nonce emitted by `src/proxy.ts` + static X-Frame-Options/nosniff/
referrer/permissions headers in `next.config.ts`; RBAC enforced in proxy, server actions
and services; audit trail written ONLY by MariaDB triggers (app_user cannot UPDATE/DELETE
`audit_logs`); public registration guarded by Cloudflare Turnstile + IP rate limiting
(5/hour). MariaDB stays loopback-bound; DB users are least-privilege (`pnpm db:bootstrap`
proves it).
