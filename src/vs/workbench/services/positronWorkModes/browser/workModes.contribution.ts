/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { ILocalizedString, localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IPositronWorkModeService, PositronWorkModesEnabledContext, WORK_MODES, WorkModeDefinition, WorkModeId } from '../common/workModes.js';
import '../common/workModesConfiguration.js';
import { POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID, SHOW_MOVED_VIEW_MENU_WHEN } from '../common/workModesViewGroups.js';
import { IOutlinePane } from '../../../contrib/outline/browser/outline.js';
import { TimelinePaneId } from '../../../contrib/timeline/common/timeline.js';
import { isWorkModesEnabled } from '../common/workModesStartup.js';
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

/** A view that work modes move out of the view group it registers into. */
interface WorkModesViewMove {
	readonly viewId: string;
	readonly containerId: string;
}

/** Outline and Timeline leave Files and get a right column view group each. */
const WORK_MODES_VIEW_MOVES: readonly WorkModesViewMove[] = [
	{ viewId: IOutlinePane.Id, containerId: POSITRON_OUTLINE_CONTAINER_ID },
	{ viewId: TimelinePaneId, containerId: POSITRON_TIMELINE_CONTAINER_ID },
];

/** Registers a right column view group that holds one view moved out of Files. */
function registerMovedViewGroup(id: string, title: ILocalizedString, icon: ThemeIcon, order: number): ViewContainer {
	return Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry).registerViewContainer(
		{
			id,
			title,
			icon,
			order,
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [id, { mergeViewWithContainerWhenSingleView: true }]),
			storageId: id,
			hideIfEmpty: true,
		},
		ViewContainerLocation.AuxiliaryBar,
		{ doNotRegisterOpenCommand: true }
	);
}

/**
 * With work modes on, Outline and Timeline leave Files and get a right column
 * view group each. The groups are registered, and the views moved into them,
 * only while work modes are on. With them off, nothing changes, and the views
 * stay in Files.
 *
 * The move changes where each view is registered, so it is the view's default
 * place for this window. Work modes never save view locations, so the move is
 * never saved either.
 *
 * This runs at startup rather than at file load, because whether work modes
 * are on is known only after the settings service loads.
 */
export class PositronWorkModesViewGroupsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronWorkModesViewGroups';

	constructor() {
		super();
		if (!isWorkModesEnabled()) {
			return;
		}
		// The icons match the views' own icons.
		const groups = new Map<string, ViewContainer>([
			[POSITRON_OUTLINE_CONTAINER_ID, registerMovedViewGroup(POSITRON_OUTLINE_CONTAINER_ID, localize2('positron.workModes.outlineContainer', "Outline"), Codicon.symbolClass, 100)],
			[POSITRON_TIMELINE_CONTAINER_ID, registerMovedViewGroup(POSITRON_TIMELINE_CONTAINER_ID, localize2('positron.workModes.timelineContainer', "Timeline"), Codicon.history, 101)],
		]);

		const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
		const moveIfRegistered = (move: WorkModesViewMove) => {
			const view = viewsRegistry.getView(move.viewId);
			const group = groups.get(move.containerId);
			if (view && group && viewsRegistry.getViewContainer(move.viewId) !== group) {
				viewsRegistry.moveViews([view], group);
			}
		};
		WORK_MODES_VIEW_MOVES.forEach(moveIfRegistered);

		// A view that registers later is moved when it registers.
		this._register(viewsRegistry.onViewsRegistered(added => {
			const addedIds = new Set(added.flatMap(({ views }) => views.map(view => view.id)));
			WORK_MODES_VIEW_MOVES.filter(move => addedIds.has(move.viewId)).forEach(moveIfRegistered);
		}));
	}
}

registerWorkbenchContribution2(PositronWorkModesViewGroupsContribution.ID, PositronWorkModesViewGroupsContribution, WorkbenchPhase.BlockStartup);

// Show Outline and Show Timeline, at the top of the Files "..." menu. They run
// the views' own focus commands, which open the view in the right column.
MenuRegistry.appendMenuItem(MenuId.ViewContainerTitle, {
	command: { id: 'outline.focus', title: localize2('positron.workModes.showOutline', "Show Outline") },
	when: SHOW_MOVED_VIEW_MENU_WHEN,
	group: '0_positronWorkModes',
	order: 1,
});
MenuRegistry.appendMenuItem(MenuId.ViewContainerTitle, {
	command: { id: 'timeline.focus', title: localize2('positron.workModes.showTimeline', "Show Timeline") },
	when: SHOW_MOVED_VIEW_MENU_WHEN,
	group: '0_positronWorkModes',
	order: 2,
});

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
			iconClass: ThemeIcon.asClassName(mode.id === workModeService.current ? Codicon.check : Codicon.blank),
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
