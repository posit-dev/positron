/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Helpers for applying the `positron.r.packageManagerRepository` setting to
 * running R sessions. This module must not import `vscode` so that it can be
 * unit tested with Vitest.
 */

/**
 * The inputs that decide whether the Package Manager Repository setting
 * applies to a session. These mirror the precedence in `getArkKernelSpec`.
 */
export interface PpmRepoInputs {
	/** The value of the `positron.r.packageManagerRepository` setting. */
	packageManagerRepository: string | undefined;

	/** The value of the `positron.r.defaultRepositories` setting. */
	defaultRepositories: string | undefined;

	/** Whether an r-versions `Repo:` field applies to the session. */
	hasRVersionsRepo: boolean;

	/** Whether a `repos.conf` file applies to the session. */
	hasReposConf: boolean;
}

/**
 * Strips a trailing slash from a URL. Ark cannot handle a Package Manager URL
 * with a trailing slash.
 */
export function normalizePpmRepo(url: string): string {
	return url.endsWith('/') ? url.slice(0, -1) : url;
}

/**
 * Resolves the Package Manager repository URL that applies to a session, with
 * the same precedence that `getArkKernelSpec` uses at launch.
 *
 * @returns The normalized URL, or `undefined` if the setting does not apply.
 */
export function resolvePpmRepo(inputs: PpmRepoInputs): string | undefined {
	if (inputs.hasRVersionsRepo) {
		return undefined;
	}
	if ((inputs.defaultRepositories ?? 'auto') !== 'auto') {
		return undefined;
	}
	if (inputs.hasReposConf) {
		return undefined;
	}
	const url = inputs.packageManagerRepository?.trim();
	if (!url) {
		return undefined;
	}
	return normalizePpmRepo(url);
}

/**
 * Gets the Package Manager repository URL that a kernel was launched with,
 * from the `--default-ppm-repo` argument in its argv.
 */
export function launchPpmRepo(argv: readonly string[] | undefined): string | undefined {
	if (!argv) {
		return undefined;
	}
	const index = argv.indexOf('--default-ppm-repo');
	if (index < 0 || index + 1 >= argv.length) {
		return undefined;
	}
	return argv[index + 1];
}

/**
 * Builds the R code that sets the Package Manager repository in a running
 * session. Ark provides `.ps.set_ppm_repo()` for this.
 *
 * A JSON string literal is also a valid R string literal, so
 * `JSON.stringify()` escapes the URL.
 */
export function setPpmRepoCode(url: string): string {
	return `.ps.set_ppm_repo(${JSON.stringify(url)})`;
}
