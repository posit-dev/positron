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
	try {
		// Kallichore refuses a store that others can read
		await fs.promises.mkdir(path.dirname(to), { recursive: true });
		await fs.promises.mkdir(to, { recursive: true, mode: 0o700 });
		await fs.promises.mkdir(path.join(to, 'sessions'), { recursive: true, mode: 0o700 });
	} catch {
		return ids;
	}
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

/** What to do with the sessions suspended in the folder being left. */
export type RelocateChoice = 'move' | 'delete' | 'leave';

/** What `SuspendLocation` needs from the window and the supervisor. */
export interface SuspendLocationHost {
	/** The suspend location in the settings, unexpanded. */
	configured(): string;
	/** The folder that a location stands for. */
	resolve(location: string): string;
	/** Offers to apply a changed location; resolves to whether to do it. */
	offerApply(): Promise<boolean>;
	/** Asks what to do with `count` sessions in `from`; undefined cancels the change. */
	chooseRelocation(count: number, from: string, to: string): Promise<RelocateChoice | undefined>;
	/** Points the supervisor at a folder; resolves to whether it switched. */
	switchTo(dir: string): Promise<boolean>;
	/** Reports how many of `count` sessions were not moved or deleted. */
	reportRelocated(choice: 'move' | 'delete', failed: number, count: number, from: string, to: string): void;
	/** Called once the supervisor uses another folder. */
	onDidSwitch(): void;
	log(message: string): void;
}

/**
 * Tracks the suspend location in use, which follows the setting only when the
 * user applies it: the Settings editor saves partial paths as they are typed.
 *
 * The location in use is kept, unexpanded, in a file that all windows share.
 */
export class SuspendLocation {
	private _applied: string;
	private _offering = false;

	/** Resolves once the location in use has been read from the file. */
	private readonly _ready: Promise<void>;

	constructor(private readonly _file: string, private readonly _host: SuspendLocationHost) {
		this._applied = _host.configured();
		this._ready = this.read().then(location => { this._applied = location ?? this._applied; });
	}

	/** The folder in use. */
	async currentDir(): Promise<string> {
		await this._ready;
		return this.dir;
	}

	private get dir(): string {
		return this._host.resolve(this._applied);
	}

	/**
	 * Picks the folder for a new supervisor. Adopts the location in the
	 * settings unless that would leave suspended sessions behind.
	 */
	async prepareStart(): Promise<string> {
		await this._ready;
		const configured = this._host.configured();
		if (!this.isInUse(configured) && (await listSuspendedSessions(this.dir)).length === 0) {
			await this.record(configured);
		} else if (await this.read() === undefined) {
			// Lets a later launch tell that the setting changed in between
			await this.record(this._applied);
		}
		return this.dir;
	}

	/**
	 * Offers to apply the location in the settings if it is not in use. Does
	 * nothing while an earlier offer is open, since that one applies whatever
	 * the setting is when it is accepted.
	 */
	async offer(): Promise<void> {
		if (this._offering) {
			return;
		}
		this._offering = true;
		try {
			await this._ready;
			let location: string;
			do {
				if (this.isInUse(this._host.configured()) || !await this._host.offerApply()) {
					return;
				}
				location = this._host.configured();
				await this.apply(location);
				// The setting can be saved again while the change is applied
			} while (location !== this._host.configured());
		} finally {
			this._offering = false;
		}
	}

	/** Follows a location applied in another window. */
	async refresh(): Promise<void> {
		await this._ready;
		const location = await this.read();
		if (location === undefined || location === this._applied) {
			return;
		}
		const inUse = this.isInUse(location);
		this._applied = location;
		if (!inUse) {
			await this._host.switchTo(this.dir);
			this._host.onDidSwitch();
		}
	}

	private async apply(location: string): Promise<void> {
		if (this.isInUse(location)) {
			return;
		}
		const from = this.dir;
		const to = this._host.resolve(location);
		const ids = await listSuspendedSessions(from);
		const choice = ids.length > 0 ? await this._host.chooseRelocation(ids.length, from, to) : 'leave';
		// Switch first, so that sessions stay put if the folder is refused
		if (!choice || !await this._host.switchTo(to)) {
			return;
		}
		if (choice !== 'leave') {
			const failed = choice === 'move' ?
				await moveSuspendedSessions(ids, from, to) :
				await deleteSuspendedSessions(ids, from);
			this._host.reportRelocated(choice, failed.length, ids.length, from, to);
		}
		await this.record(location);
		this._host.onDidSwitch();
	}

	private isInUse(location: string): boolean {
		return path.resolve(this._host.resolve(location)) === path.resolve(this.dir);
	}

	private async read(): Promise<string | undefined> {
		try {
			const location = JSON.parse(await fs.promises.readFile(this._file, 'utf8')).location;
			return typeof location === 'string' ? location : undefined;
		} catch {
			return undefined;
		}
	}

	private async record(location: string): Promise<void> {
		this._applied = location;
		try {
			await fs.promises.mkdir(path.dirname(this._file), { recursive: true });
			await fs.promises.writeFile(this._file, JSON.stringify({ location }));
		} catch (err) {
			this._host.log(`Failed to save the suspend location in use: ${err}`);
		}
	}
}
