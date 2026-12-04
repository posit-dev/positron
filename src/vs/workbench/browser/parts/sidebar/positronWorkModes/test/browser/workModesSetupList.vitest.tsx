/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { SETUP_ROWS, SetupRowId } from '../../../../../../services/positronWorkModes/common/workModesSetup.js';
import { setupListHeight, WorkModesSetupList } from '../../workModesSetupList.js';
import { moveFocusInList } from '../../workModesSidebarKeyboard.js';

describe('WorkModesSetupList', () => {
	const rtl = setupRTLRenderer();

	function renderList(options: { collapsed?: boolean; selectedRowId?: SetupRowId } = {}) {
		const onToggleCollapsed = vi.fn();
		const onOpenRow = vi.fn();
		rtl.render(
			<WorkModesSetupList
				collapsed={options.collapsed ?? false}
				rows={SETUP_ROWS}
				selectedRowId={options.selectedRowId}
				onOpenRow={onOpenRow}
				onToggleCollapsed={onToggleCollapsed}
			/>
		);
		return { onToggleCollapsed, onOpenRow };
	}

	function rowStates() {
		return screen.getAllByRole('button').filter(button => button.closest('li')).map(button => ({
			name: button.textContent,
			tabIndex: button.tabIndex,
			current: button.getAttribute('aria-current'),
		}));
	}

	it('labels the list with its heading and makes the first row the only Tab stop', () => {
		renderList();

		expect(screen.getByRole('button', { name: 'Setup' })).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getByRole('list', { name: 'Setup' })).toBeInTheDocument();
		expect(rowStates()).toEqual([
			{ name: 'Data Connections', tabIndex: 0, current: null },
			{ name: 'AI Providers', tabIndex: -1, current: null },
			{ name: 'Extensions', tabIndex: -1, current: null },
		]);
	});

	it('marks the row whose page is active, and makes it the Tab stop', () => {
		renderList({ selectedRowId: 'extensions' });

		expect(rowStates()).toEqual([
			{ name: 'Data Connections', tabIndex: -1, current: null },
			{ name: 'AI Providers', tabIndex: -1, current: null },
			{ name: 'Extensions', tabIndex: 0, current: 'page' },
		]);
	});

	it('opens a row on click and on Enter', async () => {
		const user = userEvent.setup();
		const { onOpenRow } = renderList();

		await user.click(screen.getByRole('button', { name: 'AI Providers' }));
		screen.getByRole('button', { name: 'Extensions' }).focus();
		await user.keyboard('{Enter}');

		expect(onOpenRow.mock.calls.map(([row]) => row.id)).toEqual(['aiProviders', 'extensions']);
	});

	it('moves focus between rows with the arrow key commands', () => {
		renderList();
		screen.getByRole('button', { name: 'Data Connections' }).focus();

		moveFocusInList('next');
		moveFocusInList('next');

		expect(screen.getByRole('button', { name: 'Extensions' })).toHaveFocus();
	});

	it('hides the rows and reports collapsed when collapsed', async () => {
		const user = userEvent.setup();
		const { onToggleCollapsed } = renderList({ collapsed: true });

		await user.click(screen.getByRole('button', { name: 'Setup' }));

		expect(screen.getByRole('button', { name: 'Setup' })).toHaveAttribute('aria-expanded', 'false');
		expect(screen.queryByRole('list')).not.toBeInTheDocument();
		expect(onToggleCollapsed).toHaveBeenCalledOnce();
	});

	it('computes its height from the rows and the collapsed state', () => {
		expect({
			expanded: setupListHeight(3, false),
			collapsed: setupListHeight(3, true),
			noRows: setupListHeight(0, false),
		}).toEqual({
			expanded: 26 + 3 * 24 + 4,
			collapsed: 26,
			noRows: 26,
		});
	});
});
