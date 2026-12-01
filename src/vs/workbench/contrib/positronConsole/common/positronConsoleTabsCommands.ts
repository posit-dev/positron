/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

/**
 * The IDs of the console tab commands.
 */
export const enum PositronConsoleTabsCommandId {
	SwitchConsole = 'workbench.action.positronConsole.switchConsole',
	ShowTabs = 'workbench.action.positronConsole.showTabs',
	HideTabs = 'workbench.action.positronConsole.hideTabs',
}

/**
 * The options the Show Tabs and Hide Tabs commands take.
 */
export interface IConsoleTabsCommandOptions {
	/**
	 * Whether to put focus in the active console's input afterwards. Callers whose control goes
	 * away with the change, such as a menu on a console tab, set this. Without it, focus moves only
	 * if it was in the Console view.
	 */
	readonly focusConsole?: boolean;
}

/**
 * The label of the "Show Tabs" item in the Switch Console dropdown.
 */
export const switchConsoleShowTabsTitle = localize('positron.console.showTabs', "Show Tabs");

/**
 * The label of the "Hide Tabs" item in the console tab list's context menus.
 */
export const consoleHideTabsTitle = localize('positron.console.hideTabs', "Hide Tabs");

/**
 * The label of the Rename Console item, in the Console view title menu and the console's context
 * menu.
 */
export const consoleRenameTitle = localize('positron.console.renameConsole', "Rename Console...");
