/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronViewGroupEditor.css';
import { $, append, clearNode, Dimension, show } from '../../../../base/browser/dom.js';
import { ActionsOrientation, prepareActions } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { PaneComposite } from '../../../browser/panecomposite.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IPositronBuiltViewGroup, positronHostedViewGroups } from '../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { PositronViewGroupEditorInput } from './positronViewGroupEditorInput.js';

/**
 * The editor pane that shows a right column view group in an editor tab. It
 * gives the view group's element a parent, and passes on size, visibility,
 * and focus. The right column still owns the view group. The pane can be in
 * the main window or in a separate window: the element moves between them.
 *
 * In the right column, the part title holds the view group's own actions,
 * such as the start control of Run and Debug. An editor tab has no part
 * title, so the pane shows those actions in a row above the view group. The
 * row is hidden when the view group has no such actions.
 */
export class PositronViewGroupEditorPane extends EditorPane {
	/** The height of the row of the view group's own actions. Matches the CSS. */
	private static readonly ACTIONS_ROW_HEIGHT = 30;

	private container: HTMLElement | undefined;
	private actionsRow: HTMLElement | undefined;
	private actionsRowShown = false;
	/** What belongs to the view group this pane holds now. */
	private readonly shownDisposables = this._register(new DisposableStore());
	private dimension: Dimension | undefined;
	/** The view group this pane holds now. */
	private shown: { readonly groupId: string; readonly built: IPositronBuiltViewGroup } | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super(PositronViewGroupEditorInput.EDITOR_ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		// Pane header styles apply only inside a part's content, which carries these classes.
		// The element is a child of the editor's own element, so that the style that hides
		// the right column can be turned off for it without touching how an editor tab hides.
		this.container = append(parent, $('.positron-view-group-editor.part.auxiliarybar'));
		this.actionsRow = append(this.container, $('.positron-view-group-actions'));
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || !(input instanceof PositronViewGroupEditorInput)) {
			return;
		}
		this.detach();
		// The view group may have left its tab already, for example when its extension was removed.
		const built = positronHostedViewGroups.isHosted(input.groupId) ? positronHostedViewGroups.source?.build(input.groupId) : undefined;
		if (!built || !this.container) {
			return;
		}
		this.shown = { groupId: input.groupId, built };
		this.container.appendChild(built.element);
		// The right column hid the element when the view group's tab closed. Hiding also
		// takes it away from screen readers.
		show(built.element);
		// The row exists before focus can arrive: Run and Debug focuses its start control.
		this.createActionsRow(built.composite, input.getName());
		if (this.isVisible()) {
			this.show();
		}
	}

	override clearInput(): void {
		this.detach();
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (!this.shown || !positronHostedViewGroups.isHosted(this.shown.groupId)) {
			return;
		}
		if (visible) {
			this.show();
		} else {
			this.shown.built.composite.setVisible(false);
			positronHostedViewGroups.fireVisibility(this.shown.groupId, false);
		}
	}

	override layout(dimension: Dimension): void {
		this.dimension = dimension;
		if (this.shown && positronHostedViewGroups.isHosted(this.shown.groupId)) {
			this.shown.built.composite.layout(this.viewGroupDimension(dimension));
		}
	}

	override focus(): void {
		super.focus();
		if (this.shown && positronHostedViewGroups.isHosted(this.shown.groupId)) {
			this.shown.built.composite.focus();
		}
	}

	override dispose(): void {
		this.detach();
		super.dispose();
	}

	/** Tells the view group it is on screen and gives it this pane's size. */
	private show(): void {
		if (!this.shown) {
			return;
		}
		// The Terminal asks whether it is visible while it is being shown.
		positronHostedViewGroups.willShow(this.shown.groupId);
		this.shown.built.composite.setVisible(true);
		if (this.dimension) {
			this.shown.built.composite.layout(this.viewGroupDimension(this.dimension));
		}
		positronHostedViewGroups.fireVisibility(this.shown.groupId, true);
	}

	/** The size left for the view group below the row of its actions. */
	private viewGroupDimension(dimension: Dimension): Dimension {
		const rowHeight = this.actionsRowShown ? PositronViewGroupEditorPane.ACTIONS_ROW_HEIGHT : 0;
		return new Dimension(dimension.width, Math.max(0, dimension.height - rowHeight));
	}

	/** Fills the row above the view group with the view group's own actions, and keeps it current. */
	private createActionsRow(composite: PaneComposite, title: string): void {
		const actionsRow = this.actionsRow;
		if (!actionsRow) {
			return;
		}
		const toolBar = this.shownDisposables.add(this.instantiationService.createInstance(WorkbenchToolBar, actionsRow, {
			actionViewItemProvider: (action, options) => composite.getActionViewItem(action, options),
			orientation: ActionsOrientation.HORIZONTAL,
			getKeyBinding: action => this.keybindingService.lookupKeybinding(action.id),
			toggleMenuTitle: localize('positron.newUI.viewGroupMoreActions', "Views and More Actions..."),
		}));
		toolBar.setAriaLabel(localize('positron.newUI.viewGroupActions', "{0} actions", title));
		this.shownDisposables.add(toolBar.actionRunner.onDidRun(e => {
			if (e.error && !isCancellationError(e.error)) {
				this.notificationService.error(e.error);
			}
		}));
		const update = () => {
			const primaryActions = prepareActions(composite.getActions().slice());
			toolBar.context = composite.getActionsContext();
			toolBar.setActions(primaryActions, prepareActions(composite.getSecondaryActions().slice()), composite.getMenuIds());
			const shown = primaryActions.length > 0;
			if (shown !== this.actionsRowShown) {
				this.actionsRowShown = shown;
				actionsRow.classList.toggle('shown', shown);
				if (this.dimension && this.shown?.built.composite === composite && positronHostedViewGroups.isHosted(this.shown.groupId)) {
					composite.layout(this.viewGroupDimension(this.dimension));
				}
			}
		};
		update();
		this.shownDisposables.add(composite.onTitleAreaUpdate(update));
	}

	/** Takes the view group's element out of this pane and tells the view group it is hidden. */
	private detach(): void {
		const shown = this.shown;
		this.shown = undefined;
		this.shownDisposables.clear();
		this.actionsRowShown = false;
		if (this.actionsRow) {
			this.actionsRow.classList.remove('shown');
			clearNode(this.actionsRow);
		}
		if (!shown) {
			return;
		}
		const hosted = positronHostedViewGroups.isHosted(shown.groupId);
		// Another pane shows the view group already, as when its tab went to another editor group.
		if (hosted && shown.built.element.parentElement && shown.built.element.parentElement !== this.container) {
			return;
		}
		// A view group that was released is disposed by the right column. Leave it alone.
		if (hosted) {
			shown.built.composite.setVisible(false);
		}
		if (shown.built.element.parentElement === this.container) {
			shown.built.element.remove();
		}
		positronHostedViewGroups.fireVisibility(shown.groupId, false);
	}
}
