/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { buildRightColumnStartingOrder, windowStorageKey, getNewUIRightColumnStartingWidth, layoutStorageKey, newUIStorageKey } from '../../common/newUIStorageKeys.js';
import { setNewUIEnabled } from '../../common/newUIStartup.js';

describe('New UI storage keys', () => {
	afterEach(() => setNewUIEnabled(false));

	it('gives a user key a New UI name', () => {
		expect(newUIStorageKey('workbench.auxiliarybar.pinnedPanels')).toBe('workbench.positronNewUI.auxiliarybar.pinnedPanels');
	});

	it('uses the user\'s keys with the New UI off, as on main', () => {
		setNewUIEnabled(false);
		expect({
			tabRow: windowStorageKey('workbench.panel.pinnedPanels'),
			panelHidden: layoutStorageKey('workbench.', 'panel.hidden'),
			sideBarHidden: layoutStorageKey('workbench.', 'sideBar.hidden'),
			sideBarSize: layoutStorageKey('workbench.', 'sideBar.size'),
			rightColumnEmpty: layoutStorageKey('workbench.', 'auxiliaryBar.empty'),
			zenModeActive: layoutStorageKey('workbench.', 'zenMode.active'),
			zenModeExitInfo: layoutStorageKey('workbench.', 'zenMode.exitInfo'),
		}).toEqual({
			tabRow: 'workbench.panel.pinnedPanels',
			panelHidden: 'workbench.panel.hidden',
			sideBarHidden: 'workbench.sideBar.hidden',
			sideBarSize: 'workbench.sideBar.size',
			rightColumnEmpty: 'workbench.auxiliaryBar.empty',
			zenModeActive: 'workbench.zenMode.active',
			zenModeExitInfo: 'workbench.zenMode.exitInfo',
		});
	});

	it('uses New UI keys with the New UI on, so opening or resizing a column or entering Zen Mode leaves the user\'s values alone', () => {
		setNewUIEnabled(true);
		expect({
			tabRow: windowStorageKey('workbench.panel.pinnedPanels'),
			rightColumnActiveTab: windowStorageKey('workbench.auxiliarybar.activepanelid'),
			panelHidden: layoutStorageKey('workbench.', 'panel.hidden'),
			rightColumnHidden: layoutStorageKey('workbench.', 'auxiliaryBar.hidden'),
			sideBarHidden: layoutStorageKey('workbench.', 'sideBar.hidden'),
			rightColumnSize: layoutStorageKey('workbench.', 'auxiliaryBar.size'),
			sideBarSize: layoutStorageKey('workbench.', 'sideBar.size'),
			rightColumnEmpty: layoutStorageKey('workbench.', 'auxiliaryBar.empty'),
			zenModeActive: layoutStorageKey('workbench.', 'zenMode.active'),
			zenModeExitInfo: layoutStorageKey('workbench.', 'zenMode.exitInfo'),
			panelSize: layoutStorageKey('workbench.', 'panel.size'),
		}).toEqual({
			tabRow: 'workbench.positronNewUI.panel.pinnedPanels',
			rightColumnActiveTab: 'workbench.positronNewUI.auxiliarybar.activepanelid',
			panelHidden: 'workbench.positronNewUI.panel.hidden',
			rightColumnHidden: 'workbench.positronNewUI.auxiliaryBar.hidden',
			sideBarHidden: 'workbench.positronNewUI.sideBar.hidden',
			rightColumnSize: 'workbench.positronNewUI.auxiliaryBar.size',
			sideBarSize: 'workbench.positronNewUI.sideBar.size',
			rightColumnEmpty: 'workbench.positronNewUI.auxiliaryBar.empty',
			zenModeActive: 'workbench.positronNewUI.zenMode.active',
			zenModeExitInfo: 'workbench.positronNewUI.zenMode.exitInfo',
			panelSize: 'workbench.panel.size',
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
			{ id: 'testing', fromPanel: false, fromSideBar: true, order: 6 },
			{ id: 'debug', fromPanel: false, fromSideBar: true, order: 3 },
		])).toEqual(['session', 'help', 'extensionRight', 'console', 'terminal', 'extensionPanel', 'debug', 'testing']);
	});

	it('starts the right column 460px wide, or at 45% of a narrow window', () => {
		expect({ wide: getNewUIRightColumnStartingWidth(1600), narrow: getNewUIRightColumnStartingWidth(800) }).toEqual({ wide: 460, narrow: 360 });
	});
});
