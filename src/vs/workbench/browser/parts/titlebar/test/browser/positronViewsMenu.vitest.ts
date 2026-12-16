/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { within } from '@testing-library/react';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CONSOLE_CONTAINER_ID, POSIT_ASSISTANT_CONTAINER_ID } from '../../../../../services/positronNewUI/common/newUIViewsMenuGroups.js';
import { HELP_CONTAINER_ID, PLOTS_CONTAINER_ID, SESSION_CONTAINER_ID } from '../../../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { CustomContextMenuEntry } from '../../../../positronComponents/customContextMenu/customContextMenu.js';
import { CustomContextMenuItem } from '../../../../positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../../../positronComponents/customContextMenu/customContextMenuSeparator.js';
import { PositronViewsListRow } from '../../../positronViewsList.js';
import { addPositronViewsButton, PositronViewsMenuServices, positronViewsMenuEntries } from '../../positronViewsMenu.js';

const ROWS: PositronViewsListRow[] = [
	{ id: PLOTS_CONTAINER_ID, title: 'Plots', icon: Codicon.graph, fromExtension: false },
	{ id: CONSOLE_CONTAINER_ID, title: 'Console', icon: Codicon.terminal, fromExtension: false },
	{ id: SESSION_CONTAINER_ID, title: 'Session', icon: undefined, fromExtension: false },
	{ id: HELP_CONTAINER_ID, title: 'Help', icon: undefined, fromExtension: false },
	{ id: POSIT_ASSISTANT_CONTAINER_ID, title: 'Posit Assistant', icon: undefined, fromExtension: true },
];

/** The menu as text: a group title as "## Title", an item as "[x] Name" or "[ ] Name". */
const summary = (entries: CustomContextMenuEntry[]) => entries.map(entry =>
	entry instanceof CustomContextMenuSeparator ? `## ${entry.title}` :
		entry instanceof CustomContextMenuItem ? `${entry.options.checked ? '[x]' : '[ ]'} ${entry.options.label}` : '?');

/** Services where Console has a right column tab and Session has an editor tab. */
function fakeServices() {
	const calls: string[] = [];
	const services: PositronViewsMenuServices = {
		isInRightColumn: id => id === CONSOLE_CONTAINER_ID,
		isInEditorTab: id => id === SESSION_CONTAINER_ID,
		close: id => calls.push(`close ${id}`),
		open: async id => {
			calls.push(`open ${id}`);
			if (id === HELP_CONTAINER_ID) {
				throw new Error('Help failed');
			}
		},
		showError: error => calls.push(`error ${(error as Error).message}`),
	};
	return { services, calls };
}

const pick = (entries: CustomContextMenuEntry[], label: string) => {
	const item = entries.find(entry => entry instanceof CustomContextMenuItem && entry.options.label === label) as CustomContextMenuItem;
	item.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
};

describe('positronViewsMenuEntries', () => {
	it('titles each group and checks the view groups open in the right column or an editor tab', () => {
		const { services } = fakeServices();
		expect(summary(positronViewsMenuEntries(ROWS, true, services, () => { }))).toEqual([
			'## Run Code', '[x] Console',
			'## Data and Results', '[x] Session', '[ ] Plots',
			'## Assistant', '[ ] Posit Assistant',
			'## Get Help', '[ ] Help',
		]);
	});

	it('leaves out Posit Assistant while AI features are off', () => {
		const { services } = fakeServices();
		expect(summary(positronViewsMenuEntries(ROWS, false, services, () => { }))).not.toContain('[ ] Posit Assistant');
	});

	it('closes a right column tab, and opens any other view group, showing an error if opening fails', async () => {
		const { services, calls } = fakeServices();
		let picks = 0;
		const entries = positronViewsMenuEntries(ROWS, true, services, () => picks++);

		pick(entries, 'Console');
		pick(entries, 'Session');
		pick(entries, 'Plots');
		pick(entries, 'Help');
		await new Promise(resolve => setTimeout(resolve, 0));

		expect({ picks, calls }).toEqual({
			picks: 4,
			calls: [
				`close ${CONSOLE_CONTAINER_ID}`,
				`open ${SESSION_CONTAINER_ID}`,
				`open ${PLOTS_CONTAINER_ID}`,
				`open ${HELP_CONTAINER_ID}`,
				'error Help failed',
			],
		});
	});
});

describe('addPositronViewsButton', () => {
	it('adds a Views button that says it opens a menu, and removes it when disposed', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const disposable = addPositronViewsButton(container);
		const button = within(container).getByRole('button', { name: 'Views' }) as HTMLButtonElement;

		const added = { name: button.textContent, popup: button.getAttribute('aria-haspopup'), expanded: button.getAttribute('aria-expanded'), type: button.type };
		disposable.dispose();

		expect({ added, after: container.childElementCount }).toEqual({
			added: { name: 'Views', popup: 'menu', expanded: 'false', type: 'button' },
			after: 0,
		});
		container.remove();
	});
});
