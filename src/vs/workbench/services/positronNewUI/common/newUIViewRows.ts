/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { POSITRON_DATA_CONNECTIONS_VIEW_ID } from '../../positronDataConnections/common/interfaces/positronDataConnectionsService.js';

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

/** The view groups that always have a row at the top of the side bar, in order. */
export const TOP_ROW_CONTAINER_IDS: readonly string[] = [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID];

/** The view groups that have a Setup row. More leaves them out. */
export const SETUP_CONTAINER_IDS: readonly string[] = [POSITRON_DATA_CONNECTIONS_VIEW_ID, REMOTE_CONTAINER_ID, EXTENSIONS_CONTAINER_ID];

/**
 * The view group the temporary row shows: the active view group, when it has
 * no top row of its own. Undefined when there is no active group.
 */
export function temporaryRowContainerId(activeContainerId: string | undefined): string | undefined {
	return activeContainerId !== undefined && !TOP_ROW_CONTAINER_IDS.includes(activeContainerId) ? activeContainerId : undefined;
}

/** The view groups that have a row, in order: the top rows, then the temporary row. */
export function viewRowContainerIds(activeContainerId: string | undefined): string[] {
	const temporary = temporaryRowContainerId(activeContainerId);
	return temporary === undefined ? [...TOP_ROW_CONTAINER_IDS] : [...TOP_ROW_CONTAINER_IDS, temporary];
}

/**
 * The view groups More lists, in the order given: every group with views to
 * show, except the top rows and the groups that have a Setup row.
 */
export function moreMenuContainerIds(containers: readonly { readonly id: string; readonly hasViews: boolean }[]): string[] {
	return containers
		.filter(container => container.hasViews)
		.map(container => container.id)
		.filter(id => !TOP_ROW_CONTAINER_IDS.includes(id) && !SETUP_CONTAINER_IDS.includes(id));
}
