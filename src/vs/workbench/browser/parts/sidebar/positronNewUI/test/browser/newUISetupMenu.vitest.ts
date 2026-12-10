/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { SETUP_ROWS, SetupRowDefinition } from '../../../../../../services/positronNewUI/common/newUISetup.js';
import { CustomContextMenuItem } from '../../../../../positronComponents/customContextMenu/customContextMenuItem.js';
import { setupMenuEntries } from '../../newUISetupMenu.js';

describe('New UI Setup menu', () => {
	it('lists one item per Setup row, and an item opens its row', () => {
		const opened: SetupRowDefinition[] = [];
		const items = setupMenuEntries(SETUP_ROWS, row => opened.push(row)).filter(entry => entry instanceof CustomContextMenuItem);

		items[3].options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });

		expect({
			items: items.map(item => ({ label: item.options.label, icon: item.options.icon })),
			opened: opened.map(row => row.id),
		}).toEqual({
			items: [
				{ label: 'Data Connections', icon: 'database' },
				{ label: 'AI Providers', icon: 'sparkle' },
				{ label: 'Remote Explorer', icon: 'remote-explorer' },
				{ label: 'Extensions', icon: 'extensions' },
			],
			opened: ['extensions'],
		});
	});
});
