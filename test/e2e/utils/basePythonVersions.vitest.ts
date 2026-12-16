/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BasePythonVersions } from './basePythonVersions';

describe('BasePythonVersions', () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'base-python-'));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it('shares a version between two workers that use the same file, and matches whole versions only', () => {
		const file = join(dir, 'record.txt');
		const first = new BasePythonVersions(file);
		const second = new BasePythonVersions(file);
		const before = second.has('3.14.7');
		first.add('3.14.7');
		first.add('3.13.0');
		expect({
			before,
			sameVersion: second.has('3.14.7'),
			otherVersion: second.has('3.13.0'),
			prefix: second.has('3.14'),
			unknown: second.has('3.12.0'),
		}).toEqual({ before: false, sameVersion: true, otherVersion: true, prefix: false, unknown: false });
	});

	it('does not throw when the file cannot be written', () => {
		const record = new BasePythonVersions(join(dir, 'missing-folder', 'record.txt'));
		record.add('3.14.7');
		expect(record.has('3.14.7')).toBe(false);
	});
});
