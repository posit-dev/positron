/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IPositronWorkModeService, PositronWorkModesEnabledContext, WORK_MODES, WorkModeDefinition, WorkModeId } from '../common/workModes.js';
import '../common/workModesConfiguration.js';
import { PositronWorkModeService } from './workModeService.js';

registerSingleton(IPositronWorkModeService, PositronWorkModeService, InstantiationType.Delayed);

/**
 * Creates the work mode service before the layout restores, so the mode and
 * its context keys are set before anything reads them.
 */
class PositronWorkModesStartupContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronWorkModesStartup';

	constructor(@IPositronWorkModeService workModeService: IPositronWorkModeService) {
		// Reading a property creates the service, which does the startup work.
		void workModeService.enabled;
	}
}

registerWorkbenchContribution2(PositronWorkModesStartupContribution.ID, PositronWorkModesStartupContribution, WorkbenchPhase.BlockStartup);

/** The Command Palette category for work mode commands. */
const WORK_MODE_CATEGORY = localize2('positron.workModes.category', "Mode");

/** Opens a quick pick of the modes, with a check on the current one. */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'positron.workModes.switch',
			title: localize2('positron.workModes.switch', "Switch To..."),
			category: WORK_MODE_CATEGORY,
			f1: true,
			precondition: PositronWorkModesEnabledContext,
			metadata: {
				description: localize('positron.workModes.switch.description', "Lets the user pick the window's work mode: Chat with Agent, Explore Data, Review Changes, or Create App."),
				agentCompatible: true,
			},
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const workModeService = accessor.get(IPositronWorkModeService);
		const quickInputService = accessor.get(IQuickInputService);

		const items: (IQuickPickItem & { mode: WorkModeId })[] = workModeService.modes.map(mode => ({
			mode: mode.id,
			label: mode.label.value,
			iconClasses: ThemeIcon.asClassNameArray(mode.id === workModeService.current ? Codicon.check : Codicon.blank),
			ariaLabel: mode.id === workModeService.current
				? localize('positron.workModes.switch.currentItem', "{0}, current mode", mode.label.value)
				: mode.label.value,
		}));
		const picked = await quickInputService.pick(items, {
			placeHolder: localize('positron.workModes.switch.placeholder', "Select a mode"),
			activeItem: items.find(item => item.mode === workModeService.current),
		});
		if (picked) {
			await workModeService.setMode(picked.mode, { source: 'user' });
		}
	}
});

/** Registers the command that switches to one mode. */
function registerModeAction(mode: WorkModeDefinition): void {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: `positron.workModes.${mode.id}`,
				title: mode.label,
				category: WORK_MODE_CATEGORY,
				f1: true,
				precondition: PositronWorkModesEnabledContext,
				metadata: {
					description: localize('positron.workModes.modeCommand.description', "Switches the window to the {0} work mode.", mode.label.value),
					agentCompatible: true,
				},
			});
		}

		async run(accessor: ServicesAccessor): Promise<void> {
			await accessor.get(IPositronWorkModeService).setMode(mode.id, { source: 'user' });
		}
	});
}

for (const mode of WORK_MODES) {
	registerModeAction(mode);
}

/**
 * Cmd+J toggles the right column while work modes are on. Its weight is
 * higher than Toggle Panel's, so it wins the key. The terminal also lists it
 * among the commands the shell does not receive.
 *
 * It is not `workbench.action.toggleAuxiliaryBar`, which opens an empty column
 * and leaves focus alone. This command says "No views to show" instead of
 * opening an empty column, focuses the column's view when it opens, and moves
 * focus out when it closes the column. The right column work changes what
 * "no views" means, based on the tabs each mode shows.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'positron.workModes.toggleRightColumn',
			title: localize2('positron.workModes.toggleRightColumn', "Show or Hide Right Column"),
			category: Categories.View,
			f1: false,
			precondition: PositronWorkModesEnabledContext,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyJ,
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: PositronWorkModesEnabledContext,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(IPositronWorkModeService).toggleRightColumn();
	}
});
