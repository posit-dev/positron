/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { formatTimeLeft } from './formatTimeLeft.js';

describe('formatTimeLeft', () => {
	it('formats minutes and seconds, rounding up', () => {
		expect(formatTimeLeft(300_000)).toBe('5:00');
		expect(formatTimeLeft(59_001)).toBe('1:00');
		expect(formatTimeLeft(4_200)).toBe('0:05');
	});

	it('adds hours from an hour up', () => {
		expect(formatTimeLeft(3_600_000)).toBe('1:00:00');
		expect(formatTimeLeft(5_405_000)).toBe('1:30:05');
	});
});
