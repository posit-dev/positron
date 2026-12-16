/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Codicon } from '../../../../../base/common/codicons.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { CONSOLE_CONTAINER_ID, POSIT_ASSISTANT_CONTAINER_ID } from '../../../../services/positronNewUI/common/newUIViewsMenuGroups.js';
import { HELP_CONTAINER_ID, PLOTS_CONTAINER_ID } from '../../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { PositronViewsList, PositronViewsListRow } from '../../positronViewsList.js';

const ROWS: PositronViewsListRow[] = [
	{ id: 'workbench.view.extension.someExtension', title: 'Some Extension', icon: undefined, fromExtension: true },
	{ id: PLOTS_CONTAINER_ID, title: 'Plots', icon: Codicon.graph, fromExtension: false },
	{ id: CONSOLE_CONTAINER_ID, title: 'Console', icon: Codicon.terminal, fromExtension: false },
	{ id: POSIT_ASSISTANT_CONTAINER_ID, title: 'Posit Assistant', icon: undefined, fromExtension: true },
	{ id: HELP_CONTAINER_ID, title: 'Help', icon: undefined, fromExtension: false },
];

describe('PositronViewsList', () => {
	const rtl = setupRTLRenderer();

	/** Each list on the page, as its heading and its rows' names. */
	const lists = () => screen.getAllByRole('heading').map(heading => [
		heading.textContent,
		within(screen.getByRole('list', { name: heading.textContent! })).getAllByRole('button').map(button => button.textContent),
	]);

	it('lists view groups in the Views menu groups, each in its fixed order', () => {
		rtl.render(<PositronViewsList aiEnabled={true} rows={ROWS} onOpenRow={() => { }} />);

		expect(lists()).toEqual([
			['Run Code', ['Console']],
			['Data and Results', ['Plots']],
			['Assistant', ['Posit Assistant']],
			['Get Help', ['Help']],
			['From Extensions', ['Some Extension']],
		]);
	});

	it('leaves out Posit Assistant while AI features are off', () => {
		rtl.render(<PositronViewsList aiEnabled={false} rows={ROWS} onOpenRow={() => { }} />);

		expect(screen.queryByRole('button', { name: 'Posit Assistant' })).not.toBeInTheDocument();
	});

	it('list row opens its view group', async () => {
		const opened: string[] = [];
		rtl.render(<PositronViewsList aiEnabled={true} rows={ROWS} onOpenRow={id => opened.push(id)} />);

		await userEvent.click(screen.getByRole('button', { name: 'Plots' }));

		expect(opened).toEqual([PLOTS_CONTAINER_ID]);
	});

	it('is one Tab stop, and the arrow keys move across all groups', async () => {
		const user = userEvent.setup();
		rtl.render(<PositronViewsList aiEnabled={true} rows={ROWS} onOpenRow={() => { }} />);

		await user.tab();
		expect(screen.getByRole('button', { name: 'Console' })).toHaveFocus();
		await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
		expect(screen.getByRole('button', { name: 'Help' })).toHaveFocus();
		await user.keyboard('{End}');
		expect(screen.getByRole('button', { name: 'Some Extension' })).toHaveFocus();
		await user.keyboard('{Home}');
		expect(screen.getByRole('button', { name: 'Console' })).toHaveFocus();
		await user.tab();
		expect(document.body).toHaveFocus();
	});

	it('hands the first row to the part, so the part can focus the list', () => {
		const tabStopRef = { current: null as HTMLButtonElement | null };
		rtl.render(<PositronViewsList aiEnabled={true} rows={ROWS} tabStopRef={tabStopRef} onOpenRow={() => { }} />);

		expect(tabStopRef.current).toBe(screen.getByRole('button', { name: 'Console' }));
	});

	it('says so when the part has no view group to show', () => {
		rtl.render(<PositronViewsList aiEnabled={true} rows={[]} onOpenRow={() => { }} />);

		expect(screen.getByText('No views to show')).toBeInTheDocument();
	});
});
