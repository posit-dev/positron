/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { reorderCompositeBarItems } from '../../positronCompositeBarReorder.js';

describe('reorderCompositeBarItems', () => {
	const items = [
		{ id: 'a', pinned: true, visible: true },
		{ id: 'other', pinned: false, visible: true },
		{ id: 'b', pinned: false, visible: false },
		{ id: 'last', pinned: true, visible: true },
		{ id: 'c', pinned: true, visible: true },
	];

	it('puts named items first in the given order, and keeps the rest in their order after them', () => {
		expect(reorderCompositeBarItems(items, ['c', 'a', 'b']).map(item => item.id)).toEqual(['c', 'a', 'b', 'other', 'last']);
	});

	it('keeps the same item objects, so pinned and visible are kept', () => {
		const result = reorderCompositeBarItems(items, ['c', 'a', 'b']);
		expect(result.slice(0, 3)).toEqual([items[4], items[0], items[2]]);
		expect(result[0]).toBe(items[4]);
		expect(result).not.toBe(items);
	});

	it('ignores ids with no matching item, and repeated ids', () => {
		expect(reorderCompositeBarItems(items, ['missing', 'b', 'b', 'a']).map(item => item.id)).toEqual(['b', 'a', 'other', 'last', 'c']);
	});
});
