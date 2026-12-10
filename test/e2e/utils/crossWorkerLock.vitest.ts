/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { withCrossWorkerLock } from './crossWorkerLock.js';

describe('withCrossWorkerLock', () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'cross-worker-lock-'));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test('runs one holder at a time', async () => {
		const events: string[] = [];
		const holder = (id: string) => withCrossWorkerLock('test', async () => {
			events.push(`${id} in`);
			await new Promise(resolve => setTimeout(resolve, 50));
			events.push(`${id} out`);
		}, { dir, pollMs: 5 });

		await Promise.all([holder('a'), holder('b')]);

		expect(events).toEqual(['a in', 'a out', 'b in', 'b out']);
	});

	test('releases the lock when the holder throws', async () => {
		await expect(withCrossWorkerLock('test', async () => { throw new Error('boom'); }, { dir })).rejects.toThrow('boom');

		expect(existsSync(join(dir, 'test.lock'))).toBe(false);
	});

	test('takes over a lock left by a worker that died', async () => {
		const lock = join(dir, 'test.lock');
		mkdirSync(lock);
		const old = new Date(Date.now() - 60_000);
		utimesSync(lock, old, old);

		await expect(withCrossWorkerLock('test', async () => 'ran', { dir, staleMs: 1000, pollMs: 5 })).resolves.toBe('ran');
	});
});
