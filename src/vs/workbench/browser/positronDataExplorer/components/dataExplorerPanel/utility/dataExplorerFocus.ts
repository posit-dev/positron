/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../../base/browser/dom.js';
import { DataGridInstance } from '../../../../positronDataGrid/classes/dataGridInstance.js';

/**
 * A part of the Data Explorer that can hold focus: the data grid, the summary grid, or the column
 * summary cards. Each part's container has a matching data-part attribute.
 */
export type DataExplorerPart = 'data' | 'summary' | 'cards';

/**
 * Gets the part of the Data Explorer that holds focus.
 * @param dataExplorer The Data Explorer element.
 * @returns The part that holds focus, or undefined if focus is elsewhere.
 */
export function getFocusedPart(dataExplorer: HTMLElement): DataExplorerPart | undefined {
	const activeElement = DOM.getActiveElement();
	if (!activeElement || !dataExplorer.contains(activeElement)) {
		return undefined;
	}
	const part = activeElement.closest('[data-part]')?.getAttribute('data-part');
	switch (part) {
		case 'data':
		case 'summary':
		case 'cards':
			return part;
		default:
			return undefined;
	}
}

/**
 * Moves a grid's cursor to a column, scrolls the column into view, and focuses the grid.
 *
 * A grid that just mounted may not know its size yet, and a grid with no size cannot scroll. In
 * that case the scroll waits until the grid has a size.
 * @param grid The grid. It must be rendered.
 * @param columnIndex The column index.
 * @param axis 'column' when the grid shows columns as columns, as the data grid does. 'row' when
 * it shows columns as rows, as the summary grid does.
 * @returns A cleanup function that stops waiting for the size, or undefined if there is nothing to
 * clean up.
 */
export function revealColumnAndFocus(
	grid: DataGridInstance,
	columnIndex: number,
	axis: 'column' | 'row'
): (() => void) | undefined {
	// Move the cursor and focus the grid.
	if (axis === 'column') {
		grid.setCursorColumn(columnIndex);
	} else {
		grid.setCursorRow(columnIndex);
	}
	grid.requestFocus();

	// Scroll the column into view, now or once the grid has a size.
	const hasSize = () => axis === 'column' ? grid.layoutWidth > 0 : grid.layoutHeight > 0;
	const scroll = () => axis === 'column' ? grid.scrollToColumn(columnIndex) : grid.scrollToRow(columnIndex);
	if (hasSize()) {
		void scroll();
		return undefined;
	}
	const disposable = grid.onDidUpdate(() => {
		if (hasSize()) {
			disposable.dispose();
			void scroll();
		}
	});
	return () => disposable.dispose();
}
