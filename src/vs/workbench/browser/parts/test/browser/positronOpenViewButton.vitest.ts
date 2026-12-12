/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/// <reference types="@testing-library/jest-dom/vitest" />

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { IAction, toAction } from '../../../../../base/common/actions.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { Parts } from '../../../../services/layout/browser/layoutService.js';
import { addPositronOpenViewButton, positronOpenViewMenuActions, positronShowsOpenViewButton } from '../../positronOpenViewButton.js';
import { PositronViewsListRow } from '../../positronViewsList.js';

const ROWS: PositronViewsListRow[] = [
	{ id: 'console', title: 'Console', icon: undefined, builtIn: true },
	{ id: 'plots', title: 'Plots', icon: undefined, builtIn: true },
	{ id: 'publisher', title: 'Publisher', icon: undefined, builtIn: false },
];

function summary(actions: IAction[]) {
	return actions.map(action => action.id === 'vs.actions.separator' ? '---' : `${action.checked ? '[x]' : '[ ]'} ${action.label}`);
}

describe('positronShowsOpenViewButton', () => {
	it('setting off: no part gets the button', () => {
		expect([Parts.AUXILIARYBAR_PART, Parts.SIDEBAR_PART, Parts.PANEL_PART].map(part => positronShowsOpenViewButton(false, part, true))).toEqual([false, false, false]);
	});

	it('setting on: only the right column gets the button, with its tabs in the title row', () => {
		expect({
			rightColumn: positronShowsOpenViewButton(true, Parts.AUXILIARYBAR_PART, true),
			rightColumnTabsElsewhere: positronShowsOpenViewButton(true, Parts.AUXILIARYBAR_PART, false),
			sideBar: positronShowsOpenViewButton(true, Parts.SIDEBAR_PART, true),
			panel: positronShowsOpenViewButton(true, Parts.PANEL_PART, true),
		}).toEqual({ rightColumn: true, rightColumnTabsElsewhere: false, sideBar: false, panel: false });
	});
});

describe('positronOpenViewMenuActions', () => {
	it('checks the view groups with an open tab, and puts extensions after a separator', () => {
		expect(summary(positronOpenViewMenuActions(ROWS, ['plots'], () => { }))).toEqual(['[ ] Console', '[x] Plots', '---', '[ ] Publisher']);
	});

	it('has no separator when only one kind of view group exists', () => {
		expect(summary(positronOpenViewMenuActions(ROWS.filter(row => row.builtIn), [], () => { }))).toEqual(['[ ] Console', '[ ] Plots']);
	});

	it('plus menu opens an unchecked view group and reveals a checked one, and never closes one', async () => {
		const opened: string[] = [];
		const actions = positronOpenViewMenuActions(ROWS, ['plots'], id => opened.push(id));

		await actions[0].run();
		await actions[1].run();

		expect(opened).toEqual(['console', 'plots']);
	});
});

describe('addPositronOpenViewButton', () => {
	ensureNoLeakedDisposables();
	const disposables = new DisposableStore();
	let container: HTMLElement;
	let shown: IContextMenuDelegate[];

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		shown = [];
		disposables.add(addPositronOpenViewButton(
			container,
			() => [toAction({ id: 'console', label: 'Console', run: () => { } })],
			stubInterface<IContextMenuService>({ showContextMenu: delegate => shown.push(delegate as IContextMenuDelegate) }),
			stubInterface<IHoverService>({ setupDelayedHover: () => ({ dispose: () => { } }) }),
		));
	});

	afterEach(() => {
		disposables.clear();
		container.remove();
	});

	it('is a named button that says it opens a menu', () => {
		const button = screen.getByRole('button', { name: 'Open View' });

		expect(button).toHaveAttribute('aria-haspopup', 'menu');
		expect(button).toHaveAttribute('aria-expanded', 'false');
	});

	it('opens the menu under the button from a click, Enter, or Space, and says when it is open', async () => {
		const user = userEvent.setup();
		const button = screen.getByRole('button', { name: 'Open View' });

		await user.click(button);
		await user.keyboard('{Enter}');
		await user.keyboard(' ');

		expect({ menus: shown.length, anchor: shown[0].getAnchor() === button, items: (shown[0].getActions() as IAction[]).map(action => action.label) })
			.toEqual({ menus: 3, anchor: true, items: ['Console'] });
		expect(button).toHaveAttribute('aria-expanded', 'true');
		shown[0].onHide?.(true);
		expect(button).toHaveAttribute('aria-expanded', 'false');
	});

	it('goes away with its tab row', () => {
		disposables.clear();

		expect(screen.queryByRole('button', { name: 'Open View' })).not.toBeInTheDocument();
	});
});
