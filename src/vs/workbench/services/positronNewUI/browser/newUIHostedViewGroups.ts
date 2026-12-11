/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { PaneComposite } from '../../../browser/panecomposite.js';
import { IEditorGroup } from '../../editor/common/editorGroupsService.js';

/** A right column view group's content, built and ready to be put into a parent element. */
export interface IPositronBuiltViewGroup {
	readonly composite: PaneComposite;
	readonly element: HTMLElement;
}

/**
 * What the right column does for the code that shows its view groups in
 * editor tabs. The right column sets this when it is created with the New UI
 * on.
 */
export interface IPositronViewGroupSource {
	/** The view group ids the right column knows. */
	groupIds(): string[];
	/**
	 * Builds a view group's content if it is not built yet. It does not make
	 * the view group the active tab. Undefined if the right column has no
	 * such view group.
	 */
	build(groupId: string): IPositronBuiltViewGroup | undefined;
	/** Closes the view group's tab, if it has one. The next tab or the views list shows. */
	closeTab(groupId: string): void;
	/** Opens the view group as a right column tab. */
	open(groupId: string, focus: boolean): Promise<PaneComposite | undefined>;
}

/** Where a view group's editor tab opens, when it is put back after a restart. */
export interface IPositronViewGroupTabPlacement {
	/** The tab's position in its editor group. */
	readonly index: number;
	/** Whether the tab becomes the one its editor group shows. */
	readonly active: boolean;
}

/**
 * What the code that shows view groups in editor tabs does for the parts and
 * the views service. It is set when the first view group moves to an editor
 * tab.
 */
export interface IPositronViewGroupHost {
	/** Whether the view group can show in an editor tab. */
	canMoveToEditor(groupId: string): boolean;
	/**
	 * Moves a view group from the right column into an editor tab and focuses it.
	 * @param editorGroup The editor group to open the tab in. The active one by default.
	 * @param placement Puts the tab at a known position without moving focus. Used after a restart.
	 * @param index The tab's position in the editor group, when the user chose one. Last by default.
	 */
	moveToEditor(groupId: string, editorGroup?: IEditorGroup, placement?: IPositronViewGroupTabPlacement, index?: number): Promise<boolean>;
	/** Whether the view group is in an editor tab now. */
	isHosted(groupId: string): boolean;
	/**
	 * Shows the view group's editor tab. Without focus, the tab stays behind
	 * a file that is in front in the same editor group. Resolves when the tab
	 * shows, or at once when it stays behind.
	 */
	reveal(groupId: string, focus: boolean): Promise<void>;
	/** Closes the view group's editor tab. The view group ends up closed. */
	close(groupId: string): void;
	/**
	 * Takes the view group's element out of its editor tab at once and closes
	 * the tab. The right column calls this just before it disposes a view
	 * group that was removed.
	 */
	release(groupId: string): void;
}

/**
 * Connects the right column with the code that shows its view groups in
 * editor tabs. The parts cannot take that code as a service: the service
 * that creates the parts would then depend on a service that depends on it.
 *
 * With the New UI off, nothing sets `source` or `host`, so every question
 * here answers "not hosted".
 */
class PositronHostedViewGroups {
	source: IPositronViewGroupSource | undefined;
	host: IPositronViewGroupHost | undefined;
	/** The hosted view groups whose editor tab is the visible tab of its editor group. */
	private readonly visibleIds = new Set<string>();

	private readonly _onDidChangeVisibility = new Emitter<{ readonly groupId: string; readonly visible: boolean }>();
	/** Fires when a hosted view group's editor tab shows or hides. */
	readonly onDidChangeVisibility: Event<{ readonly groupId: string; readonly visible: boolean }> = this._onDidChangeVisibility.event;

	isHosted(groupId: string): boolean {
		return this.host?.isHosted(groupId) ?? false;
	}

	/** Whether the view group's editor tab is the visible tab of its editor group. */
	isVisible(groupId: string): boolean {
		return this.isHosted(groupId) && this.visibleIds.has(groupId);
	}

	/**
	 * Records that a view group's editor tab is about to show. The Terminal
	 * asks whether it is visible while it is being shown, and draws nothing
	 * if the answer is no.
	 */
	willShow(groupId: string): void {
		this.visibleIds.add(groupId);
	}

	/** Forgets whether a view group was visible. Called when it leaves its editor tab. */
	forget(groupId: string): void {
		this.visibleIds.delete(groupId);
	}

	canMoveToEditor(groupId: string): boolean {
		return this.host?.canMoveToEditor(groupId) ?? false;
	}

	fireVisibility(groupId: string, visible: boolean): void {
		if (visible) {
			this.visibleIds.add(groupId);
		} else {
			this.visibleIds.delete(groupId);
		}
		this._onDidChangeVisibility.fire({ groupId, visible });
	}
}

export const positronHostedViewGroups = new PositronHostedViewGroups();
