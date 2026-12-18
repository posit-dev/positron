#!/usr/bin/env bash
# ============================================================================
# cache-paths.sh - CI Cache Configuration (Single Source of Truth)
# ============================================================================
#
# WHAT THIS FILE DOES:
# Defines what directories/files are cached in CI to speed up builds.
# All cache paths are configured HERE and loaded dynamically by workflows.
#
# CACHING STRATEGY (Directory-Level Caching):
# • npm-core: The node_modules of the pnpm install (including pnpm's virtual
#   store in the root node_modules/.pnpm, which holds the files of every
#   installed package, the extensions' included), postinstall artifacts, and the
#   node-gyp cache. (The name predates the move to pnpm.)
# • npm-extensions-volatile: Frequently-changing extensions (python, r)
# • npm-extensions-stable: All other extensions (change rarely)
#   The extension caches hold whole extension folders: what the extensions' own
#   install scripts generate there (e.g. the Ark and Kallichore binaries), and
#   their node_modules, which pnpm fills with links into node_modules/.pnpm.
# • builtins: Pre-built VS Code extensions from marketplace
# • playwright: Browser binaries for E2E testing
#
# ADDING/MODIFYING CACHES:
# 1. For core/build paths: Edit NPM_CORE_PATHS below
# 2. For volatile extensions: Edit .github/cache-scripts/volatile-extensions.sh
# 3. For stable extensions: Automatic (all non-volatile extensions)
# 4. Run: .github/cache-scripts/verify-cache-paths.sh to validate changes
#
# GOTCHAS (each of these has bitten us; read before editing NPM_CORE_PATHS):
# A. Cache a generated artifact's RUNTIME DEPS, not just the artifact. postinstall
#    is skipped on a cache hit, so it only rebuilds outputs -- it does NOT reinstall
#    node_modules. If you cache a built output (a dist/, a native binding), also cache
#    the node_modules it require()s at runtime, or the artifact restores but fails to
#    load. This is why both ai-config/dist AND the ai-lib packages' node_modules are
#    listed (#15065).
# B. Changing the PATH SET must rotate the cache key. On a plain key hit, actions/cache
#    restores the old blob and never re-saves -- so a path you add here stays MISSING
#    until the key changes for some other reason. cache-paths.sh is folded into the key
#    (generate-package-locks-hash.sh buildScripts) so editing it self-rotates the key.
#    Keep it there.
# C. A green PR-CI run does NOT prove a cache change works. The failure mode only appears
#    on a cache HIT that actually EXECUTES the cached code (a build/compile step never
#    runs it). Right after a key rotation everything is a cache MISS (full install), which
#    masks the gap. Verify against a cache-hit run of a job that runs the code (e.g. ext-host).
# D. Force a rebuild with the "vN" key prefix, not a hack. Each cache key in the restore/
#    save action.yml carries a manual version (npm-core-v7, builtins-v2, ...). Bump it in
#    BOTH action.yml files to invalidate a cache when no content hash would (a corrupt
#    saved blob, a paths change you can't express as a hash input). The per-cache numbers
#    are independent, so they need not match each other.
#
# USED BY:
# • .github/actions/restore-build-caches/action.yml
# • .github/actions/save-build-caches/action.yml
# • .github/cache-scripts/check-uncached-artifacts.sh
#
# A single `pnpm install --frozen-lockfile` installs everything, so CI runs it
# when ANY of the npm caches misses (see scripts/install-npm-parallel.sh).
#
# ============================================================================

set -euo pipefail

# Find repository root (needed for Node.js require() to find build/npm/dirs.ts)
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# The extensions in the volatile cache (VOLATILE_EXTENSIONS_LIST)
# shellcheck source=volatile-extensions.sh
source "$REPO_ROOT/.github/cache-scripts/volatile-extensions.sh"

# ============================================================================
# SECTION 1: Platform Detection
# ============================================================================
# Cache locations vary by OS. Detect platform and set appropriate paths.

# Detect Windows
IS_WINDOWS=false
if [[ "${RUNNER_OS:-}" == "Windows" ]] || [[ "${OS:-}" == "Windows_NT" ]]; then
	IS_WINDOWS=true
fi

# Set platform-specific cache directories
if [[ "$IS_WINDOWS" == "true" ]]; then
	# Windows paths
	NODE_GYP_CACHE="${LOCALAPPDATA:-${USERPROFILE}/AppData/Local}/node-gyp"
	PLAYWRIGHT_CACHE="${LOCALAPPDATA:-${USERPROFILE}/AppData/Local}/ms-playwright"
else
	# Linux/macOS paths
	# Use workspace-relative paths for Docker container compatibility
	# (Docker containers have different $HOME than host, breaking cache visibility)
	NODE_GYP_CACHE=".node-gyp-cache"
	PLAYWRIGHT_CACHE=".playwright-browsers"
fi

# ============================================================================
# SECTION 2: Cache Path Definitions
# ============================================================================
# Define what gets cached. Paths are relative to repo root unless absolute.

# ----------------------------------------------------------------------------
# npm-core: Core build dependencies (several GB)
# ----------------------------------------------------------------------------
# What: The node_modules folders of the pnpm install roots and their members
#       (except the extensions, whose folders the extension caches hold), the
#       node-gyp cache, and artifacts generated during postinstall (e.g., ESM
#       dependencies)
# Invalidates: When a pnpm lockfile, workspace file or pnpmfile changes OR
#              Node.js major version changes OR postinstall scripts change OR the
#              ai-lib submodule is bumped (see generate-package-locks-hash.sh)
# node_modules: generated from build/npm/dirs.ts (generate_npm_core_node_modules_paths
#       below), so a new workspace member is cached without editing this file. The root
#       node_modules holds pnpm's virtual store (node_modules/.pnpm): the files of every
#       package that the workspace installs, the extensions' dependencies included. The
#       node_modules of the other members only hold links into it.
# Why cache node-gyp: Avoids downloading Node.js headers (saves 10-30s, more reliable)
# Node.js version: Major version included in cache key (ABI is stable within major versions)
# ai-lib/packages/*/dist: Built from source by the root postinstall's buildAiLib
#       (pnpm run build:ai-lib -> ai-config, ai-credentials, ai-provider-bridge). They live
#       outside node_modules and outside extensions/, so neither the extension caches nor
#       node_modules cover them; without these they go missing on a cache hit and compilation
#       fails ("Cannot find module 'ai-config/node'" / '.../credential-shaping'). The ai-lib
#       submodule gitlink is folded into this cache's key so a bump rebuilds them
#       (see generate-package-locks-hash.sh). The ai-lib packages are workspace members
#       (see dirs.ts), so their node_modules are in the generated list.
#       ai-lib/node_modules must NOT exist (let alone be cached): it belongs to ai-lib's own
#       standalone lockfile, sits on the require() walk-up path between the packages and the
#       root, and shadows the workspace's placements with conflicting versions.
# ai-lib/packages/ai-provider-bridge/.bridge-watch: the bridge's build coordinator records
#       the completed generation here as it emits dist (ai-lib's clean script removes the two
#       together). Cached with dist so a restored dist doesn't read as an unfinished build.
# .build/typings: electron.d.ts, downloaded by postinstall (build/npm/electronTypes.ts) and
#       referenced by src/tsconfig.base.json. Missing on a cache hit = "Cannot find module 'electron'".
# .build/sql-analyzer: the SQL analyzer module, fetched from Git LFS by postinstall
#       (extensions/positron-sql/scripts/fetch-analyzer.mts) because the checkout leaves a pointer.
#       Kept by SHA-256, so download-binaries restores it from here on a cache hit rather than
#       spending LFS bandwidth. A module newer than the cache is fetched, and cached at the next key.
# The better-sqlite3 server binding that postinstall builds (buildSqliteServerBinding) is
#       written into the package's folder in node_modules/.pnpm, so the root node_modules covers it.
#       NOTE: entries are read line-by-line, so no inline comments inside the heredoc.
read -r -d '' NPM_CORE_ARTIFACT_PATHS << EOF || true
$NODE_GYP_CACHE
.build/esm-package-dependencies
.build/typings
.build/sql-analyzer
ai-lib/packages/ai-config/dist
ai-lib/packages/ai-credentials/dist
ai-lib/packages/ai-provider-bridge/dist
ai-lib/packages/ai-provider-bridge/.bridge-watch
EOF

# The node_modules folders of the pnpm install roots (the repository root, build/,
# remote/, test/e2e) and of their members, from build/npm/dirs.ts, without the extensions
# (`extensions` itself and extensions/*), whose folders the extension caches hold,
# and without the distro folders. Each path is listed even when the folder doesn't
# exist yet, so that the list (and so the cache version) is the same before and
# after the install.
generate_npm_core_node_modules_paths() {
	(cd "$REPO_ROOT" && node -e "
const { workspaceMembers, separateRoots, separateRootMembers } = require('./build/npm/dirs.ts');
const dirs = [...workspaceMembers, ...separateRoots.flatMap(root => [root, ...(separateRootMembers[root] ?? [])])];
const core = dirs.filter(d => d !== 'extensions' && !d.startsWith('extensions/') && !d.startsWith('.vscode/'));
console.log(core.map(d => d === '' ? 'node_modules' : d + '/node_modules').join('\\n'));
")
}

NPM_CORE_PATHS="$(generate_npm_core_node_modules_paths)
$NPM_CORE_ARTIFACT_PATHS"

# ----------------------------------------------------------------------------
# builtins: Pre-built VS Code extensions (~50-100MB)
# ----------------------------------------------------------------------------
# What: Downloaded extensions from VS Code marketplace (defined in product.json)
# Invalidates: When product.json changes
# Note: Uses restore-keys for partial hits (common use case)
read -r -d '' BUILTINS_PATHS << 'EOF' || true
.build/builtInExtensions
EOF

# ----------------------------------------------------------------------------
# playwright: Browser binaries (~900MB)
# ----------------------------------------------------------------------------
# What: Chromium, Firefox, WebKit browsers for E2E testing
# Invalidates: When @playwright/test version changes
# Note: Browsers are large but rarely change, big time saver
PLAYWRIGHT_PATHS="$PLAYWRIGHT_CACHE"

# ============================================================================
# SECTION 3: Extension Caching (Volatile/Stable Split)
# ============================================================================
# Extensions are split into two caches based on change frequency.
# This optimizes cache hit rates and reduces unnecessary invalidation.

# ----------------------------------------------------------------------------
# npm-extensions-volatile: Frequently-changing extensions (~1GB)
# ----------------------------------------------------------------------------
# What: Entire directories for python, assistant, r extensions
# Why: These change in 71% of PRs, so cache them separately
# Includes: node_modules (links into node_modules/.pnpm), source code, resources (python_files, etc.)
# Invalidates: When ANY file in these extensions changes, or the root pnpm lockfile changes
# SSOT: .github/cache-scripts/volatile-extensions.sh
generate_npm_extensions_volatile_paths() {
	local volatile_exts="$VOLATILE_EXTENSIONS_LIST"

	local paths=""
	while IFS= read -r ext; do
		if [ -n "$ext" ]; then
			paths="${paths}${ext}"$'\n'
		fi
	done <<< "$volatile_exts"

	echo "$paths"
}

# ----------------------------------------------------------------------------
# npm-extensions-stable: Rarely-changing extensions (~2-3GB)
# ----------------------------------------------------------------------------
# What: Entire directories for all non-volatile extensions
# Why: These change in only 29% of PRs, big cache but worth it
# Includes: All extensions not in volatile-extensions.sh
# Invalidates: When ANY file in non-volatile extensions changes, or the root pnpm lockfile changes
# Note: Automatically discovers extensions (no manual list needed)
generate_npm_extensions_stable_paths() {
	local volatile_exts="$VOLATILE_EXTENSIONS_LIST"

	# Build exclusion pattern from volatile extensions
	local volatile_pattern=""
	while IFS= read -r ext; do
		if [ -n "$ext" ]; then
			local ext_name="${ext##*/}"
			if [ -z "$volatile_pattern" ]; then
				volatile_pattern="$ext_name"
			else
				volatile_pattern="$volatile_pattern|$ext_name"
			fi
		fi
	done <<< "$volatile_exts"

	# Find all extensions except volatile ones, node_modules, and build output.
	# `out` is a build artifact directory (produced by esbuild-extension-common.mts).
	# It only exists after compile, so including it would make the path list
	# non-deterministic between cache restore (no out/) and cache save (out/ exists),
	# producing different cache versions and constant misses.
	local paths=""
	for ext_dir in extensions/*/; do
		ext_dir="${ext_dir%/}"
		local ext_name="${ext_dir##*/}"

		# Skip node_modules, build output, and volatile extensions
		if [ "$ext_name" != "node_modules" ] && [ "$ext_name" != "out" ] && ! echo "$ext_name" | grep -qE "^($volatile_pattern)$"; then
			paths="${paths}${ext_dir}"$'\n'
		fi
	done

	# Include shared extensions/node_modules (the links to the dependencies of extensions/package.json)
	# Always include this path, even if it doesn't exist yet (will be created during pnpm install)
	paths="${paths}extensions/node_modules"$'\n'

	# Include .vscode extensions
	for vscode_ext_dir in .vscode/extensions/*/; do
		if [ -d "$vscode_ext_dir" ]; then
			vscode_ext_dir="${vscode_ext_dir%/}"
			paths="${paths}${vscode_ext_dir}"$'\n'
		fi
	done

	echo "$paths"
}

# ============================================================================
# SECTION 4: Exports & GitHub Actions Integration
# ============================================================================

# Generate dynamic paths
NPM_EXTENSIONS_VOLATILE_PATHS=$(generate_npm_extensions_volatile_paths)
NPM_EXTENSIONS_STABLE_PATHS=$(generate_npm_extensions_stable_paths)

# Export all cache paths for use in other scripts
export NPM_CORE_PATHS
export NPM_EXTENSIONS_VOLATILE_PATHS
export NPM_EXTENSIONS_STABLE_PATHS
export BUILTINS_PATHS
export PLAYWRIGHT_PATHS

# Output paths to GITHUB_OUTPUT for use in workflows
output_to_github_actions() {
	if [ -n "${GITHUB_OUTPUT:-}" ]; then
		{
			echo "npm-core-paths<<EOF"
			echo "$NPM_CORE_PATHS"
			echo "EOF"
			echo "npm-extensions-volatile-paths<<EOF"
			echo "$NPM_EXTENSIONS_VOLATILE_PATHS"
			echo "EOF"
			echo "npm-extensions-stable-paths<<EOF"
			echo "$NPM_EXTENSIONS_STABLE_PATHS"
			echo "EOF"
			echo "builtins-paths<<EOF"
			echo "$BUILTINS_PATHS"
			echo "EOF"
			echo "playwright-paths<<EOF"
			echo "$PLAYWRIGHT_PATHS"
			echo "EOF"
		} >> "$GITHUB_OUTPUT"
	fi
}

# ============================================================================
# SECTION 5: Debug Output
# ============================================================================
# When executed directly (not sourced), print all paths for debugging

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
	echo "=== NPM Core Paths ==="
	echo "$NPM_CORE_PATHS"
	echo ""
	echo "=== NPM Extensions Volatile Paths ==="
	echo "$NPM_EXTENSIONS_VOLATILE_PATHS"
	echo ""
	echo "=== NPM Extensions Stable Paths ==="
	echo "$NPM_EXTENSIONS_STABLE_PATHS"
	echo ""
	echo "=== Builtins Paths ==="
	echo "$BUILTINS_PATHS"
	echo ""
	echo "=== Playwright Paths ==="
	echo "$PLAYWRIGHT_PATHS"
fi
