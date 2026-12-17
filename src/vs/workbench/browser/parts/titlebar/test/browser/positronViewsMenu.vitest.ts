/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { PositronReactServices } from '../../../../../../base/browser/positronReactServices.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CONSOLE_CONTAINER_ID, POSIT_ASSISTANT_CONTAINER_ID } from '../../../../../services/positronNewUI/common/newUIViewsMenuGroups.js';
import { HELP_CONTAINER_ID, PLOTS_CONTAINER_ID, SESSION_CONTAINER_ID } from '../../../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { CustomContextMenuEntry } from '../../../../positronComponents/customContextMenu/customContextMenu.js';
import { CustomContextMenuItem } from '../../../../positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../../../positronComponents/customContextMenu/customContextMenuSeparator.js';
import { PositronViewsListRow } from '../../../positronViewsList.js';
import { IViewContainerModel, IViewDescriptor, IViewDescriptorService, ViewContainer } from '../../../../../common/views.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../../test/vitest/stubInterface.js';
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

	it('opens the picked view group, showing the tab of one that is open, and shows an error if opening fails', async () => {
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
				`open ${CONSOLE_CONTAINER_ID}`,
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

describe('Views menu', () => {
	// The right column has a Plots tab, so the menu has one item.
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IViewDescriptorService, {
			getViewContainersByLocation: () => [stubInterface<ViewContainer>({ id: PLOTS_CONTAINER_ID, extensionId: undefined })],
			getViewContainerModel: () => stubInterface<IViewContainerModel>({ activeViewDescriptors: [stubInterface<IViewDescriptor>()], title: 'Plots', icon: undefined }),
		})
		.build();

	// The menu renders itself through its own PositronModalReactRenderer, which reads the services
	// singleton to find the container to render into.
	setupRTLRenderer(() => ctx.reactServices);
	beforeEach(() => {
		PositronReactServices.services = ctx.reactServices;
	});
	afterEach(() => {
		PositronReactServices.services = undefined!;
	});

	it('says the Views button is collapsed again after its menu closes', async () => {
		const container = document.body.appendChild(document.createElement('div'));
		const disposable = addPositronViewsButton(container);
		try {
			const button = within(container).getByRole('button', { name: 'Views' });

			await userEvent.click(button);
			expect(await screen.findByText('Plots')).toBeInTheDocument();
			expect(button).toHaveAttribute('aria-expanded', 'true');

			await userEvent.keyboard('{Escape}');
			expect(screen.queryByText('Plots')).not.toBeInTheDocument();
			expect(button).toHaveAttribute('aria-expanded', 'false');
		} finally {
			disposable.dispose();
			container.remove();
		}
	});
});
