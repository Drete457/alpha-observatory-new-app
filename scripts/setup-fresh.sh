#!/usr/bin/env bash
# Fresh-clone setup: installs deps, generates .env with fresh secrets, then INTERACTIVELY
# asks for the public origin (domain), trusted proxy hops, Google OAuth credentials and
# Turnstile keys (an existing .env is reused: only the prompted values are updated, never
# the secrets).
# Starts MariaDB, creates least-privilege DB users, applies schema + audit triggers and
# seeds RBAC.
# Preflights the volume's root credentials: a SURVIVING old volume + a regenerated .env
# means "Access denied for user 'root'" (secrets apply at volume init only) — the script
# detects that case and prints the exact wipe command instead of crashing in bootstrap.
# Idempotent: safe to re-run; DB steps are re-runnable.
# Usage: pnpm setup:fresh   (or: bash scripts/setup-fresh.sh)
# Non-interactive: auto when stdin is not a TTY, or force with SETUP_FRESH_NONINTERACTIVE=1
# (placeholders are kept). SETUP_FRESH_INTERACTIVE=1 forces prompts (for testing).
set -euo pipefail
cd "$(dirname "$0")/.."

log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

STEP='startup'
on_error() {
  local code="$1" line="$2"
  printf '\n\033[1;31mERROR: setup-fresh failed during "%s" (exit %s, line %s).\033[0m\n' \
    "$STEP" "$code" "$line" >&2
  case "$STEP" in
    database* | bootstrap* | migrate* | grants* | seed*)
      if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
        local cid
        cid="$(docker compose ps -q db 2>/dev/null || true)"
        if [ -n "$cid" ]; then
          printf -- '--- last 30 MariaDB container log lines ---\n' >&2
          docker logs --tail 30 "$cid" 2>&1 | cat >&2 || true
        fi
      fi
      printf -- 'Hint: drizzle-kit hides the real SQL error. Re-run the failing step\n' >&2
      printf -- 'manually (e.g. `pnpm db:migrate`) and verify MIGRATION_DATABASE_URL in .env\n' >&2
      printf -- 'points at a RUNNING, REACHABLE MariaDB (docker compose ps / docker logs app_db).\n' >&2
      printf -- 'A failed earlier migrate can leave HALF-CREATED tables (DDL auto-commits):\n' >&2
      printf -- 'wipe the dev database and start over: docker compose down -v && pnpm setup:fresh\n' >&2
      printf -- 'An "Access denied for user root" means the volume keeps an OLD password\n' >&2
      printf -- '(secrets are applied at volume creation only): docker compose down -v && pnpm setup:fresh\n' >&2
      printf -- 'Also make sure this checkout is up to date (git pull).\n' >&2
      ;;
  esac
  exit "$code"
}
trap 'on_error "$?" "$LINENO"' ERR

# --- 1. prerequisites -------------------------------------------------------
STEP='prerequisites'
command -v node >/dev/null 2>&1 || fail "Node.js >= 22 is required (https://nodejs.org)"
command -v pnpm >/dev/null 2>&1 || fail "pnpm is required: corepack enable (or npm i -g pnpm)"
command -v docker >/dev/null 2>&1 || fail "Docker is required (https://docs.docker.com/get-docker)"
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is required"
docker info >/dev/null 2>&1 || fail "Docker daemon is not running / not accessible"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] || fail "Node.js >= 22 required (found $(node --version))"

# --- 2. dependencies --------------------------------------------------------
STEP='pnpm install'
# Self-heal the build-scripts warning: a stale node_modules/.modules.yaml from an
# install BEFORE ignoredBuiltDependencies existed replays "Ignored build scripts:
# @parcel/watcher" on every run. All build-script deps of this repo are explicitly
# listed in pnpm-workspace.yaml, so an ignoredBuilds section is always stale cache —
# drop it (pnpm relinks from the store, no network needed).
if [ -f node_modules/.modules.yaml ] && grep -q '^ignoredBuilds:' node_modules/.modules.yaml; then
  log "Clearing stale pnpm build-scripts state (node_modules/.modules.yaml)"
  rm -f node_modules/.modules.yaml
fi
log "Installing dependencies (pnpm install)"
pnpm install --frozen-lockfile

# --- helpers to read/update single keys in .env (secrets untouched) ---------
env_get() {
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | head -n1 | sed -e 's/^"//' -e 's/"$//'
}
env_set() {
  local key="$1" val="$2" esc
  esc="$(printf '%s' "$val" | sed -e 's/[&|\\]/\\&/g')"
  if grep -qE "^${key}=" .env; then
    sed -i "s|^${key}=.*|${key}=\"${esc}\"|" .env
  else
    printf '%s="%s"\n' "$key" "$val" >>.env
  fi
}

# --- 3. environment ---------------------------------------------------------
STEP='generate .env'
if [ -f .env ]; then
  log ".env already exists — reusing it (secrets preserved; next prompts may update its public settings)"
else
  log "Generating .env with fresh random secrets"
  SECRET() { node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'; }
  DB_ROOT_PASSWORD="$(SECRET)"
  DB_PASSWORD="$(SECRET)"
  DB_MIGRATION_PASSWORD="$(SECRET)"
  AUTH_SECRET="$(SECRET)"
  DB_HOST="${DB_HOST:-127.0.0.1}"
  DB_PORT="${DB_PORT:-3306}"
  cat >.env <<EOF
NODE_ENV=development

# --- Runtime (app_user — DML only; no DDL) ---
DATABASE_URL="mysql://app_user:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/app_database"

# --- Migration/admin (app_migrations — DDL + TRIGGER) ---
MIGRATION_DATABASE_URL="mysql://app_migrations:${DB_MIGRATION_PASSWORD}@${DB_HOST}:${DB_PORT}/app_database"

# --- Compose + bootstrap-db inputs ---
# DB_HOST/DB_PORT also drive the compose port mapping and the scripts.
DB_HOST=${DB_HOST}
DB_PORT=${DB_PORT}
DB_ROOT_PASSWORD=${DB_ROOT_PASSWORD}
DB_NAME=app_database
DB_USER=app_user
DB_PASSWORD=${DB_PASSWORD}
DB_MIGRATION_USER=app_migrations
DB_MIGRATION_PASSWORD=${DB_MIGRATION_PASSWORD}

# --- Auth.js (configured by the prompts below) ---
AUTH_SECRET="${AUTH_SECRET}"
AUTH_GOOGLE_ID="google-client-id"
AUTH_GOOGLE_SECRET="google-client-secret"
AUTH_TRUST_HOST=true
# Canonical origin for OAuth redirect URIs (must match Google Cloud Console).
AUTH_URL="http://localhost:3000"

# --- Anti-bot (optional in dev; REQUIRED in production — fails closed) ---
TURNSTILE_SECRET_KEY="replace-with-turnstile-secret"
NEXT_PUBLIC_TURNSTILE_SITE_KEY="replace-with-turnstile-sitekey"
# Explicit LOCAL-DEV-ONLY bypass of Turnstile (no keys / no network). Never honored
# when NODE_ENV=production. Leave unset on any reachable deployment.
# ANTIBOT_DEV_BYPASS=1

# --- App ---
NEXT_PUBLIC_APP_URL="http://localhost:3000"
NEXT_PUBLIC_DEFAULT_LOCALE="en"
# Avatar storage dir (default: storage/avatars). Served at runtime by /api/avatars —
# never public/, whose production static handler snapshots files at server boot.
# AVATAR_UPLOAD_DIR="storage/avatars"
# Number of trusted reverse proxies in front of the app that APPEND X-Forwarded-For.
# 0/unset (default) = direct connections: X-Forwarded-For and X-Real-IP are IGNORED
# (client-forgeable) and the client IP is unknown (null) — registration rate limits
# fall back to the per-visitor reg_bucket cookie. Set to N ONLY when N proxies YOU
# control append XFF (caddy/nginx/cloudflared tunnel -> 1). Never set it on a directly
# exposed server: it would make forged IP headers trusted again.
# TRUSTED_PROXY_HOPS=0

# --- Optional first admin (used by pnpm setup:fresh; account must log in once first) ---
# ADMIN_EMAIL="you@example.com"
EOF
  chmod 600 .env
fi

# --- 3b. public settings questionnaire (origin, OAuth, Turnstile, admin) ----
INTERACTIVE=1
[ -t 0 ] || INTERACTIVE=0
[ "${SETUP_FRESH_NONINTERACTIVE:-0}" = "1" ] && INTERACTIVE=0
[ "${SETUP_FRESH_INTERACTIVE:-0}" = "1" ] && INTERACTIVE=1

ask() { # ask <var> <label> <default> [secret=1] — Enter keeps default; empty stays empty
  local __var="$1" __label="$2" __default="$3" __secret="${4:-0}" __ans
  while :; do
    printf '\033[1m%s\033[0m' "$__label"
    [ -n "$__default" ] && printf ' \033[2m[%s]\033[0m' "$(
      [ "$__secret" = 1 ] && [ -n "$__default" ] && printf '%s' '********' || printf '%s' "$__default"
    )"
    printf ': '
    if [ "$__secret" = 1 ]; then IFS= read -r -s __ans || __ans=''; printf '\n'; else IFS= read -r __ans || __ans=''; fi
    __ans="${__ans:-$__default}"
    if [ -z "$__ans" ]; then
      printf '\033[33m  (empty — a placeholder will be kept; login/bot-check stay disabled until set)\033[0m\n'
      __ans='__EMPTY__'
    fi
    break
  done
  printf -v "$__var" '%s' "$__ans"
}

GOOGLE_REDIRECT_NOTE=''
TURNSTILE_SET=0
if [ "$INTERACTIVE" = 1 ]; then
  log "Public configuration (press Enter to keep the current value)"

  ORIGIN=''
  ask ORIGIN 'Public site origin — scheme+host(+port) users will open (AUTH_URL + NEXT_PUBLIC_APP_URL)' \
    "$(env_get AUTH_URL)"
  [ "$ORIGIN" != '__EMPTY__' ] && [ -n "$ORIGIN" ] && {
    env_set AUTH_URL "$ORIGIN"
    env_set NEXT_PUBLIC_APP_URL "$ORIGIN"
  }
  ORIGIN="$(env_get AUTH_URL)"
  printf '    origin = %s\n' "$ORIGIN"
  printf '    Google rejects bare IPs: use https://your-domain, http://localhost:3000,\n'
  printf '    or http://<LAN-IP>.nip.io:3000 for LAN testing.\n'

  # Reverse-proxy trust: with 0 the app ignores X-Forwarded-For (client IP unknown);
  # behind a proxy/tunnel YOU control (Caddy/nginx/cloudflared) it must be 1, otherwise
  # registration rate limits fall back to the looser per-visitor cookie tier.
  HOPS="$(env_get TRUSTED_PROXY_HOPS)"
  [ -n "$HOPS" ] || HOPS=0
  HOPS_ANS=''
  ask HOPS_ANS 'Reverse proxies YOU control in front of the app (Caddy/nginx/cloudflared -> 1; directly exposed -> 0) — TRUSTED_PROXY_HOPS' "$HOPS"
  [ "$HOPS_ANS" != '__EMPTY__' ] && env_set TRUSTED_PROXY_HOPS "$HOPS_ANS"

  GID="$(env_get AUTH_GOOGLE_ID)"
  GSEC="$(env_get AUTH_GOOGLE_SECRET)"
  GID_ANS=''
  ask GID_ANS 'Google OAuth client ID (Google Cloud Console → Credentials) — empty to skip' "$GID"
  if [ -n "$GID_ANS" ] && [ "$GID_ANS" != '__EMPTY__' ] && [ "$GID_ANS" != 'google-client-id' ]; then
    GSEC_ANS=''
    ask GSEC_ANS 'Google OAuth client secret' "$GSEC" 1
    if [ -n "$GSEC_ANS" ] && [ "$GSEC_ANS" != '__EMPTY__' ]; then
      env_set AUTH_GOOGLE_ID "$GID_ANS"
      env_set AUTH_GOOGLE_SECRET "$GSEC_ANS"
      GOOGLE_REDIRECT_NOTE="Add this Authorized redirect URI in Google Cloud Console:\n      ${ORIGIN}/api/auth/callback/google"
    fi
  fi

  TSK="$(env_get NEXT_PUBLIC_TURNSTILE_SITE_KEY)"
  TSECRET="$(env_get TURNSTILE_SECRET_KEY)"
  TSK_ANS=''
  ask TSK_ANS 'Cloudflare Turnstile SITE key (dash.cloudflare.com → Turnstile) — empty to skip (public registration fails closed with BOT_DETECTED until set)' "$TSK"
  if [ "$TSK_ANS" != '__EMPTY__' ] && [ -n "$TSK_ANS" ]; then
    TSECRET_ANS=''
    ask TSECRET_ANS 'Cloudflare Turnstile SECRET key' "$TSECRET" 1
    [ "$TSECRET_ANS" != '__EMPTY__' ] && env_set NEXT_PUBLIC_TURNSTILE_SITE_KEY "$TSK_ANS" && env_set TURNSTILE_SECRET_KEY "$TSECRET_ANS"
    TURNSTILE_SET=1
  fi

  ADMIN_EMAIL_ANS=''
  ask ADMIN_EMAIL_ANS 'First admin e-mail (optional — must already have logged in with Google once)' \
    "$(env_get ADMIN_EMAIL)"
  [ "$ADMIN_EMAIL_ANS" != '__EMPTY__' ] && [ -n "$ADMIN_EMAIL_ANS" ] && env_set ADMIN_EMAIL "$ADMIN_EMAIL_ANS"
else
  log "Non-interactive mode (no TTY or SETUP_FRESH_NONINTERACTIVE=1) — skipping origin/OAuth/Turnstile prompts"
fi

# --- 4. database container --------------------------------------------------
STEP='database container'
# DB_PORT drives compose's loopback mapping + bootstrap scripts (default 3306).
DB_PORT="$(env_get DB_PORT)"
[ -n "$DB_PORT" ] || DB_PORT=3306
log "Starting MariaDB (loopback-only 127.0.0.1:${DB_PORT})"
docker compose up -d db

log "Waiting for MariaDB to become healthy"
CID="$(docker compose ps -q db)"
[ -n "$CID" ] || fail "MariaDB container not found after 'docker compose up -d db'"
for i in $(seq 1 60); do
  STATUS="$(docker inspect --format '{{.State.Health.Status}}' "$CID" 2>/dev/null || echo starting)"
  [ "$STATUS" = "healthy" ] && break
  [ "$i" -eq 60 ] && fail "MariaDB did not become healthy in 120s (docker logs app_db)"
  sleep 2
done

# --- 4b. root-credentials preflight -------------------------------------------
# MARIADB_ROOT_PASSWORD is applied ONLY when the data volume is first initialised.
# Recreating the container over a SURVIVING volume (typical after deleting .env and
# letting setup:fresh regenerate secrets) keeps the OLD root password, so every admin
# step dies with "Access denied for user 'root'@...". Probe it here with an
# actionable message instead of crashing inside db:bootstrap.
STEP='database root auth'
log "Verifying .env root credentials against the running volume"
ROOT_HOST="$(env_get DB_HOST)"
ROOT_HOST="${ROOT_HOST:-127.0.0.1}"
ROOT_PASSWORD="$(env_get DB_ROOT_PASSWORD)"
trap - ERR
set +e
PREFLIGHT_OUT="$(
  DB_HOST_P="$ROOT_HOST" DB_PORT_P="$DB_PORT" DB_ROOT_PASSWORD_P="$ROOT_PASSWORD" \
    node --input-type=module -e '
import mysql from "mysql2/promise"
try {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST_P || "127.0.0.1",
    port: Number(process.env.DB_PORT_P || 3306),
    user: "root",
    password: process.env.DB_ROOT_PASSWORD_P,
    connectTimeout: 10000,
  })
  await conn.end()
} catch (error) {
  console.log(String((error && error.code) || (error && error.message) || error))
  process.exit(1)
}
' 2>&1
)"
PREFLIGHT=$?
set -e
trap 'on_error "$?" "$LINENO"' ERR
if [ "$PREFLIGHT" -ne 0 ]; then
  if printf '%s' "$PREFLIGHT_OUT" | grep -qi 'ACCESS_DENIED'; then
    fail "MariaDB root password in .env does NOT match the existing data volume.
The volume was initialised with DIFFERENT secrets and MariaDB never re-applies
them, so it is unreachable with the regenerated .env — and it holds no usable
schema either. Wipe it and re-run (wizard answers already saved in .env are kept):

  docker compose down -v && pnpm setup:fresh"
  fi
  fail "cannot connect to MariaDB as root on ${ROOT_HOST}:${DB_PORT} (${PREFLIGHT_OUT})"
fi

# --- 5. users, schema, seed --------------------------------------------------
STEP='bootstrap (DB users)'
log "Creating least-privilege DB users (phase A)"
pnpm db:bootstrap

STEP='migrate (schema + audit triggers)'
log "Checking database migration state"
# ERR trap must be suspended while probing: the guard's exit codes 1/2 are HANDLED
# outcomes, but bash fires the ERR trap on failed commands even under `set +e`.
trap - ERR
set +e
node scripts/check-db-state.mjs "$(env_get MIGRATION_DATABASE_URL)"
GUARD=$?
set -e
trap 'on_error "$?" "$LINENO"' ERR
if [ "$GUARD" -ne 0 ]; then
  if [ "$GUARD" -eq 2 ]; then
    # Empty residue of an old failed migrate (0 rows, provably no data).
    DO_WIPE=0
    if [ "$INTERACTIVE" = 1 ]; then
      printf '\n\033[33mThe dev database holds HALF-CREATED tables (0 rows — residue of an old\nfailed migration). Deleting them is safe: it drops only this empty schema.\033[0m\n'
      printf 'Wipe the database volume now and continue setup? [y/N]: '
      IFS= read -r WIPE_ANS || WIPE_ANS=''
      case "$WIPE_ANS" in y | Y) DO_WIPE=1 ;; esac
    elif [ "${SETUP_FRESH_WIPE:-0}" = "1" ]; then
      DO_WIPE=1
    fi
    if [ "$DO_WIPE" = 1 ]; then
      log "Wiping the empty residue (docker compose down -v)"
      docker compose down -v
      docker compose up -d db
      for i in $(seq 1 60); do
        STATUS="$(docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q db)" 2>/dev/null || echo starting)"
        [ "$STATUS" = "healthy" ] && break
        [ "$i" -eq 60 ] && fail "MariaDB did not become healthy after the wipe"
        sleep 2
      done
      # DB users died with the volume — recreate phase A before migrating.
      STEP='bootstrap (DB users, after wipe)'
      pnpm db:bootstrap
    else
      fail "refusing to touch the half-created schema — re-run with SETUP_FRESH_WIPE=1 or answer y interactively"
    fi
  else
    exit "$GUARD"
  fi
fi

log "Applying schema + audit triggers"
pnpm db:migrate

STEP='bootstrap (per-table grants)'
log "Applying per-table grants (phase B — needs the tables to exist)"
pnpm db:bootstrap

STEP='seed (RBAC)'
log "Seeding roles / permissions / activity types"
pnpm db:seed

# --- 6. optional first admin --------------------------------------------------
# ADMIN_EMAIL may be set in the environment, answered in the prompts above, or
# present in .env. The account must already exist (first Google login auto-provisions
# it); otherwise this is a no-op warning.
ADMIN_EMAIL="${ADMIN_EMAIL:-$(env_get ADMIN_EMAIL)}"
if [ -n "${ADMIN_EMAIL}" ]; then
  STEP="grant admin (${ADMIN_EMAIL})"
  log "Granting Admin to ${ADMIN_EMAIL}"
  pnpm admin:grant "${ADMIN_EMAIL}" ||
    printf '\nNOTE: could not grant admin yet — the account must log in with Google once first,\nthen re-run: pnpm admin:grant %s\n' "${ADMIN_EMAIL}"
fi

# --- 7. next steps -----------------------------------------------------------
printf '\nSetup complete.\n\n'
if [ -n "$GOOGLE_REDIRECT_NOTE" ]; then
  printf 'Google OAuth — remember to verify in Google Cloud Console:\n'
  printf "  $GOOGLE_REDIRECT_NOTE\n"
elif [ "$INTERACTIVE" = 0 ] || [ -z "$(env_get AUTH_GOOGLE_ID)" ] || [ "$(env_get AUTH_GOOGLE_ID)" = "google-client-id" ]; then
  printf 'Remaining manual step — Google OAuth credentials (.env currently has placeholders):\n'
  printf '  1. Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web)\n'
  printf "  2. Authorized redirect URI: %s/api/auth/callback/google\n" "$(env_get AUTH_URL)"
  printf '     (LAN access: also add http://<your-ip>.nip.io:3000/api/auth/callback/google\n'
  printf '      and set AUTH_URL to that origin — Google rejects bare IPs)\n'
  printf '  3. Put the values into .env: AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET\n'
fi
if [ "$TURNSTILE_SET" = 0 ]; then
  printf '\nAnti-bot — public registration FAILS CLOSED (BOT_DETECTED) until real Turnstile\n'
  printf 'keys are in .env (TURNSTILE_SECRET_KEY / NEXT_PUBLIC_TURNSTILE_SITE_KEY).\n'
  printf 'Local dev only: set ANTIBOT_DEV_BYPASS=1 (never honored with NODE_ENV=production).\n'
fi
if [ "$(env_get TRUSTED_PROXY_HOPS)" = "0" ] || [ -z "$(env_get TRUSTED_PROXY_HOPS)" ]; then
  printf '\nClient IP — TRUSTED_PROXY_HOPS=0: X-Forwarded-For is ignored (safe for direct\n'
  printf 'exposure). If this deployment sits behind Caddy/nginx/a tunnel you control,\n'
  printf 'set TRUSTED_PROXY_HOPS=1 in .env (rate limits + audit attribution use the IP).\n'
fi
printf '\nThen run:\n'
printf '  pnpm dev          # %s\n' "$(env_get AUTH_URL)"
printf '  pnpm start:lan    # production build served on the local network (after pnpm build)\n'
printf '\nNote: NEXT_PUBLIC_* values (Turnstile site key, app URL) are inlined at BUILD time —\n'
printf 'run "pnpm build" again after changing them.\n'
printf '\nFirst admin bootstrap (after the person logs in with Google once):\n'
printf '  pnpm admin:grant <email>     promote to Admin + active\n'
printf '  pnpm admin:revoke <email>    demote to Read (last active admin is protected)\n'
printf '  pnpm admin:list              show current admins\n'
printf '\nProduction deployment guide: docs/production-setup.md\n'
