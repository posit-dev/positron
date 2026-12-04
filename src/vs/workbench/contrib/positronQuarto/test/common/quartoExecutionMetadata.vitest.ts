/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mergeExecutionMetadata } from '../../common/quartoExecutionMetadata.js';

describe('mergeExecutionMetadata', () => {
	const layout = { output_width_px: 800, output_pixel_ratio: 2 };

	it('orders layout < figureDefaults < external < cell', () =>
		expect(mergeExecutionMetadata({ layout, figureDefaults: { 'fig-width': 6, 'fig-height': 4 }, external: { 'fig-width': 5 }, cell: { 'fig-width': 3 } }))
			.toEqual({ ...layout, 'fig-width': 3, 'fig-height': 4 }));
	it('a lone cell width keeps the front-matter height', () =>
		expect(mergeExecutionMetadata({ figureDefaults: { 'fig-width': 6, 'fig-height': 4 }, cell: { 'fig-width': 3 } })).toEqual({ 'fig-width': 3, 'fig-height': 4 }));
	it('returns undefined when there is nothing', () => expect(mergeExecutionMetadata({})).toBeUndefined());
	it('passes layout through unchanged', () => expect(mergeExecutionMetadata({ layout })).toEqual(layout));
	it('drops a non-number winner without showing the level below', () =>
		expect(mergeExecutionMetadata({ figureDefaults: { 'fig-width': 6 }, cell: { 'fig-width': '6in' } })).toBeUndefined());
	it.each([['auto'], [null], ['5'], [NaN], [Infinity]])('drops fig sizes of %s from any source', v =>
		expect(mergeExecutionMetadata({ external: { 'fig-width': v, 'fig-height': v, label: 'x' } })).toEqual({ label: 'x' }));
	it('keeps zero and negatives for the kernel to ignore', () =>
		expect(mergeExecutionMetadata({ cell: { 'fig-width': 0, 'fig-height': -3 } })).toEqual({ 'fig-width': 0, 'fig-height': -3 }));
});
