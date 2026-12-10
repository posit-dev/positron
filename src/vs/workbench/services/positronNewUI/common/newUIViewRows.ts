/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { POSITRON_DATA_CONNECTIONS_VIEW_ID } from '../../positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { newUIStorageKey } from './newUIStorageKeys.js';

// The view group ids below are exported from contrib files, which this layer
// cannot import. The tests check them against the real constants.

/** The Explorer view group, titled Files. */
export const FILES_CONTAINER_ID = 'workbench.view.explorer';

/** The Search view group. */
export const SEARCH_CONTAINER_ID = 'workbench.view.search';

/** The Source Control view group. */
export const SCM_CONTAINER_ID = 'workbench.view.scm';

/** The Extensions view group. */
export const EXTENSIONS_CONTAINER_ID = 'workbench.view.extensions';

/** The Remote Explorer view group. */
export const REMOTE_CONTAINER_ID = 'workbench.view.remote';

/** The view groups that have a row at the top of the side bar unless the user hides it, in order. */
export const TOP_ROW_CONTAINER_IDS: readonly string[] = [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID];

/** The view groups that have a Setup item. More and Edit Sidebar leave them out. */
export const SETUP_CONTAINER_IDS: readonly string[] = [POSITRON_DATA_CONNECTIONS_VIEW_ID, REMOTE_CONTAINER_ID, EXTENSIONS_CONTAINER_ID];

/** Where the user's Edit Sidebar choices are kept. New UI keys, in the profile. */
export const HIDDEN_CORE_ROWS_STORAGE_KEY = newUIStorageKey('sidebar.hiddenCoreRows');
export const PINNED_ROWS_STORAGE_KEY = newUIStorageKey('sidebar.pinnedRows');

/** The user's Edit Sidebar choices. */
export interface SidebarRowChoices {
	/** The top row view groups the user unchecked. */
	readonly hiddenCoreIds: readonly string[];
	/** The other view groups the user checked, in the order they were checked. */
	readonly pinnedIds: readonly string[];
}

/** The choices of a user who never opened Edit Sidebar. */
export const DEFAULT_ROW_CHOICES: SidebarRowChoices = { hiddenCoreIds: [], pinnedIds: [] };

/** A side bar view group and whether it has views to show. */
export interface SidebarViewGroup {
	readonly id: string;
	readonly hasViews: boolean;
}

/** Reads a stored list of view group ids. Anything that is not a list of strings reads as empty. */
export function parseStoredRowIds(raw: string | undefined): string[] {
	if (raw === undefined) {
		return [];
	}
	try {
		const value: unknown = JSON.parse(raw);
		return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
	} catch {
		return [];
	}
}

/** The top row view groups that have a row, in order. */
export function coreRowContainerIds(choices: SidebarRowChoices): string[] {
	return TOP_ROW_CONTAINER_IDS.filter(id => !choices.hiddenCoreIds.includes(id));
}

/**
 * The view groups Edit Sidebar lists under Extensions, in the order given:
 * every group with views to show, except the top rows and the groups that
 * have a Setup item.
 */
export function otherViewGroupIds(groups: readonly SidebarViewGroup[]): string[] {
	return groups
		.filter(group => group.hasViews)
		.map(group => group.id)
		.filter(id => !TOP_ROW_CONTAINER_IDS.includes(id) && !SETUP_CONTAINER_IDS.includes(id));
}

/**
 * The checked view groups that have a row, in the order they were checked. A
 * checked group that is missing or has no views has no row.
 */
export function pinnedRowContainerIds(choices: SidebarRowChoices, groups: readonly SidebarViewGroup[]): string[] {
	const available = otherViewGroupIds(groups);
	return choices.pinnedIds.filter((id, index) => available.includes(id) && choices.pinnedIds.indexOf(id) === index);
}

/**
 * The view group the temporary row shows: the active view group, when it has
 * no row of its own. Undefined when there is no active group.
 */
export function temporaryRowContainerId(activeContainerId: string | undefined, choices: SidebarRowChoices, groups: readonly SidebarViewGroup[]): string | undefined {
	if (activeContainerId === undefined) {
		return undefined;
	}
	const hasRow = coreRowContainerIds(choices).includes(activeContainerId) || pinnedRowContainerIds(choices, groups).includes(activeContainerId);
	return hasRow ? undefined : activeContainerId;
}

/** The rows of the card above More, in order. */
export interface SidebarRows {
	/** The top rows the user did not hide. */
	readonly core: readonly string[];
	/** The rows of the view groups the user checked. A divider sits above them. */
	readonly pinned: readonly string[];
	/** The row of the active view group, when it has no other row. */
	readonly temporary: string | undefined;
}

/** Works out the rows of the card from the user's choices and the active view group. */
export function sidebarRows(activeContainerId: string | undefined, choices: SidebarRowChoices, groups: readonly SidebarViewGroup[]): SidebarRows {
	return {
		core: coreRowContainerIds(choices),
		pinned: pinnedRowContainerIds(choices, groups),
		temporary: temporaryRowContainerId(activeContainerId, choices, groups),
	};
}

/** What More lists, in order. */
export interface MoreMenuGroups {
	/** The top row view groups the user hid. */
	readonly core: readonly string[];
	/** The other view groups that have no row from Edit Sidebar. */
	readonly others: readonly string[];
}

/** Works out what More lists from the user's choices. */
export function moreMenuGroups(choices: SidebarRowChoices, groups: readonly SidebarViewGroup[]): MoreMenuGroups {
	const pinned = pinnedRowContainerIds(choices, groups);
	return {
		core: TOP_ROW_CONTAINER_IDS.filter(id => choices.hiddenCoreIds.includes(id)),
		others: otherViewGroupIds(groups).filter(id => !pinned.includes(id)),
	};
}

/**
 * The choices after the user checks or unchecks a view group in Edit Sidebar.
 * A top row view group moves in or out of the hidden list, and any other
 * group moves in or out of the checked list.
 */
export function withRowShown(choices: SidebarRowChoices, containerId: string, shown: boolean): SidebarRowChoices {
	if (TOP_ROW_CONTAINER_IDS.includes(containerId)) {
		const hiddenCoreIds = choices.hiddenCoreIds.filter(id => id !== containerId);
		return { ...choices, hiddenCoreIds: shown ? hiddenCoreIds : [...hiddenCoreIds, containerId] };
	}
	const pinnedIds = choices.pinnedIds.filter(id => id !== containerId);
	return { ...choices, pinnedIds: shown ? [...pinnedIds, containerId] : pinnedIds };
}
