/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { extractExecutableCode, parseCellExecutionOptions } from './quartoExecutionOptions.js';
import { GGSQL_LANGUAGE, ICellRuntimeContext, leadingConnectUri, runtimeLanguageOf } from './quartoLanguages.js';

/**
 * The database each cell of a Quarto document runs against, for the cells that
 * run in ggsql: the URI of its own leading `@connect` line, or else that of the
 * nearest earlier ggsql-run cell that a render runs (not one with
 * `eval: false`), since a document's cells share one session. An empty string
 * for a ggsql-run cell that runs against no named database, and undefined for
 * a cell that does not run in ggsql at all.
 *
 * The one place this is decided: a run reads it to send a cell's database
 * ahead of it, and positron-sql reads it (from the hidden notebook's cell
 * metadata) for the tables the cell completes from, so the two agree.
 *
 * @param cellCodes Each cell's code, option lines included, by index.
 */
export function ggsqlCellConnects(document: ICellRuntimeContext, cellCodes: readonly string[]): (string | undefined)[] {
	let inherited = '';
	return document.cells.map((cell, index) => {
		if (runtimeLanguageOf(cell.language, document) !== GGSQL_LANGUAGE) {
			return undefined;
		}
		const code = cellCodes[index] ?? '';
		const own = leadingConnectUri(extractExecutableCode(code, cell.language));
		// A cell a render skips connects nothing for the cells after it, though
		// run by hand it still runs against its own database.
		if (own && parseCellExecutionOptions(code, cell.language).options.eval) {
			inherited = own;
		}
		return own ?? inherited;
	});
}
