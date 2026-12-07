/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IQuickInputService, IQuickPick, IQuickPickItem, QuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import '../../layoutActions.js';

describe('Customize Layout with the New UI', () => {
	let shownItems: readonly QuickPickItem[];

	/** A picker that records its items when it shows, and closes on hide. */
	function createQuickPick(): IQuickPick<IQuickPickItem> {
		let onDispose = () => { };
		const quickPick = stubInterface<IQuickPick<IQuickPickItem>>({
			onDidAccept: Event.None,
			onDidTriggerItemButton: Event.None,
			onDidTriggerButton: Event.None,
			onDidHide: Event.None,
			onDispose: (listener: () => void) => {
				onDispose = listener;
				return Disposable.None;
			},
			show: () => shownItems = quickPick.items,
			hide: () => onDispose(),
			dispose: () => { },
		});
		return quickPick;
	}

	const ctx = createLightTestContainer()
		.stub(IConfigurationService, new TestConfigurationService())
		.stub(IContextKeyService, {
			getContext: () => ({ getValue: () => undefined }),
			onDidChangeContext: Event.None,
		} as Partial<IContextKeyService>)
		.stub(ICommandService, { executeCommand: async () => undefined })
		.stub(IKeybindingService, { lookupKeybinding: () => undefined })
		.stub(IQuickInputService, stubInterface<IQuickInputService>({ createQuickPick: (() => createQuickPick()) as IQuickInputService['createQuickPick'] }))
		.build();

	afterEach(() => setNewUIEnabled(false));

	/** Opens the picker and returns the ids and headings it shows. */
	function openPicker(): string[] {
		ctx.instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('workbench.action.customizeLayout')!.handler(accessor));
		const shown = shownItems.map(item => item.type === 'separator' ? `-- ${item.label}` : item.id ?? '');
		// Running the command again closes the picker.
		ctx.instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('workbench.action.customizeLayout')!.handler(accessor));
		return shown;
	}

	it('Customize Layout keeps panel items with the setting off', () => {
		setNewUIEnabled(false);
		const shown = openPicker();

		expect(shown).toEqual(expect.arrayContaining([
			'-- Layout Presets',
			'workbench.action.togglePanel',
			'-- Panel Alignment',
			'workbench.action.alignPanelCenter',
		]));
	});

	it('Customize Layout hides panel items with the setting on', () => {
		setNewUIEnabled(true);
		const shown = openPicker();

		expect(shown.filter(id => id.includes('Panel') || id === '-- Layout Presets')).toEqual([]);
		expect(shown).toEqual(expect.arrayContaining(['workbench.action.toggleAuxiliaryBar', 'workbench.action.toggleSidebarVisibility']));
	});
});
