/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Puts the items named in `ids` in that order. Items not named keep their
 * slots, so cached placeholders and items from other areas stay put. Ids with
 * no matching item are ignored. Returns a new array of the same item objects,
 * so each item keeps its `pinned` and `visible` state.
 */
export function reorderCompositeBarItems<T extends { readonly id: string }>(items: readonly T[], ids: readonly string[]): T[] {
	const rank = new Map(ids.map((id, index) => [id, index]));
	const named = items.filter(item => rank.has(item.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
	let next = 0;
	return items.map(item => rank.has(item.id) ? named[next++] : item);
}
