/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import { EXTENSION_ROOT_DIR } from './constants';
import { LOGGER } from './extension';
import { RSession } from './session';

/** How long to wait for the helper process to download repository indexes. */
const HELPER_TIMEOUT_MS = 5 * 60 * 1000;

/** How long a successfully read index is used before reading it again. */
const REFRESH_MS = 60 * 60 * 1000;

/** How long to wait before reading again after a read that failed or found no packages. */
const FAILURE_RETRY_MS = 5 * 60 * 1000;

const HELPER_SCRIPT = path.join(EXTENSION_ROOT_DIR, 'resources', 'scripts', 'list-repo-packages.R');

/** Network-free: reports what the helper needs to read the session's repositories. */
const SESSION_CONFIG_CODE = `list(
	rscript = file.path(R.home("bin"), "Rscript"),
	env = as.list(Sys.getenv()),
	config = paste(deparse(list(
		repos = getOption("repos"),
		lib = .libPaths(),
		type = getOption("pkgType"),
		options = options()[c("download.file.method", "download.file.extra", "HTTPUserAgent", "timeout", "BioC_mirror")]
	)), collapse = "\\n")
)`;

interface SessionConfig {
	rscript: string;
	env: Record<string, string>;
	config: string;
}

/** Runs the helper R script with the given configuration and resolves with its stdout. */
export type RepositoryHelperRunner = (rscript: string, env: Record<string, string>, config: string) => Promise<string>;

export interface RepositoryIndex {
	/** The names of the packages available from the repositories. */
	packages: Set<string>;
	/** Installed packages with a newer version in the repositories, and that version. */
	outdated: Map<string, string>;
	/** Why `outdated` is not known, when the check failed. */
	outdatedError?: string;
	/** What R warned about while it read the repositories, e.g. one that cannot be reached. */
	warnings?: string[];
}

interface IndexState {
	expires: number;
	settled: boolean;
	forced: boolean;
	index: Promise<RepositoryIndex>;
}

const HEADER = 'positron-repo-index\t1';
const FOOTER = 'positron-repo-index-end';

/**
 * Parses the helper's output. Lines before the header are ignored (a site
 * profile can print to stdout); anything else that is not a complete set of
 * well-formed records throws.
 */
export function parseRepositoryIndex(stdout: string): RepositoryIndex {
	const lines = stdout.split(/\r?\n/);
	const start = lines.indexOf(HEADER);
	const end = lines.indexOf(FOOTER, start + 1);
	if (start < 0 || end < 0) {
		throw new Error('The repository index is incomplete');
	}
	const index: RepositoryIndex = { packages: new Set(), outdated: new Map() };
	for (const line of lines.slice(start + 1, end)) {
		const [kind, ...fields] = line.split('\t');
		if (kind === 'available' && fields.length === 1 && fields[0]) {
			index.packages.add(fields[0]);
		} else if (kind === 'outdated' && fields.length === 2 && fields[0] && fields[1]) {
			index.outdated.set(fields[0], fields[1]);
		} else if (kind === 'outdated-error' && fields.length === 1) {
			index.outdatedError = fields[0];
		} else if (kind === 'warning' && fields.length === 1) {
			(index.warnings ??= []).push(fields[0]);
		} else {
			throw new Error(`Unexpected line in the repository index: ${JSON.stringify(line)}`);
		}
	}
	return index;
}

/**
 * Answers what an R session's repositories offer (which packages can be
 * installed, which installed packages are outdated) without making the
 * session wait on the network.
 *
 * A helper R process, configured like the session, reads the repository index
 * and compares it with the installed packages. The result is kept, one per
 * `usePak` value, until it expires or until `reset()`.
 */
export class RRepositoryIndex {
	private readonly _states = new Map<boolean, IndexState>();

	constructor(
		private readonly _session: Pick<RSession, 'evaluate'>,
		private readonly _runHelper: RepositoryHelperRunner = runHelper,
		private readonly _now: () => number = Date.now,
	) { }

	/**
	 * Returns the subset of `names` available from the repositories the
	 * installer would use (pak's repositories when `usePak`, otherwise
	 * `getOption("repos")`).
	 */
	async filterAvailable(names: string[], usePak: boolean): Promise<string[]> {
		const { packages } = await this._index(usePak, false);
		return names.filter(name => packages.has(name));
	}

	/**
	 * Returns the installed packages that have a newer version in the
	 * repositories, as R's `old.packages()` reports them, with that version.
	 * Rejects when the check itself failed.
	 *
	 * @param force Read the repositories again. Concurrent forced calls share one read.
	 */
	async outdated(usePak: boolean, force: boolean): Promise<Map<string, string>> {
		const index = await this._index(usePak, force);
		if (index.outdatedError !== undefined) {
			throw new Error(index.outdatedError);
		}
		return index.outdated;
	}

	/**
	 * Forgets what was read. Call when R restarts, since its repositories may
	 * change, and when installed packages change, since the outdated list is
	 * computed against them.
	 */
	reset(): void {
		this._states.clear();
	}

	private _index(usePak: boolean, force: boolean): Promise<RepositoryIndex> {
		const current = this._states.get(usePak);
		// A forced read does not join an unforced one, which can predate what the user changed.
		if (current && (force ? current.forced && !current.settled : this._now() < current.expires)) {
			return current.index;
		}
		const state: IndexState = {
			expires: Infinity,
			settled: false,
			forced: force,
			index: this._fetch(usePak).then(({ index, ttlMs }) => {
				state.expires = this._now() + ttlMs;
				state.settled = true;
				return index;
			}),
		};
		this._states.set(usePak, state);
		return state.index;
	}

	/** Runs the helper and resolves with what it found and how long to keep it. */
	private async _fetch(usePak: boolean): Promise<{ index: RepositoryIndex; ttlMs: number }> {
		const failed = (outdatedError: string) => ({ packages: new Set<string>(), outdated: new Map<string, string>(), outdatedError });
		let config: SessionConfig;
		try {
			config = (await this._session.evaluate(SESSION_CONFIG_CODE)).result as SessionConfig;
		} catch (err) {
			// The session can't answer yet (e.g. it is restarting); ask again on the next check.
			LOGGER.warn(`Failed to read R repository configuration: ${err}`);
			return { index: failed(String(err)), ttlMs: 0 };
		}
		try {
			const stdout = await this._runHelper(config.rscript, config.env, `c(${config.config}, list(pak = ${usePak ? 'TRUE' : 'FALSE'}))`);
			const index = parseRepositoryIndex(stdout);
			for (const warning of index.warnings ?? []) {
				LOGGER.warn(`Warning while reading R repositories: ${warning}`);
			}
			if (index.packages.size === 0) {
				// Unreachable repositories give an empty index, not an error.
				index.outdatedError ??= 'The repositories offered no packages';
			}
			LOGGER.info(`Found ${index.packages.size} packages in R repositories, ${index.outdated.size} installed packages outdated`);
			if (index.outdatedError !== undefined) {
				LOGGER.warn(`Failed to list outdated R packages: ${index.outdatedError}`);
			}
			return { index, ttlMs: index.outdatedError === undefined ? REFRESH_MS : FAILURE_RETRY_MS };
		} catch (err) {
			LOGGER.warn(`Failed to list R repository packages: ${err}`);
			return { index: failed(String(err)), ttlMs: FAILURE_RETRY_MS };
		}
	}
}

/** Runs the helper with the session's environment, so proxy and TLS settings match. */
function runHelper(rscript: string, env: Record<string, string>, config: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			rscript,
			['--no-init-file', HELPER_SCRIPT],
			{ cwd: os.tmpdir(), env, timeout: HELPER_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
			(err, stdout) => err ? reject(err) : resolve(stdout),
		);
		// Write failures (e.g. EPIPE when Rscript exits early) are reported by the callback.
		child.stdin?.on('error', () => { });
		child.stdin?.end(config);
	});
}
