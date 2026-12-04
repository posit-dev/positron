/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { reorderCompositeBarItems } from '../../positronCompositeBarReorder.js';

describe('reorderCompositeBarItems', () => {
	const items = [
		{ id: 'a', pinned: true },
		{ id: 'other', pinned: false },
		{ id: 'b', pinned: false },
		{ id: 'c', pinned: true },
	];

	it('puts named items in the given order and leaves other items in their slots', () => {
		expect(reorderCompositeBarItems(items, ['c', 'a', 'b']).map(item => item.id)).toEqual(['c', 'other', 'a', 'b']);
	});

	it('keeps the same item objects, so pin state is kept', () => {
		const result = reorderCompositeBarItems(items, ['c', 'a', 'b']);
		expect(result[0]).toBe(items[3]);
		expect(result).not.toBe(items);
	});

	it('ignores ids with no matching item', () => {
		expect(reorderCompositeBarItems(items, ['missing', 'b', 'a']).map(item => item.id)).toEqual(['b', 'other', 'a', 'c']);
	});
});
