#!/usr/bin/env bash
# ============================================================================
# generate-package-locks-hash.sh - Cache Key Generator for Core Dependencies
# ============================================================================
#
# WHAT THIS DOES:
# Creates a deterministic hash used as the cache key for npm-core cache (the
# installed dependencies: every node_modules folder of the pnpm install, plus the
# postinstall artifacts listed in cache-paths.sh).
# The hash includes:
# 1. The pnpm lockfile, workspace file and pnpmfile of each pnpm install root
#    (the repository root, build/, remote/ and test/e2e), the `packageManager` pin, and the
#    `nativeBuild` field of each root's package.json (the native build target,
#    e.g. the Electron version, which .npmrc used to set).
# 2. Files that must invalidate the core cache when changed: install scripts
#    (what gets generated) AND cache-paths.sh (what gets cached). See buildScripts.
# 3. Gitlink SHAs of submodules that host a cached dir (e.g. ai-lib). Their
#    build output is cached (see cache-paths.sh) and regenerated only on a
#    submodule bump, which moves the gitlink SHA. Deps-only signals would miss
#    source-only bumps and restore a stale build.
#
# When any of these change, the hash changes and cache invalidates.
#
# NOT in this hash: Node.js major version, runner.os, and distro are separate
# segments of the cache key, assembled in the restore/save action.yml
# (key: npm-core-vN-node<major>-<os>-<distro>-<hash>). Don't add them here --
# they'd be double-counted. The "vN" prefix is a manual force-invalidate
# knob; bump it in BOTH action.yml files to rebuild without a content change.
#
# WHY INCLUDE BUILD SCRIPTS?
# The postinstall script runs during `pnpm install` and generates artifacts
# beyond just node_modules (e.g., ESM dependencies, compiled assets). On a cache
# hit CI skips the install, so new/changed build steps won't run. Including these
# scripts in the hash ensures cache invalidation when postinstall behavior changes.
#
# See: https://github.com/posit-dev/positron/pull/11873 for context on why
# this was needed (ESM build step added to postinstall required manual bump).
#
# WHY ONLY THE LOCKFILES OF THE INSTALL ROOTS?
# pnpm installs the whole workspace (root, built-in extensions, test folders,
# ai-lib packages) from the single root pnpm-lock.yaml, and build/, remote/ and
# test/e2e from their own. So these lockfiles pin every installed package,
# including the extensions' dependencies. The extension caches
# (npm-extensions-volatile and npm-extensions-stable) cover what the extensions'
# own install scripts generate inside their folders, and invalidate separately
# on any change to the extensions.
#
# SINGLE SOURCE OF TRUTH:
# Install roots and workspace members: build/npm/dirs.ts
# This script reads from that file - never hardcode directory list here!
#
# USAGE:
# ./generate-package-locks-hash.sh
#
# OUTPUT:
# Writes "hash=<sha256>" to $GITHUB_OUTPUT for use in cache keys
#
# ============================================================================

set -euo pipefail

# ============================================================================
# SECTION 1: Generate Hash from dirs.ts and build scripts
# ============================================================================
# Use Node.js to read dirs.ts and hash the pnpm lockfiles of the install roots
# plus critical build scripts that affect postinstall behavior.
# Why Node.js? dirs.ts is a TS module, easier to read with require().

echo "Generating package-locks hash for npm-core cache..."

HASH=$(node -e "
const { separateRoots, workspaceMembers, separateRootMembers } = require('./build/npm/dirs.ts');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

// ----------------------------------------------------------------------------
// Step 1: The pnpm install roots (the repository root, then the separate roots: build/, remote/, test/e2e)
// ----------------------------------------------------------------------------
const installRoots = ['', ...separateRoots];
console.error('pnpm install roots from dirs.ts: ' + installRoots.map(r => r || '.').join(', '));

// ----------------------------------------------------------------------------
// Step 2: Map to the files that define each install
// ----------------------------------------------------------------------------
// pnpm-lock.yaml pins the packages; pnpm-workspace.yaml holds the members and
// the install settings (overrides, allowBuilds, ...); .pnpmfile.mjs adjusts the
// install (native build environment, cross-arch optional dependencies).
const lockFiles = installRoots
  .flatMap(d => ['pnpm-lock.yaml', 'pnpm-workspace.yaml', '.pnpmfile.mjs'].map(f => d === '' ? f : path.join(d, f)))
  .filter(f => fs.existsSync(f))
  .sort();

console.error('');
console.error('Hashing ' + lockFiles.length + ' pnpm lockfiles, workspace files and pnpmfiles:');
lockFiles.forEach(f => console.error('  -> ' + f));

// The parts of each install root's package.json that change what the install
// builds: the native build target (nativeBuild) and the pinned pnpm version.
// Hashing only these fields keeps unrelated edits (e.g. scripts) from rotating
// the key.
const manifestFields = installRoots.map(d => {
  const pkg = JSON.parse(fs.readFileSync(d === '' ? 'package.json' : path.join(d, 'package.json'), 'utf8'));
  return (d || '.') + ':' + JSON.stringify({ nativeBuild: pkg.nativeBuild ?? null, packageManager: pkg.packageManager ?? null });
});

// ----------------------------------------------------------------------------
// Step 3: Collect files that must invalidate the core cache when changed
// ----------------------------------------------------------------------------
// Two kinds live here, beyond the lockfiles:
//   - install scripts: control what runs during pnpm install and what artifacts
//     get generated (a changed build step won't re-run on a cache hit otherwise).
//   - cache-paths.sh: controls what the cache saves. Changing the path set must
//     rotate the key, or a newly-added path stays missing until the key changes
//     for some other reason (a plain key hit restores the old blob, never re-saves).
//
// NOTE: Add a file here if changing it must rebuild the core cache -- whether it
// runs during install OR defines what gets cached.
const buildScripts = [
  'build/npm/preinstall.ts',   // Preinstall script - checks the pnpm version
  'build/npm/postinstall.ts',  // Postinstall script - installs build/ and remote/, builds artifacts
  'build/npm/dirs.ts',         // Install roots and workspace members
  'build/npm/pnpm/nativeBuildEnv.ts', // Native build environment applied by the pnpmfiles
  'build/npm/pnpm/positronHooks.ts',  // Positron's pnpmfile hooks (ai-lib checkout, cross-arch)
  'build/npm/electronTypes.ts',   // Downloads .build/typings/electron.d.ts
  'build/npm/build-esm-package-dependencies.ts', // Builds .build/esm-package-dependencies
  'build/checksums/electron.txt', // Pins the electron.d.ts content
  // Defines which paths this cache saves. Changing the set (e.g. adding a
  // node_modules dir) must rotate the key: on a plain key hit actions/cache
  // restores the old blob and never re-saves, so a newly-added path would stay
  // missing until the key changes. Folding this file in rebuilds the cache the
  // first time the path set changes.
  '.github/cache-scripts/cache-paths.sh',
].sort();

console.error('');
console.error('Hashing ' + buildScripts.length + ' build scripts:');
buildScripts.forEach(f => console.error('  -> ' + f));

// ----------------------------------------------------------------------------
// Step 3.5: Collect submodule gitlink SHAs for cached dirs hosted in a submodule
// ----------------------------------------------------------------------------
// A dir with cached artifacts can live inside a submodule: the ai-lib packages
// (workspace members, see dirs.ts) have their dist/ and node_modules in
// cache-paths.sh, but their dist/ regenerates only when the submodule is
// bumped, which moves the gitlink SHA the parent repo records. Folding that SHA
// into the key busts the cache on every bump, so a stale build is never
// restored. A lockfile signal alone would miss source-only bumps.
// spawnSync with an argument array (never a shell string) so submodule paths
// parsed from .gitmodules can't be interpreted as shell syntax.
const { spawnSync } = require('child_process');
const git = (args) => {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error('git ' + args.join(' ') + ' failed: ' + (r.stderr || '').trim());
  }
  return r.stdout;
};

let submodulePaths = [];
try {
  const out = git(['config', '--file', '.gitmodules', '--get-regexp', 'path']);
  submodulePaths = out.split('\n').map(l => l.trim().split(/\s+/)[1]).filter(Boolean);
} catch {
  // No .gitmodules (or no submodules) -- nothing to fold in.
}

// Core dirs: the install roots and their members, except the extensions, whose
// folders the extension caches cover.
const coreDirs = [...workspaceMembers, ...installRoots, ...Object.values(separateRootMembers).flat()]
  .filter(d => d !== 'extensions' && !d.startsWith('extensions/') && !d.startsWith('.vscode/'));

const submoduleRoots = new Set();
for (const dir of coreDirs) {
  for (const sub of submodulePaths) {
    if (dir === sub || dir.startsWith(sub + '/')) {
      submoduleRoots.add(sub);
    }
  }
}

const submoduleGitlinks = [...submoduleRoots].sort().map(sub => ({
  sub,
  // Read the gitlink from the tree, so this works even when the submodule
  // isn't checked out. Throws loudly if a declared submodule can't resolve.
  sha: git(['rev-parse', 'HEAD:' + sub]).trim(),
}));

console.error('');
console.error('Hashing ' + submoduleGitlinks.length + ' submodule gitlink(s):');
submoduleGitlinks.forEach(({ sub, sha }) => console.error('  -> ' + sub + ' @ ' + sha));

// ----------------------------------------------------------------------------
// Step 4: Hash all inputs together
// ----------------------------------------------------------------------------
// Read each file and update the running hash. Sort order ensures deterministic hash.
const hash = crypto.createHash('sha256');
for (const file of [...lockFiles, ...buildScripts]) {
  hash.update(fs.readFileSync(file));
}
for (const field of manifestFields) {
  hash.update(field);
}
for (const { sub, sha } of submoduleGitlinks) {
  hash.update(sub + ':' + sha);
}

const finalHash = hash.digest('hex');
console.error('');
console.log(finalHash);
")

# ============================================================================
# SECTION 2: Validate & Output
# ============================================================================

# Validate hash is not empty
if [ -z "$HASH" ]; then
	echo "❌ Hash generation failed. Cache will be disabled for this run."
	exit 1
fi

# Output to GITHUB_OUTPUT (if in CI) or stdout (if local)
if [ -n "${GITHUB_OUTPUT:-}" ]; then
	echo "hash=$HASH" >> "$GITHUB_OUTPUT"
fi

echo "✓ Generated package-locks hash: $HASH"
