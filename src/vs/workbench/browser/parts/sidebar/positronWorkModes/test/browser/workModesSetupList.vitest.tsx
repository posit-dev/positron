/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { SETUP_ROWS, SetupRowId } from '../../../../../../services/positronWorkModes/common/workModesSetup.js';
import { setupListHeight, WorkModesSetupList } from '../../workModesSetupList.js';

describe('WorkModesSetupList', () => {
	const rtl = setupRTLRenderer();

	function renderList(options: { selectedRowId?: SetupRowId } = {}) {
		const onOpenRow = vi.fn();
		rtl.render(
			<WorkModesSetupList
				rows={SETUP_ROWS}
				selectedRowId={options.selectedRowId}
				onOpenRow={onOpenRow}
			/>
		);
		return { onOpenRow };
	}

	function rowStates() {
		return screen.getAllByRole('button').filter(button => button.closest('li')).map(button => ({
			name: button.textContent,
			tabIndex: button.tabIndex,
			current: button.getAttribute('aria-current'),
		}));
	}

	it('labels the list with plain text, with no control to collapse it, and makes the first row the only Tab stop', () => {
		renderList();

		expect(screen.getByRole('list', { name: 'Setup' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Setup' })).not.toBeInTheDocument();
		expect(screen.getByText('Setup')).not.toHaveAttribute('tabindex');
		expect(screen.getAllByRole('button')).toHaveLength(3);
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

	it('moves focus between rows with the arrow keys', async () => {
		const user = userEvent.setup();
		const { onOpenRow } = renderList();
		screen.getByRole('button', { name: 'Data Connections' }).focus();

		await user.keyboard('{ArrowDown}{ArrowDown}');

		expect(onOpenRow).not.toHaveBeenCalled();

		expect(screen.getByRole('button', { name: 'Extensions' })).toHaveFocus();
	});

	it('computes its height from the rows, which are as tall as the mode rows', () => {
		expect({
			threeRows: setupListHeight(3),
			noRows: setupListHeight(0),
		}).toEqual({
			threeRows: 4 + 22 + 3 * 28 + 4,
			noRows: 0,
		});
	});

	it('draws nothing when no row is visible', () => {
		rtl.render(<WorkModesSetupList rows={[]} selectedRowId={undefined} onOpenRow={vi.fn()} />);

		expect(screen.queryByText('Setup')).not.toBeInTheDocument();
	});
});
