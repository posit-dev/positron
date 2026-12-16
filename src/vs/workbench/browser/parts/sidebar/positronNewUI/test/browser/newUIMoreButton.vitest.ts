/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../../../base/common/codicons.js';
import { CustomContextMenuItem } from '../../../../../positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../../../../positronComponents/customContextMenu/customContextMenuSeparator.js';
import { moreMenuEntries, ViewGroupLabel } from '../../newUIMoreButton.js';

const LABELS: Record<string, ViewGroupLabel> = {
	files: { title: 'Files', icon: Codicon.files, openCommandId: 'workbench.view.explorer' },
	publisher: { title: 'Posit Publisher', icon: undefined },
	github: { title: 'GitHub', icon: Codicon.github },
};

const NO_KEYS = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

describe('New UI More menu', () => {
	/** Builds the menu and says what each entry is. */
	function menu(core: string[], others: string[]) {
		const opened: string[] = [];
		let editSidebarOpened = 0;
		const entries = moreMenuEntries({ core, others }, id => LABELS[id], id => opened.push(id), () => editSidebarOpened++);
		const shape = entries.map(entry => {
			if (entry instanceof CustomContextMenuSeparator) {
				return entry.title ? `-- ${entry.title}` : '--';
			}
			return entry instanceof CustomContextMenuItem ? entry.options.label : 'submenu';
		});
		const items = entries.filter(entry => entry instanceof CustomContextMenuItem);
		return { shape, items, opened, editSidebar: () => editSidebarOpened };
	}

	it('lists the hidden top row views, then the other views under Extensions, then Edit Sidebar', () => {
		expect(menu(['files'], ['publisher', 'github']).shape).toEqual(['Files', '-- Extensions', 'Posit Publisher', 'GitHub', '--', 'Edit Sidebar...']);
	});

	it('holds only Edit Sidebar when no view is hidden and there are no other views', () => {
		expect(menu([], []).shape).toEqual(['Edit Sidebar...']);
	});

	it('a top row view runs its own command, so the menu shows its shortcut and opens it once', () => {
		const { items, opened } = menu(['files'], []);

		items[0].options.onSelected(NO_KEYS);

		expect({ commandId: items[0].options.commandId, icon: items[0].options.icon, opened }).toEqual({ commandId: 'workbench.view.explorer', icon: 'files', opened: [] });
	});

	it('another view opens through the side bar, and Edit Sidebar opens the list', () => {
		const { items, opened, editSidebar } = menu([], ['github']);

		items[0].options.onSelected(NO_KEYS);
		items[1].options.onSelected(NO_KEYS);

		expect({ commandId: items[0].options.commandId, opened, editSidebar: editSidebar() }).toEqual({ commandId: undefined, opened: ['github'], editSidebar: 1 });
	});
});
