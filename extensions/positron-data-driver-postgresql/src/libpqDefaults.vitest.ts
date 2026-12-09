/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { findLocalSocketDirectory, withLibpqSslModes } from './libpqDefaults';

describe('withLibpqSslModes', () => {
	// The SSL options pg derives from a connection string, which is what reaches the TLS socket.
	const sslFor = (connectionString: string) => new Client({ connectionString: withLibpqSslModes(connectionString) }).ssl;

	it('gives each sslmode its libpq meaning in pg', () => {
		const base = 'postgresql://alice:secret@db.example.com:5432/sales';
		expect({
			none: sslFor(base),
			disable: sslFor(`${base}?sslmode=disable`),
			require: sslFor(`${base}?sslmode=require`),
			verifyFull: sslFor(`${base}?sslmode=verify-full`),
		}).toEqual({
			none: false,
			disable: false,
			// libpq's require encrypts without verifying the server certificate.
			require: { rejectUnauthorized: false },
			verifyFull: {},
		});
	});

	it('leaves strings it should not change as they are', () => {
		const unchanged = [
			'postgresql://db.example.com/sales?sslmode=require&uselibpqcompat=false',
			'host=db.example.com dbname=sales',
			'mysql://db.example.com/sales',
		];
		expect(unchanged.map(withLibpqSslModes)).toEqual(unchanged);
	});
});

describe('findLocalSocketDirectory', () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), 'pg-socket-'));
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('returns the first directory that holds the socket for the port', async () => {
		const [debian, mac, other] = ['debian', 'mac', 'other'].map(name => path.join(root, name));
		await Promise.all([debian, mac, other].map(directory => mkdir(directory)));
		await writeFile(path.join(mac, '.s.PGSQL.5432'), '');
		await writeFile(path.join(other, '.s.PGSQL.5432'), '');
		await writeFile(path.join(debian, '.s.PGSQL.5433'), '');

		expect({
			port5432: await findLocalSocketDirectory(5432, [debian, mac, other]),
			port5433: await findLocalSocketDirectory(5433, [debian, mac, other]),
			port5434: await findLocalSocketDirectory(5434, [debian, mac, other]),
		}).toEqual({
			port5432: mac,
			port5433: debian,
			port5434: undefined,
		});
	});
});
