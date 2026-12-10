/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

export interface CrossWorkerLockOptions {
	/** Directory that holds the lock (default: the OS temp directory). */
	dir?: string;
	/** A lock older than this was left by a worker that died, and is taken over (default: 5 minutes). */
	staleMs?: number;
	/** How often to look again while another worker holds the lock (default: 500). */
	pollMs?: number;
}

/**
 * Runs `fn` while holding a lock that every Playwright worker on this machine shares, so
 * only one worker at a time is inside. For steps that change something the workers share,
 * such as the extensions folder.
 *
 * Workers are separate processes, so the lock is a directory: creating one either succeeds
 * or fails as a whole.
 */
export async function withCrossWorkerLock<T>(name: string, fn: () => Promise<T>, options: CrossWorkerLockOptions = {}): Promise<T> {
	const { dir = tmpdir(), staleMs = 5 * 60 * 1000, pollMs = 500 } = options;
	const lock = join(dir, `${name}.lock`);

	while (true) {
		try {
			mkdirSync(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw error;
			}
		}
		let heldFor: number | undefined;
		try {
			heldFor = Date.now() - statSync(lock).mtimeMs;
		} catch {
			// Released between the two calls; try again right away.
			continue;
		}
		if (heldFor > staleMs) {
			rmSync(lock, { recursive: true, force: true });
			continue;
		}
		await new Promise(resolve => setTimeout(resolve, pollMs));
	}

	try {
		return await fn();
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}
