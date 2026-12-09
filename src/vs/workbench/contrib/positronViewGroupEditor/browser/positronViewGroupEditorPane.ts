/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronViewGroupEditor.css';
import { $, append, Dimension, show } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IPositronBuiltViewGroup, positronHostedViewGroups } from '../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { PositronViewGroupEditorInput } from './positronViewGroupEditorInput.js';
import { IPositronViewGroupEditorService } from './positronViewGroupEditorService.js';

/**
 * The editor pane that shows a right column view group in an editor tab. It
 * gives the view group's element a parent, and passes on size, visibility,
 * and focus. The right column still owns the view group.
 */
export class PositronViewGroupEditorPane extends EditorPane {
	private container: HTMLElement | undefined;
	private dimension: Dimension | undefined;
	/** The view group this pane holds now. */
	private shown: { readonly groupId: string; readonly built: IPositronBuiltViewGroup } | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IPositronViewGroupEditorService private readonly viewGroupEditorService: IPositronViewGroupEditorService,
	) {
		super(PositronViewGroupEditorInput.EDITOR_ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		// Pane header styles apply only inside a part's content, which carries these classes.
		// The element is a child of the editor's own element, so that the style that hides
		// the right column can be turned off for it without touching how an editor tab hides.
		this.container = append(parent, $('.positron-view-group-editor.part.auxiliarybar'));
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || !(input instanceof PositronViewGroupEditorInput)) {
			return;
		}
		this.detach();
		// A view group does not show in a floating window. It goes back to the right column.
		if (this.group.windowId !== mainWindow.vscodeWindowId) {
			status(localize('positron.newUI.viewGroupNotInNewWindow', "{0} cannot show in a separate window. It moved back to the right column.", input.getName()));
			void this.viewGroupEditorService.moveToRightColumn(input.groupId);
			return;
		}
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
			this.shown.built.composite.layout(dimension);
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
		this.shown.built.composite.setVisible(true);
		if (this.dimension) {
			this.shown.built.composite.layout(this.dimension);
		}
		positronHostedViewGroups.fireVisibility(this.shown.groupId, true);
	}

	/** Takes the view group's element out of this pane and tells the view group it is hidden. */
	private detach(): void {
		const shown = this.shown;
		this.shown = undefined;
		if (!shown) {
			return;
		}
		// A view group that was released is disposed by the right column. Leave it alone.
		if (positronHostedViewGroups.isHosted(shown.groupId)) {
			shown.built.composite.setVisible(false);
		}
		if (shown.built.element.parentElement === this.container) {
			shown.built.element.remove();
		}
		positronHostedViewGroups.fireVisibility(shown.groupId, false);
	}
}
