/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import * as nls from '../../../../nls.js';
import { localize, localize2 } from '../../../../nls.js';
import { ILocalizedString } from '../../../../platform/action/common/action.js';
import { Action2, IAction2Options, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { combinedDisposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IsDevelopmentContext } from '../../../../platform/contextkey/common/contextkeys.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPick, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { DYNAMIC_PLOT_IS_ACTIVE_EDITOR, PLOT_IS_ACTIVE_EDITOR, STATIC_PLOT_IS_ACTIVE_EDITOR } from '../../positronPlotsEditor/browser/positronPlotsEditor.contribution.js';
import { PositronPlotsEditorInput } from '../../positronPlotsEditor/browser/positronPlotsEditorInput.js';
import { PositronPlotsGalleryEditorInput } from '../../positronPlotsGalleryEditor/browser/positronPlotsGalleryEditorInput.js';
import { AUX_WINDOW_GROUP, IEditorService } from '../../../services/editor/common/editorService.js';
import { IPositronPlotClient, IPositronPlotsService, isZoomablePlotClient, PlotsDisplayLocation, ZoomLevel } from '../../../services/positronPlots/common/positronPlots.js';
import { EditorsOrder } from '../../../common/editor.js';
import { PlotClientInstance } from '../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { DEFAULT_PLOT_SCALE, MAX_PLOT_SCALE, MIN_PLOT_SCALE, PLOT_SCALE_STEP, stepPlotScale } from '../../../services/positronPlots/common/plotScale.js';
import { POSITRON_PLOTS_EDITOR_SCALE, POSITRON_PLOTS_EDITOR_SCALE_APPLIES } from '../../positronPlotsEditor/browser/positronPlotsEditor.js';
import { formatPlotScale, plotScaleUnavailableTooltip } from './components/plotScaleControl.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';

export enum PlotActionTarget {
	VIEW = 'view',
	ACTIVE_EDITOR = 'activeEditor',
}
export const POSITRON_PLOTS_ACTION_CATEGORY = nls.localize('positronPlotsCategory', "Plots");
const category: ILocalizedString = { value: POSITRON_PLOTS_ACTION_CATEGORY, original: 'Plots' };

/**
 * Abstract class for plot actions that can run for the Plots View or an editor tab. The action
 * will show a quick pick if there are multiple options. The first option is always the view if it
 * has a plot.
 */
abstract class AbstractPlotsAction extends Action2 {
	quickPickService?: IQuickInputService;

	constructor(descriptor: IAction2Options) {
		super(descriptor);
	}

	/**
	 * Executes the action on the quick pick item.
	 *
	 * @param quickPick quick pick item to execute on
	 * @param plotsService the plots service
	 * @param editorService the editor service
	 * @param notificationService the notification service
	 */
	abstract executeQuickPick(quickPick: IQuickPickItem, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService): void;

	/**
	 * Executes the action on the target.
	 *
	 * @param target target to execute on
	 * @param plotsService the plots service
	 * @param editorService the editor service
	 * @param notificationService the notification service
	 */
	abstract executeTargetAction(target: PlotActionTarget, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService): void;

	async run(accessor: ServicesAccessor, target?: PlotActionTarget): Promise<void> {
		const plotsService = accessor.get(IPositronPlotsService);
		const notificationService = accessor.get(INotificationService);
		const editorService = accessor.get(IEditorService);
		this.quickPickService = accessor.get(IQuickInputService);

		const quickPickItems = this.getItems(plotsService, editorService);
		// no need to show the quick pick if there is only one option or editor plots are disabled
		if (quickPickItems.length === 1) {
			this.executeQuickPick(quickPickItems[0], plotsService, editorService, notificationService);
			return;
		}

		if (quickPickItems.length === 0) {
			notificationService.error(localize('positronPlots.noPlotsFound', 'No plots available.'));
			return;
		}

		if (target) {
			this.executeTargetAction(target, plotsService, editorService, notificationService);
		} else {
			const quickPicker = this.quickPickService.createQuickPick();

			quickPicker.items = quickPickItems;
			quickPicker.ignoreFocusOut = true;
			quickPicker.hideInput = true;
			quickPicker.title = localize('positronPlots.action.selectPlot', 'Select a plot');

			quickPicker.onDidAccept((_event) => {
				const selectedItem =
					quickPicker.selectedItems[0];
				if (selectedItem) {
					this.executeQuickPick(selectedItem, plotsService, editorService, notificationService);
				} else {
					notificationService.info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
				}
				quickPicker.hide();
			});

			quickPicker.onDidHide(() => {
				quickPicker.dispose();
			});

			quickPicker.show();
		}
	}

	/**
	 * A filter to determine if the plot should be included in the action.
	 *
	 * @returns true if the plot should be included
	 */
	protected plotActionFilter(_plotClient: IPositronPlotClient): boolean {
		return true;
	}

	/**
	 * Gets the active editor plot id.
	 *
	 * @param editorService the editor service
	 * @returns a plot id or undefined
	 */
	protected getActiveEditorPlotId(editorService: IEditorService): string | undefined {
		if (editorService.activeEditorPane?.getId() === PositronPlotsEditorInput.EditorID) {
			return editorService.activeEditorPane?.input?.resource?.path.toString();
		}
		return undefined;
	}

	/**
	 * Creates quick pick plot items for the action. The first item is always the view.
	 *
	 * @param plotsService the plots service
	 * @param editorService the editor service
	 * @returns array of quick pick items
	 */
	protected getItems(plotsService: IPositronPlotsService, editorService: IEditorService): IQuickPickItem[] {
		const items: IQuickPickItem[] = [];

		if (plotsService.selectedPlotId) {
			const plotClient = plotsService.positronPlotInstances.find(p => p.id === plotsService.selectedPlotId);
			if (plotClient && this.plotActionFilter(plotClient)) {
				items.push({
					id: PlotActionTarget.VIEW,
					label: localize('positronPlots.copyPlotsView', 'From Plots View'),
					ariaLabel: localize('positronPlots.copyPlotsView', 'From Plots View'),
				});
			}
		}

		editorService.editors.forEach(input => {
			if (input.editorId === PositronPlotsEditorInput.EditorID) {
				const name = input.getName();
				const plotId = input.resource?.path.toString();
				if (plotId) {
					const plotClient = plotsService.getEditorInstance(plotId);
					if (plotClient && this.plotActionFilter(plotClient)) {
						items.push({
							id: plotId,
							label: localize('positronPlots.copyEditor', 'Editor: {0}', name),
							ariaLabel: localize('positronPlots.copyEditor', 'Editor: {0}', name),
						});
					}
				}
			}
		});

		return items;
	}
}

export class PlotsRefreshAction extends Action2 {

	static ID = 'workbench.action.positronPlots.refresh';

	constructor() {
		super({
			id: PlotsRefreshAction.ID,
			title: localize2('positronPlots.refreshPlots', 'Refresh Plots'),
			f1: true,
			category,
			precondition: IsDevelopmentContext, // hide this from release until implemented
		});
	}

	/**
	 * Runs the action and refreshes the plots.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		// TODO: Implement a plots service.
	}
}

export class PlotsSaveAction extends AbstractPlotsAction {
	static ID = 'workbench.action.positronPlots.save';

	constructor() {
		super({
			id: PlotsSaveAction.ID,
			title: localize2('positronPlots.savePlots', 'Save Plot'),
			category,
			f1: true,
		});
	}

	override executeTargetAction(target: PlotActionTarget, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService) {
		if (target === PlotActionTarget.VIEW) {
			plotsService.saveViewPlot();
		} else if (target === PlotActionTarget.ACTIVE_EDITOR) {
			if (editorService.activeEditorPane?.getId() === PositronPlotsEditorInput.EditorID) {
				const plotId = editorService.activeEditorPane?.input?.resource?.path.toString();
				try {
					if (!plotId) {
						notificationService.error(localize('positronPlotsServicePlotNotFound', 'Plot {0} was not found', plotId));
						return;
					}
					plotsService.saveEditorPlot(plotId);
				} catch (error) {
					notificationService.error(localize('positronPlotsServiceSavePlotError', 'Failed to save plot: {0}', error.message));
				}
			}
		} else {
			notificationService.info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
		}
	}

	override executeQuickPick(quickPick: IQuickPickItem, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService) {
		if (quickPick.id === PlotActionTarget.VIEW) {
			plotsService.saveViewPlot();
		} else {
			const plotId = quickPick.id;
			if (!plotId) {
				notificationService.error(localize('positronPlotsServicePlotNotFound', 'Plot {0} was not found', plotId));
				return;
			}
			plotsService.saveEditorPlot(plotId);
		}
	}
}

export class PlotsCopyAction extends AbstractPlotsAction {
	static ID = 'workbench.action.positronPlots.copy';

	constructor() {
		super({
			id: PlotsCopyAction.ID,
			title: localize2('positronPlots.copyPlot', 'Copy Plot'),
			category,
			f1: true,
		});
	}

	private copyViewPlotToClipboard(plotsService: IPositronPlotsService, notificationService: INotificationService) {
		if (plotsService.selectedPlotId) {
			plotsService.copyViewPlotToClipboard()
				.then(() => {
					notificationService.info(localize('positronPlots.plotCopied', 'Plot copied to clipboard.'));
				})
				.catch((error) => {
					notificationService.error(localize('positronPlotsServiceCopyToClipboardError', 'Failed to copy plot to clipboard: {0}', error.message));
				});
		} else {
			notificationService.info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
		}
	}

	private copyEditorPlotToClipboard(plotsService: IPositronPlotsService, notificationService: INotificationService, plotId: string) {
		plotsService.copyEditorPlotToClipboard(plotId)
			.then(() => {
				notificationService.info(localize('positronPlots.plotCopied', 'Plot copied to clipboard.'));
			})
			.catch((error) => {
				notificationService.error(localize('positronPlotsServiceCopyToClipboardError', 'Failed to copy plot to clipboard: {0}', error.message));
			});
	}

	override executeQuickPick(selectedItem: IQuickPickItem, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService) {
		if (selectedItem?.id) {
			if (selectedItem.id === PlotActionTarget.VIEW) {
				this.copyViewPlotToClipboard(plotsService, notificationService);
			} else {
				this.copyEditorPlotToClipboard(plotsService, notificationService, selectedItem.id);
			}
		}
	}

	override executeTargetAction(target: PlotActionTarget, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService) {
		if (target === PlotActionTarget.VIEW) {
			this.copyViewPlotToClipboard(plotsService, notificationService);
		} else if (target === PlotActionTarget.ACTIVE_EDITOR) {
			const plotId = this.getActiveEditorPlotId(editorService);
			if (plotId) {
				this.copyEditorPlotToClipboard(plotsService, notificationService, plotId);
			} else {
				notificationService.info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
			}
		}
	}
}

/**
 * Opens the Copy Plot dialog to copy a plot at a size the user picks.
 */
export class PlotsCopyAtCustomSizeAction extends AbstractPlotsAction {
	static ID = 'workbench.action.positronPlots.copyAtCustomSize';

	constructor() {
		super({
			id: PlotsCopyAtCustomSizeAction.ID,
			title: localize2('positron.plots.copyPlotAtCustomSize', 'Copy Plot at Custom Size...'),
			category,
			f1: true,
		});
	}

	// Static and HTML plots cannot be redrawn at a new size.
	protected override plotActionFilter(plotClient: IPositronPlotClient): boolean {
		return plotClient instanceof PlotClientInstance;
	}

	override executeQuickPick(selectedItem: IQuickPickItem, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService) {
		if (selectedItem?.id) {
			if (selectedItem.id === PlotActionTarget.VIEW) {
				plotsService.copyViewPlotAtCustomSize();
			} else {
				plotsService.copyEditorPlotAtCustomSize(selectedItem.id);
			}
		}
	}

	override executeTargetAction(target: PlotActionTarget, plotsService: IPositronPlotsService,
		editorService: IEditorService, notificationService: INotificationService) {
		if (target === PlotActionTarget.VIEW) {
			plotsService.copyViewPlotAtCustomSize();
		} else if (target === PlotActionTarget.ACTIVE_EDITOR) {
			const plotId = this.getActiveEditorPlotId(editorService);
			if (plotId) {
				plotsService.copyEditorPlotAtCustomSize(plotId);
			} else {
				notificationService.info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
			}
		}
	}
}

export class PlotsNextAction extends Action2 {
	static ID = 'workbench.action.positronPlots.next';

	constructor() {
		super({
			id: PlotsNextAction.ID,
			title: localize2('positronPlots.nextPlot', 'Select Next Plot'),
			category,
			f1: true,
		});
	}

	/**
	 * Runs the action and selects the next plot.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const plotsService = accessor.get(IPositronPlotsService);
		plotsService.selectNextPlot();
	}
}

export class PlotsPreviousAction extends Action2 {
	static ID = 'workbench.action.positronPlots.previous';

	constructor() {
		super({
			id: PlotsPreviousAction.ID,
			title: localize2('positronPlots.previousPlot', 'Select Previous Plot'),
			category,
			f1: true,
		});
	}

	/**
	 * Runs the action and selects the previous plot.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const plotsService = accessor.get(IPositronPlotsService);
		plotsService.selectPreviousPlot();
	}
}

export class PlotsClearAction extends Action2 {
	static ID = 'workbench.action.positronPlots.clear';

	constructor() {
		super({
			id: PlotsClearAction.ID,
			title: localize2('positronPlots.clearPlots', 'Clear Plots'),
			category,
			f1: true,
		});
	}

	/**
	 * Runs the action and clears the plots.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const plotsService = accessor.get(IPositronPlotsService);
		if (plotsService.positronPlotInstances.length > 0) {
			plotsService.removeAllPlots();
		}
	}
}

/**
 * Action to pop the selected plot out into a new window.
 */
export class PlotsPopoutAction extends Action2 {
	static ID = 'workbench.action.positronPlots.popout';

	constructor() {
		super({
			id: PlotsPopoutAction.ID,
			title: localize2('positronPlots.popoutPlot', 'Open Plot in New Window'),
			category,
			f1: true,
		});
	}

	/**
	 * Runs the action and opens the selected plot in a new window.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const plotsService = accessor.get(IPositronPlotsService);
		if (plotsService.selectedPlotId) {
			plotsService.openPlotInNewWindow();
		} else {
			accessor.get(INotificationService).info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
		}
	}
}

export class PlotsEditorAction extends Action2 {
	static ID = 'workbench.action.positronPlots.openEditor';

	constructor() {
		super({
			id: PlotsEditorAction.ID,
			title: localize2('positronPlots.openEditor', 'Open Plot in Editor Tab'),
			category,
			f1: true,
		});
	}

	/**
	 * Runs the action and opens the selected plot in the editor.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor, groupType?: number) {
		const plotsService = accessor.get(IPositronPlotsService);
		if (plotsService.selectedPlotId) {
			plotsService.openEditor(plotsService.selectedPlotId, groupType);
		} else {
			accessor.get(INotificationService).info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
		}
	}
}

/**
 * Action to open the plots gallery in a new window.
 */
export class PlotsGalleryInNewWindowAction extends Action2 {
	static ID = 'workbench.action.positronPlots.openGalleryInNewWindow';

	constructor() {
		super({
			id: PlotsGalleryInNewWindowAction.ID,
			title: localize2('positronPlots.openGalleryInNewWindow', 'Open Plots Gallery in New Window'),
			category,
			f1: true,
		});
	}

	/**
	 * Runs the action and opens the plots gallery in a new auxiliary window.
	 * If the gallery is already open, focuses the existing window instead of creating a new one.
	 * The context key automatically hides the plots view in the main window.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const editorService = accessor.get(IEditorService);
		const plotsService = accessor.get(IPositronPlotsService);

		// Check if there's already a plots gallery editor open
		const editors = editorService.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE);
		const existingGalleryEditor = editors.find(editor =>
			editor.editor instanceof PositronPlotsGalleryEditorInput
		);

		if (existingGalleryEditor) {
			// Focus the existing gallery editor
			await editorService.openEditor(existingGalleryEditor.editor, existingGalleryEditor.groupId);
			return;
		}

		// Update the display location (context key will automatically hide the main window view)
		plotsService.setDisplayLocation(PlotsDisplayLocation.AuxiliaryWindow);

		// Open the plots gallery in the auxiliary window
		await editorService.openEditor({
			resource: PositronPlotsGalleryEditorInput.getNewEditorUri(),
			options: {
				pinned: true,
				auxiliary: {
					compact: true,
					bounds: { width: 900, height: 700 }
				}
			}
		}, AUX_WINDOW_GROUP);
	}
}

/**
 * Action to copy the plot from the active editor to the clipboard.
 * It is not invokable from the command palette.
 */
export class PlotsActiveEditorCopyAction extends Action2 {
	static ID = 'workbench.action.positronPlots.copyActiveEditor';
	static readonly SUBMENU_ID = MenuId.for('positronPlots.editorCopySubmenu');

	constructor() {
		super({
			id: PlotsActiveEditorCopyAction.ID,
			title: localize2('positronPlots.editorCopyPlot', 'Copy Plot From Active Editor to Clipboard'),
			category,
			f1: false, // do not show in the command palette
			icon: Codicon.copy,
			precondition: PLOT_IS_ACTIVE_EDITOR,
			menu: [
				{
					id: PlotsActiveEditorCopyAction.SUBMENU_ID,
					when: DYNAMIC_PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 1,
				},
				// Static plots cannot be redrawn, so they keep a plain Copy button.
				{
					id: MenuId.EditorActionsLeft,
					when: STATIC_PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 2,
				}
			],
		});
	}

	/**
	 * Runs the action and copies the plot from the active editor to the clipboard.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const commandService = accessor.get(ICommandService);
		commandService.executeCommand(PlotsCopyAction.ID, PlotActionTarget.ACTIVE_EDITOR);
	}
}

/**
 * Action to open the Copy Plot dialog for the plot in the active editor.
 * It is not invokable from the command palette.
 */
export class PlotsActiveEditorCopyAtCustomSizeAction extends Action2 {
	static ID = 'workbench.action.positronPlots.copyAtCustomSizeActiveEditor';

	constructor() {
		super({
			id: PlotsActiveEditorCopyAtCustomSizeAction.ID,
			title: localize2('positron.plots.editorCopyPlotAtCustomSize', 'Copy Plot at Custom Size...'),
			category,
			f1: false, // do not show in the command palette
			precondition: DYNAMIC_PLOT_IS_ACTIVE_EDITOR,
			menu: [
				{
					id: PlotsActiveEditorCopyAction.SUBMENU_ID,
					when: DYNAMIC_PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 2,
				}
			],
		});
	}

	/**
	 * Runs the action and opens the Copy Plot dialog for the plot in the active editor.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const commandService = accessor.get(ICommandService);
		return commandService.executeCommand(PlotsCopyAtCustomSizeAction.ID, PlotActionTarget.ACTIVE_EDITOR);
	}
}

/**
 * Registers the editor tab Copy actions and the split Copy button shown for dynamic plots. The
 * main click of the split button copies at once; the arrow opens the menu.
 */
export function registerEditorCopyActions(): IDisposable {
	return combinedDisposable(
		registerAction2(PlotsActiveEditorCopyAction),
		registerAction2(PlotsActiveEditorCopyAtCustomSizeAction),
		MenuRegistry.appendMenuItem(MenuId.EditorActionsLeft, {
			title: localize2('positron.plots.copySubMenuTitle', 'Copy the plot'),
			submenu: PlotsActiveEditorCopyAction.SUBMENU_ID,
			isSplitButton: true,
			when: DYNAMIC_PLOT_IS_ACTIVE_EDITOR,
			group: 'navigation',
			order: 2,
			icon: Codicon.copy
		}),
	);
}

/**
 * Action to save the plot from the active editor.
 * It is not invokable from the command palette.
 */
export class PlotsActiveEditorSaveAction extends Action2 {
	static ID = 'workbench.action.positronPlots.saveActiveEditor';

	constructor() {
		super({
			id: PlotsActiveEditorSaveAction.ID,
			title: localize2('positronPlots.editorSavePlot', 'Save Plot From Active Editor'),
			category,
			f1: false, // do not show in the command palette
			icon: Codicon.positronSave,
			precondition: PLOT_IS_ACTIVE_EDITOR,
			menu: [
				{
					id: MenuId.EditorActionsLeft,
					when: PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 1,
				}
			]
		});
	}

	/**
	 * Runs the action and saves the plot from the active editor.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const commandService = accessor.get(ICommandService);
		commandService.executeCommand(PlotsSaveAction.ID, PlotActionTarget.ACTIVE_EDITOR);
	}
}

/** Action to change the plot's sizing policy */
export class PlotsSizingPolicyAction extends AbstractPlotsAction {
	static ID = 'workbench.action.positronPlots.sizingPolicy';
	sizingPicker?: IQuickPick<IQuickPickItem>;

	constructor() {
		super({
			id: PlotsSizingPolicyAction.ID,
			title: localize2('positronPlots.sizingPolicy', 'Change Plot Sizing Policy'),
			category,
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor, target?: PlotActionTarget): Promise<void> {
		return super.run(accessor, target);
	}

	override executeQuickPick(quickPick: IQuickPickItem, plotsService: IPositronPlotsService, editorService: IEditorService, notificationService: INotificationService): void {
		const plotId = quickPick.id;

		if (!plotId) {
			notificationService.info(localize('positronPlots.noPlotSelected', 'No plot selected.'));
			return;
		}

		const isView = plotId === PlotActionTarget.VIEW;

		if (isView) {
			this.executeTargetAction(PlotActionTarget.VIEW, plotsService, editorService, notificationService);
		} else {
			const plotClient = plotsService.getEditorInstance(plotId);
			if (plotClient instanceof PlotClientInstance) {
				if (!this.quickPickService) {
					return;
				}

				this.getSizingPolicy(plotsService, plotId, () => {
					if (!this.sizingPicker) {
						return;
					}

					const selectedItem = this.sizingPicker.selectedItems[0];
					if (selectedItem?.id) {
						plotsService.setEditorSizingPolicy(plotId, selectedItem.id);
					}
				});
			}
		}
	}

	override executeTargetAction(target: PlotActionTarget, plotsService: IPositronPlotsService, editorService: IEditorService, notificationService: INotificationService): void {
		const editorPlotId = target === PlotActionTarget.VIEW ? undefined : this.getActiveEditorPlotId(editorService);
		this.getSizingPolicy(plotsService, editorPlotId, () => {
			if (!this.sizingPicker) {
				return;
			}

			const selectedItem = this.sizingPicker.selectedItems[0];
			if (selectedItem?.id) {
				if (target === PlotActionTarget.VIEW) {
					plotsService.selectSizingPolicy(selectedItem.id);
				} else if (editorPlotId) {
					plotsService.setEditorSizingPolicy(editorPlotId, selectedItem.id);
				}
			}
		});
	}

	/**
	 * Shows the sizing policies for a plot, with its current one checked.
	 *
	 * @param editorPlotId The plot editor's plot, or undefined for the Plots pane's selected plot.
	 */
	private getSizingPolicy(plotsService: IPositronPlotsService, editorPlotId: string | undefined, onAccept: () => void): void {
		if (!this.quickPickService) {
			return;
		}

		const sizingItems = this.createSizingItems(plotsService, editorPlotId);
		this.sizingPicker = this.quickPickService.createQuickPick();

		this.sizingPicker.items = sizingItems;
		this.sizingPicker.title = localize('positronPlots.action.selectSizingPolicy', 'Select a sizing policy');

		this.sizingPicker.show();

		this.sizingPicker.onDidAccept(() => {
			onAccept();
			this.sizingPicker?.hide();
		});
	}

	private createSizingItems(plotsService: IPositronPlotsService, plotId?: string): IQuickPickItem[] {
		const items: IQuickPickItem[] = [];
		const plotClient = plotId ? plotsService.getEditorInstance(plotId)
			: plotsService.positronPlotInstances.find(p => p.id === plotsService.selectedPlotId) as PlotClientInstance;

		if (!plotClient || !(plotClient instanceof PlotClientInstance)) {
			throw new Error('Plot not found');
		}

		plotsService.sizingPolicies.forEach(policy => {
			items.push({
				id: policy.id,
				label: policy.getName(plotClient),
				ariaLabel: policy.getName(plotClient),
				iconClass: plotClient.sizingPolicy.id === policy.id ? ThemeIcon.asClassName(Codicon.positronCheckMark)
					: ThemeIcon.asClassName(Codicon.blank),
			});
		});

		return items;
	}

	protected override plotActionFilter(plotClient: IPositronPlotClient): boolean {
		return plotClient instanceof PlotClientInstance;
	}
}

export abstract class PlotsEditorZoomAction extends Action2 {
	static readonly SUBMENU_ID = MenuId.for('positronPlots.zoomSubmenu');
	static readonly ZOOM_LEVEL_CONTEXT_KEY = 'positronPlotsEditorZoomLevel';

	abstract zoomLevel: ZoomLevel;

	constructor(descriptor: IAction2Options) {
		super(descriptor);
	}

	/**
	 * Runs the action and zooms the plot to fit the editor.
	 *
	 * @param accessor The service accessor.
	 * @param plotId The plot ID to zoom.
	 */
	async run(accessor: ServicesAccessor, plotId: URI): Promise<void> {
		const plotsService = accessor.get(IPositronPlotsService);
		const plotInstance = plotsService.getEditorInstance(plotId.path);
		if (isZoomablePlotClient(plotInstance)) {
			plotInstance.zoomLevel = this.zoomLevel;
		}
	}
}

export class ZoomToFitAction extends PlotsEditorZoomAction {
	override zoomLevel = ZoomLevel.Fit;
	static ID = 'workbench.action.positronPlots.zoomToFit';

	constructor() {
		super({
			id: ZoomToFitAction.ID,
			title: localize2('positronPlots.zoomToFit', 'Fit'),
			category,
			f1: false, // Not in command palette by default
			precondition: PLOT_IS_ACTIVE_EDITOR,
			toggled: {
				condition: ContextKeyExpr.equals('positronPlotsEditorZoomLevel', ZoomLevel.Fit.toString()),
			},
			menu: [
				{
					id: PlotsEditorZoomAction.SUBMENU_ID,
					when: PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 1,
				}
			],
		});
	}
}

export class ZoomFiftyAction extends PlotsEditorZoomAction {
	override zoomLevel = ZoomLevel.Fifty;
	static ID = 'workbench.action.positronPlots.zoomFifty';

	constructor() {
		super({
			id: ZoomFiftyAction.ID,
			title: localize2('positronPlots.zoomFifty', '50%'),
			category,
			f1: false, // Not in command palette by default
			precondition: PLOT_IS_ACTIVE_EDITOR,
			toggled: {
				condition: ContextKeyExpr.equals('positronPlotsEditorZoomLevel', ZoomLevel.Fifty.toString()),
			},
			menu: [
				{
					id: PlotsEditorZoomAction.SUBMENU_ID,
					when: PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 2,
				}
			],
		});
	}
}

export class ZoomSeventyFiveAction extends PlotsEditorZoomAction {
	override zoomLevel = ZoomLevel.SeventyFive;
	static ID = 'workbench.action.positronPlots.zoomSeventyFive';

	constructor() {
		super({
			id: ZoomSeventyFiveAction.ID,
			title: localize2('positronPlots.zoomSeventyFive', '75%'),
			category,
			f1: false, // Not in command palette by default
			precondition: PLOT_IS_ACTIVE_EDITOR,
			toggled: {
				condition: ContextKeyExpr.equals('positronPlotsEditorZoomLevel', ZoomLevel.SeventyFive.toString()),
			},
			menu: [
				{
					id: PlotsEditorZoomAction.SUBMENU_ID,
					when: PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 3,
				}
			],
		});
	}
}

export class ZoomOneHundredAction extends PlotsEditorZoomAction {
	override zoomLevel = ZoomLevel.OneHundred;
	static ID = 'workbench.action.positronPlots.zoomOneHundred';

	constructor() {
		super({
			id: ZoomOneHundredAction.ID,
			title: localize2('positronPlots.zoomOneHundred', '100%'),
			category,
			f1: false, // Not in command palette by default
			precondition: PLOT_IS_ACTIVE_EDITOR,
			toggled: {
				condition: ContextKeyExpr.equals('positronPlotsEditorZoomLevel', ZoomLevel.OneHundred.toString()),
			},
			menu: [
				{
					id: PlotsEditorZoomAction.SUBMENU_ID,
					when: PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 4,
				}
			],
		});
	}
}

export class ZoomTwoHundredAction extends PlotsEditorZoomAction {
	override zoomLevel = ZoomLevel.TwoHundred;
	static ID = 'workbench.action.positronPlots.zoomTwoHundred';

	constructor() {
		super({
			id: ZoomTwoHundredAction.ID,
			title: localize2('positronPlots.zoomTwoHundred', '200%'),
			category,
			f1: false, // Not in command palette by default
			precondition: PLOT_IS_ACTIVE_EDITOR,
			toggled: {
				condition: ContextKeyExpr.equals('positronPlotsEditorZoomLevel', ZoomLevel.TwoHundred.toString()),
			},
			menu: [
				{
					id: PlotsEditorZoomAction.SUBMENU_ID,
					when: PLOT_IS_ACTIVE_EDITOR,
					group: 'navigation',
					order: 5,
				}
			],
		});
	}
}

/**
 * A command that changes a plot's scale (see plotScale.ts), in the Plots pane or a plot editor.
 * From a plot editor's toolbar, which passes the editor's resource, or with the focus in a plot
 * editor, it changes that editor's plot. Otherwise it changes the only plot there is, or asks
 * which one, as the other plot commands do.
 */
abstract class PlotsScaleAction extends AbstractPlotsAction {
	static readonly SUBMENU_ID = MenuId.for('positronPlots.scaleSubmenu');

	/** The scale to change the plot to from its current one. */
	protected abstract nextScale(scale: number): number;

	/**
	 * Changes the scale of a plot.
	 *
	 * @param accessor The service accessor.
	 * @param target The plot editor's resource when run from its toolbar, or which plot to change.
	 */
	override async run(accessor: ServicesAccessor, target?: URI | PlotActionTarget): Promise<void> {
		const plotsService = accessor.get(IPositronPlotsService);
		const editorService = accessor.get(IEditorService);
		const notificationService = accessor.get(INotificationService);
		if (URI.isUri(target)) {
			this.changeScale(plotsService.getEditorInstance(target.path), notificationService, true);
			return;
		}
		// A key pressed in a plot editor means that editor; the Command Palette takes the focus.
		const focusedEditorPlotId = accessor.get(IWorkbenchLayoutService).hasFocus(Parts.EDITOR_PART)
			? this.getActiveEditorPlotId(editorService) : undefined;
		if (!target && focusedEditorPlotId) {
			this.changeScale(plotsService.getEditorInstance(focusedEditorPlotId), notificationService, true);
			return;
		}
		// With no plot that scales, say why for the pane's plot: there is none, or it's an image.
		if (this.getItems(plotsService, editorService).length === 0) {
			const panePlot = plotsService.positronPlotInstances.find(p => p.id === plotsService.selectedPlotId);
			this.changeScale(panePlot, notificationService, false);
			return;
		}
		return super.run(accessor, target);
	}

	override executeQuickPick(quickPick: IQuickPickItem, plotsService: IPositronPlotsService, editorService: IEditorService, notificationService: INotificationService): void {
		if (quickPick.id === PlotActionTarget.VIEW) {
			this.executeTargetAction(PlotActionTarget.VIEW, plotsService, editorService, notificationService);
		} else if (quickPick.id) {
			this.changeScale(plotsService.getEditorInstance(quickPick.id), notificationService, true);
		}
	}

	override executeTargetAction(target: PlotActionTarget, plotsService: IPositronPlotsService, editorService: IEditorService, notificationService: INotificationService): void {
		const editorPlotId = target === PlotActionTarget.ACTIVE_EDITOR ? this.getActiveEditorPlotId(editorService) : undefined;
		const plot = editorPlotId
			? plotsService.getEditorInstance(editorPlotId)
			: plotsService.positronPlotInstances.find(p => p.id === plotsService.selectedPlotId);
		this.changeScale(plot, notificationService, editorPlotId !== undefined);
	}

	protected override plotActionFilter(plotClient: IPositronPlotClient): boolean {
		return plotClient instanceof PlotClientInstance;
	}

	/**
	 * Changes a plot's scale, or says why it can't.
	 *
	 * @param inEditor Whether the plot is in a plot editor, which has no sizing menu.
	 */
	private changeScale(plot: IPositronPlotClient | undefined, notificationService: INotificationService, inEditor: boolean): void {
		if (!plot) {
			notificationService.info(localize('positronPlots.noPlotToScale', "There is no plot to scale. Select a plot in the Plots pane or a plot editor."));
			return;
		}
		if (!(plot instanceof PlotClientInstance)) {
			notificationService.info(localize('positronPlots.plotCannotScale', "This plot can't be scaled. Scale applies only to plots that R or Python draw at the plot's size."));
			return;
		}
		if (!plot.scaleApplies) {
			notificationService.info(inEditor ? plotScaleUnavailableInEditor : plotScaleUnavailableTooltip);
			return;
		}
		const scale = this.nextScale(plot.scale);
		if (scale === plot.scale) {
			return;
		}
		plot.scale = scale;
		status(formatPlotScale(scale));
	}
}

/**
 * Why Scale is off for a plot in a plot editor. The editor has no sizing menu; its plot's size is
 * changed with the Change Plot Sizing Policy command.
 */
const plotScaleUnavailableInEditor = localize('positronPlots.scaleUnavailableInEditor', "Scale doesn't apply at the intrinsic size. Run Plots: Change Plot Sizing Policy to pick another size.");

/** Builds the options of a scale command for the Command Palette; {@link registerScaleActions} adds it to the plot editor's Scale menu. */
function scaleActionOptions(id: string, title: ILocalizedString): IAction2Options {
	return { id, title, category, f1: true };
}

export class PlotsIncreaseScaleAction extends PlotsScaleAction {
	static readonly ID = 'workbench.action.positronPlots.increaseScale';

	constructor() {
		super(scaleActionOptions(PlotsIncreaseScaleAction.ID, localize2('positronPlots.increaseScale', 'Increase Plot Scale')));
	}

	protected nextScale(scale: number): number {
		return stepPlotScale(scale, 1);
	}
}

export class PlotsDecreaseScaleAction extends PlotsScaleAction {
	static readonly ID = 'workbench.action.positronPlots.decreaseScale';

	constructor() {
		super(scaleActionOptions(PlotsDecreaseScaleAction.ID, localize2('positronPlots.decreaseScale', 'Decrease Plot Scale')));
	}

	protected nextScale(scale: number): number {
		return stepPlotScale(scale, -1);
	}
}

export class PlotsResetScaleAction extends PlotsScaleAction {
	static readonly ID = 'workbench.action.positronPlots.resetScale';

	constructor() {
		super(scaleActionOptions(PlotsResetScaleAction.ID, localize2('positronPlots.resetScale', 'Reset Plot Scale')));
	}

	protected nextScale(_scale: number): number {
		return DEFAULT_PLOT_SCALE;
	}
}

/**
 * Registers the scale commands and the Scale menu in a dynamic plot editor's toolbar.
 */
export function registerScaleActions(): IDisposable {
	const scaleApplies = POSITRON_PLOTS_EDITOR_SCALE_APPLIES.isEqualTo(true);
	// The menu's items are off where the command would only show a message or do nothing.
	const scaleMenuItem = (id: string, title: ILocalizedString, precondition: ContextKeyExpression | undefined, order: number) =>
		MenuRegistry.appendMenuItem(PlotsScaleAction.SUBMENU_ID, {
			command: { id, title, precondition: ContextKeyExpr.and(scaleApplies, precondition) },
			when: DYNAMIC_PLOT_IS_ACTIVE_EDITOR,
			group: '1_change',
			order,
		});
	// The menu's first item names the current scale. It is always off: it only shows the value.
	const valueItems: IDisposable[] = [];
	for (let steps = MIN_PLOT_SCALE / PLOT_SCALE_STEP; steps <= MAX_PLOT_SCALE / PLOT_SCALE_STEP; steps++) {
		const scale = steps * PLOT_SCALE_STEP;
		valueItems.push(MenuRegistry.appendMenuItem(PlotsScaleAction.SUBMENU_ID, {
			command: {
				id: PlotsResetScaleAction.ID,
				title: localize('positronPlots.scaleValue', "Scale: {0}", formatPlotScale(scale)),
				precondition: ContextKeyExpr.false(),
			},
			when: ContextKeyExpr.and(DYNAMIC_PLOT_IS_ACTIVE_EDITOR, scaleApplies, POSITRON_PLOTS_EDITOR_SCALE.isEqualTo(scale)),
			group: '0_value',
		}));
	}
	valueItems.push(MenuRegistry.appendMenuItem(PlotsScaleAction.SUBMENU_ID, {
		command: {
			id: PlotsResetScaleAction.ID,
			title: plotScaleUnavailableInEditor,
			precondition: ContextKeyExpr.false(),
		},
		when: ContextKeyExpr.and(DYNAMIC_PLOT_IS_ACTIVE_EDITOR, scaleApplies.negate()),
		group: '0_value',
	}));
	return combinedDisposable(
		registerAction2(PlotsIncreaseScaleAction),
		registerAction2(PlotsDecreaseScaleAction),
		registerAction2(PlotsResetScaleAction),
		...valueItems,
		scaleMenuItem(PlotsIncreaseScaleAction.ID, localize2('positronPlots.increaseScale', 'Increase Plot Scale'),
			ContextKeyExpr.smaller(POSITRON_PLOTS_EDITOR_SCALE.key, MAX_PLOT_SCALE), 1),
		scaleMenuItem(PlotsDecreaseScaleAction.ID, localize2('positronPlots.decreaseScale', 'Decrease Plot Scale'),
			POSITRON_PLOTS_EDITOR_SCALE.greater(MIN_PLOT_SCALE), 2),
		scaleMenuItem(PlotsResetScaleAction.ID, localize2('positronPlots.resetScale', 'Reset Plot Scale'),
			POSITRON_PLOTS_EDITOR_SCALE.notEqualsTo(DEFAULT_PLOT_SCALE), 3),
		MenuRegistry.appendMenuItem(MenuId.EditorActionsLeft, {
			title: localize2('positronPlots.scaleSubmenuTitle', 'Scale'),
			submenu: PlotsScaleAction.SUBMENU_ID,
			when: DYNAMIC_PLOT_IS_ACTIVE_EDITOR,
			group: 'navigation',
			order: 4,
			icon: Codicon.textSize,
		}),
	);
}
