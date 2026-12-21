/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Native modules of this install root are built for Electron, as the `nativeBuild` field of
// package.json says. `pnpmfile` in pnpm-workspace.yaml selects this file. pnpm only loads
// JavaScript pnpmfiles; the hooks are in TypeScript. They pass that field as npm_config_* variables
// to every dependency install script, and pass the frozen lockfile of `pnpm ci` on to the separate
// install roots. See build/npm/pnpm/nativeBuildEnv.ts.
import { createNativeBuildHooks } from './build/npm/pnpm/nativeBuildEnv.ts';
// --- Start Positron ---
// Initialize the ai-lib submodule and install cross-build optional dependencies; see positronHooks.ts.
import { withPositronHooks } from './build/npm/pnpm/positronHooks.ts';

// export const hooks = createNativeBuildHooks(import.meta.dirname, { exportFrozenLockfileOfCi: true });
export const hooks = withPositronHooks(import.meta.dirname, createNativeBuildHooks(import.meta.dirname, { exportFrozenLockfileOfCi: true }));
// --- End Positron ---
