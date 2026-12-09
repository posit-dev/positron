/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';

/**
 * `ggsqlOdbc.ts` exists once per data connection driver that writes a ggsql ODBC line for Workbench
 * managed credentials, because each extension compiles under its own tsconfig and cannot import from
 * another. The copies have to stay in step: a fix to the line checks in one and not the other would
 * let one driver write a line that connects with altered settings. The tests in the Snowflake
 * extension's `ggsqlOdbc.vitest.ts` cover both copies.
 */
const COPIES = [
	'positron-data-driver-snowflake/src/ggsqlOdbc.ts',
	'positron-data-driver-databricks/src/ggsqlOdbc.ts',
] as const;

// `__dirname` is this file's own directory, so the paths hold wherever Vitest is started from.
function read(relativePath: string): string {
	return fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
}

describe('ggsqlOdbc copies', () => {
	it('keeps the Databricks copy identical to the Snowflake copy', () => {
		const [snowflake, databricks] = COPIES;
		expect(read(databricks)).toBe(read(snowflake));
	});
});
