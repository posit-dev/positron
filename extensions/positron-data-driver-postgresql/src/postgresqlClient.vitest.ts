/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { AddressInfo, createServer, Server, Socket } from 'net';
import { Client } from 'pg';
import { withLibpqSslModes, withoutPreferredSsl } from './libpqDefaults';
import { PostgreSQLClient } from './postgresqlClient';

// The protocol code of the SSLRequest message that a client sends before it asks for TLS.
const SSL_REQUEST_CODE = 80877103;

/**
 * Starts a fake PostgreSQL server with SSL off. It answers an SSLRequest with 'N', as a real server
 * does, and accepts any startup message without a password. Records the first message of each
 * connection.
 */
async function startServerWithoutSsl(): Promise<{ server: Server; port: number; firstMessages: string[] }> {
	const firstMessages: string[] = [];
	const server = createServer((socket: Socket) => {
		socket.on('error', () => { });
		socket.on('data', data => {
			if (data.length === 8 && data.readInt32BE(4) === SSL_REQUEST_CODE) {
				firstMessages.push('ssl-request');
				socket.write('N');
			} else if (data[0] !== 'X'.charCodeAt(0)) {
				firstMessages.push('startup');
				const authenticationOk = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
				const readyForQuery = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
				socket.write(Buffer.concat([authenticationOk, readyForQuery]));
			}
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return { server, port: (server.address() as AddressInfo).port, firstMessages };
}

describe('PostgreSQLClient against a server without SSL', () => {
	let fake: Awaited<ReturnType<typeof startServerWithoutSsl>>;
	beforeEach(async () => {
		fake = await startServerWithoutSsl();
	});
	afterEach(async () => {
		await new Promise(resolve => fake.server.close(resolve));
	});

	const clientFor = (sslmode: string) => {
		const connectionString = withLibpqSslModes(`postgresql://alice@127.0.0.1:${fake.port}/sales?sslmode=${sslmode}`);
		const plaintext = withoutPreferredSsl(connectionString);
		return new PostgreSQLClient(async () => new Client({ connectionString }), {
			createPlaintextPgClient: plaintext ? async () => new Client({ connectionString: plaintext }) : undefined,
		});
	};

	it('connects without SSL under sslmode=prefer, as libpq does', async () => {
		const client = clientFor('prefer');
		await client.connect();
		await client.end();
		expect(fake.firstMessages).toEqual(['ssl-request', 'startup']);
	});

	it('does not fall back under sslmode=require', async () => {
		await expect(clientFor('require').connect()).rejects.toThrow('The server does not support SSL connections');
		expect(fake.firstMessages).toEqual(['ssl-request']);
	});
});
