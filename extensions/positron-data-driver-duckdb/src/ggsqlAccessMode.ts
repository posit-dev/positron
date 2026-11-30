/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Whether a ggsql of this version opens a `duckdb://` URI's `?access_mode=read_only` read-only.
 *
 * ggsql 0.5.2 and earlier do not: 0.5.2 reads the query string as part of the file path, so it
 * quietly opens (and creates) an empty database named `f.duckdb?access_mode=read_only`. The fix,
 * posit-dev/ggsql#620, is in the kernel and landed after 0.5.2, so any later kernel has it. An
 * unknown version (no ggsql runtime, or a version that does not parse) counts as old: without the
 * suffix the file opens read-write, which at worst fails on DuckDB's lock with an error, rather
 * than opening the wrong database.
 *
 * @param version The ggsql kernel's version, if there is a ggsql runtime.
 */
export function ggsqlHonorsAccessMode(version: string | undefined): boolean {
	const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
	if (!match) {
		return false;
	}
	const [major, minor, patch] = match.slice(1).map(Number);
	return major > 0 || minor > 5 || (minor === 5 && patch > 2);
}
