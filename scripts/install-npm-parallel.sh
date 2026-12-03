#!/usr/bin/env bash
set -euo pipefail  # Exit on error, undefined vars, and pipe failures

# install-npm-parallel.sh
# Installs the dependencies for CI: one `pnpm install --frozen-lockfile` at the repository root.
#
# The repository installs with pnpm. The root install covers the whole pnpm workspace (the
# root, the built-in extensions, the test folders, the ai-lib packages), and its postinstall
# installs the separate install roots build/, remote/ and test/e2e (see build/npm/dirs.ts and
# build/npm/postinstall.ts). So there is nothing left to run in parallel; the name is kept
# because CI workflows (including the positron-builds ones) call this script.
#
# POSITRON_SKIP_CORE_INSTALL and POSITRON_EXTENSIONS_FILTER used to install a subset of the npm
# folders after a partial cache hit. A pnpm install always installs everything, so they are
# ignored. Callers run this script when any of the npm caches missed (see
# .github/actions/restore-build-caches).

if [ -n "${POSITRON_SKIP_CORE_INSTALL:-}" ] || [ -n "${POSITRON_EXTENSIONS_FILTER:-}" ]; then
	echo "Note: POSITRON_SKIP_CORE_INSTALL / POSITRON_EXTENSIONS_FILTER are ignored; pnpm installs the whole workspace."
fi

# The pnpm version is pinned by `packageManager` in package.json. Use corepack to provide it when
# pnpm isn't on PATH; fall back to a global npm install of the pinned version.
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if ! command -v pnpm >/dev/null 2>&1; then
	PNPM_VERSION="$(node -p "require('./package.json').packageManager.replace(/^pnpm@/, '').replace(/\+.*$/, '')")"
	echo "pnpm not found; installing pnpm ${PNPM_VERSION}..."
	if ! corepack enable pnpm; then
		echo "corepack enable failed; installing pnpm ${PNPM_VERSION} with npm..."
		npm install -g "pnpm@${PNPM_VERSION}"
	fi
fi

echo "Installing dependencies with pnpm $(pnpm --version)..."
if ! pnpm install --frozen-lockfile; then
	echo ""
	echo "ERROR: pnpm install failed"
	echo ""
	echo "This may be due to:"
	echo "  - Network failures (transient - will retry automatically)"
	echo "  - node-gyp build errors (check logs above for compilation failures)"
	echo "  - Missing system dependencies (build tools, Visual Studio on Windows)"
	echo "  - A lockfile that doesn't match the package.json files (run pnpm install and commit pnpm-lock.yaml)"
	echo "  - Package registry issues"
	echo ""
	echo "Check the logs above for specific error messages."
	exit 1
fi

echo ""
echo "pnpm install completed successfully"
echo ""
