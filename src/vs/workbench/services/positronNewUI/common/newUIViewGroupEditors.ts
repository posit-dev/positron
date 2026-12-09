/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { PACKAGES_CONTAINER_ID, TESTING_CONTAINER_ID } from './newUIViewGroups.js';

// The ids below are exported from contrib files, which this layer cannot
// import. The tests check them against the real constants.

/** The Session view group. */
export const SESSION_CONTAINER_ID = 'workbench.panel.positronSession';

/** The History view group. */
export const HISTORY_CONTAINER_ID = 'workbench.panel.positronHistory';

/** The Help view group. */
export const HELP_CONTAINER_ID = 'workbench.panel.positronHelp';

/** The Plots view group. */
export const PLOTS_CONTAINER_ID = 'workbench.panel.positronPlotsContainer';

/** The Viewer view group. */
export const VIEWER_CONTAINER_ID = 'workbench.panel.positronPreview';

/** The Problems view group. */
export const PROBLEMS_CONTAINER_ID = 'workbench.panel.markers';

/** The Output view group. */
export const OUTPUT_CONTAINER_ID = 'workbench.panel.output';

/** The Debug Console view group. */
export const DEBUG_CONSOLE_CONTAINER_ID = 'workbench.panel.repl';

/** The Ports view group. */
export const PORTS_CONTAINER_ID = '~remote.forwardedPortsContainer';

/** The Terminal view group. Upstream has its own way to show a terminal in an editor tab. */
export const TERMINAL_CONTAINER_ID = 'terminal';

/**
 * The view groups that can show in an editor tab. Each one was checked there
 * by hand. These stay off the list:
 * - Terminal and Chat: upstream gives each its own editor form.
 * - Console: not checked yet.
 * - Outline and Timeline: they show the active editor's file, and in an
 *   editor tab they are the active editor.
 * - Run and Debug: its start control is drawn by the right column, not by
 *   the view group.
 * - View groups from extensions: none was available to check.
 */
export const EDITOR_TAB_VIEW_GROUP_IDS: readonly string[] = [
	SESSION_CONTAINER_ID,
	HISTORY_CONTAINER_ID,
	HELP_CONTAINER_ID,
	PLOTS_CONTAINER_ID,
	VIEWER_CONTAINER_ID,
	PROBLEMS_CONTAINER_ID,
	OUTPUT_CONTAINER_ID,
	DEBUG_CONSOLE_CONTAINER_ID,
	PORTS_CONTAINER_ID,
	PACKAGES_CONTAINER_ID,
	TESTING_CONTAINER_ID,
];

/** The id of the command that moves a right column view group to an editor tab. */
export const MOVE_VIEW_GROUP_TO_EDITOR_COMMAND_ID = 'positron.newUI.moveViewGroupToEditor';

/** The id of the command that moves a view group from its editor tab back to the right column. */
export const MOVE_VIEW_GROUP_TO_RIGHT_COLUMN_COMMAND_ID = 'positron.newUI.moveViewGroupToRightColumn';

/** The scheme of the resource that names a view group's editor tab. */
export const VIEW_GROUP_EDITOR_SCHEME = 'positron-view-group';

/**
 * Whether a view group can show in an editor tab: only with the New UI on,
 * and only the view groups on the list.
 */
export function canViewGroupShowInEditorTab(newUI: boolean, groupId: string): boolean {
	return newUI && EDITOR_TAB_VIEW_GROUP_IDS.includes(groupId);
}

/** The storage key that remembers which editor groups held only view group tabs. Workspace scope. */
export const VIEW_ONLY_EDITOR_GROUPS_KEY = 'workbench.positronNewUI.viewOnlyEditorGroups';

/** What is remembered about the editor groups that held only view group tabs. */
export interface ViewOnlyEditorGroups {
	/** The ids of the editor groups whose tabs were all view group tabs. */
	readonly groupIds: readonly number[];
	/** How many editor groups there were. */
	readonly groupCount: number;
}

/** An editor group, as the two functions below need it. */
export interface EditorGroupSummary {
	readonly id: number;
	/** How many tabs the editor group has. */
	readonly tabCount: number;
	/** How many of them are view group tabs. */
	readonly viewGroupTabCount: number;
}

/** Works out what to remember from the editor groups as they are now. */
export function viewOnlyEditorGroups(groups: readonly EditorGroupSummary[]): ViewOnlyEditorGroups {
	return {
		groupIds: groups.filter(group => group.tabCount > 0 && group.viewGroupTabCount === group.tabCount).map(group => group.id),
		groupCount: groups.length,
	};
}

/** Reads the remembered value. Undefined when there is none or it is not in the expected form. */
export function parseViewOnlyEditorGroups(raw: string | undefined): ViewOnlyEditorGroups | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const value = JSON.parse(raw);
		if (Array.isArray(value?.groupIds) && value.groupIds.every((id: unknown) => typeof id === 'number') && typeof value.groupCount === 'number') {
			return { groupIds: value.groupIds, groupCount: value.groupCount };
		}
	} catch {
		// Not JSON. Treat it as absent.
	}
	return undefined;
}

/**
 * The editor groups to remove after a restart. A view group tab is not saved
 * with the editor layout, so an editor group that held only such tabs comes
 * back empty. It is removed when it is on the remembered list, is empty, and
 * is not the only editor group. When the number of editor groups changed
 * since the list was written, the list is stale and nothing is removed.
 */
export function editorGroupsToRemove(remembered: ViewOnlyEditorGroups | undefined, restored: readonly EditorGroupSummary[]): number[] {
	if (!remembered || remembered.groupCount !== restored.length) {
		return [];
	}
	const remove = restored.filter(group => group.tabCount === 0 && remembered.groupIds.includes(group.id)).map(group => group.id);
	// The last editor group always stays.
	return remove.length === restored.length ? remove.slice(1) : remove;
}

/** The storage key that remembers which view groups are in editor tabs. Workspace scope. Used only with the New UI on. */
export const HOSTED_VIEW_GROUPS_KEY = 'workbench.positronNewUI.hostedViewGroups';

/** Where a view group's editor tab is. */
export interface HostedViewGroupEntry {
	/** The view group. */
	readonly groupId: string;
	/** The editor group that holds the tab. */
	readonly editorGroupId: number;
	/** The tab's position in its editor group. */
	readonly index: number;
	/** Whether the tab is the one its editor group shows. */
	readonly active: boolean;
}

/** Reads the remembered editor tabs of view groups. Empty when there are none or the value is not in the expected form. */
export function parseHostedViewGroups(raw: string | undefined): HostedViewGroupEntry[] {
	if (!raw) {
		return [];
	}
	try {
		const value = JSON.parse(raw);
		if (Array.isArray(value)) {
			return value
				.filter(entry => typeof entry?.groupId === 'string' && typeof entry.editorGroupId === 'number' && typeof entry.index === 'number' && typeof entry.active === 'boolean')
				.map(({ groupId, editorGroupId, index, active }) => ({ groupId, editorGroupId, index, active }));
		}
	} catch {
		// Not JSON. Treat it as absent.
	}
	return [];
}

/**
 * The view group editor tabs to open again after a restart, in the order to
 * open them. Tabs open from left to right within an editor group, so that
 * each one lands on its old position. A view group that can no longer show
 * in an editor tab is left out, and so is a second entry for one view group.
 */
export function hostedViewGroupsToRestore(newUI: boolean, remembered: readonly HostedViewGroupEntry[]): HostedViewGroupEntry[] {
	const seen = new Set<string>();
	return remembered
		.filter(entry => {
			if (!canViewGroupShowInEditorTab(newUI, entry.groupId) || seen.has(entry.groupId)) {
				return false;
			}
			seen.add(entry.groupId);
			return true;
		})
		.sort((a, b) => a.editorGroupId - b.editorGroupId || a.index - b.index);
}
