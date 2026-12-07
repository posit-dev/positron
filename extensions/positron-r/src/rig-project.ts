/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// No `vscode` import here, so these functions can be unit tested with Vitest.

import * as fs from 'fs';
import * as path from 'path';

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
 * @returns The parsed values, or undefined if a line is malformed or
 *   `r-binary` or `r-minor` is missing.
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
