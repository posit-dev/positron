/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Lists the right column tabs to try to show, best first, when the column starts or is shown
 * again. The tab that was last active comes first if the user left it open, then the other open
 * tabs in row order. A view group the user closed is never in the list.
 * @param lastActiveId The id of the view group the column last showed, if known.
 * @param openTabIds The ids of the view groups with an open tab, in row order.
 */
export function rightColumnTabsToRestore(lastActiveId: string | undefined, openTabIds: readonly string[]): string[] {
	if (lastActiveId === undefined || !openTabIds.includes(lastActiveId)) {
		return [...openTabIds];
	}
	return [lastActiveId, ...openTabIds.filter(id => id !== lastActiveId)];
}
