/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isAncestorOfActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { PaneCompositeBar } from '../../../browser/parts/paneCompositeBar.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { IEditorGroupsService } from '../../editor/common/editorGroupsService.js';
import { IEditorService } from '../../editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../panecomposite/browser/panecomposite.js';
import '../common/newUIConfiguration.js';
import { PositronNewUIEnabledContext, PositronRightColumnTabFocusedContext } from '../common/newUIContextKeys.js';
import { isNewUIEnabled } from '../common/newUIStartup.js';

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

/**
 * Shows the right column if it has a tab to show, or hides it.
 *
 * Hiding moves focus out of the column if it was inside: to the active
 * editor, or else to the left column's view if it shows, or else to the
 * active editor group. Otherwise the layout decides
 * where focus goes. Showing focuses the column's active view. With no tab to
 * show, the column stays closed and the screen reader hears "No views to show".
 */
export function toggleRightColumn(accessor: ServicesAccessor): void {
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
	if (paneCompositePartService.getVisiblePaneCompositeIds(ViewContainerLocation.AuxiliaryBar).length === 0) {
		status(localize('positron.newUI.noViewsToShow', "No views to show"));
		return;
	}
	layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
	paneCompositePartService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)?.focus();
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
		PaneCompositeBar.compositeBarByPart.get(Parts.AUXILIARYBAR_PART)?.positronCloseFocusedTab();
	}
});

/** Whether an element can still take focus: it is in the page and visible. */
function isStillOnScreen(element: Element | null): element is HTMLElement {
	return isHTMLElement(element)
		&& element !== element.ownerDocument.body
		&& element.isConnected
		&& (typeof element.checkVisibility !== 'function' || element.checkVisibility());
}
