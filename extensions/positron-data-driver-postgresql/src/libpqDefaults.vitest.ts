/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { createServer, Server } from 'net';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { findConnectionStringProblem, findDefaultRootCertificate, findLocalSocketDirectory, findMissingRootCertificate, parseKeywordValueConnectionString, redactConnectionString, toPostgresUrl, withDefaultUser, withLibpqSslModes, withLocalSocketHost, withoutPreferredSsl } from './libpqDefaults';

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

describe('findConnectionStringProblem', () => {
	it('rejects settings that pg cannot read as libpq would', () => {
		expect([
			'host=h dbname=sales connect_timeout=10 application_name=positron',
			'postgresql://h/sales?service=analytics',
			'postgresql://al,ice:se,cret@h/sales',
			'postgresql://alice:secret@a:5432,b:5432/sales',
			'postgresql://h/sales?host=a,b',
			'host=h dbname=sales hots=typo',
			'Server=db.postgres.database.azure.com;Database=sales;Port=5432;User Id=alice;Password=secret;Ssl Mode=Require;',
			'service=analytics dbname=sales',
			'host=h sslpassword=secret sslkey=/k',
			'host=a,b dbname=sales',
			'host=h port=5432,5433',
			`host=h dbname='unterminated`,
		].map(findConnectionStringProblem)).toEqual([
			undefined,
			// A URL is checked only for several hosts, so URLs that connected before still connect.
			undefined,
			// A comma in the user name or password is literal.
			undefined,
			{ kind: 'multipleHosts' },
			{ kind: 'multipleHosts' },
			{ kind: 'unknownKeyword', keyword: 'hots' },
			{ kind: 'unknownKeyword', keyword: 'Server' },
			{ kind: 'unsupportedKeyword', keyword: 'service' },
			{ kind: 'unsupportedKeyword', keyword: 'sslpassword' },
			{ kind: 'multipleHosts' },
			{ kind: 'multipleHosts' },
			{ kind: 'syntax' },
		]);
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
		const names = ['sales+eu', 'a&b=c', 'a/b', 'a%2Bb', 'a;b,c:d@e$f', 'caf\u00e9'];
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
			unsupported: toPostgresUrl('service=analytics dbname=sales'),
		}).toEqual({
			url: 'postgres://alice@db.example.com/sales',
			invalid: undefined,
			unsupported: undefined,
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
			'host=h sslkey=/k sslpassword=hunter2',
			'postgresql://db.example.com/sales?sslkey=/k&sslpassword=hunter2',
			'postgresql://alice:hunter2@h1:5432,h2:5432/sales?sslpassword=hunter2&sslmode=require',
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

	it('reads allow as prefer, and gives verify-ca a CA file or else verify-full', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'pg-root-'));
		try {
			const rootCertificate = path.join(directory, 'root.crt');
			await writeFile(rootCertificate, 'test CA');
			const base = 'postgresql://alice@db.example.com/sales';
			const sslOf = (connectionString: string) => new Client({ connectionString }).ssl as { ca?: string } | boolean;
			expect({
				allow: sslOf(withLibpqSslModes(`${base}?sslmode=allow`)),
				verifyCaWithDefault: (sslOf(withLibpqSslModes(`${base}?sslmode=verify-ca`, rootCertificate)) as { ca?: string }).ca,
				verifyCaWithout: sslOf(withLibpqSslModes(`${base}?sslmode=verify-ca`)),
				allowFallback: new Client({ connectionString: withoutPreferredSsl(withLibpqSslModes(`${base}?sslmode=allow`)) }).ssl,
			}).toEqual({
				allow: { rejectUnauthorized: false },
				verifyCaWithDefault: 'test CA',
				verifyCaWithout: {},
				allowFallback: false,
			});
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it('leaves strings it should not change as they are', () => {
		const unchanged = [
			'postgresql://db.example.com/sales?sslmode=require&uselibpqcompat=false',
			'host=db.example.com dbname=sales',
			'mysql://db.example.com/sales',
		];
		expect(unchanged.map(value => withLibpqSslModes(value))).toEqual(unchanged);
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

describe('findDefaultRootCertificate', () => {
	it('uses PGSSLROOTCERT, else the file in the home directory, when it exists', async () => {
		const found = new Set(['/etc/ssl/pg-ca.crt', path.join(os.homedir(), '.postgresql', 'root.crt')]);
		const exists = async (candidate: string) => found.has(candidate);
		vi.stubEnv('PGSSLROOTCERT', '/etc/ssl/pg-ca.crt');
		const fromEnvironment = await findDefaultRootCertificate(exists);
		vi.stubEnv('PGSSLROOTCERT', '/missing.crt');
		const missing = await findDefaultRootCertificate(exists);
		vi.stubEnv('PGSSLROOTCERT', '');
		const fromHome = await findDefaultRootCertificate(exists);
		vi.unstubAllEnvs();
		expect({ fromEnvironment, missing, fromHome: process.platform === 'win32' ? 'n/a' : fromHome }).toEqual({
			fromEnvironment: '/etc/ssl/pg-ca.crt',
			missing: undefined,
			fromHome: process.platform === 'win32' ? 'n/a' : path.join(os.homedir(), '.postgresql', 'root.crt'),
		});
	});
});

describe('findLocalSocketDirectory', () => {
	let root: string;
	const servers: Server[] = [];
	beforeEach(async () => {
		root = await mkdtemp(path.join(os.tmpdir(), 'pg-socket-'));
	});
	afterEach(async () => {
		await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
		await rm(root, { recursive: true, force: true });
	});

	// Listens on a Unix domain socket, as a running local server does.
	const listen = async (socketPath: string) => {
		const server = createServer(socket => socket.destroy());
		servers.push(server);
		await new Promise<void>(resolve => server.listen(socketPath, resolve));
	};

	it('returns the first directory whose socket for the port accepts a connection', async () => {
		const [debian, mac, other] = ['debian', 'mac', 'other'].map(name => path.join(root, name));
		await Promise.all([debian, mac, other].map(directory => mkdir(directory)));
		// A stale socket file, left by a server that stopped without cleaning up.
		await writeFile(path.join(mac, '.s.PGSQL.5432'), '');
		await listen(path.join(other, '.s.PGSQL.5432'));
		await listen(path.join(debian, '.s.PGSQL.5433'));

		expect({
			port5432: await findLocalSocketDirectory(5432, [debian, mac, other]),
			port5433: await findLocalSocketDirectory(5433, [debian, mac, other]),
			port5434: await findLocalSocketDirectory(5434, [debian, mac, other]),
		}).toEqual({
			port5432: other,
			port5433: debian,
			port5434: undefined,
		});
	});
});

describe('withLocalSocketHost', () => {
	// Finds a socket only for port 5433, and records the ports it is asked about.
	const asked: number[] = [];
	const findSocket = async (port: number) => {
		asked.push(port);
		return port === 5433 ? '/var/run/postgresql' : undefined;
	};
	const hostOf = async (connectionString: string, env: NodeJS.ProcessEnv = {}) =>
		new Client({ connectionString: await withLocalSocketHost(connectionString, env, findSocket) }).host;

	it('connects through the local socket only when the string names no host', async () => {
		asked.length = 0;
		expect({
			noHost: await hostOf(toPostgresUrl('dbname=sales port=5433')!),
			pgport: await hostOf('postgresql:///sales', { PGPORT: '5433' }),
			noSocket: await hostOf('postgresql:///sales'),
			host: await hostOf('postgresql://db.example.com:5433/sales'),
			hostParameter: await hostOf(toPostgresUrl('host=db.example.com port=5433')!),
			// pg reads PGHOST itself, so the string stays as it is.
			pghost: await withLocalSocketHost('postgresql:///sales', { PGHOST: 'db.example.com', PGPORT: '5433' }, findSocket),
			asked,
		}).toEqual({
			noHost: '/var/run/postgresql',
			pgport: '/var/run/postgresql',
			noSocket: 'localhost',
			host: 'db.example.com',
			hostParameter: 'db.example.com',
			pghost: 'postgresql:///sales',
			asked: [5433, 5433, 5432],
		});
	});
});

describe('withDefaultUser', () => {
	const userOf = (connectionString: string) => new Client({ connectionString }).user;

	it('names the operating system account only when the string names no user', () => {
		const withRoot = (connectionString: string, env: NodeJS.ProcessEnv = {}) => withDefaultUser(connectionString, env, () => 'root');
		expect({
			url: userOf(withRoot('postgresql://localhost/local_shop')),
			keywordValue: userOf(withRoot(toPostgresUrl('dbname=local_shop')!)),
			urlUser: withRoot('postgresql://alice@localhost/local_shop'),
			userParameter: withRoot(toPostgresUrl('dbname=local_shop user=alice')!),
			// pg reads PGUSER itself, so the string stays as it is.
			pguser: withRoot('postgresql://localhost/local_shop', { PGUSER: 'alice' }),
			noAccount: withDefaultUser('postgresql://localhost/local_shop', {}, () => undefined),
		}).toEqual({
			url: 'root',
			keywordValue: 'root',
			urlUser: 'postgresql://alice@localhost/local_shop',
			userParameter: toPostgresUrl('dbname=local_shop user=alice'),
			pguser: 'postgresql://localhost/local_shop',
			noAccount: 'postgresql://localhost/local_shop',
		});
	});
});

describe('findMissingRootCertificate', () => {
	const selfSigned = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
	const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
	const missing = async () => false;

	it('names the default CA file only when verify-ca failed without one', async () => {
		vi.stubEnv('PGSSLROOTCERT', '/certs/root.crt');
		const verifyCa = 'postgresql://h/sales?sslmode=verify-ca';
		expect({
			missing: await findMissingRootCertificate(verifyCa, selfSigned, missing),
			present: await findMissingRootCertificate(verifyCa, selfSigned, async () => true),
			sslrootcert: await findMissingRootCertificate(`${verifyCa}&sslrootcert=/ca.pem`, selfSigned, missing),
			verifyFull: await findMissingRootCertificate('postgresql://h/sales?sslmode=verify-full', selfSigned, missing),
			otherError: await findMissingRootCertificate(verifyCa, refused, missing),
		}).toEqual({
			missing: '/certs/root.crt',
			present: undefined,
			sslrootcert: undefined,
			verifyFull: undefined,
			otherError: undefined,
		});
	});
});
