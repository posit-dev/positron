/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Helpers that make the pg client behave like libpq where the two differ. The code this driver
// generates (psycopg2, SQLAlchemy, RPostgres) runs on libpq, so a connection that works in the Data
// Connections pane must mean the same thing as the generated code.

import { promises as fsPromises } from 'fs';
import * as path from 'path';

/** Whether a string is a PostgreSQL URL, which libpq recognizes by its scheme. */
function isPostgresUrl(connectionString: string): boolean {
	return /^postgres(?:ql)?:\/\//i.test(connectionString.trim());
}

/**
 * Parses a libpq keyword/value connection string (`host=localhost dbname='my db'`) into its
 * settings, following libpq's rules: settings are separated by whitespace, spaces around `=` are
 * optional, a value in single quotes can be empty or hold spaces, and a backslash escapes the next
 * character in quoted and unquoted values. A repeated keyword keeps its last value. Undefined when
 * the string is empty or is not valid keyword/value syntax.
 */
export function parseKeywordValueConnectionString(connectionString: string): Map<string, string> | undefined {
	const settings = new Map<string, string>();
	let i = 0;
	const length = connectionString.length;
	const skipSpace = () => {
		while (i < length && /\s/.test(connectionString[i])) {
			i++;
		}
	};
	for (skipSpace(); i < length; skipSpace()) {
		const keywordStart = i;
		while (i < length && connectionString[i] !== '=' && !/\s/.test(connectionString[i])) {
			i++;
		}
		const keyword = connectionString.slice(keywordStart, i);
		skipSpace();
		if (!keyword || connectionString[i] !== '=') {
			return undefined;
		}
		i++;
		skipSpace();
		let value = '';
		if (connectionString[i] === '\'') {
			i++;
			for (; ;) {
				if (i >= length) {
					// Unterminated quoted value.
					return undefined;
				}
				const char = connectionString[i++];
				if (char === '\'') {
					break;
				}
				if (char === '\\' && i < length) {
					value += connectionString[i++];
				} else {
					value += char;
				}
			}
		} else {
			while (i < length && !/\s/.test(connectionString[i])) {
				const char = connectionString[i++];
				if (char === '\\' && i < length) {
					value += connectionString[i++];
				} else {
					value += char;
				}
			}
		}
		settings.set(keyword, value);
	}
	return settings.size > 0 ? settings : undefined;
}

/**
 * Returns the URL path that pg reads back as the given database name. pg decodes the path with
 * decodeURI, which leaves reserved escapes such as %2B encoded, so the name is encoded with encodeURI
 * to keep characters such as + and & literal. Only ? and # are escaped beyond that, because they would
 * end the path; pg cannot decode those two, so a name that contains one does not round-trip.
 */
export function toUrlDatabasePath(database: string): string {
	return `/${encodeURI(database).replace(/[?#]/g, character => encodeURIComponent(character))}`;
}

/**
 * Returns a connection string in the PostgreSQL URL form, which is the only form pg can parse. A URL
 * is returned unchanged. A libpq keyword/value string is converted to `postgresql:///<dbname>` with
 * every other setting as a query parameter, which both libpq and pg accept. Query parameters avoid
 * two problems with the host part of a URL: a socket directory cannot go there, and pg keeps the
 * brackets of an IPv6 host. Undefined when the string is neither form.
 */
export function toPostgresUrl(connectionString: string): string | undefined {
	if (isPostgresUrl(connectionString)) {
		return connectionString;
	}
	const settings = parseKeywordValueConnectionString(connectionString);
	if (!settings) {
		return undefined;
	}
	const url = new URL('postgresql:///');
	for (const [keyword, value] of settings) {
		if (keyword === 'dbname') {
			url.pathname = toUrlDatabasePath(value);
		} else {
			url.searchParams.set(keyword, value);
		}
	}
	return url.toString();
}

/** The mask substituted for a password when redacting a connection string for display. */
const REDACTED_PASSWORD = '****';

/**
 * Produces a display-safe form of a connection string by masking the embedded password, used as the
 * field placeholder when editing an existing connection-string connection. Handles the URL form
 * (postgresql://user:password@host/db, or a `password` query parameter) by parsing and re-serializing
 * with the password masked, and the key=value form (password=secret) by masking the password value in
 * place. A quoted or unquoted value can hold backslash escapes, as in libpq, so an escaped quote or
 * space does not end the masked value early. Returns the input
 * unchanged when no password is present.
 */
export function redactConnectionString(connectionString: string): string {
	// URL form: mask the password component, then re-serialize. Re-encoding is acceptable here since
	// the result is only ever shown as a read-only placeholder, never used to connect.
	try {
		const url = new URL(connectionString);
		if (url.protocol === 'postgresql:' || url.protocol === 'postgres:') {
			if (!url.password && !url.searchParams.has('password')) {
				return connectionString;
			}
			if (url.password) {
				url.password = REDACTED_PASSWORD;
			}
			if (url.searchParams.has('password')) {
				url.searchParams.set('password', REDACTED_PASSWORD);
			}
			return url.toString();
		}
	} catch {
		// Not a URL; fall through to DSN handling.
	}

	// key=value DSN form: mask the value of any password / pgpassword key, preserving the rest.
	return connectionString.replace(
		/\b(password|pgpassword)(\s*=\s*)('(?:[^'\\]|\\.)*'?|"[^"]*"|(?:\\.|[^\s\\])+)/gi,
		`$1$2${REDACTED_PASSWORD}`
	);
}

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
 * Returns a copy of a PostgreSQL URL with `sslmode=prefer` changed to `sslmode=disable`, for the
 * second attempt that libpq makes when the server refuses SSL under `prefer`. pg makes no second
 * attempt: with `uselibpqcompat`, `prefer` only skips the certificate check, so a server without SSL
 * ends the connection. Undefined for any other string, so that no other mode falls back to an
 * unencrypted connection.
 */
export function withoutPreferredSsl(connectionString: string): string | undefined {
	let url: URL;
	try {
		url = new URL(connectionString);
	} catch {
		return undefined;
	}
	if ((url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') || url.searchParams.get('sslmode') !== 'prefer') {
		return undefined;
	}
	url.searchParams.set('sslmode', 'disable');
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
