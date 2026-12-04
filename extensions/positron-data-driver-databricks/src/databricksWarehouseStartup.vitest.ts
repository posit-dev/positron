/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { fetchWarehouseStatus, warehouseIdFromHttpPath, WarehouseStartupWatcher, WarehouseStatus } from './databricksWarehouseStartup.js';

/** An operation the test settles by hand. */
function deferred() {
	let resolve!: () => void;
	let reject!: (err: Error) => void;
	const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

describe('warehouseIdFromHttpPath', () => {
	it('reads the id from warehouse and legacy endpoint paths, and nothing from a cluster path', () => {
		expect([
			warehouseIdFromHttpPath('/sql/1.0/warehouses/300bd24ba12adf8e'),
			warehouseIdFromHttpPath('sql/1.0/endpoints/abc123'),
			warehouseIdFromHttpPath('/sql/protocolv1/o/123/0123-456789-abcdef'),
		]).toEqual(['300bd24ba12adf8e', 'abc123', undefined]);
	});
});

describe('fetchWarehouseStatus', () => {
	it('reads the name and state with the bearer token', async () => {
		const request = vi.fn(async () => ({ status: 200, body: '{"name":"Shared","state":"STARTING","id":"w1"}' }));

		expect(await fetchWarehouseStatus('dbc.example.com', 'w1', 'tok', request)).toEqual({ name: 'Shared', state: 'STARTING' });
		expect(request).toHaveBeenCalledWith('https://dbc.example.com/api/2.0/sql/warehouses/w1', {
			method: 'GET',
			headers: { Authorization: 'Bearer tok', Accept: 'application/json' },
		});
	});

	it('gives nothing back for a refused or unreadable response', async () => {
		expect(await fetchWarehouseStatus('h', 'w1', 't', async () => ({ status: 403, body: '{}' }))).toBeUndefined();
		expect(await fetchWarehouseStatus('h', 'w1', 't', async () => ({ status: 200, body: 'not json' }))).toBeUndefined();
	});
});

describe('WarehouseStartupWatcher', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	const starting: WarehouseStatus = { name: 'Shared', state: 'STARTING' };

	it('shows a notice until a slow operation on a starting warehouse settles', async () => {
		const check = vi.fn(async () => starting);
		let noticeOpen = false;
		const show = vi.fn(async (_status: WarehouseStatus, until: Promise<void>) => {
			noticeOpen = true;
			await until;
			noticeOpen = false;
		});
		const watcher = new WarehouseStartupWatcher(check, show, 2000);
		const work = deferred();

		watcher.watch(work.promise);
		await vi.advanceTimersByTimeAsync(2000);
		expect(show).toHaveBeenCalledWith(starting, expect.any(Promise));
		expect(noticeOpen).toBe(true);

		work.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(noticeOpen).toBe(false);
	});

	it('does not check the warehouse for an operation that finishes quickly', async () => {
		const check = vi.fn(async () => starting);
		const watcher = new WarehouseStartupWatcher(check, vi.fn(async () => { }), 2000);
		const work = deferred();

		watcher.watch(work.promise);
		work.resolve();
		await vi.advanceTimersByTimeAsync(5000);

		expect(check).not.toHaveBeenCalled();
	});

	it('shows nothing when a slow operation runs on a warehouse that is already running', async () => {
		const show = vi.fn(async () => { });
		const watcher = new WarehouseStartupWatcher(async () => ({ name: 'Shared', state: 'RUNNING' }), show, 2000);

		watcher.watch(deferred().promise);
		await vi.advanceTimersByTimeAsync(2000);

		expect(show).not.toHaveBeenCalled();
	});

	it('shows one notice for several operations waiting on the same startup', async () => {
		const show = vi.fn(async (_status: WarehouseStatus, until: Promise<void>) => { await until; });
		const watcher = new WarehouseStartupWatcher(async () => starting, show, 2000);

		watcher.watch(deferred().promise);
		watcher.watch(deferred().promise);
		await vi.advanceTimersByTimeAsync(2000);

		expect(show).toHaveBeenCalledTimes(1);
	});

	it('closes the notice when the operation fails, and shows nothing when the check fails', async () => {
		const show = vi.fn(async (_status: WarehouseStatus, until: Promise<void>) => { await until; });
		const watcher = new WarehouseStartupWatcher(async () => starting, show, 2000);
		const work = deferred();
		watcher.watch(work.promise);
		await vi.advanceTimersByTimeAsync(2000);
		work.reject(new Error('warehouse failed to start'));
		await expect(work.promise).rejects.toThrow();
		await vi.advanceTimersByTimeAsync(0);
		expect(await show.mock.results[0].value).toBeUndefined();

		const quiet = vi.fn(async () => { });
		new WarehouseStartupWatcher(async () => { throw new Error('403'); }, quiet, 2000).watch(deferred().promise);
		await vi.advanceTimersByTimeAsync(2000);
		expect(quiet).not.toHaveBeenCalled();
	});
});
