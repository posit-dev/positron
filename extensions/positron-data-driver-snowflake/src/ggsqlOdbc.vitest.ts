/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/// <reference types="vitest/globals" />

import { DATABRICKS_ODBC_DRIVER_PATHS, ggsqlOdbcConnectLine, resolveOdbcDriver, SNOWFLAKE_ODBC_DRIVER_PATHS } from './ggsqlOdbc';

describe('resolveOdbcDriver', () => {
	// Databricks' own driver replaced the Simba Spark one. Its library file name changed between
	// versions, so a machine with either one installed must still get a path.
	it('finds the current Databricks ODBC Driver as well as the Simba Spark one', async () => {
		const found = async (installed: string) =>
			resolveOdbcDriver(DATABRICKS_ODBC_DRIVER_PATHS, 'Databricks', async p => p === installed);
		expect([
			await found('/opt/databricks/databricksodbc/lib/64/libdatabricksodbc64.so'),
			await found('/opt/databricks/databricksodbc/lib/64/libdatabricksodbc_sb64.so'),
			await found('/opt/simba/spark/lib/64/libsparkodbc_sb64.so'),
		]).toEqual([
			'/opt/databricks/databricksodbc/lib/64/libdatabricksodbc64.so',
			'/opt/databricks/databricksodbc/lib/64/libdatabricksodbc_sb64.so',
			'/opt/simba/spark/lib/64/libsparkodbc_sb64.so',
		]);
	});

	it('prefers the first library path that exists', async () => {
		const exists = async (p: string) => p === SNOWFLAKE_ODBC_DRIVER_PATHS[1];
		expect(await resolveOdbcDriver(SNOWFLAKE_ODBC_DRIVER_PATHS, 'Snowflake', exists)).toBe(SNOWFLAKE_ODBC_DRIVER_PATHS[1]);
	});

	it('prefers the Pro Drivers path when both libraries exist', async () => {
		expect(await resolveOdbcDriver(SNOWFLAKE_ODBC_DRIVER_PATHS, 'Snowflake', async () => true)).toBe(SNOWFLAKE_ODBC_DRIVER_PATHS[0]);
	});

	it('falls back to the name when no path exists', async () => {
		expect(await resolveOdbcDriver(SNOWFLAKE_ODBC_DRIVER_PATHS, 'Snowflake', async () => false)).toBe('Snowflake');
	});
});

describe('ggsqlOdbcConnectLine', () => {
	it('joins attributes in order and skips empty ones', () => {
		expect(ggsqlOdbcConnectLine([['Driver', 'Snowflake'], ['Server', 'a.snowflakecomputing.com'], ['Warehouse', undefined], ['Role', ''], ['Database', 'DB 1']]))
			.toBe('-- @connect: odbc://Driver=Snowflake;Server=a.snowflakecomputing.com;Database=DB 1');
	});

	it('trims values and leaves out ones that are only whitespace', () => {
		expect(ggsqlOdbcConnectLine([['Driver', 'Snowflake'], ['Warehouse', ' '], ['Role', ' ANALYST ']]))
			.toBe('-- @connect: odbc://Driver=Snowflake;Role=ANALYST');
	});

	it('rejects values that would break the line', () => {
		for (const bad of ['a;b', 'a{b', 'a}b', 'a?reader=odbc', 'a\nb', 'a\rb']) {
			expect(ggsqlOdbcConnectLine([['Driver', 'Snowflake'], ['Warehouse', bad]]), JSON.stringify(bad)).toBeUndefined();
		}
	});
});
