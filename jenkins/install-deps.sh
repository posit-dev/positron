#!/usr/bin/env bash

# install-deps.sh
#
# Install dependencies (via pnpm) needed to build vscode-server
set -e

# activate nvm (installed in shared location)
if [ -e /opt/nvm/nvm.sh ]; then
	export NVM_DIR=/opt/nvm
	source /opt/nvm/nvm.sh
fi

# activate toolchain (needed on RHEL 8)
if [ -e /opt/rh/gcc-toolset-12/enable ]; then
	source /opt/rh/gcc-toolset-12/enable
fi

# install Electron headers (with custom V8 header overlays for GCC < 13) before
# installing, so that the native modules build against the overlaid headers.
# The script has to run through pnpm, which passes it the node-gyp it builds
# native modules with.
pnpm run preinstall

# install dependencies. The root postinstall also installs build/ and remote/,
# each from its own pnpm-lock.yaml.
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 pnpm install --frozen-lockfile
