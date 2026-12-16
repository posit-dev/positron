/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isAncestorOfActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ILocalizedString, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { PaneCompositeBar } from '../../../browser/parts/paneCompositeBar.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { IEditorGroupsService } from '../../editor/common/editorGroupsService.js';
import { IEditorService } from '../../editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../panecomposite/browser/panecomposite.js';
import '../common/newUIConfiguration.js';
import { PositronNewUIEnabledContext, PositronRightColumnTabFocusedContext } from '../common/newUIContextKeys.js';
import { positronRightColumnGroups } from './newUIRightColumnGroups.js';
import { isNewUIEnabled } from '../common/newUIStartup.js';
import { OUTLINE_VIEW_ID, POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID, TIMELINE_VIEW_ID } from '../common/newUIViewGroups.js';

/** The id of the command that shows or hides the right column. */
export const TOGGLE_RIGHT_COLUMN_COMMAND_ID = 'positron.newUI.toggleRightColumn';

/**
 * Sets up the New UI before the layout restores. With the New UI off, it
 * does nothing: the context key keeps its default of false, and nothing is
 * watched.
 *
 * With the New UI on, it sets the context key and keeps the bottom panel
 * closed. Every view group that registers into the bottom panel shows in the
 * right column, so an open bottom panel would be empty.
 */
export class PositronNewUIStartupContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronNewUIStartup';

	/**
	 * True from the moment the right column leaves its maximized state until
	 * the current task ends. Showing the bottom panel leaves the maximized
	 * state first, in the same task.
	 */
	private _rightColumnJustRestored = false;

	/**
	 * Whether the right column was maximized as of the last maximized-change
	 * event. When leaving the maximized state brings back a saved bottom panel,
	 * the panel shows before that event fires.
	 */
	private _rightColumnMaximized = false;

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
	) {
		super();
		if (!isNewUIEnabled()) {
			return;
		}
		PositronNewUIEnabledContext.bindTo(contextKeyService).set(true);
		this.watchBottomPanel();
	}

	/** Once the layout restores, hides the bottom panel whenever something shows it. */
	private async watchBottomPanel(): Promise<void> {
		await this._layoutService.whenRestored;
		if (this._store.isDisposed) {
			return;
		}

		this._rightColumnMaximized = this._layoutService.isAuxiliaryBarMaximized();
		this._register(this._layoutService.onDidChangeAuxiliaryBarMaximized(() => {
			this._rightColumnMaximized = this._layoutService.isAuxiliaryBarMaximized();
			if (!this._rightColumnMaximized) {
				this._rightColumnJustRestored = true;
				queueMicrotask(() => this._rightColumnJustRestored = false);
			}
		}));

		this._register(this._layoutService.onDidChangePartVisibility(e => {
			if (e.partId === Parts.PANEL_PART && e.visible) {
				this.onDidShowBottomPanel();
			}
		}));
	}

	/**
	 * Something showed the bottom panel. Hide it again. If showing it took the
	 * right column out of its maximized state, maximize the column again. Then
	 * put focus back on the element that had it, since hiding the panel moves
	 * focus to the editor.
	 */
	private onDidShowBottomPanel(): void {
		// When the editor area shows again, the grid tells the bottom panel next to it that
		// it shows too, even though it stays hidden. The layout still has it hidden then.
		if (!this._layoutService.isVisible(Parts.PANEL_PART)) {
			return;
		}
		const focusedBefore = getActiveElement();
		const remaximize = this._rightColumnJustRestored || (this._rightColumnMaximized && !this._layoutService.isAuxiliaryBarMaximized());
		// Hide it outside the layout's own show call.
		queueMicrotask(() => {
			if (this._layoutService.isVisible(Parts.PANEL_PART)) {
				this._layoutService.setPartHidden(true, Parts.PANEL_PART);
			}
			if (remaximize) {
				this._layoutService.setAuxiliaryBarMaximized(true);
			}
			if (isStillOnScreen(focusedBefore) && getActiveElement() !== focusedBefore) {
				focusedBefore.focus();
			}
		});
	}
}

registerWorkbenchContribution2(PositronNewUIStartupContribution.ID, PositronNewUIStartupContribution, WorkbenchPhase.BlockStartup);

/** A view that the New UI moves out of the view group it registers into. */
interface NewUIViewMove {
	readonly viewId: string;
	readonly containerId: string;
}

/** Outline and Timeline leave Files and get a right column view group each. */
const NEW_UI_VIEW_MOVES: readonly NewUIViewMove[] = [
	{ viewId: OUTLINE_VIEW_ID, containerId: POSITRON_OUTLINE_CONTAINER_ID },
	{ viewId: TIMELINE_VIEW_ID, containerId: POSITRON_TIMELINE_CONTAINER_ID },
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
 * With the New UI on, Outline and Timeline leave Files and get a right column
 * view group each. The groups are registered, and the views moved into them,
 * only while the New UI is on. With it off, nothing changes, and the views
 * stay in Files.
 *
 * The move changes where each view is registered, so it is the view's default
 * place for this window. The New UI never saves view locations, so the move
 * is never saved either.
 *
 * This runs at startup rather than at file load, because whether the New UI
 * is on is known only after the settings service loads.
 */
export class PositronNewUIViewGroupsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronNewUIViewGroups';

	constructor() {
		super();
		if (!isNewUIEnabled()) {
			return;
		}
		// The icons match the views' own icons.
		const groups = new Map<string, ViewContainer>([
			[POSITRON_OUTLINE_CONTAINER_ID, registerMovedViewGroup(POSITRON_OUTLINE_CONTAINER_ID, localize2('positron.newUI.outlineContainer', "Outline"), Codicon.symbolClass, 100)],
			[POSITRON_TIMELINE_CONTAINER_ID, registerMovedViewGroup(POSITRON_TIMELINE_CONTAINER_ID, localize2('positron.newUI.timelineContainer', "Timeline"), Codicon.history, 101)],
		]);

		const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
		const moveIfRegistered = (move: NewUIViewMove) => {
			const view = viewsRegistry.getView(move.viewId);
			const group = groups.get(move.containerId);
			if (view && group && viewsRegistry.getViewContainer(move.viewId) !== group) {
				viewsRegistry.moveViews([view], group);
			}
		};
		NEW_UI_VIEW_MOVES.forEach(moveIfRegistered);

		// A view that registers later is moved when it registers.
		this._register(viewsRegistry.onViewsRegistered(added => {
			const addedIds = new Set(added.flatMap(({ views }) => views.map(view => view.id)));
			NEW_UI_VIEW_MOVES.filter(move => addedIds.has(move.viewId)).forEach(moveIfRegistered);
		}));
	}
}

registerWorkbenchContribution2(PositronNewUIViewGroupsContribution.ID, PositronNewUIViewGroupsContribution, WorkbenchPhase.BlockStartup);

/**
 * Shows the right column if it has a tab to show, or hides it.
 *
 * Hiding moves focus out of the column if it was inside: to the active
 * editor, or else to the left column's view if it shows, or else to the
 * active editor group. Otherwise the layout decides
 * where focus goes. Showing focuses the column's active view. With no tab
 * open, it focuses the first row of the column's views list.
 *
 * With the New UI off it does nothing. The command's precondition does not
 * stop a caller that runs the command by id.
 */
export function toggleRightColumn(accessor: ServicesAccessor): void {
	if (!isNewUIEnabled()) {
		return;
	}
	const layoutService = accessor.get(IWorkbenchLayoutService);
	const paneCompositePartService = accessor.get(IPaneCompositePartService);
	const editorService = accessor.get(IEditorService);
	const editorGroupsService = accessor.get(IEditorGroupsService);

	if (layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
		const container = layoutService.getContainer(mainWindow, Parts.AUXILIARYBAR_PART);
		const hadFocus = !!container && isAncestorOfActiveElement(container);
		layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
		if (hadFocus) {
			const activeEditor = editorService.activeEditorPane;
			if (activeEditor) {
				activeEditor.focus();
			} else if (layoutService.isVisible(Parts.SIDEBAR_PART)) {
				paneCompositePartService.getActivePaneComposite(ViewContainerLocation.Sidebar)?.focus();
			} else {
				editorGroupsService.activeGroup.focus();
			}
		}
		return;
	}
	layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
	layoutService.focusPart(Parts.AUXILIARYBAR_PART);
}

/**
 * Cmd+J shows or hides the right column while the New UI is on, since there
 * is no bottom panel for Toggle Panel to show. Its weight is one above Toggle
 * Panel's, so it wins the key. The terminal also lists it among the commands
 * the shell does not receive.
 *
 * It is not `workbench.action.toggleAuxiliaryBar`, which opens an empty column
 * and leaves focus alone.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: TOGGLE_RIGHT_COLUMN_COMMAND_ID,
			title: localize2('positron.newUI.toggleRightColumn', "Show or Hide Right Column"),
			category: Categories.View,
			f1: false,
			precondition: PositronNewUIEnabledContext,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyJ,
				weight: KeybindingWeight.WorkbenchContrib + 1,
				when: PositronNewUIEnabledContext,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		toggleRightColumn(accessor);
	}
});

/** The id of the command that closes the right column tab that has keyboard focus. */
export const CLOSE_RIGHT_COLUMN_TAB_COMMAND_ID = 'positron.newUI.closeRightColumnTab';

/**
 * Closes the right column tab that has keyboard focus. Delete is the key the WAI-ARIA tabs pattern
 * gives for closing a tab. On macOS it is Cmd+Backspace first, as for a terminal tab, since Mac
 * laptop keyboards have no Delete key.
 *
 * The key is bound only while focus is in the right column's tab row with the New UI on.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CLOSE_RIGHT_COLUMN_TAB_COMMAND_ID,
			title: localize2('positron.newUI.closeRightColumnTab', "Close Focused Right Column Tab"),
			category: Categories.View,
			f1: false,
			precondition: PositronNewUIEnabledContext,
			keybinding: {
				primary: KeyCode.Delete,
				mac: { primary: KeyMod.CtrlCmd | KeyCode.Backspace, secondary: [KeyCode.Delete] },
				weight: KeybindingWeight.WorkbenchContrib,
				when: ContextKeyExpr.and(PositronNewUIEnabledContext, PositronRightColumnTabFocusedContext),
			},
		});
	}

	run(): void {
		if (!positronRightColumnGroups.host?.closeFocusedTab()) {
			PaneCompositeBar.compositeBarByPart.get(Parts.AUXILIARYBAR_PART)?.positronCloseFocusedTab();
		}
	}
});

/** Whether an element can still take focus: it is in the page and visible. */
function isStillOnScreen(element: Element | null): element is HTMLElement {
	return isHTMLElement(element)
		&& element !== element.ownerDocument.body
		&& element.isConnected
		&& (typeof element.checkVisibility !== 'function' || element.checkVisibility());
}
