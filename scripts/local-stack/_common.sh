# Shared by up.sh / down.sh / dev.sh / mail.sh. Source it; do not run it.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STATE="$HERE/.state"
ENV_FILE="$ROOT/.env.test.local"
mkdir -p "$STATE"

# Pinned so a rerun brings up the same service versions.
SUPABASE_CLI_VERSION="${SUPABASE_CLI_VERSION:-3.6.0}"
# Where the CLI pulls its images. ghcr.io is the mirror that is reachable without sign-in limits;
# public.ecr.aws and Docker Hub answered "toomanyrequests" from the cloud container this was built in.
export SUPABASE_INTERNAL_IMAGE_REGISTRY="${SUPABASE_INTERNAL_IMAGE_REGISTRY:-ghcr.io}"
# Never let the CLI talk to a hosted project from these scripts.
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID 2>/dev/null || true

supabase() {
  if [ -n "${SUPABASE_BIN:-}" ]; then "$SUPABASE_BIN" --workdir "$ROOT" "$@"
  else npx --yes "supabase@$SUPABASE_CLI_VERSION" --workdir "$ROOT" "$@"; fi
}
