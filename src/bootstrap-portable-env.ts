/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Portable mode environment handling for configurePortable() in bootstrap-node.ts.
// Like bootstrap-node.ts, this file must not import anything from vs/.

type Env = Record<string, string | undefined>;

/**
 * Returns the portable data path set explicitly through POSITRON_PORTABLE.
 * Positron ignores VSCODE_PORTABLE.
 */
export function getPortableEnvOverride(env: Env): string | undefined {
	return env.POSITRON_PORTABLE || undefined;
}

/**
 * Sets POSITRON_PORTABLE, the portable mode signal that the rest of Positron's
 * processes read. VSCODE_PORTABLE is left untouched: Positron ignores it, and
 * removing it would break a VS Code started from the Positron terminal.
 */
export function setPositronPortableEnv(env: Env, portableDataPath: string, isPortable: boolean): void {
	if (isPortable) {
		env.POSITRON_PORTABLE = portableDataPath;
	} else {
		delete env.POSITRON_PORTABLE;
	}
}
