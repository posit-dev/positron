/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isInRigProject, matchesRMinor, parseRigMode, parseRigSyncError, parseRvenvCfg, readRigProject, rigEnvironment, rigProjectState, rigSyncArgs } from './rig-project';

/** A `rvenv.cfg` the way `rig proj sync` writes it. */
const CFG = `# Managed by rig (rig proj sync). Do not edit, \`rig proj sync\` rewrites it.
#
# R packages are tied to the R minor version, the platform and the
# architecture, so this file records all three.
r-version = 4.6-arm64
r-minor = 4.6
r-binary = /Library/Frameworks/R.framework/Versions/4.6-arm64/Resources/bin/R
platform = aarch64-apple-darwin20
r-arch = arm64
rig = 0.11.1
tools-lib = /Users/me/Library/R/arm64/4.6/library/__tools
`;

describe('parseRvenvCfg', () => {
	it('reads the R binary and minor version, skipping comments and unknown keys', () => {
		expect(parseRvenvCfg(CFG)).toEqual({
			rBinary: '/Library/Frameworks/R.framework/Versions/4.6-arm64/Resources/bin/R',
			rMinor: '4.6',
		});
	});

	it('keeps an = in the value and accepts Windows line ends', () => {
		expect(parseRvenvCfg('r-minor=4.5\r\nr-binary = C:/R/R-4.5.1/bin/R.exe\r\nfuture-key = a=b\r\n'))
			.toEqual({ rBinary: 'C:/R/R-4.5.1/bin/R.exe', rMinor: '4.5' });
	});

	it('rejects a file without r-binary or with a malformed line', () => {
		expect([
			parseRvenvCfg('r-minor = 4.6\n'),
			parseRvenvCfg('r-minor = 4.6\nr-binary =\n'),
			parseRvenvCfg('r-minor = 4.6\nr-binary = /R\nnot a key value line\n'),
		]).toEqual([undefined, undefined, undefined]);
	});

	it('rejects a relative r-binary', () => {
		expect([
			parseRvenvCfg('r-minor = 4.6\nr-binary = bin/R\n'),
			parseRvenvCfg('r-minor = 4.6\nr-binary = R-4.6\\bin\\R.exe\n'),
		]).toEqual([undefined, undefined]);
	});
});

describe('readRigProject', () => {
	let root: string;

	/** Writes `.rvenv/rvenv.cfg` in the project root. */
	async function writeCfg(text: string) {
		await fs.promises.mkdir(path.join(root, '.rvenv'));
		await fs.promises.writeFile(path.join(root, '.rvenv', 'rvenv.cfg'), text);
	}

	beforeEach(async () => {
		root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'rig-project-'));
	});

	afterEach(async () => {
		await fs.promises.rm(root, { recursive: true, force: true });
	});

	it('is undefined, without a message, when the folder has not been synced', async () => {
		const log = vi.fn();
		expect(await readRigProject(root, log)).toBeUndefined();
		expect(log).not.toHaveBeenCalled();
	});

	it('reads .rvenv/rvenv.cfg', async () => {
		await writeCfg(CFG);
		expect(await readRigProject(root)).toEqual({
			root,
			rBinary: '/Library/Frameworks/R.framework/Versions/4.6-arm64/Resources/bin/R',
			rMinor: '4.6',
		});
	});

	it('tells an unsynced project from a synced one and from no project', async () => {
		const states = [await rigProjectState(root)];
		await fs.promises.writeFile(path.join(root, 'rproj.toml'), '[project]\nname = "p"\n');
		states.push(await rigProjectState(root));
		await writeCfg(CFG);
		states.push(await rigProjectState(root));
		expect(states).toEqual(['none', 'unsynced', 'synced']);
	});

	it('logs a file it cannot parse', async () => {
		await writeCfg('r-minor = 4.6\n');
		const log = vi.fn();
		expect(await readRigProject(root, log)).toBeUndefined();
		expect(log).toHaveBeenCalledOnce();
	});
});

describe('matchesRMinor', () => {
	it('matches the same major and minor version only', () => {
		expect(['4.6.1', '4.6', '4.60.0', '4.5.3'].map(v => matchesRMinor(v, '4.6')))
			.toEqual([true, true, false, false]);
	});
});

describe('rigEnvironment', () => {
	it('sets the variables rig\'s R wrapper sets, with / separators', () => {
		expect(rigEnvironment(path.join('C:\\Users\\me', 'proj'))).toEqual({
			RVENV: 'C:/Users/me/proj/.rvenv',
			R_LIBS_USER: 'C:/Users/me/proj/.rvenv/lib',
			R_LIBS: '',
			R_LIBS_SITE: '/nonexistent/rvenv-no-site',
			R_REPOSITORIES: 'C:/Users/me/proj/.rvenv/etc/repositories',
		});
	});
});

describe('isInRigProject', () => {
	const root = path.join(path.sep, 'work', 'proj');
	const other = path.join(path.sep, 'work', 'other');

	it('includes a console with no start folder, and a notebook by its file or else its working folder', () => {
		expect([
			isInRigProject(root),
			isInRigProject(root, { path: path.join(root, 'analysis', 'a.ipynb'), workingDirectory: other }),
			isInRigProject(root, { path: path.join(other, 'a.ipynb'), workingDirectory: root }),
			isInRigProject(root, { path: path.join(path.sep, 'work', 'proj2', 'a.ipynb') }),
			isInRigProject(root, { workingDirectory: root }),
			isInRigProject(root, {}),
		]).toEqual([true, true, false, false, true, false]);
	});

	it('includes a console with a start folder only when the folder is inside the project', () => {
		expect([
			isInRigProject(root, { workingDirectory: path.join(root, 'analysis') }),
			isInRigProject(root, { workingDirectory: other }),
		]).toEqual([true, false]);
	});
});

describe('rig mode and sync arguments', () => {
	it('reads the mode from `rig system dirs --json`', () => {
		expect([
			parseRigMode('{"mode": "user", "r_root": "/Users/me/.local/share/rig/r"}'),
			parseRigMode('{"mode": "admin"}'),
			parseRigMode('{"r_root": "/opt/R"}'),
			parseRigMode('error: unknown command'),
		]).toEqual(['user', 'admin', undefined, undefined]);
	});

	it('lets rig install R only in user mode', () => {
		expect([rigSyncArgs('user'), rigSyncArgs('admin'), rigSyncArgs(undefined)]).toEqual([
			['proj', 'sync'],
			['proj', 'sync', '--no-install-r'],
			['proj', 'sync', '--no-install-r'],
		]);
	});
});

describe('parseRigSyncError', () => {
	it('gives the last line rig wrote, without an error: prefix', () => {
		expect([
			parseRigSyncError('Resolving...\nError: R 4.6.1 is not installed, and --no-install-r was given\n\n'),
			parseRigSyncError('   \n'),
		]).toEqual(['R 4.6.1 is not installed, and --no-install-r was given', undefined]);
	});

	it('skips the log lines rig writes when stderr is not a terminal', () => {
		// The shape rig 0.11.1 writes on Windows.
		const stderr = [
			'[INFO] RIG START [pid:14644] C:\\Program Files\\rig\\rig.exe proj sync --no-install-r',
			'Error: No R version satisfies the project\'s R >= 4.7, specify one with --r-version.',
			'[ERROR] No R version satisfies the project\'s R >= 4.7',
			'[ERROR] rig proj sync failed',
			'[INFO] RIG END [pid:14644] C:\\Program Files\\rig\\rig.exe proj sync --no-install-r',
			'',
		].join('\r\n');
		expect([
			parseRigSyncError(stderr),
			parseRigSyncError('[ERROR] rig proj sync failed\n[INFO] RIG END [pid:1] rig proj sync\n'),
			parseRigSyncError('[INFO] RIG END [pid:1] rig proj sync\n'),
		]).toEqual([
			'No R version satisfies the project\'s R >= 4.7, specify one with --r-version.',
			'[ERROR] rig proj sync failed',
			undefined,
		]);
	});
});
