/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { positronTabAfterClose } from '../positronTabClose.js';

/** One tab group in the right column: its view group ids in tab order, and the one it shows. */
export interface IPositronRightColumnGroupState {
	readonly id: number;
	readonly tabs: readonly string[];
	readonly shown: string | undefined;
}

/** Where a tab ended up after a change, so the grid can update the screen and move focus. */
export interface IPositronRightColumnTabResult {
	/** The group that holds the tab now. */
	readonly groupId: number;
	/** Groups the change left with no tabs, which the grid removes. */
	readonly emptiedGroupIds: readonly number[];
}

/** What closing a tab changed. */
export interface IPositronRightColumnCloseResult {
	/** The group the tab was in. Undefined if no group had the tab. */
	readonly groupId: number | undefined;
	/** The tab the group shows now. Undefined if the group has no tabs left. */
	readonly nextShown: string | undefined;
	/** Whether the group was removed because it had no tabs left. The last group is never removed. */
	readonly groupRemoved: boolean;
}

/**
 * Where a dragged tab lands in a group: in the tab row at an index, in the middle of
 * the group, or on one of its edges, which makes a new group on that side.
 */
export type PositronRightColumnDropZone =
	| { readonly kind: 'tabs'; readonly index: number }
	| { readonly kind: 'center' }
	| { readonly kind: 'edge'; readonly side: 'up' | 'down' | 'left' | 'right' };

/**
 * Picks the drop zone for a point in a group's body. The outer quarter on each side
 * is an edge, and the rest is the middle.
 * @param x The point's distance from the body's left edge, as a fraction of its width.
 * @param y The point's distance from the body's top edge, as a fraction of its height.
 */
export function positronRightColumnBodyZone(x: number, y: number): PositronRightColumnDropZone {
	const edges = [
		{ side: 'left' as const, distance: x },
		{ side: 'right' as const, distance: 1 - x },
		{ side: 'up' as const, distance: y },
		{ side: 'down' as const, distance: 1 - y },
	].filter(edge => edge.distance < 0.25).sort((a, b) => a.distance - b.distance);
	return edges.length ? { kind: 'edge', side: edges[0].side } : { kind: 'center' };
}

/**
 * The right column's tab groups, without the screen: which group holds which
 * view group, the order of the tabs in each group, the tab each group shows,
 * and the group the user focused last. A view group is in one group at most.
 * There is always at least one group.
 */
export class PositronRightColumnGroupsModel {
	private groups: { id: number; tabs: string[]; shown: string | undefined }[] = [];
	private nextGroupId = 1;
	private lastFocusedId: number;

	constructor() {
		this.lastFocusedId = this.addGroup().id;
	}

	/** The groups, in the order they were made. */
	getGroups(): readonly IPositronRightColumnGroupState[] {
		return this.groups.map(group => ({ id: group.id, tabs: [...group.tabs], shown: group.shown }));
	}

	getGroup(groupId: number): IPositronRightColumnGroupState | undefined {
		const group = this.groups.find(g => g.id === groupId);
		return group ? { id: group.id, tabs: [...group.tabs], shown: group.shown } : undefined;
	}

	/** The group that holds a view group's tab. */
	findGroupOf(viewGroupId: string): number | undefined {
		return this.groups.find(group => group.tabs.includes(viewGroupId))?.id;
	}

	/** Every tab in every group. */
	allTabs(): string[] {
		return this.groups.flatMap(group => group.tabs);
	}

	/** Whether no group has a tab. */
	isEmpty(): boolean {
		return this.groups.every(group => group.tabs.length === 0);
	}

	get lastFocusedGroupId(): number {
		return this.lastFocusedId;
	}

	/** Records the group the user focused last. Ignores a group that does not exist. */
	setLastFocused(groupId: number): void {
		if (this.groups.some(group => group.id === groupId)) {
			this.lastFocusedId = groupId;
		}
	}

	/** Makes a new group with no tabs and returns its id. */
	addGroup(): IPositronRightColumnGroupState {
		const group = { id: this.nextGroupId++, tabs: [], shown: undefined };
		this.groups.push(group);
		return { id: group.id, tabs: [], shown: undefined };
	}

	/**
	 * Adds a tab to a group and shows it. If another group holds the tab, it moves.
	 * @param index The tab's position in the group. Last by default.
	 * @param show Whether the group shows the tab. A group that shows no tab shows it anyway.
	 */
	addTab(viewGroupId: string, groupId: number, index?: number, show = true): IPositronRightColumnTabResult {
		const target = this.groups.find(group => group.id === groupId);
		if (!target) {
			throw new Error(`No right column group ${groupId}`);
		}
		const emptiedGroupIds: number[] = [];
		const source = this.groups.find(group => group.tabs.includes(viewGroupId));
		if (source && source !== target) {
			this.removeFrom(source, viewGroupId);
			if (source.tabs.length === 0) {
				emptiedGroupIds.push(source.id);
			}
		} else if (source === target) {
			target.tabs.splice(target.tabs.indexOf(viewGroupId), 1);
		}
		const position = index === undefined ? target.tabs.length : Math.max(0, Math.min(index, target.tabs.length));
		target.tabs.splice(position, 0, viewGroupId);
		if (show || target.shown === undefined) {
			target.shown = viewGroupId;
		}
		for (const id of emptiedGroupIds) {
			this.removeGroupIfAllowed(id);
		}
		return { groupId: target.id, emptiedGroupIds };
	}

	/** Makes a tab the one its group shows. Returns its group, or undefined if no group holds it. */
	showTab(viewGroupId: string): number | undefined {
		const group = this.groups.find(g => g.tabs.includes(viewGroupId));
		if (group) {
			group.shown = viewGroupId;
		}
		return group?.id;
	}

	/**
	 * Removes a tab. Its group then shows the neighbor tab that `nextTab` picks. A
	 * group left with no tabs is removed, unless it is the only group.
	 */
	closeTab(viewGroupId: string): IPositronRightColumnCloseResult {
		const group = this.groups.find(g => g.tabs.includes(viewGroupId));
		if (!group) {
			return { groupId: undefined, nextShown: undefined, groupRemoved: false };
		}
		this.removeFrom(group, viewGroupId);
		const groupRemoved = group.tabs.length === 0 && this.removeGroupIfAllowed(group.id);
		return { groupId: group.id, nextShown: group.shown, groupRemoved };
	}

	/** Removes a group and its tabs. The last group stays, with no tabs. */
	removeGroup(groupId: number): boolean {
		const group = this.groups.find(g => g.id === groupId);
		if (!group) {
			return false;
		}
		group.tabs = [];
		group.shown = undefined;
		return this.removeGroupIfAllowed(groupId);
	}

	/** Puts every tab in one group, the last focused one, keeping the order of the groups. */
	joinAll(): number {
		const target = this.groups.find(g => g.id === this.lastFocusedId) ?? this.groups[0];
		const shown = target.shown;
		target.tabs = this.groups.flatMap(group => group.tabs);
		target.shown = shown ?? target.tabs[0];
		this.groups = [target];
		return target.id;
	}

	/** Replaces every group. Used when the saved layout is read. */
	restore(groups: readonly { id: number; tabs: readonly string[]; shown: string | undefined }[], lastFocusedId: number | undefined): void {
		const seen = new Set<string>();
		this.groups = groups.map(group => {
			const tabs = group.tabs.filter(tab => !seen.has(tab) && seen.add(tab));
			return { id: group.id, tabs, shown: group.shown && tabs.includes(group.shown) ? group.shown : tabs[0] };
		});
		if (this.groups.length === 0) {
			this.groups.push({ id: 0, tabs: [], shown: undefined });
		}
		this.nextGroupId = Math.max(...this.groups.map(group => group.id)) + 1;
		this.lastFocusedId = lastFocusedId !== undefined && this.groups.some(group => group.id === lastFocusedId) ? lastFocusedId : this.groups[0].id;
	}

	private removeFrom(group: { tabs: string[]; shown: string | undefined }, viewGroupId: string): void {
		const index = group.tabs.indexOf(viewGroupId);
		if (index === -1) {
			return;
		}
		if (group.shown === viewGroupId) {
			group.shown = positronTabAfterClose(group.tabs, viewGroupId);
		}
		group.tabs.splice(index, 1);
	}

	private removeGroupIfAllowed(groupId: number): boolean {
		if (this.groups.length <= 1) {
			return false;
		}
		const index = this.groups.findIndex(g => g.id === groupId);
		if (index === -1) {
			return false;
		}
		this.groups.splice(index, 1);
		if (this.lastFocusedId === groupId) {
			this.lastFocusedId = this.groups[Math.min(index, this.groups.length - 1)].id;
		}
		return true;
	}
}
