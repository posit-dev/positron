/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { buildRightColumnStartingOrder, compositeBarStorageKey, layoutStorageKey, workModesStorageKey } from '../../common/workModesStorageKeys.js';
import { setWorkModesEnabled } from '../../common/workModesStartup.js';

describe('work modes storage keys', () => {
	afterEach(() => setWorkModesEnabled(false));

	it('gives a user key a work modes name', () => {
		expect(workModesStorageKey('workbench.auxiliarybar.pinnedPanels')).toBe('workbench.positronWorkModes.auxiliarybar.pinnedPanels');
	});

	it('uses the user\'s keys with work modes off, as on main', () => {
		setWorkModesEnabled(false);
		expect({
			tabRow: compositeBarStorageKey('workbench.panel.pinnedPanels'),
			panelHidden: layoutStorageKey('workbench.', 'panel.hidden'),
			sideBarHidden: layoutStorageKey('workbench.', 'sideBar.hidden'),
		}).toEqual({
			tabRow: 'workbench.panel.pinnedPanels',
			panelHidden: 'workbench.panel.hidden',
			sideBarHidden: 'workbench.sideBar.hidden',
		});
	});

	it('uses work modes keys with work modes on, except for shared layout values', () => {
		setWorkModesEnabled(true);
		expect({
			tabRow: compositeBarStorageKey('workbench.panel.pinnedPanels'),
			rightColumnActiveTab: compositeBarStorageKey('workbench.auxiliarybar.activepanelid'),
			panelHidden: layoutStorageKey('workbench.', 'panel.hidden'),
			rightColumnHidden: layoutStorageKey('workbench.', 'auxiliaryBar.hidden'),
			sideBarHidden: layoutStorageKey('workbench.', 'sideBar.hidden'),
			rightColumnSize: layoutStorageKey('workbench.', 'auxiliaryBar.size'),
			sideBarSize: layoutStorageKey('workbench.', 'sideBar.size'),
		}).toEqual({
			tabRow: 'workbench.positronWorkModes.panel.pinnedPanels',
			rightColumnActiveTab: 'workbench.positronWorkModes.auxiliarybar.activepanelid',
			panelHidden: 'workbench.positronWorkModes.panel.hidden',
			rightColumnHidden: 'workbench.positronWorkModes.auxiliaryBar.hidden',
			sideBarHidden: 'workbench.sideBar.hidden',
			rightColumnSize: 'workbench.positronWorkModes.auxiliaryBar.size',
			sideBarSize: 'workbench.sideBar.size',
		});
	});

	it('orders the right column\'s own view groups first, then the bottom panel\'s, each by order', () => {
		expect(buildRightColumnStartingOrder([
			{ id: 'terminal', fromPanel: true, order: 3 },
			{ id: 'help', fromPanel: false, order: 2 },
			{ id: 'extensionPanel', fromPanel: true },
			{ id: 'console', fromPanel: true, order: 1 },
			{ id: 'session', fromPanel: false, order: 1 },
			{ id: 'extensionRight', fromPanel: false, order: 101 },
		])).toEqual(['session', 'help', 'extensionRight', 'console', 'terminal', 'extensionPanel']);
	});
});
