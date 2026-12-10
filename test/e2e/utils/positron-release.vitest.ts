/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { positronOlderThan } from './positron-release.js';

const builds: string[] = [];

/** A build directory in the positron-server layout, which is the same on every platform. */
function buildAt(positronVersion?: string): string {
	const root = mkdtempSync(join(tmpdir(), 'positron-release-'));
	builds.push(root);
	if (positronVersion !== undefined) {
		writeFileSync(join(root, 'product.json'), JSON.stringify({ positronVersion, positronBuildNumber: 4 }));
	}
	return root;
}

describe('positronOlderThan', () => {
	afterEach(() => {
		for (const build of builds.splice(0)) {
			rmSync(build, { recursive: true, force: true });
		}
	});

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

	test('is false when the build has no version, or one that does not parse', () => {
		vi.spyOn(console, 'error').mockImplementation(() => { });
		expect({
			missing: positronOlderThan('2099.01', buildAt()),
			unparseable: positronOlderThan('2099.01', buildAt('dev')),
		}).toEqual({ missing: false, unparseable: false });
	});
});
