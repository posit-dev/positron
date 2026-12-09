/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Helpers that make the pg client behave like libpq where the two differ. The code this driver
// generates (psycopg2, SQLAlchemy, RPostgres) runs on libpq, so a connection that works in the Data
// Connections pane must mean the same thing as the generated code.

import { promises as fsPromises } from 'fs';
import * as path from 'path';

/**
 * Returns a URL connection string that asks pg to read `sslmode` with libpq semantics. pg 8 treats
 * `prefer`, `require` and `verify-ca` as `verify-full`, so a provider URL with `sslmode=require`
 * fails against a server whose certificate is not publicly trusted (Amazon RDS, for example), while
 * libpq connects. The `uselibpqcompat` parameter is read by pg's connection string parser and is not
 * sent to the server. A string that already sets it, or that is not a PostgreSQL URL, is returned
 * unchanged.
 */
export function withLibpqSslModes(connectionString: string): string {
	let url: URL;
	try {
		url = new URL(connectionString);
	} catch {
		return connectionString;
	}
	if ((url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') || url.searchParams.has('uselibpqcompat')) {
		return connectionString;
	}
	url.searchParams.set('uselibpqcompat', 'true');
	return url.toString();
}

/**
 * The directories where PostgreSQL servers put their Unix domain socket by default. Debian, Ubuntu
 * and RHEL builds use /var/run/postgresql (/run/postgresql on newer systems, where /var/run links to
 * /run). macOS builds (Homebrew, Postgres.app) and builds from source use /tmp.
 */
export const DEFAULT_SOCKET_DIRECTORIES: readonly string[] = ['/var/run/postgresql', '/run/postgresql', '/tmp'];

/** Whether a path exists. */
async function pathExists(candidate: string): Promise<boolean> {
	try {
		await fsPromises.access(candidate);
		return true;
	} catch {
		return false;
	}
}

/**
 * Finds the directory of the local server's Unix domain socket for the given port, the first of
 * `directories` that holds `.s.PGSQL.<port>`. libpq looks for the socket in its compiled-in
 * directory when no host is given, but pg connects over TCP to localhost instead. On Debian and
 * Ubuntu the default server configuration allows passwordless (peer) login only over the socket, so
 * without this the local-server mechanism fails there. Undefined when no socket is found.
 * @param port The server port, which names the socket file.
 * @param directories The directories to look in, in order.
 * @param exists Tells whether a path exists. Overridden in tests.
 */
export async function findLocalSocketDirectory(
	port: number,
	directories: readonly string[] = DEFAULT_SOCKET_DIRECTORIES,
	exists: (candidate: string) => Promise<boolean> = pathExists
): Promise<string | undefined> {
	for (const directory of directories) {
		if (await exists(path.join(directory, `.s.PGSQL.${port}`))) {
			return directory;
		}
	}
	return undefined;
}
