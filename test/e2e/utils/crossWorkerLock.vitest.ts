/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { withCrossWorkerLock } from './crossWorkerLock.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('withCrossWorkerLock', () => {
	let dir: string;
	let lock: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'cross-worker-lock-'));
		lock = join(dir, 'test.lock');
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	/** Leaves a lock as another process would, optionally last refreshed `ageMs` ago. */
	function leaveLock(pid: number, ageMs = 0): void {
		mkdirSync(lock);
		writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid, token: 'left-behind' }));
		const refreshed = new Date(Date.now() - ageMs);
		utimesSync(lock, refreshed, refreshed);
	}

	test('runs one holder at a time', async () => {
		const events: string[] = [];
		const holder = (id: string) => withCrossWorkerLock('test', async () => {
			events.push(`${id} in`);
			await sleep(50);
			events.push(`${id} out`);
		}, { dir, pollMs: 5 });

		await Promise.all([holder('a'), holder('b')]);

		expect(events).toEqual(['a in', 'a out', 'b in', 'b out']);
	});

	test('releases the lock when the holder throws', async () => {
		await expect(withCrossWorkerLock('test', async () => { throw new Error('boom'); }, { dir })).rejects.toThrow('boom');

		expect(existsSync(lock)).toBe(false);
	});

	test('takes over at once from a holder whose process is gone', async () => {
		const exited = spawnSync(process.execPath, ['-e', '']).pid;
		leaveLock(exited);

		await expect(withCrossWorkerLock('test', async () => 'ran', { dir, timeoutMs: 1000, pollMs: 5 })).resolves.toBe('ran');
	});

	test('takes over from a running holder that stopped refreshing its lock', async () => {
		leaveLock(process.pid, 60_000);

		await expect(withCrossWorkerLock('test', async () => 'ran', { dir, staleMs: 1000, pollMs: 5 })).resolves.toBe('ran');
	});

	test('a holder that runs longer than staleMs keeps the lock', async () => {
		const events: string[] = [];
		const holder = (id: string, ms: number) => withCrossWorkerLock('test', async () => {
			events.push(`${id} in`);
			await sleep(ms);
			events.push(`${id} out`);
		}, { dir, staleMs: 500, pollMs: 20 });

		await Promise.all([holder('a', 1500), holder('b', 10)]);

		expect(events).toEqual(['a in', 'a out', 'b in', 'b out']);
	});

	test('a holder whose lock was taken over leaves the new holder\'s lock alone', async () => {
		let releaseSecond!: () => void;
		const secondMayFinish = new Promise<void>(resolve => { releaseSecond = resolve; });

		const first = withCrossWorkerLock('test', async () => {
			// Make this holder look stopped to the next worker.
			const longAgo = new Date(Date.now() - 60_000);
			writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'first' }));
			utimesSync(lock, longAgo, longAgo);
			await sleep(100);
		}, { dir, staleMs: 10_000 });
		await sleep(20);
		const second = withCrossWorkerLock('test', () => secondMayFinish, { dir, staleMs: 10_000, pollMs: 5 });

		await first;
		expect(existsSync(lock)).toBe(true);

		releaseSecond();
		await second;
		expect(existsSync(lock)).toBe(false);
	});

	test('gives up after the timeout, naming the holder', async () => {
		leaveLock(process.pid);
		const waited: string[] = [];

		await expect(withCrossWorkerLock('test', async () => 'ran', { dir, timeoutMs: 50, pollMs: 5, onWait: () => waited.push('waiting') }))
			.rejects.toThrow(`held by process ${process.pid}`);
		expect(waited).toEqual(['waiting']);
	});
});
