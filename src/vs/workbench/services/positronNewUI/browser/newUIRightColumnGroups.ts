/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { PositronRightColumnDropZone } from '../../../browser/parts/auxiliarybar/positronRightColumnGroupsModel.js';

/** A place in the right column's tab groups where a dragged tab can land. */
export interface IPositronRightColumnDropTarget {
	/** The group under the pointer. */
	readonly groupId: number;
	/** Where in that group the tab lands. */
	readonly zone: PositronRightColumnDropZone;
}

/**
 * What the right column's tab groups do for the views service. The right
 * column sets this when it creates its groups with the New UI on.
 */
export interface IPositronRightColumnGroupsHost {
	/** Whether a group holds the view group's tab. */
	isGrouped(groupId: string): boolean;
	/** Closes the view group's tab in its group. */
	close(groupId: string): void;
	/**
	 * Moves the shown tab of the last focused group into a new group below it or to its right.
	 * @returns Whether a new group was made.
	 */
	split(direction: 'down' | 'right'): boolean;
	/**
	 * Puts every tab in one group, the last focused one.
	 * @returns Whether there was more than one group.
	 */
	joinAll(): boolean;
	/**
	 * Closes the tab that has keyboard focus.
	 * @returns Whether a tab closed.
	 */
	closeFocusedTab(): boolean;
	/** The group and zone under a point on the screen, in client coordinates. */
	dropTargetAt(clientX: number, clientY: number): IPositronRightColumnDropTarget | undefined;
	/** Shows where a dragged tab will land, or hides that when the target is undefined. */
	showDropFeedback(target: IPositronRightColumnDropTarget | undefined): void;
	/**
	 * Gives a view group a tab at a drop target, moving its tab if it has one.
	 * @returns Whether the view group has a tab there now.
	 */
	openAt(viewGroupId: string, target: IPositronRightColumnDropTarget): boolean;
}

/**
 * Tells the views service which right column view groups are on screen in a
 * tab group. With tab groups, the right column has no single active view
 * group, so the views service cannot ask the part.
 *
 * This is separate from `positronHostedViewGroups`, which is about view
 * groups shown outside the right column, in editor tabs. With the New UI off,
 * nothing sets `host`, so every question here answers "not grouped".
 */
class PositronRightColumnGroups {
	host: IPositronRightColumnGroupsHost | undefined;
	/** The grouped view groups that are the shown tab of a group in a visible right column. */
	private readonly visibleIds = new Set<string>();

	private readonly _onDidChangeVisibility = new Emitter<{ readonly groupId: string; readonly visible: boolean }>();
	/** Fires when a grouped view group comes on screen or leaves it. */
	readonly onDidChangeVisibility: Event<{ readonly groupId: string; readonly visible: boolean }> = this._onDidChangeVisibility.event;

	isGrouped(groupId: string): boolean {
		return this.host?.isGrouped(groupId) ?? false;
	}

	/** Whether the view group is the shown tab of its group, in a visible right column. */
	isVisible(groupId: string): boolean {
		return this.isGrouped(groupId) && this.visibleIds.has(groupId);
	}

	/** The view groups on screen in a group. */
	visibleGroupIds(): string[] {
		return [...this.visibleIds].filter(id => this.isGrouped(id));
	}

	/**
	 * Records that a view group is about to come on screen. The Terminal asks
	 * whether it is visible while it is being shown, and draws nothing if the
	 * answer is no.
	 */
	willShow(groupId: string): void {
		this.visibleIds.add(groupId);
	}

	fireVisibility(groupId: string, visible: boolean): void {
		const changed = visible !== this.visibleIds.has(groupId) || visible;
		if (visible) {
			this.visibleIds.add(groupId);
		} else {
			this.visibleIds.delete(groupId);
		}
		if (changed) {
			this._onDidChangeVisibility.fire({ groupId, visible });
		}
	}
}

export const positronRightColumnGroups = new PositronRightColumnGroups();
