#!/usr/bin/env bash
# Reinstall the pnpm deps after a pull/branch-switch changes a pnpm-lock.yaml, then re-stamp the
# build state so build-doctor.sh stops flagging drift. Backs both the "Reinstall deps" and
# "Reinstall e2e deps" workspace tasks, and the CLI-only flow in README.md, so the logic lives
# in one place instead of three.
#
# Usage: reinstall-deps.sh [root|e2e|all]   (default: all)
#   root  pnpm install at the repo root      (after a root, build/ or remote/ pnpm-lock.yaml changes;
#                                            its postinstall installs build/, remote/ and test/e2e)
#   e2e   pnpm install in test/e2e           (after test/e2e/pnpm-lock.yaml changes)
#   all   the root install (which covers test/e2e)
# --frozen-lockfile is the pnpm equivalent of `npm ci`: it installs exactly what the lockfile says
# and fails instead of updating a lockfile that no longer matches a package.json. The environment
# variable passes that on to the installs of build/, remote/ and test/e2e that the root postinstall
# runs (see build/npm/postinstall.ts); without it they would update an outdated lockfile.
set -euo pipefail
WHAT="${1:-all}"
HERE="$(cd "$(dirname "$0")" && pwd)"
WS="${WORKSPACE_FOLDER:-$(cd "$HERE/../.." && pwd)}"
cd "$WS"
# shellcheck source=ensure-pnpm.sh
. "$HERE/ensure-pnpm.sh"
ensure_pnpm

case "$WHAT" in
  root|all) pnpm_config_frozen_lockfile=true pnpm install --frozen-lockfile ;;
  e2e)      pnpm --dir test/e2e install --frozen-lockfile ;;
  *)        echo "reinstall-deps.sh: unknown target '$WHAT' (use root|e2e|all)" >&2; exit 2 ;;
esac

"$HERE/mark-build-state.sh" "$WHAT"
