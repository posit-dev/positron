/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { POSITRON_DATA_CONNECTIONS_VIEW_ID } from '../../positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { DEBUG_CONSOLE_CONTAINER_ID, HELP_CONTAINER_ID, HISTORY_CONTAINER_ID, OUTPUT_CONTAINER_ID, PLOTS_CONTAINER_ID, PORTS_CONTAINER_ID, PROBLEMS_CONTAINER_ID, SESSION_CONTAINER_ID, VIEWER_CONTAINER_ID } from './newUIViewGroupEditors.js';
import { DEBUG_CONTAINER_ID, PACKAGES_CONTAINER_ID, POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID, TESTING_CONTAINER_ID } from './newUIViewGroups.js';

// The ids below are exported from contrib files and extensions, which this
// layer cannot import. The tests check the ones they can import against the
// real constants.

/** The Files view group. */
export const FILES_CONTAINER_ID = 'workbench.view.explorer';

/** The Search view group. */
export const SEARCH_CONTAINER_ID = 'workbench.view.search';

/** The Source Control view group. */
export const SCM_CONTAINER_ID = 'workbench.view.scm';

/** The Console view group. */
export const CONSOLE_CONTAINER_ID = 'workbench.panel.positronConsole';

/** The Terminal view group. */
export const TERMINAL_CONTAINER_ID = 'terminal';

/** The Test Results view group. */
export const TEST_RESULTS_CONTAINER_ID = 'workbench.panel.testResults';

/** The Refactor Preview view group. */
export const REFACTOR_PREVIEW_CONTAINER_ID = 'refactorPreview';

/** Posit Assistant's view group. Posit Assistant is an extension. */
export const POSIT_ASSISTANT_CONTAINER_ID = 'workbench.view.extension.posit-assistant';

/** Posit Publisher's view groups. Posit Publisher is an extension. */
export const POSIT_PUBLISHER_CONTAINER_ID = 'workbench.view.extension.posit-publisher';
export const POSIT_PUBLISHER_LOGS_CONTAINER_ID = 'workbench.view.extension.posit-publisher-logs';

/** A group of the Views menu and of the right column's views list. */
export type ViewsMenuGroupId = 'project' | 'runCode' | 'dataAndResults' | 'findAndFixProblems' | 'assistant' | 'getHelp' | 'share' | 'other' | 'fromExtensions';

/**
 * The view groups each menu group lists, in the order it lists them. A view group that is not
 * here goes to "From Extensions" when an extension adds it, and to "Other" when Positron does.
 */
const MENU_GROUPS: ReadonlyArray<{ readonly id: ViewsMenuGroupId; readonly viewGroupIds: readonly string[] }> = [
	{ id: 'project', viewGroupIds: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID, POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID, PACKAGES_CONTAINER_ID, REFACTOR_PREVIEW_CONTAINER_ID] },
	{ id: 'runCode', viewGroupIds: [CONSOLE_CONTAINER_ID, TERMINAL_CONTAINER_ID, HISTORY_CONTAINER_ID, PORTS_CONTAINER_ID] },
	{ id: 'dataAndResults', viewGroupIds: [SESSION_CONTAINER_ID, PLOTS_CONTAINER_ID, VIEWER_CONTAINER_ID, POSITRON_DATA_CONNECTIONS_VIEW_ID] },
	{ id: 'findAndFixProblems', viewGroupIds: [PROBLEMS_CONTAINER_ID, OUTPUT_CONTAINER_ID, DEBUG_CONTAINER_ID, DEBUG_CONSOLE_CONTAINER_ID, TESTING_CONTAINER_ID, TEST_RESULTS_CONTAINER_ID] },
	{ id: 'assistant', viewGroupIds: [POSIT_ASSISTANT_CONTAINER_ID] },
	{ id: 'getHelp', viewGroupIds: [HELP_CONTAINER_ID] },
	{ id: 'share', viewGroupIds: [POSIT_PUBLISHER_CONTAINER_ID, POSIT_PUBLISHER_LOGS_CONTAINER_ID] },
	{ id: 'other', viewGroupIds: [] },
	{ id: 'fromExtensions', viewGroupIds: [] },
];

/** The label of a menu group. */
export function viewsMenuGroupLabel(id: ViewsMenuGroupId): string {
	switch (id) {
		case 'project': return localize('positron.newUI.viewsMenu.project', "Project");
		case 'runCode': return localize('positron.newUI.viewsMenu.runCode', "Run Code");
		case 'dataAndResults': return localize('positron.newUI.viewsMenu.dataAndResults', "Data and Results");
		case 'findAndFixProblems': return localize('positron.newUI.viewsMenu.findAndFixProblems', "Find and Fix Problems");
		case 'assistant': return localize('positron.newUI.viewsMenu.assistant', "Assistant");
		case 'getHelp': return localize('positron.newUI.viewsMenu.getHelp', "Get Help");
		case 'share': return localize('positron.newUI.viewsMenu.share', "Share");
		case 'other': return localize('positron.newUI.viewsMenu.other', "Other");
		case 'fromExtensions': return localize('positron.newUI.viewsMenu.fromExtensions', "From Extensions");
	}
}

/** A view group the menu can list. */
export interface ViewsMenuItem {
	readonly id: string;
	readonly title: string;
	/** Whether an extension adds the view group. */
	readonly fromExtension: boolean;
}

/** One group of the menu, with its items in order. */
export interface ViewsMenuGroup<T extends ViewsMenuItem> {
	readonly id: ViewsMenuGroupId;
	readonly label: string;
	readonly items: readonly T[];
}

/**
 * Sorts view groups into the menu's groups. A group lists its known view groups in a fixed order,
 * so the menu does not reorder as tabs move, then any others by title. Groups with no items are
 * left out.
 * @param items The view groups that have views to show.
 * @param aiEnabled Whether AI features are on. Posit Assistant is left out while they are off.
 */
export function groupViewsMenuItems<T extends ViewsMenuItem>(items: readonly T[], aiEnabled: boolean): ViewsMenuGroup<T>[] {
	const shown = items.filter(item => aiEnabled || item.id !== POSIT_ASSISTANT_CONTAINER_ID);
	const groupOf = (item: T): ViewsMenuGroupId =>
		MENU_GROUPS.find(group => group.viewGroupIds.includes(item.id))?.id ?? (item.fromExtension ? 'fromExtensions' : 'other');
	const result: ViewsMenuGroup<T>[] = [];
	for (const group of MENU_GROUPS) {
		const place = (item: T) => {
			const index = group.viewGroupIds.indexOf(item.id);
			return index === -1 ? group.viewGroupIds.length : index;
		};
		const groupItems = shown
			.filter(item => groupOf(item) === group.id)
			.sort((a, b) => place(a) - place(b) || a.title.localeCompare(b.title));
		if (groupItems.length > 0) {
			result.push({ id: group.id, label: viewsMenuGroupLabel(group.id), items: groupItems });
		}
	}
	return result;
}
