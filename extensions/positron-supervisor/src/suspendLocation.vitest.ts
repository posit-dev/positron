/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { deleteSuspendedSessions, expandPath, listSuspendedSessions, moveSuspendedSessions, RelocateChoice, SuspendLocation } from './suspendLocation';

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

describe('SuspendLocation', () => {
	let root: string;
	let file: string;
	let configured: string;
	let accept: (apply: boolean) => void;
	let onChoose: () => void;
	let offers: number;
	let choice: RelocateChoice | undefined;
	let canSwitch: boolean;
	let asked: string[];
	let switched: string[];

	function createLocation() {
		return new SuspendLocation(file, {
			configured: () => configured,
			resolve: location => path.join(root, location || 'default'),
			offerApply: () => {
				offers++;
				return new Promise(resolve => accept = resolve);
			},
			chooseRelocation: async (count, from, to) => {
				asked.push(`${count}: ${path.basename(from)} -> ${path.basename(to)}`);
				onChoose();
				return choice;
			},
			switchTo: async dir => {
				switched.push(path.basename(dir));
				return canSwitch;
			},
			reportRelocated: () => { },
			onDidSwitch: () => { },
			log: () => { },
		});
	}

	/** Starts an offer and waits for it to be shown. */
	async function startOffer(location: SuspendLocation) {
		const done = location.offer();
		await vi.waitFor(() => expect(offers).toBe(1));
		return { done };
	}

	async function sessionsIn(dir: string) {
		return listSuspendedSessions(path.join(root, dir));
	}

	beforeEach(async () => {
		root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'suspend-location-'));
		file = path.join(root, 'storage', 'location.json');
		configured = '';
		onChoose = () => { };
		offers = 0;
		choice = 'move';
		canSwitch = true;
		asked = [];
		switched = [];
		const session = path.join(root, 'default', 'sessions', 'a');
		await fs.promises.mkdir(session, { recursive: true });
		await fs.promises.writeFile(path.join(session, 'session.json'), JSON.stringify({ state: 'suspended' }));
	});

	afterEach(async () => {
		await fs.promises.rm(root, { recursive: true, force: true });
	});

	test('offers once while a path is typed, and applies the finished path', async () => {
		const location = createLocation();
		configured = 'half';
		const offer = await startOffer(location);
		configured = 'finished';
		await location.offer();
		expect({ offers, asked, switched }).toEqual({ offers: 1, asked: [], switched: [] });

		accept(true);
		await offer.done;
		expect({ offers, asked, switched, moved: await sessionsIn('finished') }).toEqual({
			offers: 1, asked: ['1: default -> finished'], switched: ['finished'], moved: ['a'],
		});
	});

	test('offers again when the setting is saved while a change is applied', async () => {
		const location = createLocation();
		configured = 'half';
		onChoose = () => { configured = 'finished'; };
		const offer = await startOffer(location);
		accept(true);
		await vi.waitFor(() => expect(offers).toBe(2));
		accept(true);
		await offer.done;
		expect({ asked, moved: await sessionsIn('finished') }).toEqual({
			asked: ['1: default -> half', '1: half -> finished'], moved: ['a'],
		});
	});

	test.each([
		['the offer is dismissed', () => { accept(false); }],
		['the choice is canceled', () => { choice = undefined; accept(true); }],
		['the folder is refused', () => { canSwitch = false; accept(true); }],
		['the setting is restored', () => { configured = ''; accept(true); }],
	])('keeps the location in use when %s', async (_name, respond) => {
		const location = createLocation();
		configured = 'new';
		const offer = await startOffer(location);
		respond();
		await offer.done;
		expect({ dir: path.basename(await location.currentDir()), left: await sessionsIn('default') })
			.toEqual({ dir: 'default', left: ['a'] });
	});

	test('a new supervisor adopts the setting only when no sessions are left behind', async () => {
		await createLocation().prepareStart();
		configured = 'new';
		const location = createLocation();
		expect(path.basename(await location.prepareStart())).toBe('default');
		await deleteSuspendedSessions(['a'], path.join(root, 'default'));
		expect(path.basename(await location.prepareStart())).toBe('new');
	});

	test('other windows and later launches use the applied location', async () => {
		const location = createLocation();
		const other = createLocation();
		configured = 'new';
		const offer = await startOffer(location);
		accept(true);
		await offer.done;
		await other.refresh();
		await other.refresh();
		configured = 'typing';
		expect({ other: path.basename(await other.currentDir()), later: path.basename(await createLocation().currentDir()), switched })
			.toEqual({ other: 'new', later: 'new', switched: ['new', 'new'] });
	});
});
