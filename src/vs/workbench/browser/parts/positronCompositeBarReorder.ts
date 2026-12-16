/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Puts the items named in `ids` first, in that order. Items not named follow,
 * in the order they had. Ids with no matching item are ignored. Returns a new
 * array of the same item objects, so each item keeps its `pinned` and
 * `visible` state.
 */
export function reorderCompositeBarItems<T extends { readonly id: string }>(items: readonly T[], ids: readonly string[]): T[] {
	const named = ids
		.map(id => items.find(item => item.id === id))
		.filter((item, index, all): item is T => item !== undefined && all.indexOf(item) === index);
	return [...named, ...items.filter(item => !named.includes(item))];
}
