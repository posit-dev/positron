/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CONSOLE_TABS_ENABLED_SETTING_ID, IPositronConsoleInstance, IPositronConsoleService, POSITRON_CONSOLE_VIEW_ID } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { IContext, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { PositronConsoleActiveHasSessionContext, PositronConsoleActiveSessionModeContext, PositronConsoleFocused, PositronConsoleInstanceCountContext } from '../../../../common/contextkeys.js';
import { LANGUAGE_RUNTIME_DUPLICATE_ACTIVE_CONSOLE_SESSION_ID, LANGUAGE_RUNTIME_RENAME_ACTIVE_SESSION_ID, StartNewConsoleSessionAction } from '../../../languageRuntime/browser/languageRuntimeActions.js';
import { PositronNewUIEnabledContext } from '../../../../services/positronNewUI/common/newUIContextKeys.js';
import { PositronConsoleTabsCommandId } from '../../common/positronConsoleTabsCommands.js';
import { HideConsoleTabsAction, ShowConsoleTabsAction, SwitchConsoleAction } from '../../browser/positronConsoleTabsActions.js';

describe('Console tab actions', () => {
	const focusInput = vi.fn();
	const activateConsoleForSession = vi.fn();
	const configurationService = new TestConfigurationService();

	/**
	 * Whether the Console view has focus, as the PositronConsoleFocused context key reports it.
	 */
	let consoleViewFocused = false;

	const consoleService = {
		activePositronConsoleInstance: stubInterface<IPositronConsoleInstance>({ sessionId: 'connected', focusInput }),
		activateConsoleForSession,
	};

	const ctx = createLightTestContainer()
		.stub(IPositronConsoleService, consoleService)
		.stub(IConfigurationService, configurationService)
		.stub(IContextKeyService, {
			getContextKeyValue: <T>(key: string) => (key === PositronConsoleFocused.key ? consoleViewFocused : undefined) as T,
		})
		.build();

	beforeEach(() => {
		consoleViewFocused = false;
	});

	it('Switch Console switches to the picked console through the console service', () => {
		ctx.instantiationService.invokeFunction(accessor => new SwitchConsoleAction().run(accessor, 'connected'));

		expect(activateConsoleForSession).toHaveBeenCalledWith('connected');
	});

	describe('Hide Tabs', () => {
		it('turns the tab list off and keeps focus in the console when the Console view had it', async () => {
			const updateValue = vi.spyOn(configurationService, 'updateValue');
			consoleViewFocused = true;

			await ctx.instantiationService.invokeFunction(accessor => new HideConsoleTabsAction().run(accessor));

			expect(updateValue).toHaveBeenCalledWith(CONSOLE_TABS_ENABLED_SETTING_ID, false);
			expect(focusInput).toHaveBeenCalledOnce();
		});

		it('leaves focus that is somewhere else, such as an editor, alone', async () => {
			await ctx.instantiationService.invokeFunction(accessor => new HideConsoleTabsAction().run(accessor));

			expect(focusInput).not.toHaveBeenCalled();
		});

		it('moves focus to the console when a caller whose control goes away asks it to', async () => {
			await ctx.instantiationService.invokeFunction(accessor => new HideConsoleTabsAction().run(accessor, { focusConsole: true }));

			expect(focusInput).toHaveBeenCalledOnce();
		});
	});

	it('Show Tabs turns the tab list on', async () => {
		const updateValue = vi.spyOn(configurationService, 'updateValue');

		await ctx.instantiationService.invokeFunction(accessor => new ShowConsoleTabsAction().run(accessor));

		expect(updateValue).toHaveBeenCalledWith(CONSOLE_TABS_ENABLED_SETTING_ID, true);
	});

	// The tab list shows only with tabs enabled and two or more consoles.
	it('shows each view title action only when the tab list state calls for it', () => {
		const actionIds = [
			PositronConsoleTabsCommandId.SwitchConsole,
			LANGUAGE_RUNTIME_RENAME_ACTIVE_SESSION_ID,
		];
		const items = MenuRegistry.getMenuItems(MenuId.ViewTitle).filter(isIMenuItem);
		const shownActions = (tabsEnabled: boolean, count: number, activeSessionMode = 'console', activeHasSession = true) => {
			const values: Record<string, unknown> = {
				'view': POSITRON_CONSOLE_VIEW_ID,
				[`config.${CONSOLE_TABS_ENABLED_SETTING_ID}`]: tabsEnabled,
				[PositronConsoleInstanceCountContext.key]: count,
				[PositronConsoleActiveSessionModeContext.key]: count > 0 ? activeSessionMode : undefined,
				[PositronConsoleActiveHasSessionContext.key]: count > 0 && activeHasSession,
			};
			const context: IContext = { getValue: <T>(key: string) => values[key] as T };
			return actionIds
				.filter(id => items.some(item => item.command.id === id && (item.when?.evaluate(context) ?? true)))
				.map(id => id.split('.').pop())
				.join(', ') || '(none)';
		};

		expect({
			'tabs on, 0 consoles': shownActions(true, 0),
			'tabs on, 1 console': shownActions(true, 1),
			'tabs on, 2 consoles': shownActions(true, 2),
			'tabs off, 1 console': shownActions(false, 1),
			'tabs off, 2 consoles': shownActions(false, 2),
			'tabs off, 2 consoles, notebook active': shownActions(false, 2, 'notebook'),
			'tabs off, 2 consoles, active has no session': shownActions(false, 2, 'console', false),
		}).toMatchInlineSnapshot(`
			{
			  "tabs off, 1 console": "renameActiveSession",
			  "tabs off, 2 consoles": "switchConsole, renameActiveSession",
			  "tabs off, 2 consoles, active has no session": "switchConsole",
			  "tabs off, 2 consoles, notebook active": "switchConsole",
			  "tabs on, 0 consoles": "(none)",
			  "tabs on, 1 console": "renameActiveSession",
			  "tabs on, 2 consoles": "renameActiveSession",
			}
		`);
	});
	it('with the New UI on, leaves out Switch Console and the + buttons, because the side bar lists and starts sessions', () => {
		// Start New Console Session registers only when the workbench starts, so read its menu item from the action.
		const startNewMenu = new StartNewConsoleSessionAction().desc.menu;
		const startNewItems = (Array.isArray(startNewMenu) ? startNewMenu : []).map(item => ({ command: { id: 'startNewConsoleSession' }, when: item.when }));
		const actionIds = [
			PositronConsoleTabsCommandId.SwitchConsole,
			LANGUAGE_RUNTIME_DUPLICATE_ACTIVE_CONSOLE_SESSION_ID,
			'startNewConsoleSession',
		];
		const items = [...MenuRegistry.getMenuItems(MenuId.ViewTitle).filter(isIMenuItem), ...startNewItems];
		const shownActions = (newUI: boolean, count: number) => {
			const values: Record<string, unknown> = {
				'view': POSITRON_CONSOLE_VIEW_ID,
				[`config.${CONSOLE_TABS_ENABLED_SETTING_ID}`]: false,
				[PositronConsoleInstanceCountContext.key]: count,
				[PositronNewUIEnabledContext.key]: newUI,
			};
			const context: IContext = { getValue: <T>(key: string) => values[key] as T };
			return actionIds
				.filter(id => items.some(item => item.command.id === id && (item.when?.evaluate(context) ?? true)))
				.map(id => id.split('.').pop())
				.join(', ') || '(none)';
		};

		expect({
			'off, 0 consoles': shownActions(false, 0),
			'off, 2 consoles': shownActions(false, 2),
			'on, 0 consoles': shownActions(true, 0),
			'on, 2 consoles': shownActions(true, 2),
		}).toEqual({
			'off, 0 consoles': 'startNewConsoleSession',
			'off, 2 consoles': 'switchConsole, duplicateActiveConsoleSession',
			'on, 0 consoles': '(none)',
			'on, 2 consoles': '(none)',
		});
	});
});
