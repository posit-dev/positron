/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IProcessEnvironment } from './platform.js';

/**
 * The suffixes of the path override environment variables that Positron reads
 * as POSITRON_<name>. Positron ignores the upstream VSCODE_<name> variables, so
 * a machine-wide setting for VS Code does not change Positron's paths.
 */
type PositronEnvName = 'EXTENSIONS' | 'PORTABLE' | 'APPDATA';

/**
 * Reads a POSITRON_* path override environment variable. Empty strings are
 * treated as unset, matching the truthiness checks at the read sites.
 */
export function getPositronEnv(env: IProcessEnvironment, name: PositronEnvName): string | undefined {
	return env[`POSITRON_${name}`] || undefined;
}
