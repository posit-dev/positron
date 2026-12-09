/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { SETUP_ROWS, SetupRowDefinition, SetupRowId } from '../../../../../../services/positronNewUI/common/newUISetup.js';
import { NewUISetupList, setupListHeight } from '../../newUISetupList.js';

function rowsWithout(...ids: SetupRowId[]): SetupRowDefinition[] {
	return SETUP_ROWS.filter(row => !ids.includes(row.id));
}

describe('New UI Setup list', () => {
	const rtl = setupRTLRenderer();

	function renderList(options: { rows?: readonly SetupRowDefinition[]; selectedRowId?: SetupRowId; collapsed?: boolean } = {}) {
		const onOpenRow = vi.fn();
		const onToggleCollapsed = vi.fn();
		const element = (rows: readonly SetupRowDefinition[], collapsed: boolean) => (
			<NewUISetupList
				collapsed={collapsed}
				rows={rows}
				selectedRowId={options.selectedRowId}
				onOpenRow={onOpenRow}
				onToggleCollapsed={onToggleCollapsed}
			/>
		);
		const view = rtl.render(element(options.rows ?? SETUP_ROWS, options.collapsed ?? false));
		const rerender = (rows: readonly SetupRowDefinition[], collapsed = false) => view.rerender(element(rows, collapsed));
		return { onOpenRow, onToggleCollapsed, rerender };
	}

	function rowStates() {
		return screen.getAllByRole('listitem').map(item => {
			const button = within(item).getByRole('button');
			return { name: button.textContent, tabIndex: button.tabIndex, current: button.getAttribute('aria-current') };
		});
	}

	it('names the list with the heading and makes the first row the only Tab stop', () => {
		renderList();

		expect({
			listName: screen.getByRole('list', { name: 'Setup' }) !== null,
			expanded: screen.getByRole('button', { name: 'Setup' }).getAttribute('aria-expanded'),
			rows: rowStates(),
		}).toEqual({
			listName: true,
			expanded: 'true',
			rows: [
				{ name: 'Data Connections', tabIndex: 0, current: null },
				{ name: 'AI Providers', tabIndex: -1, current: null },
				{ name: 'Remote Explorer', tabIndex: -1, current: null },
				{ name: 'Extensions', tabIndex: -1, current: null },
			],
		});
	});

	it('marks the row whose page is active, and makes it the Tab stop', () => {
		renderList({ selectedRowId: 'extensions' });

		expect(rowStates().map(row => [row.tabIndex, row.current])).toEqual([[-1, null], [-1, null], [-1, null], [0, 'page']]);
	});

	it('opens a row on click and on Enter', async () => {
		const user = userEvent.setup();
		const { onOpenRow } = renderList();

		await user.click(screen.getByRole('button', { name: 'AI Providers' }));
		screen.getByRole('button', { name: 'Extensions' }).focus();
		await user.keyboard('{Enter}');

		expect(onOpenRow.mock.calls.map(([row]) => row.id)).toEqual(['aiProviders', 'extensions']);
	});

	it('moves focus between rows with the arrow keys without opening one', async () => {
		const user = userEvent.setup();
		const { onOpenRow } = renderList();
		screen.getByRole('button', { name: 'Data Connections' }).focus();

		await user.keyboard('{ArrowDown}{ArrowDown}');

		expect(onOpenRow).not.toHaveBeenCalled();
		expect(screen.getByRole('button', { name: 'Remote Explorer' })).toHaveFocus();
	});

	it('folds from the heading and keeps focus on it', async () => {
		const user = userEvent.setup();
		const { onToggleCollapsed } = renderList();

		await user.click(screen.getByRole('button', { name: 'Setup' }));

		expect(onToggleCollapsed).toHaveBeenCalledTimes(1);
		expect(screen.getByRole('button', { name: 'Setup' })).toHaveFocus();
	});

	it('leaves the rows out of the page while folded', () => {
		renderList({ collapsed: true });

		expect({
			expanded: screen.getByRole('button', { name: 'Setup' }).getAttribute('aria-expanded'),
			rows: screen.queryAllByRole('listitem').length,
		}).toEqual({ expanded: 'false', rows: 0 });
	});

	it('moves focus to the row in its place when a focused row goes away', () => {
		const { rerender } = renderList();
		screen.getByRole('button', { name: 'AI Providers' }).focus();

		rerender(rowsWithout('aiProviders'));

		expect(screen.getByRole('button', { name: 'Remote Explorer' })).toHaveFocus();
	});

	it('moves focus to the row above when the last row goes away while focused', () => {
		const { rerender } = renderList({ rows: rowsWithout('aiProviders', 'extensions') });
		screen.getByRole('button', { name: 'Remote Explorer' }).focus();

		rerender(rowsWithout('aiProviders', 'extensions', 'remoteExplorer'));

		expect(screen.getByRole('button', { name: 'Data Connections' })).toHaveFocus();
	});

	it('computes its height from the rows, and only the heading while folded', () => {
		expect({
			fourRows: setupListHeight(4, false),
			folded: setupListHeight(4, true),
			noRows: setupListHeight(0, false),
		}).toEqual({
			fourRows: 4 + 22 + 4 * 28 + 4,
			folded: 4 + 22 + 4,
			noRows: 0,
		});
	});
});
