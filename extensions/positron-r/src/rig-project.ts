/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// No `vscode` import here, so these functions can be unit tested with Vitest.

import * as fs from 'fs';
import * as path from 'path';
import { isParentPath } from './path-utils';

/** Where to read how to install rig. */
export const RIG_INSTALL_URL = 'https://github.com/r-lib/rig#installation';

/**
 * A rig project's environment folder, relative to the project root. `rig proj
 * sync` creates it, and it holds only machine-specific files.
 */
const RVENV_DIR = '.rvenv';

/**
 * The file in `.rvenv` that records which R the environment was built for.
 */
const RVENV_CFG_FILE = 'rvenv.cfg';

/**
 * The value rig gives `R_LIBS_SITE`, so that no site library is used.
 */
const RVENV_NO_SITE = '/nonexistent/rvenv-no-site';

/**
 * The parts of a rig project's `.rvenv/rvenv.cfg` that decide which R starts.
 */
export interface RvenvCfg {
	/** The absolute path of the R binary the project's wrappers run. */
	readonly rBinary: string;
	/** `<major>.<minor>` of the R the project's library was built with. */
	readonly rMinor: string;
}

/**
 * A synced rig project in a folder.
 */
export interface RigProject extends RvenvCfg {
	/** The project's root folder, the one that holds `.rvenv`. */
	readonly root: string;
}

/**
 * Parses the text of a `rvenv.cfg` file, with the same rules rig uses: `key =
 * value` lines, `#` comments and blank lines are skipped, and unknown keys are
 * ignored.
 *
 * @param text The text of the file.
 * @returns The parsed values, or undefined if a line is malformed,
 *   `r-binary` or `r-minor` is missing, or `r-binary` is not an absolute path.
 */
export function parseRvenvCfg(text: string): RvenvCfg | undefined {
	const fields = new Map<string, string>();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line === '' || line.startsWith('#')) {
			continue;
		}
		const eq = line.indexOf('=');
		if (eq < 0) {
			return undefined;
		}
		fields.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
	}
	const rBinary = fields.get('r-binary');
	const rMinor = fields.get('r-minor');
	if (!rBinary || !rMinor) {
		return undefined;
	}
	// A relative path would resolve against the extension host's folder, not
	// the project's. The file is machine-specific, so either form can appear.
	if (!path.isAbsolute(rBinary) && !path.win32.isAbsolute(rBinary)) {
		return undefined;
	}
	return { rBinary, rMinor };
}

/**
 * Reads the rig project in a folder, if `rig proj sync` has set one up there.
 *
 * @param root The folder to look in.
 * @param log Called with a message when the folder has a `rvenv.cfg` that
 *   can't be read or parsed.
 * @returns The project, or undefined if the folder has no usable `rvenv.cfg`.
 */
export async function readRigProject(root: string, log?: (message: string) => void): Promise<RigProject | undefined> {
	const cfgPath = path.join(root, RVENV_DIR, RVENV_CFG_FILE);
	let text: string;
	try {
		text = await fs.promises.readFile(cfgPath, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
			log?.(`Can't read ${cfgPath}: ${err}`);
		}
		return undefined;
	}
	const cfg = parseRvenvCfg(text);
	if (!cfg) {
		log?.(`Can't parse ${cfgPath}, so the rig project's R is not used`);
		return undefined;
	}
	return { root, ...cfg };
}

/**
 * Whether an R version, such as `4.6.1`, has the given `<major>.<minor>`.
 */
export function matchesRMinor(version: string, rMinor: string): boolean {
	return version === rMinor || version.startsWith(`${rMinor}.`);
}

/**
 * The environment variables that rig's `.rvenv/bin/R` wrapper sets, so that R
 * uses the project library. The same as rig's `rvenv_env_vars()`. Paths use
 * `/` as the separator on every operating system, as rig writes them.
 *
 * @param root The project's root folder.
 */
export function rigEnvironment(root: string): Record<string, string> {
	const venv = path.join(root, RVENV_DIR).replace(/\\/g, '/');
	return {
		'RVENV': venv,
		'R_LIBS_USER': `${venv}/lib`,
		'R_LIBS': '',
		'R_LIBS_SITE': RVENV_NO_SITE,
		'R_REPOSITORIES': `${venv}/etc/repositories`,
	};
}

/**
 * Where a folder is as a rig project: not one (`none`), one that `rig proj
 * sync` hasn't set up yet (`unsynced`), or one with a usable `rvenv.cfg`
 * (`synced`).
 */
export type RigProjectState = 'none' | 'unsynced' | 'synced';

/**
 * Whether a folder has a rig project manifest, `rproj.toml`.
 */
export async function hasRigManifest(root: string): Promise<boolean> {
	try {
		await fs.promises.access(path.join(root, 'rproj.toml'));
		return true;
	} catch {
		return false;
	}
}

/**
 * Where a folder is as a rig project. A folder with `.rvenv/rvenv.cfg` counts
 * as synced even without `rproj.toml`, since the environment is what decides
 * which R starts.
 *
 * @param root The folder to look in.
 * @param log Called with a message when `rvenv.cfg` can't be read or parsed.
 */
export async function rigProjectState(root: string, log?: (message: string) => void): Promise<RigProjectState> {
	if (await readRigProject(root, log)) {
		return 'synced';
	}
	return await hasRigManifest(root) ? 'unsynced' : 'none';
}

/**
 * The installation mode from the output of `rig system dirs --json`: `user`
 * when rig installs R under the home folder, without an admin password.
 *
 * @returns The mode, or undefined if the output isn't JSON with a string
 *   `mode`, as from an older rig.
 */
export function parseRigMode(stdout: string): string | undefined {
	try {
		const mode = (JSON.parse(stdout) as { mode?: unknown }).mode;
		return typeof mode === 'string' ? mode : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The arguments for `rig proj sync`. In user mode rig may install the R
 * version the lock file needs, since that needs no admin password. Otherwise
 * it must not: installing R may ask for a password, and nobody can answer it
 * in a background process.
 *
 * @param mode The mode from `parseRigMode()`.
 */
export function rigSyncArgs(mode: string | undefined): string[] {
	return mode === 'user' ? ['proj', 'sync'] : ['proj', 'sync', '--no-install-r'];
}

/**
 * Whether a session works in the rig project at `root`, so it should get the
 * project's library. A console with no start folder always does: it starts in
 * the first workspace folder, which is the project root. A console with a
 * start folder does when that folder is inside the project. A notebook does
 * when its file is inside the project, or, for an untitled notebook, when its
 * working folder is.
 *
 * @param root The rig project's root.
 * @param location Where the session works, or undefined for a console with no start folder.
 * @param location.path The notebook's path, if it is a file on this machine.
 * @param location.workingDirectory The session's start folder.
 */
export function isInRigProject(root: string, location?: { path?: string; workingDirectory?: string }): boolean {
	if (!location) {
		return true;
	}
	const folder = location.path ?? location.workingDirectory;
	return folder !== undefined && isParentPath(folder, root);
}

/**
 * The message to show when `rig proj sync` fails: rig's last `Error:` line,
 * or else the last line that isn't blank or one of rig's informational log
 * lines, or undefined if there is none. When stderr isn't a terminal, rig
 * also writes log lines to it, and ends with `[INFO] RIG END`.
 */
export function parseRigSyncError(stderr: string): string | undefined {
	// Last line first.
	const lines = stderr.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '').reverse();
	const error = lines.find(line => /^error:/i.test(line));
	if (error) {
		return error.replace(/^error:\s*/i, '');
	}
	return lines.find(line => !/^\[(INFO|DEBUG|TRACE)\]/.test(line));
}
