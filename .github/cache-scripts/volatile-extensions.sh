#!/usr/bin/env bash
# ============================================================================
# volatile-extensions.sh - Extensions in the volatile extension cache
# ============================================================================
#
# The extension folders that CI caches separately from the other extensions,
# because they change in most PRs (see cache-paths.sh and
# generate-extensions-hash.sh). Every other extension is in the stable cache.
#
# This list used to be `volatileExtensions` in build/npm/dirs.ts, which also
# drove partial npm installs (POSITRON_EXTENSIONS_FILTER). With pnpm a single
# `pnpm install` installs the whole workspace, so the list only matters for
# caching and lives here.
#
# USAGE: source this file; it defines VOLATILE_EXTENSIONS_LIST (one folder per
# line, relative to the repository root).
#
# ============================================================================

VOLATILE_EXTENSIONS_LIST='extensions/positron-python
extensions/positron-r'
export VOLATILE_EXTENSIONS_LIST
