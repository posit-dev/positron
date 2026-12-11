#!/usr/bin/env bash
# Put the pnpm that package.json pins (its packageManager field) on PATH, if pnpm isn't there yet.
# Sourced by post-create.sh and reinstall-deps.sh; the CI image may ship Node.js without pnpm.
# Tries corepack first, then a global npm install of the pinned version; uses sudo when the Node.js
# install folder isn't writable by the container user.
ensure_pnpm() {
  command -v pnpm >/dev/null 2>&1 && return 0
  local ws="${WORKSPACE_FOLDER:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
  local version
  version="$(node -p "require('$ws/package.json').packageManager.replace(/^pnpm@/, '').replace(/\+.*$/, '')")"
  echo "pnpm not found; installing pnpm ${version}"
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  corepack enable pnpm 2>/dev/null \
    || sudo -E corepack enable pnpm 2>/dev/null \
    || npm install -g "pnpm@${version}" 2>/dev/null \
    || sudo npm install -g "pnpm@${version}"
  pnpm --version
}
