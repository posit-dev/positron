/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { findLocalSocketDirectory, parseKeywordValueConnectionString, redactConnectionString, toPostgresUrl, withLibpqSslModes, withoutPreferredSsl } from './libpqDefaults';

describe('parseKeywordValueConnectionString', () => {
	it('follows libpq quoting and escaping rules', () => {
		const settings = parseKeywordValueConnectionString(
			`host=db.example.com port = 5433  dbname='my db' user=al\\ ice password='it\\'s \\\\ secret' options='' user=bob`
		);
		expect(Object.fromEntries(settings!)).toEqual({
			host: 'db.example.com',
			port: '5433',
			dbname: 'my db',
			// A repeated keyword keeps its last value.
			user: 'bob',
			password: 'it\'s \\ secret',
			options: '',
		});
	});

	it('rejects strings that are not keyword/value settings', () => {
		const invalid = ['', '   ', 'db.example.com', 'host', 'host=x =y', `password='unterminated`];
		expect(invalid.map(parseKeywordValueConnectionString)).toEqual(invalid.map(() => undefined));
	});
});

describe('toPostgresUrl', () => {
	// The settings pg connects with, which must be what the user wrote.
	const pgSettingsFor = (connectionString: string) => {
		const { connectionParameters: p } = new Client({ connectionString: toPostgresUrl(connectionString) }) as unknown as {
			connectionParameters: { host: string; port: number; user: string; password: string; database: string };
		};
		return { host: p.host, port: p.port, user: p.user, password: p.password, database: p.database };
	};

	it('converts keyword/value strings into URLs that pg reads correctly', () => {
		expect({
			tcp: pgSettingsFor(`host=db.example.com port=5433 dbname='my db' user=alice password='p@ss w/rd?#&'`),
			socket: pgSettingsFor('host=/var/run/postgresql user=alice dbname=sales'),
			ipv6: pgSettingsFor('host=::1 dbname=sales user=alice'),
		}).toEqual({
			tcp: { host: 'db.example.com', port: 5433, user: 'alice', password: 'p@ss w/rd?#&', database: 'my db' },
			socket: { host: '/var/run/postgresql', port: 5432, user: 'alice', password: null, database: 'sales' },
			ipv6: { host: '::1', port: 5432, user: 'alice', password: null, database: 'sales' },
		});
	});

	it('keeps URL-reserved characters in the database name', () => {
		const names = ['sales+eu', 'a&b=c', 'a/b', 'a%2Bb', 'a;b,c:d@e$f', 'café'];
		expect(names.map(name => pgSettingsFor(`host=h dbname='${name}'`).database)).toEqual(names);
	});

	it('passes other settings through as query parameters', () => {
		const url = new URL(toPostgresUrl('host=h sslmode=require application_name=positron')!);
		expect(Object.fromEntries(url.searchParams)).toEqual({ host: 'h', sslmode: 'require', application_name: 'positron' });
	});

	it('returns URLs unchanged and rejects anything else', () => {
		expect({
			url: toPostgresUrl('postgres://alice@db.example.com/sales'),
			invalid: toPostgresUrl('db.example.com:5432/sales'),
		}).toEqual({
			url: 'postgres://alice@db.example.com/sales',
			invalid: undefined,
		});
	});
});

describe('redactConnectionString', () => {
	it('masks the password wherever the connection string carries it', () => {
		const redacted = [
			'postgresql://alice:hunter2@db.example.com/sales',
			'postgresql://db.example.com/sales?user=alice&password=hunter2',
			`host=h password=hunter2 dbname=sales`,
			`host=h password='hunter2 has spaces' dbname=sales`,
			`host=h password='hunter2\\' dbname=leaked' user=alice`,
			`host=h password=hunter2\\ leaked user=alice`,
			`host=h password='hunter2 unterminated`,
		].map(redactConnectionString);
		expect(redacted.filter(value => /hunter2|leaked/.test(value))).toEqual([]);
	});

	it('leaves a connection string with no password unchanged', () => {
		expect(redactConnectionString('host=h dbname=sales')).toBe('host=h dbname=sales');
	});
});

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

describe('withoutPreferredSsl', () => {
	it('turns off SSL only for sslmode=prefer', () => {
		const base = 'postgresql://alice@db.example.com/sales';
		const fallback = withoutPreferredSsl(`${base}?sslmode=prefer&uselibpqcompat=true`);
		expect({
			pgSsl: new Client({ connectionString: fallback }).ssl,
			others: [`${base}`, `${base}?sslmode=require`, `${base}?sslmode=verify-full`, 'host=h sslmode=prefer'].map(withoutPreferredSsl),
		}).toEqual({
			pgSsl: false,
			others: [undefined, undefined, undefined, undefined],
		});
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
