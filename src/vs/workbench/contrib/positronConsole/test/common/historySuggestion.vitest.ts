/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { findHistorySuggestion } from '../../common/historySuggestion.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1000 * DAY;

function entry(input: string, daysAgo: number) {
	return { input, when: NOW - daysAgo * DAY };
}

describe('findHistorySuggestion', () => {
	test('returns the remainder of a prefix match', () => {
		expect(findHistorySuggestion([entry('library(dplyr)', 1)], 'lib', NOW)).toBe('rary(dplyr)');
	});

	test('ignores entries that do not extend the prefix', () => {
		const entries = [entry('lib', 0), entry('plot(x)', 0), entry('lib  \n', 0)];
		expect(findHistorySuggestion(entries, 'lib', NOW)).toBeUndefined();
	});

	test('prefers frequent entries over a single slightly newer one', () => {
		const entries = [
			entry('print(a)', 3),
			entry('print(a)', 2),
			entry('print(a)', 2),
			entry('print(b)', 1),
		];
		expect(findHistorySuggestion(entries, 'print(', NOW)).toBe('a)');
	});

	test('prefers recent entries over many stale ones', () => {
		const entries = [
			entry('print(a)', 365),
			entry('print(a)', 365),
			entry('print(a)', 365),
			entry('print(b)', 0),
		];
		expect(findHistorySuggestion(entries, 'print(', NOW)).toBe('b)');
	});

	test('breaks ties in favor of the most recently first-seen entry', () => {
		const entries = [entry('x <- 1', 0), entry('x <- 2', 0)];
		expect(findHistorySuggestion(entries, 'x <- ', NOW)).toBe('2');
	});
});
