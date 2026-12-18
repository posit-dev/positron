/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '../../../../nls.js';
import { ILocalizedString } from '../../../../platform/action/common/action.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { PositronConsoleActiveHasSessionContext, PositronConsoleActiveSessionModeContext, PositronConsoleFocused, PositronConsoleInstanceCountContext } from '../../../common/contextkeys.js';
import { PositronNewUIDisabledContext } from '../../../services/positronNewUI/common/newUIContextKeys.js';
import { LanguageRuntimeSessionMode } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { CONSOLE_TABS_ENABLED_SETTING_ID, IPositronConsoleService, POSITRON_CONSOLE_VIEW_ID } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { LANGUAGE_RUNTIME_RENAME_ACTIVE_SESSION_ID } from '../../languageRuntime/browser/languageRuntimeActions.js';
import { consoleRenameTitle, IConsoleTabsCommandOptions, PositronConsoleTabsCommandId } from '../common/positronConsoleTabsCommands.js';

const category: ILocalizedString = localize2('positron.console.category', "Console");

const consoleTabsEnabled = ContextKeyExpr.has(`config.${CONSOLE_TABS_ENABLED_SETTING_ID}`);

/**
 * Turns the console tab list on or off. Focus moves to the active console's input if asked to,
 * or if it was in the Console view, since the control that had it may go away.
 *
 * @param accessor The service accessor.
 * @param enabled Whether to show the tab list.
 * @param options The options the command was run with.
 */
async function setConsoleTabsEnabled(accessor: ServicesAccessor, enabled: boolean, options: unknown): Promise<void> {
	const configurationService = accessor.get(IConfigurationService);
	const positronConsoleService = accessor.get(IPositronConsoleService);
	const focusConsole = (options as IConsoleTabsCommandOptions | undefined)?.focusConsole === true ||
		accessor.get(IContextKeyService).getContextKeyValue<boolean>(PositronConsoleFocused.key) === true;
	await configurationService.updateValue(CONSOLE_TABS_ENABLED_SETTING_ID, enabled);
	if (focusConsole) {
		positronConsoleService.activePositronConsoleInstance?.focusInput();
	}
}

/**
 * Switches the active console. The Switch Console dropdown in the Console view title runs this
 * command with the session ID the user picked.
 */
export class SwitchConsoleAction extends Action2 {
	constructor() {
		super({
			id: PositronConsoleTabsCommandId.SwitchConsole,
			title: localize2('positron.console.switchConsole', "Switch Console"),
			category,
			f1: false,
			menu: [{
				id: MenuId.ViewTitle,
				group: 'navigation',
				order: 0,
				// Shown while two or more consoles are open and the tab list is off. The tab list
				// repeats this rule in consoleTabListVisible in positronConsoleState.tsx. With the
				// New UI on, the side bar's session list switches consoles instead.
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('view', POSITRON_CONSOLE_VIEW_ID),
					consoleTabsEnabled.negate(),
					ContextKeyExpr.greater(PositronConsoleInstanceCountContext.key, 1),
					PositronNewUIDisabledContext
				),
			}],
			metadata: {
				description: localize('positron.console.switchConsole.description', "Make the console for a session the active console."),
				args: [{
					name: 'sessionId',
					description: 'The ID of the session whose console should become active.',
					schema: { type: 'string' },
				}],
			},
		});
	}

	run(accessor: ServicesAccessor, sessionId?: unknown): void {
		if (typeof sessionId !== 'string' || sessionId.length === 0) {
			return;
		}
		accessor.get(IPositronConsoleService).activateConsoleForSession(sessionId);
	}
}

/**
 * Shows the console tab list.
 */
export class ShowConsoleTabsAction extends Action2 {
	constructor() {
		super({
			id: PositronConsoleTabsCommandId.ShowTabs,
			title: localize2('positron.console.showTabs.title', "Show Tabs"),
			category,
			f1: true,
			precondition: consoleTabsEnabled.negate(),
			metadata: {
				description: localize('positron.console.showTabs.description', "Show the console tab list. It shows while two or more consoles are open."),
			},
		});
	}

	async run(accessor: ServicesAccessor, options?: unknown): Promise<void> {
		await setConsoleTabsEnabled(accessor, true, options);
	}
}

/**
 * Hides the console tab list. While it is hidden, the Switch Console dropdown in the Console view
 * title switches consoles.
 */
export class HideConsoleTabsAction extends Action2 {
	constructor() {
		super({
			id: PositronConsoleTabsCommandId.HideTabs,
			title: localize2('positron.console.hideTabs.title', "Hide Tabs"),
			category,
			f1: true,
			precondition: consoleTabsEnabled,
			metadata: {
				description: localize('positron.console.hideTabs.description', "Hide the console tab list and switch consoles from a dropdown in the Console view title instead."),
			},
		});
	}

	async run(accessor: ServicesAccessor, options?: unknown): Promise<void> {
		await setConsoleTabsEnabled(accessor, false, options);
	}
}

// Rename the active console from the Console view title menu.
MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
	command: {
		id: LANGUAGE_RUNTIME_RENAME_ACTIVE_SESSION_ID,
		title: { value: consoleRenameTitle, original: 'Rename Console...' },
	},
	group: '1_console',
	order: 1,
	when: ContextKeyExpr.and(
		ContextKeyExpr.equals('view', POSITRON_CONSOLE_VIEW_ID),
		ContextKeyExpr.equals(PositronConsoleActiveSessionModeContext.key, LanguageRuntimeSessionMode.Console),
		PositronConsoleActiveHasSessionContext
	),
});

registerAction2(SwitchConsoleAction);
registerAction2(ShowConsoleTabsAction);
registerAction2(HideConsoleTabsAction);
