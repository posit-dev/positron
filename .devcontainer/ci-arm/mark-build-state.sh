#!/usr/bin/env bash
# Record the state of a successful build so build-doctor.sh can detect drift later.
# Stored under .build/ so it persists with the build and is wiped on a full rebuild.
#
# Usage: mark-build-state.sh [root|e2e|all]   (default: all)
#   root  record the root and test/e2e deps hashes  (after "Reinstall deps": the root pnpm install's
#                                                   postinstall installs test/e2e too)
#   e2e   record only the test/e2e deps hash        (after "Reinstall e2e deps")
#   all   record both                               (after a full cold build / Rebuild)
# Recording only the part you actually reinstalled keeps the Doctor honest: e.g. "Reinstall e2e deps"
# must not clear the root deps drift warning when it never touched the root. Every mode re-stamps the
# completion marker so the Doctor redraws and shows a fresh "current" age.
# The hashes come from deps-hash.sh, which says which files they cover.
set -euo pipefail
WHAT="${1:-all}"
HERE="$(cd "$(dirname "$0")" && pwd)"
WS="${WORKSPACE_FOLDER:-$(cd "$HERE/../.." && pwd)}"
export WORKSPACE_FOLDER="$WS"
STATE="$WS/.build/.ci-arm-state"
mkdir -p "$STATE"
case "$WHAT" in
  e2e)      "$HERE/deps-hash.sh" e2e  > "$STATE/e2e-deps.sha" ;;
  root|all) "$HERE/deps-hash.sh" root > "$STATE/deps.sha"
            "$HERE/deps-hash.sh" e2e  > "$STATE/e2e-deps.sha" ;;
  *)        echo "mark-build-state.sh: unknown target '$WHAT' (use root|e2e|all)" >&2; exit 2 ;;
esac
date -u +%FT%TZ > "$STATE/complete"
echo "build state recorded ($WHAT) in $STATE"
