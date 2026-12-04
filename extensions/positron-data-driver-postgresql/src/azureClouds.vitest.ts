/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { azurePostgresEndpoint } from './azureClouds';

// The expected values are each cloud's `postgresqlServerEndpoint` and `ossrDbmsResourceId` from its
// Azure Resource Manager metadata, e.g. https://management.azure.com/metadata/endpoints?api-version=2022-09-01
// (and management.usgovcloudapi.net, management.chinacloudapi.cn for the other clouds).
describe('azurePostgresEndpoint', () => {
	it('maps each Azure cloud\'s PostgreSQL hosts to that cloud\'s token resource', () => {
		const azurePostgresResource = (host: string) => azurePostgresEndpoint(host)?.resource;
		const hosts = [
			'myserver.postgres.database.azure.com',
			'myserver.postgres.database.usgovcloudapi.net',
			'myserver.postgres.database.chinacloudapi.cn',
			// Private Link and VNet-integrated servers.
			'myserver.privatelink.postgres.database.azure.com',
			'myserver.private.postgres.database.azure.com',
			// Case, a trailing dot, and surrounding spaces are ignored.
			'  MyServer.Postgres.Database.Azure.COM.  ',
		];
		expect(Object.fromEntries(hosts.map(host => [host, azurePostgresResource(host)]))).toEqual({
			'myserver.postgres.database.azure.com': 'https://ossrdbms-aad.database.windows.net',
			'myserver.postgres.database.usgovcloudapi.net': 'https://ossrdbms-aad.database.usgovcloudapi.net',
			'myserver.postgres.database.chinacloudapi.cn': 'https://ossrdbms-aad.database.chinacloudapi.cn',
			'myserver.privatelink.postgres.database.azure.com': 'https://ossrdbms-aad.database.windows.net',
			'myserver.private.postgres.database.azure.com': 'https://ossrdbms-aad.database.windows.net',
			'  MyServer.Postgres.Database.Azure.COM.  ': 'https://ossrdbms-aad.database.windows.net',
		});
	});

	it('rejects hosts that are not Azure Database for PostgreSQL servers', () => {
		const hosts = [
			// Not Azure.
			'db.example.com',
			'localhost',
			'10.0.0.4',
			// Look-alikes: the suffix must start at a label boundary and end the name.
			'evilpostgres.database.azure.com',
			'myserver.postgres.database.azure.com.example.com',
			'myserver.postgres.database.azure.co',
			// Other Azure database services share the token resource but are not PostgreSQL.
			'myserver.database.windows.net',
			'myserver.mysql.database.azure.com',
			// The resource host itself, and the bare suffix.
			'ossrdbms-aad.database.windows.net',
			'postgres.database.azure.com',
			'',
			// Not a DNS name, though it ends with an Azure PostgreSQL suffix: a socket path, spaces,
			// a fragment, empty labels, and labels that start or end with a hyphen.
			'/tmp/x.postgres.database.azure.com',
			'my server.postgres.database.azure.com',
			'x#.postgres.database.azure.com',
			'evil.com#.postgres.database.azure.com',
			'.postgres.database.azure.com',
			'x..postgres.database.azure.com',
			'-x.postgres.database.azure.com',
			'x-.postgres.database.azure.com',
			'user@x.postgres.database.azure.com',
			'x.postgres.database.azure.com:5432',
		];
		expect(hosts.filter(host => azurePostgresEndpoint(host) !== undefined)).toEqual([]);
	});

	it('returns the normalized host, which is the one to connect to', () => {
		expect(azurePostgresEndpoint('  My-Server.Postgres.Database.Azure.COM.  ')).toEqual({
			host: 'my-server.postgres.database.azure.com',
			resource: 'https://ossrdbms-aad.database.windows.net',
		});
	});
});
