#!/usr/bin/env bash
# One command for the whole browser-test cycle against the LOCAL stack:
#   start the stack -> re-create the test accounts -> build and start the app -> npm run e2e
#
#   scripts/local-stack/e2e.sh                   stack up (data kept), re-seed, build, run once
#   scripts/local-stack/e2e.sh --fresh           first wipe the local database (down.sh --wipe), then the above
#   scripts/local-stack/e2e.sh --runs 2          run the suite twice in a row (re-seeding before each run)
#   scripts/local-stack/e2e.sh --dev             test the `next dev` server on :3000 instead of a production build
#   scripts/local-stack/e2e.sh --keep            leave the built app running on the test port afterwards
#   scripts/local-stack/e2e.sh -- <args>         everything after -- goes to `playwright test`
#
# Why a production build: `next dev` compiles each page on first visit and throws compiled pages
# away again, so a 76-test run takes ~9 minutes and clicks time out while a page compiles. The same
# run against `next build` + `next start` takes about a minute. The build is made from a COPY of the
# working tree (in $E2E_BUILD_DIR), so it never touches the .next folder a running dev server uses.
#
# Why it re-seeds before every run: the journeys change the seeded accounts (staff approve the
# renewal, pay the invoice, decide the requests, deactivate the signed-up account). A second run
# on the same data would find nothing left to do. Seeding re-creates the accounts with new ids,
# which is fine because the suite's setup project signs every role in again on each run.
#
# Environment: E2E_PORT (default 3200), E2E_BUILD_DIR (default ${TMPDIR:-/tmp}/abcac-e2e-build),
# E2E_RUN_ID (default: t<time>r1, t<time>r2, ... - new on every invocation). Exit status is non-zero if any run failed.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

FRESH=0; RUNS=1; DEV=0; KEEP=0; PW_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --fresh) FRESH=1;;
    --runs) RUNS="${2:?--runs needs a number}"; shift;;
    --dev) DEV=1;;
    --keep) KEEP=1;;
    --) shift; PW_ARGS=("$@"); break;;
    *) echo "unknown option $1" >&2; exit 64;;
  esac
  shift
done
case "$RUNS" in ''|*[!0-9]*|0) echo "--runs needs a positive number" >&2; exit 64;; esac

PORT="${E2E_PORT:-3200}"
BUILD_DIR="${E2E_BUILD_DIR:-${TMPDIR:-/tmp}/abcac-e2e-build}"
APP_PID=""

answers() { curl -s -o /dev/null --max-time 5 "$1"; }
stop_app() {
  if [ -n "$APP_PID" ] && kill -0 "$APP_PID" 2>/dev/null; then
    kill "$APP_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.5; done
  fi
  APP_PID=""; rm -f "$STATE/e2e-app.pid"
}
cleanup() { if [ "$KEEP" != 1 ]; then stop_app; fi; }
trap cleanup EXIT

# 1. The stack. --fresh also stops a dev server started by dev.sh --detach; it is restarted below.
DEV_WAS_RUNNING=0
if [ -f "$STATE/dev.pid" ] && kill -0 "$(cat "$STATE/dev.pid")" 2>/dev/null; then DEV_WAS_RUNNING=1; fi
if [ "$FRESH" = 1 ]; then
  echo "== Wiping the local stack"
  "$HERE/down.sh" --wipe
fi
echo "== Starting the local stack"
"$HERE/up.sh"
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE is missing after up.sh." >&2; exit 1; }
set -a; . "$ENV_FILE"; set +a
case "$NEXT_PUBLIC_SUPABASE_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "Env does not point at a local stack - refusing." >&2; exit 1;; esac
# Nothing from the caller's shell may reach an outside service.
unset STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY RESEND_API_KEY RESEND_FROM_EMAIL ANTHROPIC_API_KEY CLICKUP_API_TOKEN CLICKUP_LIST_ID
export NEXT_TELEMETRY_DISABLED=1

START_DEV=0
if [ "$FRESH" = 1 ] && [ "$DEV_WAS_RUNNING" = 1 ]; then START_DEV=1; fi
if [ "$DEV" = 1 ] && ! answers "http://localhost:3000/login"; then START_DEV=1; fi
if [ "$START_DEV" = 1 ]; then
  echo "== Starting the dev server on :3000"
  (cd "$ROOT" && PORT=3000 "$HERE/dev.sh" --detach)
fi

# 2. The app under test.
if [ "$DEV" = 1 ]; then
  BASE_URL="http://localhost:3000"
  for _ in $(seq 1 120); do answers "$BASE_URL/login" && break; sleep 1; done
  answers "$BASE_URL/login" || { echo "The dev server on :3000 does not answer; see $STATE/dev.log" >&2; exit 1; }
else
  BASE_URL="http://localhost:$PORT"
  # A server left behind by an earlier --keep run would serve the old build.
  if [ -f "$STATE/e2e-app.pid" ]; then APP_PID="$(cat "$STATE/e2e-app.pid")"; stop_app; fi
  if answers "$BASE_URL/login"; then echo "Something else is already listening on :$PORT. Stop it or set E2E_PORT." >&2; exit 1; fi
  echo "== Building the app from a copy of the tree in $BUILD_DIR"
  case "$BUILD_DIR" in ""|/|"$ROOT"|"$ROOT"/*) echo "E2E_BUILD_DIR must be a scratch folder outside the repository." >&2; exit 1;; esac
  rm -rf "$BUILD_DIR"; mkdir -p "$BUILD_DIR"
  (cd "$ROOT" && tar -cf - --exclude=./.git --exclude=./node_modules --exclude=./.next \
      --exclude=./e2e/fixtures/.output --exclude=./scripts/local-stack/.state .) | tar -xf - -C "$BUILD_DIR"
  ln -sfn "$ROOT/node_modules" "$BUILD_DIR/node_modules"
  (
    cd "$BUILD_DIR"
    export NEXT_PUBLIC_SITE_URL="$BASE_URL"
    npx next build >"$STATE/e2e-build.log" 2>&1 || { tail -40 "$STATE/e2e-build.log"; echo "Build failed; full log: $STATE/e2e-build.log" >&2; exit 1; }
    nohup node node_modules/next/dist/bin/next start -p "$PORT" >"$STATE/e2e-app.log" 2>&1 &
    echo $! >"$STATE/e2e-app.pid"
  )
  APP_PID="$(cat "$STATE/e2e-app.pid")"
  for _ in $(seq 1 60); do answers "$BASE_URL/login" && break; sleep 1; done
  answers "$BASE_URL/login" || { echo "The built app did not start; see $STATE/e2e-app.log" >&2; exit 1; }
  echo "Built app is serving $BASE_URL (pid $APP_PID)"
fi

# 3. Seed, then run - as many times as asked.
cd "$ROOT"
FAILED=0; SUMMARY=()
# A run id that no earlier invocation used. Re-seeding re-creates the accounts but payment rows
# recorded for the old ones stay in the database (they are kept when a member is deleted), so a
# repeated id made the staff journey find two "E2E Renewal fee <id>" payments on a stack that was
# not wiped in between. Letters and digits only: the seed script deletes e2e-signup-<id>@test.local.
STAMP="$(date +%s | tail -c 7)"
for n in $(seq 1 "$RUNS"); do
  RUN_ID="${E2E_RUN_ID:-t${STAMP}r$n}"
  echo "== Run $n of $RUNS (run id $RUN_ID): re-creating the test accounts"
  node scripts/seed-test-data.mjs >"$STATE/e2e-seed.log" 2>&1 || { cat "$STATE/e2e-seed.log"; echo "Seeding failed." >&2; exit 1; }
  echo "== Run $n of $RUNS: npm run e2e against $BASE_URL"
  set +e
  E2E_BASE_URL="$BASE_URL" E2E_RUN_ID="$RUN_ID" npm run e2e -- ${PW_ARGS[@]+"${PW_ARGS[@]}"} 2>&1 | tee "$STATE/e2e-run$n.log"
  status="${PIPESTATUS[0]}"
  set -e
  result="$(grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky|did not run)' "$STATE/e2e-run$n.log" | tr -s ' ' | paste -sd, - || true)"
  SUMMARY+=("run $n: exit $status -${result:- no summary line}")
  [ "$status" = 0 ] || FAILED=1
done

echo
echo "== Result"
printf '%s\n' "${SUMMARY[@]}"
[ "$KEEP" = 1 ] && [ "$DEV" != 1 ] && echo "The built app is still running on $BASE_URL (pid $APP_PID); stop it with: kill $APP_PID"
exit "$FAILED"
