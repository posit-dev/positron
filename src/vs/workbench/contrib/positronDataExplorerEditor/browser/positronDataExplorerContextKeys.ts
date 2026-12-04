/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { PositronDataExplorerEditorInput } from './positronDataExplorerEditorInput.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronDataExplorerLayout } from '../../../services/positronDataExplorer/browser/interfaces/positronDataExplorerService.js';
import { DataExplorerWidthClass } from '../../../services/positronDataExplorer/common/dataExplorerWidthClass.js';

/**
 * A ContextKeyExpression that is true when the active editor is a Positron data explorer editor.
 */
export const POSITRON_DATA_EXPLORER_IS_ACTIVE_EDITOR = ContextKeyExpr.equals(
	'activeEditor',
	PositronDataExplorerEditorInput.EditorID
);

export const POSITRON_DATA_EXPLORER_IS_FOCUSED = ContextKeyExpr.equals(
	'positronDataExplorerFocused',
	true
);

/**
 * Raw context keys.
 */
export const POSITRON_DATA_EXPLORER_LAYOUT = new RawContextKey<PositronDataExplorerLayout>(
	'positronDataExplorerLayout',
	PositronDataExplorerLayout.SummaryOnLeft
);
export const POSITRON_DATA_EXPLORER_WIDTH_CLASS = new RawContextKey<DataExplorerWidthClass>(
	'positronDataExplorer.widthClass',
	'wide'
);
export const POSITRON_DATA_EXPLORER_IS_DATA_GRID_SHOWN = new RawContextKey<boolean>(
	'positronDataExplorer.dataGridShown',
	true
);

export const POSITRON_DATA_EXPLORER_SUMMARY_CARDS_FOCUSED = new RawContextKey<boolean>(
	'positronDataExplorer.summaryCardsFocused',
	false
);

/**
 * A ContextKeyExpression that is true when the summary can move or collapse. That is only in the
 * wide layout, where the summary sits beside the data grid.
 */
export const POSITRON_DATA_EXPLORER_IS_WIDE = POSITRON_DATA_EXPLORER_WIDTH_CLASS.isEqualTo('wide');

export const POSITRON_DATA_EXPLORER_IS_COLUMN_SORTING = new RawContextKey<boolean>(
	'positronDataExplorerIsColumnSorting',
	false
);
export const POSITRON_DATA_EXPLORER_IS_PLAINTEXT = new RawContextKey<boolean>(
	'positronDataExplorerIsPlaintext',
	false
);
/**
 * Context key for whether the file backing the data explorer is an Excel
 * workbook (.xlsx). Used to swap the "Open as Plain Text File" action for an
 * "Open as Spreadsheet" action, which is only meaningful in the desktop app.
 */
export const POSITRON_DATA_EXPLORER_IS_XLSX = new RawContextKey<boolean>(
	'positronDataExplorerIsXlsx',
	false
);
/**
 * Context key for whether the backend can convert the current view to code: it reports the feature
 * as supported and offers at least one code syntax. Both halves come from the same backend state
 * and no backend reports one without the other, so this is a single key rather than two.
 */
export const POSITRON_DATA_EXPLORER_IS_CONVERT_TO_CODE_ENABLED = new RawContextKey<boolean>(
	'positronDataExplorerIsConvertToCodeEnabled',
	false
);
export const POSITRON_DATA_EXPLORER_IS_ROW_FILTERING = new RawContextKey<boolean>(
	'positronDataExplorerIsRowFiltering',
	false
);

/**
 * Context key for whether a search across all columns is active.
 */
export const POSITRON_DATA_EXPLORER_IS_SEARCHING = new RawContextKey<boolean>(
	'positronDataExplorerIsSearching',
	false
);

/**
 * Context key for whether the backend supports searching across all columns.
 */
export const POSITRON_DATA_EXPLORER_SUPPORTS_SEARCH = new RawContextKey<boolean>(
	'positronDataExplorerSupportsSearch',
	false
);

/**
 * Context key for whether has header row option is enabled (default true).
 * Only meaningful for delimited text files (CSV/TSV) opened with DuckDB backend.
 */
export const POSITRON_DATA_EXPLORER_FILE_HAS_HEADER_ROW = new RawContextKey<boolean>(
	'positronDataExplorerFileHasHeaderRow',
	true
);

/**
 * Context key for whether the Data Explorer is backed by a file on disk (the DuckDB extension
 * backend) rather than a kernel object. The real test is the duckdb: client-id prefix, read from
 * the instance's isFileBacked; the filename-based IS_PLAINTEXT key is only a proxy and misses
 * Parquet. Convert to Code shows on explorers that are not file-backed.
 */
export const POSITRON_DATA_EXPLORER_IS_FILE_BACKED = new RawContextKey<boolean>(
	'positronDataExplorerIsFileBacked',
	false
);

/**
 * Context key for whether a registered data importer can read the file backing the Data Explorer.
 * Import Data shows only when one can.
 */
export const POSITRON_DATA_EXPLORER_HAS_IMPORTER = new RawContextKey<boolean>(
	'positronDataExplorerHasImporter',
	false
);

/**
 * Context key for whether the Data Explorer's backend can rebuild its view from its source on
 * request. True for tables opened from a data connection whose driver implements refresh.
 */
export const POSITRON_DATA_EXPLORER_SUPPORTS_REFRESH = new RawContextKey<boolean>(
	'positronDataExplorerSupportsRefresh',
	false
);

/**
 * Context key for whether the Data Explorer is refreshing.
 */
export const POSITRON_DATA_EXPLORER_IS_REFRESHING = new RawContextKey<boolean>(
	'positronDataExplorerIsRefreshing',
	false
);
