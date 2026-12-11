#!/usr/bin/env bash
# Bring up the LOCAL Supabase test stack (Postgres, Auth, REST, Storage, API gateway, mail catcher),
# apply every migration in supabase/migrations, and write the app's env to .env.test.local.
# Everything runs on this machine. Nothing here knows about, or contacts, the hosted ABCAC project.
#
#   scripts/local-stack/up.sh            start (keeps existing local data)
#   scripts/local-stack/up.sh --reset    start, then wipe the database and re-apply all migrations
#   scripts/local-stack/up.sh --seed     start, then (re)create the test accounts
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

RESET=0; SEED=0
for a in "$@"; do case "$a" in --reset) RESET=1;; --seed) SEED=1;; *) echo "unknown option $a" >&2; exit 64;; esac; done

# 1. Docker. Use a running daemon if there is one; otherwise (cloud container, root) start one.
if ! docker info >/dev/null 2>&1; then
  if [ "$(id -u)" != "0" ] || ! command -v dockerd >/dev/null; then
    echo "Docker is not running. Start Docker Desktop / the docker service and run this again." >&2; exit 1
  fi
  echo "Starting dockerd (vfs storage driver) ..."
  nohup dockerd --storage-driver=vfs >"$STATE/dockerd.log" 2>&1 &
  echo $! >"$STATE/dockerd.pid"
  for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
  docker info >/dev/null 2>&1 || { echo "dockerd did not start; see $STATE/dockerd.log" >&2; exit 1; }
fi

# 2. Supabase services. Left out: studio, image transforms, logs, edge functions, realtime, pooler.
#    Migrations 001-066 are applied by the CLI the first time the database is created.
echo "Starting Supabase (first run pulls ~2 GB of images) ..."
supabase start -x studio,imgproxy,logflare,vector,edge-runtime,realtime,postgres-meta,supavisor >"$STATE/start.log" 2>&1 \
  || { tail -30 "$STATE/start.log" >&2; echo "supabase start failed; full log: $STATE/start.log" >&2; exit 1; }

if [ "$RESET" = 1 ]; then
  echo "Resetting the local database and re-applying all migrations ..."
  supabase db reset --local >"$STATE/reset.log" 2>&1 || { tail -30 "$STATE/reset.log" >&2; exit 1; }
fi

# 3. Env file for the app. These are the Supabase CLI's well-known local demo keys, not secrets.
STATUS="$(supabase status -o env 2>/dev/null)"
val() { printf '%s\n' "$STATUS" | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" | head -1; }
API_URL="$(val API_URL)"; ANON="$(val ANON_KEY)"; SERVICE="$(val SERVICE_ROLE_KEY)"
case "$API_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "Unexpected API URL '$API_URL' - refusing to write env." >&2; exit 1;; esac
[ -n "$ANON" ] && [ -n "$SERVICE" ] || { echo "Could not read keys from 'supabase status'." >&2; exit 1; }

cat >"$ENV_FILE" <<ENV
# Written by scripts/local-stack/up.sh. LOCAL TEST STACK ONLY - gitignored (.env*.local).
# The keys are the Supabase CLI's public local demo keys; they open nothing but this machine's stack.
NEXT_PUBLIC_SITE_URL=http://localhost:3000
NEXT_PUBLIC_SUPABASE_URL=$API_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY=$ANON
SUPABASE_SERVICE_ROLE_KEY=$SERVICE
SUPABASE_URL=$API_URL
NEXT_PUBLIC_PAYMENTS_ENABLED=false
PORTAL_ACCOUNT_APPROVAL_REQUIRED=true
CRON_SECRET=local-test-cron-secret
# Deliberately unset: STRIPE_*, RESEND_*, ANTHROPIC_API_KEY, CLICKUP_* (no outside service is used).
ENV

if [ "$SEED" = 1 ]; then (cd "$ROOT" && node scripts/seed-test-data.mjs); fi

echo
echo "Local Supabase is up."
echo "  API (auth/rest/storage): $API_URL"
echo "  Database:                $(val DB_URL)"
echo "  Mail catcher (Mailpit):  $(val MAILPIT_URL)   <- confirmation / reset / invite emails land here"
echo "  Env file:                $ENV_FILE"
echo
echo "App env:"
grep -v '^#' "$ENV_FILE"
echo
echo "Next:  node scripts/seed-test-data.mjs     # test accounts"
echo "       scripts/local-stack/dev.sh          # next dev on http://localhost:3000 with this env"
echo "       scripts/local-stack/mail.sh         # newest emails and their links"
