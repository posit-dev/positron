/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isInsertionAtCursor } from './ghostText.js';

function range(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
	return { start: { line: startLine, character: startCharacter }, end: { line: endLine, character: endCharacter } };
}

describe('isInsertionAtCursor', () => {
	it('accepts an empty range at the cursor', () => {
		// The reported case: a multi-line insertion on an empty line.
		expect(isInsertionAtCursor(range(39, 0, 39, 0), { line: 39, character: 0 }, '', '\ntest_that("x", {\n})\n')).toBe(true);
	});

	it('accepts a range that starts before the cursor when the text keeps what it replaces', () => {
		expect(isInsertionAtCursor(range(3, 2, 3, 6), { line: 3, character: 6 }, 'expe', 'expect_equal(')).toBe(true);
	});

	it('rejects a range whose replaced text the new text changes', () => {
		expect(isInsertionAtCursor(range(3, 2, 3, 6), { line: 3, character: 6 }, 'expe', 'assert(')).toBe(false);
	});

	it('rejects an edit at another position', () => {
		expect(isInsertionAtCursor(range(10, 0, 10, 0), { line: 39, character: 0 }, '', 'x')).toBe(false);
		expect(isInsertionAtCursor(range(39, 4, 39, 4), { line: 39, character: 0 }, '', 'x')).toBe(false);
	});

	it('rejects a range that extends past the cursor', () => {
		expect(isInsertionAtCursor(range(39, 0, 39, 8), { line: 39, character: 0 }, '', 'x')).toBe(false);
		expect(isInsertionAtCursor(range(39, 0, 41, 0), { line: 39, character: 0 }, '', 'x')).toBe(false);
	});
});
