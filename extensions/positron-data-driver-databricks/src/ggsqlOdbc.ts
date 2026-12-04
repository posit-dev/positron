/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Builds ggsql `-- @connect: odbc://...` lines for connections whose credentials ggsql adds at
// connect time (Posit Workbench managed credentials). The line names the ODBC driver and where to
// connect, never a credential. It has no `vscode` import so Vitest can test it directly.

import { promises as fs } from 'fs';

/**
 * Where the Snowflake ODBC driver library is installed on Linux: the Posit Pro Drivers first, then
 * Snowflake's own installer. The same paths R's `odbc::snowflake()` looks for.
 */
export const SNOWFLAKE_ODBC_DRIVER_PATHS: readonly string[] = [
	'/opt/rstudio-drivers/snowflake/bin/lib/libsnowflakeodbc_sb64.so',
	'/usr/lib/snowflake/odbc/lib/libSnowflake.so',
];

/**
 * Where a Databricks ODBC driver library is installed on Linux: the Posit Pro Drivers first, then the
 * Databricks ODBC Driver (its library file name changed between versions), then the older Simba Spark
 * driver.
 */
export const DATABRICKS_ODBC_DRIVER_PATHS: readonly string[] = [
	'/opt/rstudio-drivers/spark/bin/lib/libsparkodbc_sb64.so',
	'/opt/databricks/databricksodbc/lib/64/libdatabricksodbc64.so',
	'/opt/databricks/databricksodbc/lib/64/libdatabricksodbc_sb64.so',
	'/opt/simba/spark/lib/64/libsparkodbc_sb64.so',
];

/**
 * Characters that would break a ggsql connect line: ODBC's separators and braces, ggsql's own
 * query separator (it splits the URI at the first `?`), and line breaks (ggsql reads only the first
 * line).
 */
const LINE_BREAKING_CHARACTERS = /[;{}?\r\n]/;

/** Whether a file exists, without blocking the extension host. */
async function fileExists(path: string): Promise<boolean> {
	try {
		await fs.access(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * The value for an ODBC `Driver=` key: the first of `paths` that exists, or `fallbackName` (a driver
 * registered in odbcinst.ini) when none does. A library path works whether or not the driver is
 * registered.
 *
 * @param paths Library paths to try, in order.
 * @param fallbackName The registered driver name to use when no path exists.
 * @param exists Whether a path exists; the file system by default.
 */
export async function resolveOdbcDriver(paths: readonly string[], fallbackName: string, exists: (path: string) => Promise<boolean> = fileExists): Promise<string> {
	for (const path of paths) {
		if (await exists(path)) {
			return path;
		}
	}
	return fallbackName;
}

/**
 * A ggsql `-- @connect: odbc://...` line from ODBC attributes, in the given order. Values are
 * trimmed, and attributes with no value left are left out: ggsql trims the line it reports back, and
 * Positron reuses a ggsql session only when that report matches this line exactly. Returns undefined
 * when any value contains a character that would break the line, rather than a line that connects
 * with altered settings.
 *
 * @param attributes ODBC `[key, value]` pairs.
 */
export function ggsqlOdbcConnectLine(attributes: ReadonlyArray<readonly [string, string | undefined]>): string | undefined {
	const present = attributes
		.map(([key, value]) => [key, value?.trim()] as const)
		.filter((entry): entry is readonly [string, string] => !!entry[1]);
	if (present.some(([, value]) => LINE_BREAKING_CHARACTERS.test(value))) {
		return undefined;
	}
	return `-- @connect: odbc://${present.map(([key, value]) => `${key}=${value}`).join(';')}`;
}
