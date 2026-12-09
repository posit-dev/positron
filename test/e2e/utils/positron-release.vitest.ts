/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, test, vi } from 'vitest';
import { positronOlderThan } from './positron-release.js';

/** A build directory in the positron-server layout, which is the same on every platform. */
function buildAt(positronVersion: string): string {
	const root = mkdtempSync(join(tmpdir(), 'positron-release-'));
	writeFileSync(join(root, 'product.json'), JSON.stringify({ positronVersion, positronBuildNumber: 4 }));
	return root;
}

describe('positronOlderThan', () => {
	test.each([
		['2026.11.1', '2026.12', true],
		['2026.12.0', '2026.12', false],
		['2026.12.1', '2026.12', false],
		['2026.04.1', '2026.04.1', false],
		['2026.04.0', '2026.04.1', true],
		['2025.12.2', '2026.01', true],
	])('a %s build against %s', (installed, version, expected) => {
		expect(positronOlderThan(version, buildAt(installed))).toBe(expected);
	});

	test('is false with no build, where the tests run the checkout itself', () => {
		expect(positronOlderThan('2099.01', '')).toBe(false);
	});

	test('is false when the build has no readable version', () => {
		vi.spyOn(console, 'error').mockImplementation(() => { });
		expect(positronOlderThan('2099.01', mkdtempSync(join(tmpdir(), 'positron-release-')))).toBe(false);
	});
});
