#!/usr/bin/env bash
# Stop the local test stack.
#   scripts/local-stack/down.sh            stop the app dev server and Supabase (data is kept)
#   scripts/local-stack/down.sh --wipe     also delete the local database and stored files
#   scripts/local-stack/down.sh --docker   also stop the dockerd that up.sh started (if it did)
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

WIPE=0; DOCKER=0
for a in "$@"; do case "$a" in --wipe) WIPE=1;; --docker) DOCKER=1;; *) echo "unknown option $a" >&2; exit 64;; esac; done

if [ -f "$STATE/dev.pid" ]; then
  pid="$(cat "$STATE/dev.pid")"
  if kill -0 "$pid" 2>/dev/null; then echo "Stopping app dev server (pid $pid)"; pkill -TERM -P "$pid" 2>/dev/null || true; kill "$pid" 2>/dev/null || true; fi
  rm -f "$STATE/dev.pid"
fi

if docker info >/dev/null 2>&1; then
  if [ "$WIPE" = 1 ]; then supabase stop --no-backup; else supabase stop; fi
fi

if [ "$DOCKER" = 1 ] && [ -f "$STATE/dockerd.pid" ]; then
  pid="$(cat "$STATE/dockerd.pid")"
  if kill -0 "$pid" 2>/dev/null; then echo "Stopping dockerd (pid $pid)"; kill "$pid"; fi
  rm -f "$STATE/dockerd.pid"
fi
echo "Local stack stopped."
