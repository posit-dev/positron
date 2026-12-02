/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The Azure clouds that host Azure Database for PostgreSQL: each cloud's server host name suffix and
 * the Entra ID resource whose access tokens its servers accept as passwords.
 *
 * The values are each cloud's `postgresqlServerEndpoint` and `ossrDbmsResourceId`, as published in its
 * Azure Resource Manager metadata (`https://<management host>/metadata/endpoints?api-version=2022-09-01`,
 * for example `management.azure.com`, `management.usgovcloudapi.net`, `management.chinacloudapi.cn`),
 * and match Azure CLI's built-in cloud definitions (`azure-cli-core/azure/cli/core/cloud.py`).
 */
const AZURE_POSTGRES_CLOUDS: ReadonlyArray<{ readonly hostSuffix: string; readonly resource: string }> = [
	// Azure (public cloud).
	{ hostSuffix: '.postgres.database.azure.com', resource: 'https://ossrdbms-aad.database.windows.net' },
	// Azure Government.
	{ hostSuffix: '.postgres.database.usgovcloudapi.net', resource: 'https://ossrdbms-aad.database.usgovcloudapi.net' },
	// Azure operated by 21Vianet (China).
	{ hostSuffix: '.postgres.database.chinacloudapi.cn', resource: 'https://ossrdbms-aad.database.chinacloudapi.cn' },
];

/**
 * A DNS host name: two or more labels of letters, digits and inner hyphens, separated by single dots.
 * Checked before the suffix so that a value which only ends like an Azure host (a socket path such as
 * `/tmp/x.postgres.database.azure.com`, or one with spaces, `#` or empty labels) is not taken for one.
 */
const DNS_HOST_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** An Azure Database for PostgreSQL server: the host name to connect to and its Entra ID resource. */
export interface AzurePostgresEndpoint {
	/** The host name, normalized: trimmed, lowercase, without a trailing dot. */
	readonly host: string;
	/** The Entra ID resource to request a token for. */
	readonly resource: string;
}

/**
 * The normalized host and the Entra ID resource to request a token for when connecting to the given
 * Azure Database for PostgreSQL host, or undefined when the host is not one. Connect with the
 * returned host rather than the one entered, so the name that passed the check is the name used.
 *
 * This is also the check that keeps the token from reaching other servers: the token is a bearer
 * credential every Azure PostgreSQL server in the cloud accepts, so it is only ever sent to a host
 * under that cloud's PostgreSQL domain. With certificate verification on, such a host has to present
 * a certificate only Microsoft can obtain. Private Link and VNet-integrated servers still match, as
 * their names (`<server>.privatelink.postgres.database.azure.com`) sit under the same domain.
 *
 * @param host The host name the user entered. Case, surrounding spaces and a trailing dot are ignored.
 */
export function azurePostgresEndpoint(host: string): AzurePostgresEndpoint | undefined {
	const normalized = host.trim().toLowerCase().replace(/\.$/, '');
	if (!DNS_HOST_NAME.test(normalized)) {
		return undefined;
	}
	const resource = AZURE_POSTGRES_CLOUDS.find(cloud => normalized.endsWith(cloud.hostSuffix))?.resource;
	return resource ? { host: normalized, resource } : undefined;
}
