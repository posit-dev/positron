/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { maxDragSize, parsePlotDimension, resizeFromDrag } from '../../browser/modalDialogs/plotSizeLimits.js';

describe('plotSizeLimits', () => {
	describe('parsePlotDimension', () => {
		it('rejects empty and non-numeric text as empty', () => {
			expect(parsePlotDimension('')).toEqual({ error: 'empty' });
			expect(parsePlotDimension('   ')).toEqual({ error: 'empty' });
			expect(parsePlotDimension('abc')).toEqual({ error: 'empty' });
		});

		it('accepts 100 to 10000 px, or up to a lower maximum', () => {
			expect(parsePlotDimension('99').error).toBe('tooSmall');
			expect(parsePlotDimension('100')).toEqual({ value: 100 });
			expect(parsePlotDimension('10000')).toEqual({ value: 10000 });
			expect(parsePlotDimension('10001').error).toBe('tooLarge');
			expect(parsePlotDimension('5001', 5000).error).toBe('tooLarge');
		});

		it('floors decimals to whole pixels', () => {
			expect(parsePlotDimension(' 640.9 ')).toEqual({ value: 640 });
		});

		it('rounds a unit with steps to the nearest step, within its own limits', () => {
			// Hundredths of an inch, from 1 to 100 in.
			expect(parsePlotDimension('8.27', 10000, 100, 100)).toEqual({ value: 827 });
			expect(parsePlotDimension('0.99', 10000, 100, 100).error).toBe('tooSmall');
			expect(parsePlotDimension('100.01', 10000, 100, 100).error).toBe('tooLarge');
		});
	});

	describe('maxDragSize', () => {
		it('stays between the minimum size and the maximum', () => {
			expect(maxDragSize({ width: 20000, height: 20000 }, 5000)).toEqual({ width: 5000, height: 5000 });
			expect(maxDragSize({ width: 150, height: 150 })).toEqual({ width: 100, height: 100 });
		});
	});

	describe('resizeFromDrag', () => {
		const max = { width: 1100, height: 700 };

		it('adds the deltas without a ratio', () => {
			expect(resizeFromDrag({ width: 400, height: 200 }, 100, 30, undefined, max)).toEqual({ width: 500, height: 230 });
		});

		it('links the other side to the larger relative change', () => {
			expect(resizeFromDrag({ width: 400, height: 200 }, 100, 0, 2, max)).toEqual({ width: 500, height: 250 });
			expect(resizeFromDrag({ width: 400, height: 200 }, 10, 100, 2, max)).toEqual({ width: 600, height: 300 });
		});

		it('keeps the ratio when clamped at the maximum', () => {
			expect(resizeFromDrag({ width: 400, height: 200 }, 5000, 0, 2, max)).toEqual({ width: 1100, height: 550 });
			expect(resizeFromDrag({ width: 400, height: 400 }, 0, 5000, 1, max)).toEqual({ width: 700, height: 700 });
		});

		it('never goes below 100 px per side', () => {
			expect(resizeFromDrag({ width: 400, height: 200 }, -1000, 0, 2, max)).toEqual({ width: 200, height: 100 });
			expect(resizeFromDrag({ width: 400, height: 200 }, -1000, -1000, undefined, max)).toEqual({ width: 100, height: 100 });
		});
	});
});
