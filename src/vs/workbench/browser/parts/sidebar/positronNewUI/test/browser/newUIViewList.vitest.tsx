/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { NewUIViewList, NewUIViewRow, viewListHeight, VIEW_ROW_HEIGHT } from '../../newUIViewList.js';

const TOP_ROWS: NewUIViewRow[] = [
	{ containerId: 'files', title: 'Files', icon: Codicon.files, temporary: false },
	{ containerId: 'search', title: 'Search', icon: Codicon.search, temporary: false },
	{ containerId: 'scm', title: 'Source Control', icon: Codicon.sourceControl, temporary: false },
];

function temporaryRow(containerId: string, title: string): NewUIViewRow {
	return { containerId, title, icon: undefined, temporary: true };
}

describe('New UI view list', () => {
	const rtl = setupRTLRenderer();

	function renderList(rows: NewUIViewRow[], activeContainerId: string | undefined) {
		const onOpenRow = vi.fn();
		const onOpenMore = vi.fn();
		const view = rtl.render(<NewUIViewList activeContainerId={activeContainerId} rows={rows} onOpenMore={onOpenMore} onOpenRow={onOpenRow} />);
		const rerender = (nextRows: NewUIViewRow[], nextActive: string | undefined) =>
			view.rerender(<NewUIViewList activeContainerId={nextActive} rows={nextRows} onOpenMore={onOpenMore} onOpenRow={onOpenRow} />);
		return { onOpenRow, onOpenMore, rerender };
	}

	it('marks the active group as the selected row and the one tab stop', () => {
		renderList(TOP_ROWS, 'search');

		expect(screen.getAllByRole('tab').map(tab => ({
			name: tab.textContent,
			selected: tab.getAttribute('aria-selected'),
			tabIndex: tab.tabIndex,
		}))).toEqual([
			{ name: 'Files', selected: 'false', tabIndex: -1 },
			{ name: 'Search', selected: 'true', tabIndex: 0 },
			{ name: 'Source Control', selected: 'false', tabIndex: -1 },
		]);
	});

	it('shows a row\'s shortcut next to its name, and keeps it out of the accessible name', () => {
		renderList([{ ...TOP_ROWS[0], shortcut: 'Shift+Cmd+E' }, TOP_ROWS[1]], 'files');

		const files = screen.getByRole('tab', { name: 'Files' });
		expect({
			title: files.title,
			shortcutHidden: screen.getByText('Shift+Cmd+E').getAttribute('aria-hidden'),
			searchTitle: screen.getByRole('tab', { name: 'Search' }).title,
		}).toEqual({ title: 'Files (Shift+Cmd+E)', shortcutHidden: 'true', searchTitle: 'Search' });
	});

	it('keeps one tab stop on the first row when no group is active', () => {
		renderList(TOP_ROWS, undefined);

		expect(screen.getAllByRole('tab').map(tab => tab.tabIndex)).toEqual([0, -1, -1]);
	});

	it('opens a row on click and says whether it was already selected', async () => {
		const user = userEvent.setup();
		const { onOpenRow } = renderList(TOP_ROWS, 'files');

		await user.click(screen.getByRole('tab', { name: 'Search' }));
		await user.click(screen.getByRole('tab', { name: 'Files' }));

		expect(onOpenRow.mock.calls).toEqual([['search', false], ['files', true]]);
	});

	it('moves focus with the arrow keys without opening a row', async () => {
		const user = userEvent.setup();
		const { onOpenRow } = renderList(TOP_ROWS, 'files');
		screen.getByRole('tab', { name: 'Files' }).focus();

		await user.keyboard('{ArrowDown}');

		expect(screen.getByRole('tab', { name: 'Search' })).toHaveFocus();
		expect(onOpenRow).not.toHaveBeenCalled();
	});

	it('opens More under its button', async () => {
		const user = userEvent.setup();
		const { onOpenMore } = renderList(TOP_ROWS, 'files');
		const more = screen.getByRole('button', { name: 'More' });

		await user.click(more);

		expect(onOpenMore).toHaveBeenCalledWith(more);
	});

	it('changes the temporary row in place', () => {
		const { rerender } = renderList([...TOP_ROWS, temporaryRow('debug', 'Run and Debug')], 'debug');
		const before = screen.getByRole('tab', { name: 'Run and Debug' });

		rerender([...TOP_ROWS, temporaryRow('testing', 'Testing')], 'testing');

		expect(screen.getByRole('tab', { name: 'Testing' })).toBe(before);
	});

	it('moves focus to More when the temporary row goes away while it has focus', () => {
		const { rerender } = renderList([...TOP_ROWS, temporaryRow('debug', 'Run and Debug')], 'debug');
		screen.getByRole('tab', { name: 'Run and Debug' }).focus();

		rerender(TOP_ROWS, 'search');

		expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
	});

	it('leaves focus alone when the temporary row goes away without focus', () => {
		const { rerender } = renderList([...TOP_ROWS, temporaryRow('debug', 'Run and Debug')], 'debug');
		screen.getByRole('tab', { name: 'Files' }).focus();

		rerender(TOP_ROWS, 'files');

		expect(screen.getByRole('tab', { name: 'Files' })).toHaveFocus();
	});

	it('hands up the Tab stop row, so Focus Activity Bar can focus it', () => {
		let tabStop: HTMLButtonElement | null = null;
		const onTabStopRow = (element: HTMLButtonElement | null) => tabStop = element;
		const view = rtl.render(<NewUIViewList activeContainerId='search' rows={TOP_ROWS} onOpenMore={() => { }} onOpenRow={() => { }} onTabStopRow={onTabStopRow} />);
		const first = tabStop;

		view.rerender(<NewUIViewList activeContainerId='scm' rows={TOP_ROWS} onOpenMore={() => { }} onOpenRow={() => { }} onTabStopRow={onTabStopRow} />);

		expect({ first, second: tabStop }).toEqual({
			first: screen.getByRole('tab', { name: 'Search' }),
			second: screen.getByRole('tab', { name: 'Source Control' }),
		});
	});

	it('grows by one row height for each row, and by the divider for the rows the user added', () => {
		expect({
			oneMoreRow: viewListHeight(4, false) - viewListHeight(3, false),
			divider: viewListHeight(4, true) - viewListHeight(4, false),
		}).toEqual({ oneMoreRow: VIEW_ROW_HEIGHT, divider: 9 });
	});

	it('with no rows, draws only More, with no empty tab list, and More is the Tab stop', () => {
		let tabStop: HTMLButtonElement | null = null;
		rtl.render(<NewUIViewList activeContainerId={undefined} rows={[]} onOpenMore={() => { }} onOpenRow={() => { }} onTabStopRow={element => tabStop = element} />);

		expect({
			tabLists: screen.queryAllByRole('tablist').length,
			moreIsTabStop: tabStop === screen.getByRole('button', { name: 'More' }),
		}).toEqual({ tabLists: 0, moreIsTabStop: true });
	});

	it('draws a line above the first row the user added, and none without such a row', () => {
		const pinned: NewUIViewRow = { containerId: 'publisher', title: 'Posit Publisher', icon: undefined, temporary: false, pinned: true };
		const { rerender } = renderList(TOP_ROWS, 'files');
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const dividers = () => document.querySelectorAll('.positron-new-ui-row-divider');
		const without = dividers().length;

		rerender([...TOP_ROWS, pinned], 'files');

		expect({
			without,
			withPinned: dividers().length,
			rowAfterDivider: dividers()[0]?.nextElementSibling?.textContent,
		}).toEqual({ without: 0, withPinned: 1, rowAfterDivider: 'Posit Publisher' });
	});

	it('moves focus to More when a row the user added goes away while it has focus', () => {
		const pinned: NewUIViewRow = { containerId: 'publisher', title: 'Posit Publisher', icon: undefined, temporary: false, pinned: true };
		const { rerender } = renderList([...TOP_ROWS, pinned], 'files');
		screen.getByRole('tab', { name: 'Posit Publisher' }).focus();

		rerender(TOP_ROWS, 'files');

		expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
	});
});
