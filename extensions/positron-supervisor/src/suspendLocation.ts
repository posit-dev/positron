/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Expands a leading `~` to the home folder, and `${NAME}` or `${env:NAME}` to
 * the environment variable NAME (empty when unset). `${HOSTNAME}` falls back
 * to the machine's host name, since shells don't always export it.
 */
export function expandPath(value: string, env: NodeJS.ProcessEnv = process.env): string {
	const expanded = value.replace(/\$\{(?:env:)?(?<name>[A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) =>
		env[name] ?? (name === 'HOSTNAME' ? os.hostname() : ''));
	if (expanded === '~' || expanded.startsWith('~/') || expanded.startsWith('~\\')) {
		return path.join(os.homedir(), expanded.slice(1));
	}
	return expanded;
}

/**
 * The IDs of the sessions suspended in the store at `dir`. Sessions that are
 * being suspended or resumed are left out.
 */
export async function listSuspendedSessions(dir: string): Promise<string[]> {
	const sessionsDir = path.join(dir, 'sessions');
	let ids: string[];
	try {
		ids = await fs.promises.readdir(sessionsDir);
	} catch {
		return [];
	}
	const suspended = await Promise.all(ids.map(async id => {
		try {
			const record = JSON.parse(await fs.promises.readFile(path.join(sessionsDir, id, 'session.json'), 'utf8'));
			return record.state === 'suspended';
		} catch {
			return false;
		}
	}));
	return ids.filter((_id, i) => suspended[i]);
}

/**
 * Moves sessions from the store at `from` to the store at `to`.
 *
 * @returns The IDs of the sessions that could not be moved.
 */
export async function moveSuspendedSessions(ids: string[], from: string, to: string): Promise<string[]> {
	// Kallichore refuses a store that others can read
	await fs.promises.mkdir(path.dirname(to), { recursive: true });
	await fs.promises.mkdir(to, { recursive: true, mode: 0o700 });
	await fs.promises.mkdir(path.join(to, 'sessions'), { recursive: true, mode: 0o700 });
	const failed: string[] = [];
	for (const id of ids) {
		const source = path.join(from, 'sessions', id);
		const target = path.join(to, 'sessions', id);
		try {
			try {
				await fs.promises.rename(source, target);
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== 'EXDEV') {
					throw err;
				}
				await fs.promises.cp(source, target, { recursive: true, errorOnExist: true, force: false });
				await fs.promises.rm(source, { recursive: true, force: true });
			}
		} catch {
			failed.push(id);
		}
	}
	return failed;
}

/**
 * Deletes sessions from the store at `dir`.
 *
 * @returns The IDs of the sessions that could not be deleted.
 */
export async function deleteSuspendedSessions(ids: string[], dir: string): Promise<string[]> {
	const failed: string[] = [];
	for (const id of ids) {
		try {
			await fs.promises.rm(path.join(dir, 'sessions', id), { recursive: true, force: true });
		} catch {
			failed.push(id);
		}
	}
	return failed;
}
