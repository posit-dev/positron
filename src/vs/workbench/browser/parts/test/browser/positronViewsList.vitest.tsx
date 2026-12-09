/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Codicon } from '../../../../../base/common/codicons.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { orderViewsListRows, PositronViewsList, PositronViewsListRow } from '../../positronViewsList.js';

const ROWS: PositronViewsListRow[] = [
	{ id: 'console', title: 'Console', icon: Codicon.terminal, builtIn: true },
	{ id: 'publisher', title: 'Publisher', icon: undefined, builtIn: false },
	{ id: 'plots', title: 'Plots', icon: Codicon.graph, builtIn: true },
];

describe('PositronViewsList', () => {
	const rtl = setupRTLRenderer();

	it('lists Positron\'s view groups first and the ones from extensions after', () => {
		rtl.render(<PositronViewsList rows={ROWS} onOpenRow={() => { }} />);

		const names = (list: HTMLElement) => within(list).getAllByRole('button').map(button => button.textContent);
		expect({
			builtIn: names(screen.getByRole('list', { name: 'Built In' })),
			fromExtensions: names(screen.getByRole('list', { name: 'From Extensions' })),
		}).toEqual({ builtIn: ['Console', 'Plots'], fromExtensions: ['Publisher'] });
	});

	it('leaves out the heading of a section with no rows', () => {
		rtl.render(<PositronViewsList rows={ROWS.filter(row => row.builtIn)} onOpenRow={() => { }} />);

		expect(screen.queryByRole('heading', { name: 'From Extensions' })).not.toBeInTheDocument();
	});

	it('list row opens its view group', async () => {
		const opened: string[] = [];
		rtl.render(<PositronViewsList rows={ROWS} onOpenRow={id => opened.push(id)} />);

		await userEvent.click(screen.getByRole('button', { name: 'Plots' }));

		expect(opened).toEqual(['plots']);
	});

	it('is one Tab stop, and the arrow keys move across both sections', async () => {
		const user = userEvent.setup();
		rtl.render(<PositronViewsList rows={ROWS} onOpenRow={() => { }} />);

		await user.tab();
		expect(screen.getByRole('button', { name: 'Console' })).toHaveFocus();
		await user.keyboard('{ArrowDown}{ArrowDown}');
		expect(screen.getByRole('button', { name: 'Publisher' })).toHaveFocus();
		await user.keyboard('{Home}');
		expect(screen.getByRole('button', { name: 'Console' })).toHaveFocus();
		await user.tab();
		expect(document.body).toHaveFocus();
	});

	it('hands the first row to the part, so the part can focus the list', () => {
		const tabStopRef = { current: null as HTMLButtonElement | null };
		rtl.render(<PositronViewsList rows={ROWS} tabStopRef={tabStopRef} onOpenRow={() => { }} />);

		expect(tabStopRef.current).toBe(screen.getByRole('button', { name: 'Console' }));
	});

	it('says so when the part has no view group to show', () => {
		rtl.render(<PositronViewsList rows={[]} onOpenRow={() => { }} />);

		expect(screen.getByText('No views to show')).toBeInTheDocument();
	});
});

describe('orderViewsListRows', () => {
	it('follows the tab row order, with unknown view groups last', () => {
		expect(orderViewsListRows(ROWS, ['plots', 'console']).map(row => row.id)).toEqual(['plots', 'console', 'publisher']);
	});
});
