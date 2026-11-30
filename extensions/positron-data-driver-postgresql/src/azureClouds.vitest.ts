/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { azurePostgresResource } from './azureClouds';

// The expected values are each cloud's `postgresqlServerEndpoint` and `ossrDbmsResourceId` from its
// Azure Resource Manager metadata, e.g. https://management.azure.com/metadata/endpoints?api-version=2022-09-01
// (and management.usgovcloudapi.net, management.chinacloudapi.cn for the other clouds).
describe('azurePostgresResource', () => {
	it('maps each Azure cloud\'s PostgreSQL hosts to that cloud\'s token resource', () => {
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
		];
		expect(hosts.filter(host => azurePostgresResource(host) !== undefined)).toEqual([]);
	});
});
