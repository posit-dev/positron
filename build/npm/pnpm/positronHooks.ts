/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { initAiLibSubmodule } from '../initAiLibSubmodule.ts';
import type { NativeBuildHooks, PnpmConfig } from './nativeBuildEnv.ts';

/**
 * Adds Positron's needs to the hooks of the root `.pnpmfile.mjs`.
 *
 * - The ai-lib packages are members of the workspace, so the ai-lib submodule must be checked out
 *   before pnpm reads the workspace. pnpm loads the pnpmfile first, so it initializes a missing
 *   checkout here. This is a no-op when the submodule is already initialized.
 * - When the build cross-compiles (`npm_config_arch` differs from the host, e.g. an x64 macOS
 *   build on an arm64 machine), pnpm still picks platform-specific optional dependencies for the
 *   host. Packages that ship prebuilt per-arch runtime bindings that way (e.g. @duckdb/node-api ->
 *   @duckdb/node-bindings-darwin-*) would then package the host binding. Install the optional
 *   dependencies of both architectures: build-time tools keep the host's (e.g. the native
 *   TypeScript compiler), and the build packages the target's (see positron-duckdb-runtime.ts).
 */
export function withPositronHooks(rootDir: string, hooks: NativeBuildHooks): NativeBuildHooks {
	initAiLibSubmodule(rootDir, message => console.log(`[ai-lib] ${message}`));

	return {
		...hooks,
		updateConfig: (config: PnpmConfig): PnpmConfig => {
			const updated = hooks.updateConfig(config);
			const targetArch = process.env['npm_config_arch'];
			if (!targetArch || targetArch === process.arch) {
				return updated;
			}
			return {
				...updated,
				supportedArchitectures: { os: ['current'], cpu: ['current', targetArch], libc: ['current'] },
			};
		},
	};
}
