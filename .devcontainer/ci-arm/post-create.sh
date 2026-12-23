#!/usr/bin/env bash
# One-time build for the ci-arm dev container. Idempotent: safe to re-run after a failure.
# Mirrors docker/environments/arm-local/setup-test-env.sh, minus the git clone
# (the source is already the editor-attached workspace).
set -euo pipefail

cd "${WORKSPACE_FOLDER:-$(cd "$(dirname "$0")/../.." && pwd)}"

echo "==> [1/5] deps (pnpm)"
# shellcheck source=ensure-pnpm.sh
. "$(dirname "$0")/ensure-pnpm.sh"
ensure_pnpm
# Always run the install: pnpm compares node_modules with pnpm-lock.yaml and does little when they
# match, and the root pnpm-lock.yaml covers every extension, so a new or changed extension
# package.json can't slip past it the way a root-only check would, leaving a stale node_modules a
# volume carried over from before that extension existed. The root postinstall also installs the
# separate install roots build/ and remote/. --frozen-lockfile is the `npm ci` equivalent: it fails
# instead of updating a lockfile that doesn't match a package.json; the environment variable passes
# that on to the separate roots' installs (see build/npm/postinstall.ts).
pnpm_config_frozen_lockfile=true pnpm install --frozen-lockfile
# The e2e tests' install root, which the root install doesn't cover (see build/npm/dirs.ts).
pnpm --dir test/e2e install --frozen-lockfile

echo "==> [2/5] compile + electron (${POSITRON_CI_IMAGE_ARCH:-arm64})"
ELECTRON_ARCH="${POSITRON_CI_IMAGE_ARCH:-arm64}"
pnpm exec npm-run-all -lp compile "electron ${ELECTRON_ARCH}"

echo "==> [3/5] chrome-sandbox perms"
SANDBOX=.build/electron/chrome-sandbox
if [ -f "$SANDBOX" ]; then
  sudo chown root "$SANDBOX"
  sudo chmod 4755 "$SANDBOX"
  stat "$SANDBOX"
else
  echo "WARNING: $SANDBOX not found; electron build may be incomplete"
fi

echo "==> [4/5] prelaunch"
pnpm run prelaunch

echo "==> [5/5] gulp node"
pnpm run gulp node

echo "==> recording build state"
"$(dirname "$0")/mark-build-state.sh"

# Flag a fresh cold build so the next post-start prompts a one-time "Reload Window" — the editor
# attached while node_modules was still installing, so the TS server / Playwright need a restart to
# pick them up. post-start consumes (deletes) this, so the prompt shows once per build, not per open.
touch /tmp/.ci-arm-fresh-build

echo "==> post-create complete"
