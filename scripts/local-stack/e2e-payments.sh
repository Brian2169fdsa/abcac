#!/usr/bin/env bash
# Payments-ON browser tests against the LOCAL stack, with a LOCAL stand-in for Stripe.
#
#   scripts/local-stack/e2e-payments.sh               build, serve on :3300, start the stand-in, run once
#   scripts/local-stack/e2e-payments.sh --runs 2      run the suite twice in a row
#   scripts/local-stack/e2e-payments.sh --no-build    reuse the build already in $PAY_BUILD_DIR
#   scripts/local-stack/e2e-payments.sh --keep        leave the app and the stand-in running afterwards
#   scripts/local-stack/e2e-payments.sh -- <args>     everything after -- goes to `playwright test`
#
# What it does (see docs/ship/15-payments-test.md):
#   1. checks the local Supabase stack answers (it does NOT start, wipe or re-seed it);
#   2. builds a production copy of the working tree with online payments switched ON;
#   3. starts scripts/local-stack/stripe-stub/server.mjs (the Stripe stand-in) on 127.0.0.1;
#   4. serves the build with `next start` on its own port, pointed at the stand-in;
#   5. runs `playwright test --project=payments`;
#   6. stops only the two processes it started.
#
# It never contacts Stripe: the key is the dummy "sk_test_local_stub", and the app only honours
# STRIPE_API_BASE_URL for an sk_test_ key and a 127.0.0.1 / localhost address (src/lib/stripe-api-base.ts).
# The suite creates its own accounts (pay-<role>-<run>@test.local) and deletes them afterwards; the
# seven seeded accounts and a dev server on :3000 are left alone.
#
# Environment: PAY_PORT (3300), PAY_STUB_PORT (4242), PAY_BUILD_DIR (${TMPDIR:-/tmp}/abcac-pay-build),
# E2E_RUN_ID (default: pay<time>r<n>). Exit status is non-zero if any run failed.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

RUNS=1; KEEP=0; BUILD=1; PW_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --runs) RUNS="${2:?--runs needs a number}"; shift;;
    --keep) KEEP=1;;
    --no-build) BUILD=0;;
    --) shift; PW_ARGS=("$@"); break;;
    *) echo "unknown option $1" >&2; exit 64;;
  esac
  shift
done
case "$RUNS" in ''|*[!0-9]*|0) echo "--runs needs a positive number" >&2; exit 64;; esac

PORT="${PAY_PORT:-3300}"
STUB_PORT="${PAY_STUB_PORT:-4242}"
BUILD_DIR="${PAY_BUILD_DIR:-${TMPDIR:-/tmp}/abcac-pay-build}"
BASE_URL="http://localhost:$PORT"
STUB_URL="http://127.0.0.1:$STUB_PORT"
STUB_KEY="sk_test_local_stub"
STUB_WHSEC="whsec_local_stub_$(printf '%s' "$PORT$STUB_PORT" | cksum | cut -d' ' -f1)"
APP_PID=""; STUB_PID=""

answers() { curl -s -o /dev/null --max-time 5 "$1"; }
stop_pid() {
  local pid="$1"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  fi
}
cleanup() {
  if [ "$KEEP" != 1 ]; then
    stop_pid "$APP_PID"; stop_pid "$STUB_PID"
    rm -f "$STATE/pay-app.pid" "$STATE/pay-stub.pid"
  fi
}
trap cleanup EXIT

# 1. The stack must already be up. This script never starts, wipes or re-seeds it.
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE is missing. Start the local stack first: scripts/local-stack/up.sh" >&2; exit 1; }
set -a; . "$ENV_FILE"; set +a
case "$NEXT_PUBLIC_SUPABASE_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "Env does not point at a local stack - refusing." >&2; exit 1;; esac
answers "$NEXT_PUBLIC_SUPABASE_URL/auth/v1/health" || { echo "The local Supabase stack does not answer at $NEXT_PUBLIC_SUPABASE_URL. Start it: scripts/local-stack/up.sh" >&2; exit 1; }

# Nothing from the caller's shell may reach an outside service; then the payments-on settings.
unset NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY RESEND_API_KEY RESEND_FROM_EMAIL ANTHROPIC_API_KEY CLICKUP_API_TOKEN CLICKUP_LIST_ID VERCEL VERCEL_ENV
export NEXT_TELEMETRY_DISABLED=1
export NEXT_PUBLIC_PAYMENTS_ENABLED=true
export NEXT_PUBLIC_SITE_URL="$BASE_URL"
export STRIPE_SECRET_KEY="$STUB_KEY"
export STRIPE_WEBHOOK_SECRET="$STUB_WHSEC"
export STRIPE_API_BASE_URL="$STUB_URL"

# Left-overs of an earlier --keep run would serve an old build / old state.
for name in pay-app pay-stub; do
  if [ -f "$STATE/$name.pid" ]; then stop_pid "$(cat "$STATE/$name.pid")"; rm -f "$STATE/$name.pid"; fi
done
if answers "$BASE_URL/login"; then echo "Something else is already listening on :$PORT. Stop it or set PAY_PORT." >&2; exit 1; fi
if answers "$STUB_URL/__control/health"; then echo "Something else is already listening on :$STUB_PORT. Stop it or set PAY_STUB_PORT." >&2; exit 1; fi

# 2. Build a production copy with payments on (NEXT_PUBLIC_* values are fixed at build time).
if [ "$BUILD" = 1 ]; then
  echo "== Building the app (payments ON) from a copy of the tree in $BUILD_DIR"
  case "$BUILD_DIR" in ""|/|"$ROOT"|"$ROOT"/*) echo "PAY_BUILD_DIR must be a scratch folder outside the repository." >&2; exit 1;; esac
  rm -rf "$BUILD_DIR"; mkdir -p "$BUILD_DIR"
  (cd "$ROOT" && tar -cf - --exclude=./.git --exclude=./node_modules --exclude=./.next \
      --exclude=./e2e/fixtures/.output --exclude=./scripts/local-stack/.state .) | tar -xf - -C "$BUILD_DIR"
  ln -sfn "$ROOT/node_modules" "$BUILD_DIR/node_modules"
  # The build downloads the site's web fonts; that download sometimes fails. Try once more for that case only.
  built=0
  for attempt in 1 2; do
    if (cd "$BUILD_DIR" && npx next build >"$STATE/pay-build.log" 2>&1); then built=1; break; fi
    grep -q 'next/font' "$STATE/pay-build.log" || break
    echo "   font download failed during the build (attempt $attempt); trying again"
  done
  [ "$built" = 1 ] || { tail -40 "$STATE/pay-build.log"; echo "Build failed; full log: $STATE/pay-build.log" >&2; exit 1; }
else
  [ -d "$BUILD_DIR/.next" ] || { echo "--no-build: there is no build in $BUILD_DIR" >&2; exit 1; }
  echo "== Reusing the build in $BUILD_DIR"
fi

# 3. The Stripe stand-in.
echo "== Starting the Stripe stand-in on $STUB_URL"
STRIPE_STUB_PORT="$STUB_PORT" STRIPE_STUB_APP_URL="$BASE_URL" STRIPE_STUB_SECRET_KEY="$STUB_KEY" STRIPE_STUB_WEBHOOK_SECRET="$STUB_WHSEC" \
  nohup node "$HERE/stripe-stub/server.mjs" >"$STATE/pay-stub.log" 2>&1 &
STUB_PID=$!; echo "$STUB_PID" >"$STATE/pay-stub.pid"
for _ in $(seq 1 20); do answers "$STUB_URL/__control/health" && break; sleep 0.5; done
answers "$STUB_URL/__control/health" || { cat "$STATE/pay-stub.log"; echo "The stand-in did not start." >&2; exit 1; }

# 4. The app.
# `exec` so the recorded pid is the server itself, not a wrapper shell that would outlive a kill.
(cd "$BUILD_DIR" && exec nohup node node_modules/next/dist/bin/next start -p "$PORT") >"$STATE/pay-app.log" 2>&1 &
APP_PID=$!; echo "$APP_PID" >"$STATE/pay-app.pid"
for _ in $(seq 1 60); do answers "$BASE_URL/login" && break; sleep 1; done
answers "$BASE_URL/login" || { tail -20 "$STATE/pay-app.log"; echo "The built app did not start; see $STATE/pay-app.log" >&2; exit 1; }
echo "App with payments ON is serving $BASE_URL (pid $APP_PID); stand-in pid $STUB_PID"

# 5. Run.
cd "$ROOT"
FAILED=0; SUMMARY=(); STAMP="$(date +%s | tail -c 7)"
for n in $(seq 1 "$RUNS"); do
  RUN_ID="${E2E_RUN_ID:-pay${STAMP}}r$n"
  echo "== Run $n of $RUNS (run id $RUN_ID): playwright test --project=payments against $BASE_URL"
  set +e
  E2E_BASE_URL="$BASE_URL" E2E_RUN_ID="$RUN_ID" E2E_PAYMENTS_ENABLED=true PAY_STUB_URL="$STUB_URL" \
    npx playwright test --project=payments ${PW_ARGS[@]+"${PW_ARGS[@]}"} 2>&1 | tee "$STATE/pay-run$n.log"
  status="${PIPESTATUS[0]}"
  set -e
  result="$(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky|did not run)' "$STATE/pay-run$n.log" | tr -s ' ' | paste -sd, - || true)"
  SUMMARY+=("run $n: exit $status -${result:- no summary line}")
  [ "$status" = 0 ] || FAILED=1
done

echo
echo "== Result"
printf '%s\n' "${SUMMARY[@]}"
[ "$KEEP" = 1 ] && echo "Still running: app $BASE_URL (pid $APP_PID), stand-in $STUB_URL (pid $STUB_PID). Stop with: kill $APP_PID $STUB_PID"
exit "$FAILED"
