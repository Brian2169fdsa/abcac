#!/usr/bin/env bash
# Run the app against the local stack: `next dev` on http://localhost:3000 with .env.test.local.
# (Next.js does not read .env.test.local in dev mode, so this script exports it.)
#   scripts/local-stack/dev.sh             foreground
#   scripts/local-stack/dev.sh --detach    background; log in scripts/local-stack/.state/dev.log
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
[ -f "$ENV_FILE" ] || { echo "Run scripts/local-stack/up.sh first ($ENV_FILE is missing)." >&2; exit 1; }
set -a; . "$ENV_FILE"; set +a
case "$NEXT_PUBLIC_SUPABASE_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "Env does not point at a local stack - refusing." >&2; exit 1;; esac
# Make sure nothing from the caller's shell reaches an outside service.
unset STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY RESEND_API_KEY RESEND_FROM_EMAIL ANTHROPIC_API_KEY CLICKUP_API_TOKEN CLICKUP_LIST_ID
export NEXT_TELEMETRY_DISABLED=1
cd "$ROOT"
PORT="${PORT:-3000}"
if [ "${1:-}" = "--detach" ]; then
  nohup npx next dev -p "$PORT" >"$STATE/dev.log" 2>&1 &
  echo $! >"$STATE/dev.pid"
  echo "next dev started (pid $(cat "$STATE/dev.pid")), log: $STATE/dev.log"
else
  exec npx next dev -p "$PORT"
fi
