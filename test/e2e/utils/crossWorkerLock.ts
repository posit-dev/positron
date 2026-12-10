/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

export interface CrossWorkerLockOptions {
	/** Directory that holds the lock (default: the OS temp directory). It must exist. */
	dir?: string;
	/**
	 * A lock not refreshed for this long is taken over (default: 30 seconds). The holder
	 * refreshes its lock while it runs, so this only happens to a holder that has stopped.
	 */
	staleMs?: number;
	/** How often to look again while another worker holds the lock (default: 500). */
	pollMs?: number;
	/** Give up and throw after waiting this long (default: 60 seconds). */
	timeoutMs?: number;
	/** Called once, when the lock turns out to be held and this worker starts to wait. */
	onWait?: () => void;
}

interface Owner {
	pid: number;
	token: string;
}

function readOwner(lock: string): Owner | undefined {
	try {
		const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
		return typeof owner?.pid === 'number' && typeof owner?.token === 'string' ? owner : undefined;
	} catch {
		return undefined;
	}
}

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: the process exists and belongs to someone else.
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/**
 * Looks at the lock another worker holds: whether that worker has stopped, and a name
 * that belongs to this one holding of the lock. Undefined when the lock is gone.
 */
function inspectHeldLock(lock: string, staleMs: number): { owner?: Owner; stopped: boolean; id: string } | undefined {
	const owner = readOwner(lock);
	let mtimeMs: number;
	try {
		mtimeMs = statSync(lock).mtimeMs;
	} catch {
		return undefined;
	}
	return {
		owner,
		stopped: (owner !== undefined && !isRunning(owner.pid)) || Date.now() - mtimeMs > staleMs,
		// A lock with no owner file was left between its two creation steps.
		id: owner?.token ?? `unowned-${Math.floor(mtimeMs)}`,
	};
}

/**
 * Runs `fn` while holding a lock that every Playwright worker on this machine shares, so
 * only one worker at a time is inside. For steps that change something the workers share,
 * such as the extensions folder.
 *
 * Workers are separate processes, so the lock is a directory: creating one either succeeds
 * or fails as a whole. Time spent waiting counts against the caller's test or hook timeout,
 * so hold the lock only for the step that needs it.
 */
export async function withCrossWorkerLock<T>(name: string, fn: () => Promise<T>, options: CrossWorkerLockOptions = {}): Promise<T> {
	const { dir = tmpdir(), staleMs = 30_000, pollMs = 500, timeoutMs = 60_000, onWait } = options;
	const lock = join(dir, `${name}.lock`);
	const me: Owner = { pid: process.pid, token: randomUUID() };
	const deadline = Date.now() + timeoutMs;
	let waiting = false;

	while (true) {
		try {
			mkdirSync(lock);
			writeFileSync(join(lock, 'owner.json'), JSON.stringify(me));
			break;
		} catch (error) {
			// Windows reports a directory that is being deleted as EPERM or EACCES.
			if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) {
				throw error;
			}
		}

		const held = inspectHeldLock(lock, staleMs);
		// Looked at again right before the rename: the lock may have changed hands since.
		if (held?.stopped && inspectHeldLock(lock, staleMs)?.id === held.id) {
			// The new name comes from the lock that was judged, so of several workers that
			// take over the same lock only the first rename succeeds: the others fail
			// against the folder it left. What remains is a holder that was judged stopped,
			// releases its lock itself, and is replaced between the look above and the
			// rename; the rename then moves the new holder's lock.
			try {
				renameSync(lock, join(dir, `${name}.stopped-${held.id}`));
				continue;
			} catch {
				// Another worker took it over first.
			}
		}

		if (Date.now() >= deadline) {
			throw new Error(`Timed out after ${timeoutMs}ms waiting for ${lock}${held?.owner ? `, held by process ${held.owner.pid}` : ''}.`);
		}
		if (!waiting) {
			waiting = true;
			onWait?.();
		}
		await new Promise(resolve => setTimeout(resolve, pollMs));
	}

	const refresh = setInterval(() => {
		try {
			const now = new Date();
			utimesSync(lock, now, now);
		} catch {
			// The lock is gone; the release below finds that out too.
		}
	}, Math.max(1, Math.floor(staleMs / 3)));
	refresh.unref();

	try {
		return await fn();
	} finally {
		clearInterval(refresh);
		// Only this worker's lock: one that was taken over belongs to someone else now.
		if (readOwner(lock)?.token === me.token) {
			rmSync(lock, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		}
	}
}
