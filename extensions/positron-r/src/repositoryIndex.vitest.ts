/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
import { parseRepositoryIndex, RRepositoryIndex } from './repositoryIndex';

vi.mock('./extension', () => ({ LOGGER: { info: () => { }, warn: () => { } } }));

const MINUTE_MS = 60 * 1000;

function helperOutput(available: string[], outdated: Array<[string, string]> = []): string {
	return [
		'',
		'positron-repo-index\t1',
		...available.map(name => `available\t${name}`),
		...outdated.map(([name, version]) => `outdated\t${name}\t${version}`),
		'positron-repo-index-end',
		'',
	].join('\n');
}

interface Deferred {
	config: string;
	resolve: (stdout: string) => void;
	reject: (err: Error) => void;
}

/** An index whose helper runs stay pending until the test settles them, on a clock the test moves. */
function setup() {
	const runs: Deferred[] = [];
	const clock = { now: 0 };
	const session = {
		evaluate: vi.fn(async (_code: string) => ({ result: { rscript: 'Rscript', env: {}, config: 'list()' }, output: '' })),
	};
	const index = new RRepositoryIndex(
		session,
		(_rscript, _env, config) => new Promise<string>((resolve, reject) => runs.push({ config, resolve, reject })),
		() => clock.now,
	);
	const nextRun = async (count: number) => {
		await vi.waitFor(() => expect(runs).toHaveLength(count));
		return runs[count - 1];
	};
	return { index, runs, clock, session, nextRun };
}

describe('parseRepositoryIndex', () => {
	it('reads available and outdated records', () => {
		const index = parseRepositoryIndex(helperOutput(['dplyr', 'data.table'], [['dplyr', '1.0-10']]));

		expect(index).toEqual({
			packages: new Set(['dplyr', 'data.table']),
			outdated: new Map([['dplyr', '1.0-10']]),
		});
	});

	it('reads CRLF output and ignores what a site profile printed before the header', () => {
		const stdout = 'hello from Rprofile.site\r\n' + helperOutput(['dplyr'], [['dplyr', '2.0.0']]).replace(/\n/g, '\r\n');

		expect(parseRepositoryIndex(stdout)).toEqual({
			packages: new Set(['dplyr']),
			outdated: new Map([['dplyr', '2.0.0']]),
		});
	});

	it('reads the index when a site profile printed without a final newline', () => {
		const stdout = 'Site profile loaded' + helperOutput(['dplyr']);

		expect(parseRepositoryIndex(stdout)).toEqual({ packages: new Set(['dplyr']), outdated: new Map() });
	});

	it('keeps the warnings about repositories that could not be read', () => {
		const stdout = 'positron-repo-index\t1\nwarning\tunable to access index for repository https://bioc.example\navailable\tdplyr\npositron-repo-index-end\n';

		expect(parseRepositoryIndex(stdout)).toEqual({
			packages: new Set(['dplyr']),
			outdated: new Map(),
			warnings: ['unable to access index for repository https://bioc.example'],
		});
	});

	it('reads an index with no packages', () => {
		expect(parseRepositoryIndex(helperOutput([]))).toEqual({ packages: new Set(), outdated: new Map() });
	});

	it('reports a failed outdated check and keeps the available packages', () => {
		const stdout = 'positron-repo-index\t1\navailable\tdplyr\noutdated-error\tno library\npositron-repo-index-end\n';

		expect(parseRepositoryIndex(stdout)).toEqual({
			packages: new Set(['dplyr']),
			outdated: new Map(),
			outdatedError: 'no library',
		});
	});

	it.each([
		['empty output', ''],
		['no header (the old one-name-per-line format)', 'dplyr\ntidyr\n'],
		['no end line (truncated output)', 'positron-repo-index\t1\navailable\tdplyr\noutdated\tdplyr\t2.0.0\n'],
		['an unsupported format version', 'positron-repo-index\t2\navailable\tdplyr\npositron-repo-index-end\n'],
		['an outdated record without a version', 'positron-repo-index\t1\noutdated\tdplyr\npositron-repo-index-end\n'],
		['an outdated record with an empty version', 'positron-repo-index\t1\noutdated\tdplyr\t\npositron-repo-index-end\n'],
		['an outdated record with an extra field', 'positron-repo-index\t1\noutdated\tdplyr\t2.0.0\tx\npositron-repo-index-end\n'],
		['an available record without a name', 'positron-repo-index\t1\navailable\t\npositron-repo-index-end\n'],
		['an unknown record', 'positron-repo-index\t1\nWarning: something\npositron-repo-index-end\n'],
		['a blank line between records', 'positron-repo-index\t1\navailable\tdplyr\n\npositron-repo-index-end\n'],
	])('rejects %s', (_name, stdout) => {
		expect(() => parseRepositoryIndex(stdout)).toThrow();
	});
});

describe('RRepositoryIndex', () => {
	it('answers both checks from one helper run shared by concurrent callers', async () => {
		const { index, runs, nextRun } = setup();

		const results = Promise.all([
			index.outdated(false, false),
			index.outdated(false, false),
			index.filterAvailable(['dplyr', 'garfblatz'], false),
		]);
		(await nextRun(1)).resolve(helperOutput(['dplyr', 'tidyr'], [['dplyr', '2.0.0']]));

		expect({ results: await results, runs: runs.length }).toEqual({
			results: [new Map([['dplyr', '2.0.0']]), new Map([['dplyr', '2.0.0']]), ['dplyr']],
			runs: 1,
		});
	});

	it('keeps one index per usePak value', async () => {
		const { index, runs, nextRun } = setup();

		const base = index.outdated(false, false);
		(await nextRun(1)).resolve(helperOutput(['dplyr'], [['dplyr', '2.0.0']]));
		const pak = index.outdated(true, false);
		(await nextRun(2)).resolve(helperOutput(['dplyr', 'limma'], [['limma', '3.60.0']]));
		await Promise.all([base, pak]);

		// Neither value replaced the other's index, so no further helper runs.
		const again = [await index.outdated(false, false), await index.outdated(true, false)];

		expect({ again, configs: runs.map(run => run.config) }).toEqual({
			again: [new Map([['dplyr', '2.0.0']]), new Map([['limma', '3.60.0']])],
			configs: ['c(list(), list(pak = FALSE))', 'c(list(), list(pak = TRUE))'],
		});
	});

	it('reads the repositories again after 60 minutes', async () => {
		const { index, runs, clock, nextRun } = setup();
		const first = index.outdated(false, false);
		(await nextRun(1)).resolve(helperOutput(['dplyr'], [['dplyr', '2.0.0']]));
		await first;

		clock.now = 60 * MINUTE_MS - 1;
		await index.outdated(false, false);
		expect(runs).toHaveLength(1);

		clock.now = 60 * MINUTE_MS;
		const second = index.outdated(false, false);
		(await nextRun(2)).resolve(helperOutput(['dplyr'], [['dplyr', '2.1.0']]));

		expect(await second).toEqual(new Map([['dplyr', '2.1.0']]));
	});

	it.each([
		['the helper fails', (run: Deferred) => run.reject(new Error('Rscript exited with code 1'))],
		['the output is malformed', (run: Deferred) => run.resolve('positron-repo-index\t1\navailable\tdplyr\n')],
		['the outdated check fails', (run: Deferred) => run.resolve('positron-repo-index\t1\navailable\tdplyr\noutdated-error\tboom\npositron-repo-index-end\n')],
		// What unreachable repositories give: R warns and returns an empty index.
		['the repositories offer no packages', (run: Deferred) => run.resolve('positron-repo-index\t1\npositron-repo-index-end\n')],
	])('rejects the outdated check when %s, and retries after 5 minutes', async (_name, fail) => {
		const { index, runs, clock, nextRun } = setup();
		const first = index.outdated(false, false);
		fail(await nextRun(1));
		await expect(first).rejects.toThrow();

		clock.now = 5 * MINUTE_MS - 1;
		await expect(index.outdated(false, false)).rejects.toThrow();
		expect(runs).toHaveLength(1);

		clock.now = 5 * MINUTE_MS;
		const retry = index.outdated(false, false);
		(await nextRun(2)).resolve(helperOutput(['dplyr'], [['dplyr', '2.0.0']]));

		expect(await retry).toEqual(new Map([['dplyr', '2.0.0']]));
	});

	it('asks again on the next check when the session cannot report its configuration', async () => {
		const { index, session, runs, nextRun } = setup();
		session.evaluate.mockRejectedValueOnce(new Error('session is restarting'));
		await expect(index.outdated(false, false)).rejects.toThrow('session is restarting');
		expect(runs).toHaveLength(0);

		const second = index.outdated(false, false);
		(await nextRun(1)).resolve(helperOutput(['dplyr']));

		expect(await second).toEqual(new Map());
	});

	it('reset() makes the next check run the helper again, and drops a run in progress', async () => {
		const { index, nextRun } = setup();
		const beforeInstall = index.outdated(false, false);
		const staleRun = await nextRun(1);

		index.reset();
		const afterInstall = index.outdated(false, false);
		(await nextRun(2)).resolve(helperOutput(['dplyr']));
		staleRun.resolve(helperOutput(['dplyr'], [['dplyr', '2.0.0']]));

		expect({ before: await beforeInstall, after: await afterInstall, later: await index.outdated(false, false) }).toEqual({
			before: new Map([['dplyr', '2.0.0']]),
			after: new Map(),
			later: new Map(),
		});
	});

	it('force runs the helper again inside the 60 minutes, and later checks use that result', async () => {
		const { index, runs, nextRun } = setup();
		const first = index.outdated(false, false);
		(await nextRun(1)).resolve(helperOutput(['dplyr'], [['dplyr', '2.0.0']]));
		await first;

		const forced = index.outdated(false, true);
		(await nextRun(2)).resolve(helperOutput(['dplyr'], [['dplyr', '2.1.0']]));

		expect({ forced: await forced, later: await index.outdated(false, false), runs: runs.length }).toEqual({
			forced: new Map([['dplyr', '2.1.0']]),
			later: new Map([['dplyr', '2.1.0']]),
			runs: 2,
		});
	});

	it('concurrent forced calls share one helper run, separate from an unforced run in progress', async () => {
		const { index, runs, nextRun } = setup();

		const unforced = index.outdated(false, false);
		const forced = Promise.all([index.outdated(false, true), index.outdated(false, true)]);
		(await nextRun(2)).resolve(helperOutput(['dplyr'], [['dplyr', '2.1.0']]));
		runs[0].resolve(helperOutput(['dplyr'], [['dplyr', '2.0.0']]));

		expect({ unforced: await unforced, forced: await forced, later: await index.outdated(false, false), runs: runs.length }).toEqual({
			unforced: new Map([['dplyr', '2.0.0']]),
			forced: [new Map([['dplyr', '2.1.0']]), new Map([['dplyr', '2.1.0']])],
			later: new Map([['dplyr', '2.1.0']]),
			runs: 2,
		});
	});
});
