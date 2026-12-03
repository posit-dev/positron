/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The e2e tests run in Node.js (Playwright), so the native modules of this install root (canvas,
// @vscode/sqlite3) are built for the Node.js that runs the install and the host architecture, with
// the settings of the `nativeBuild` field of package.json, like build/.pnpmfile.mjs. `pnpmfile` in
// pnpm-workspace.yaml selects this file. See build/npm/pnpm/nativeBuildEnv.ts.
import { createNativeBuildHooks } from '../../build/npm/pnpm/nativeBuildEnv.ts';

export const hooks = createNativeBuildHooks(import.meta.dirname, { hostArch: true, runningNodeTarget: true });
