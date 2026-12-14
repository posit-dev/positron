/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { deleteSuspendedSessions, expandPath, listSuspendedSessions, moveSuspendedSessions } from './suspendLocation';

describe('expandPath', () => {
	test('expands ~, environment variables, and the host name', () => {
		const env = { DATA: '/data', USER: 'me' };
		expect([
			expandPath('~', env),
			expandPath('~/suspended', env),
			expandPath('${DATA}/${env:USER}/s', env),
			expandPath('/s/${HOSTNAME}', env),
			expandPath('/s/${HOSTNAME}', { HOSTNAME: 'box' }),
			expandPath('/s/${MISSING}/x', env),
			expandPath('/a~/b', env),
		]).toEqual([
			os.homedir(),
			path.join(os.homedir(), 'suspended'),
			'/data/me/s',
			`/s/${os.hostname()}`,
			'/s/box',
			'/s//x',
			'/a~/b',
		]);
	});
});

describe('suspended session relocation', () => {
	let root: string;
	let from: string;
	let to: string;

	async function writeSession(id: string, state: string) {
		const dir = path.join(from, 'sessions', id);
		await fs.promises.mkdir(path.join(dir, 'kernel-1'), { recursive: true });
		await fs.promises.writeFile(path.join(dir, 'session.json'), JSON.stringify({ session_id: id, state }));
	}

	beforeEach(async () => {
		root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'suspend-location-'));
		from = path.join(root, 'old');
		to = path.join(root, 'new', 'store');
		await writeSession('a', 'suspended');
		await writeSession('b', 'suspended');
		await writeSession('c', 'resuming');
		await fs.promises.mkdir(path.join(from, 'sessions', 'd'));
	});

	afterEach(async () => {
		await fs.promises.rm(root, { recursive: true, force: true });
	});

	test('lists only suspended sessions', async () => {
		expect((await listSuspendedSessions(from)).sort()).toEqual(['a', 'b']);
		expect(await listSuspendedSessions(path.join(root, 'missing'))).toEqual([]);
	});

	test('moves sessions into a private store', async () => {
		expect(await moveSuspendedSessions(['a', 'b'], from, to)).toEqual([]);
		expect({
			moved: (await listSuspendedSessions(to)).sort(),
			left: (await fs.promises.readdir(path.join(from, 'sessions'))).sort(),
			kernel: (await fs.promises.stat(path.join(to, 'sessions', 'a', 'kernel-1'))).isDirectory(),
			mode: (await fs.promises.stat(to)).mode & 0o777,
		}).toEqual({ moved: ['a', 'b'], left: ['c', 'd'], kernel: true, mode: 0o700 });
	});

	test('deletes sessions', async () => {
		expect(await deleteSuspendedSessions(['a'], from)).toEqual([]);
		expect((await fs.promises.readdir(path.join(from, 'sessions'))).sort()).toEqual(['b', 'c', 'd']);
	});
});
