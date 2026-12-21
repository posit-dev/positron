/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Helpers that make the pg client behave like libpq where the two differ. The code this driver
// generates (psycopg2, SQLAlchemy, RPostgres) runs on libpq, so a connection that works in the Data
// Connections pane must mean the same thing as the generated code.

import { promises as fsPromises } from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/** Whether a string is a PostgreSQL URL, which libpq recognizes by its scheme. */
function isPostgresUrl(connectionString: string): boolean {
	return /^postgres(?:ql)?:\/\//i.test(connectionString.trim());
}

/**
 * Whether a PostgreSQL URL names several hosts or ports, for libpq's failover: a comma in the host
 * part (`postgresql://a:5432,b:5432/sales`), which new URL() rejects, or in the `host` or `port`
 * query parameter. The user name and password are left out, because a comma there is literal.
 */
function urlHasMultipleHosts(connectionString: string): boolean {
	const authority = /^\s*postgres(?:ql)?:\/\/(?<authority>[^/?#]*)/i.exec(connectionString)?.groups?.authority ?? '';
	if (authority.slice(authority.lastIndexOf('@') + 1).includes(',')) {
		return true;
	}
	const url = parsePostgresUrl(connectionString);
	return ['host', 'port'].some(name => url?.searchParams.get(name)?.includes(','));
}

/** Parses a PostgreSQL URL. Undefined when the string is not a URL or has another scheme. */
function parsePostgresUrl(connectionString: string): URL | undefined {
	try {
		const url = new URL(connectionString);
		return url.protocol === 'postgresql:' || url.protocol === 'postgres:' ? url : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The libpq keywords that pg reads with the same meaning. Every setting of a keyword/value string must
 * be one of these or one of IGNORABLE_KEYWORDS, so that the pane connects where libpq would.
 */
const SUPPORTED_KEYWORDS = new Set([
	'host', 'port', 'dbname', 'user', 'password', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert',
	'application_name', 'fallback_application_name', 'options', 'client_encoding',
]);

/**
 * The libpq keywords that pg ignores but that change neither the server it connects to nor its
 * security: timeouts, keepalives, and TLS details that the server accepts either way.
 */
const IGNORABLE_KEYWORDS = new Set([
	'connect_timeout', 'keepalives', 'keepalives_idle', 'keepalives_interval', 'keepalives_count',
	'tcp_user_timeout', 'sslcompression', 'sslsni', 'sslnegotiation',
]);

/**
 * The other keywords that libpq accepts (PostgreSQL 18). pg ignores them, and each one changes which
 * server is used, how it is chosen, or how the connection is secured, so a string that sets one is
 * rejected.
 */
const UNSUPPORTED_KEYWORDS = new Set([
	'hostaddr', 'passfile', 'service', 'target_session_attrs', 'load_balance_hosts', 'require_auth',
	'channel_binding', 'replication', 'gssencmode', 'requiressl', 'sslpassword', 'sslcertmode',
	'sslcrl', 'sslcrldir', 'sslkeylogfile', 'requirepeer', 'ssl_min_protocol_version',
	'ssl_max_protocol_version', 'min_protocol_version', 'max_protocol_version', 'krbsrvname', 'gsslib',
	'gssdelegation', 'scram_client_key', 'scram_server_key', 'oauth_issuer', 'oauth_client_id',
	'oauth_client_secret', 'oauth_scope',
]);

/** Why a connection string cannot be used. */
export type ConnectionStringProblem =
	// The string is not keyword/value syntax.
	| { kind: 'syntax' }
	// A keyword that libpq does not know, which libpq would also reject.
	| { kind: 'unknownKeyword'; keyword: string }
	// A libpq keyword that pg cannot carry (see UNSUPPORTED_KEYWORDS).
	| { kind: 'unsupportedKeyword'; keyword: string }
	// Several hosts or ports, for libpq's failover; pg connects to one host only.
	| { kind: 'multipleHosts' };

/**
 * Finds why a connection string cannot be given to pg so that pg reads it as libpq would. Undefined
 * when it can be. A keyword/value string is checked setting by setting. A URL is checked only for
 * several hosts or ports, which pg cannot parse, so URLs that connected before still connect.
 */
export function findConnectionStringProblem(connectionString: string): ConnectionStringProblem | undefined {
	if (isPostgresUrl(connectionString)) {
		return urlHasMultipleHosts(connectionString) ? { kind: 'multipleHosts' } : undefined;
	}
	const settings = parseKeywordValueConnectionString(connectionString);
	if (!settings) {
		return { kind: 'syntax' };
	}
	for (const [keyword, value] of settings) {
		if ((keyword === 'host' || keyword === 'port') && value.includes(',')) {
			return { kind: 'multipleHosts' };
		}
		if (UNSUPPORTED_KEYWORDS.has(keyword)) {
			return { kind: 'unsupportedKeyword', keyword };
		}
		if (!SUPPORTED_KEYWORDS.has(keyword) && !IGNORABLE_KEYWORDS.has(keyword)) {
			return { kind: 'unknownKeyword', keyword };
		}
	}
	return undefined;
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
 * brackets of an IPv6 host. Undefined when the string is neither form, or when it is a keyword/value
 * string that pg cannot read as libpq would (see findConnectionStringProblem).
 */
export function toPostgresUrl(connectionString: string): string | undefined {
	if (isPostgresUrl(connectionString)) {
		return connectionString;
	}
	const settings = parseKeywordValueConnectionString(connectionString);
	if (!settings || findConnectionStringProblem(connectionString)) {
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

/** The settings that hold a secret: the password, and the passphrase of the client key. */
const SECRET_SETTINGS = ['password', 'sslpassword'];

/**
 * Produces a display-safe form of a connection string by masking its secrets (the password and the
 * client key passphrase), used as the field placeholder when editing an existing connection-string
 * connection. A URL (postgresql://user:password@host/db, with secrets also possible as query
 * parameters) is parsed and re-serialized with the secrets masked. A URL that does not parse, such as
 * one with several hosts, has the same parts masked in place. A keyword/value string has the values
 * masked in place; a quoted or unquoted value can hold backslash escapes, as in libpq, so an escaped
 * quote or space does not end the masked value early. Returns the input unchanged when it holds no
 * secret.
 */
export function redactConnectionString(connectionString: string): string {
	// Re-encoding is acceptable here since the result is only ever shown as a read-only placeholder,
	// never used to connect.
	const url = parsePostgresUrl(connectionString);
	if (url) {
		const secrets = SECRET_SETTINGS.filter(name => url.searchParams.has(name));
		if (!url.password && secrets.length === 0) {
			return connectionString;
		}
		if (url.password) {
			url.password = REDACTED_PASSWORD;
		}
		for (const name of secrets) {
			url.searchParams.set(name, REDACTED_PASSWORD);
		}
		return url.toString();
	}

	if (isPostgresUrl(connectionString)) {
		return connectionString
			.replace(/^(?<prefix>\s*postgres(?:ql)?:\/\/[^:@/?#]*:)[^@/?#]*(?=@)/i, `$<prefix>${REDACTED_PASSWORD}`)
			.replace(/(?<name>[?&](?:ssl)?password=)[^&#]*/gi, `$<name>${REDACTED_PASSWORD}`);
	}

	return connectionString.replace(
		/\b(?<name>(?:ssl|pg)?password)(?<separator>\s*=\s*)(?:'(?:[^'\\]|\\.)*'?|"[^"]*"|(?:\\.|[^\s\\])+)/gi,
		`$<name>$<separator>${REDACTED_PASSWORD}`
	);
}

/**
 * The CA certificate file that libpq uses by default for `sslmode=verify-ca`: the file named by
 * PGSSLROOTCERT, or else `~/.postgresql/root.crt` (`%APPDATA%\postgresql\root.crt` on Windows).
 */
function defaultRootCertificatePath(): string {
	return process.env.PGSSLROOTCERT || (process.platform === 'win32'
		? path.join(process.env.APPDATA ?? '', 'postgresql', 'root.crt')
		: path.join(os.homedir(), '.postgresql', 'root.crt'));
}

/**
 * Returns libpq's default CA certificate file (see defaultRootCertificatePath). Undefined when that
 * file does not exist.
 * @param exists Tells whether a path exists. Overridden in tests.
 */
export async function findDefaultRootCertificate(
	exists: (candidate: string) => Promise<boolean> = pathExists
): Promise<string | undefined> {
	const candidate = defaultRootCertificatePath();
	return await exists(candidate) ? candidate : undefined;
}

/**
 * The Node.js error codes for a server certificate that did not verify: one that no trusted CA
 * signed, or one that does not name the host.
 */
const CERTIFICATE_ERROR_CODES = new Set([
	'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
	'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED',
	'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/**
 * Returns the CA certificate file that a failed connection needed, when the server certificate did
 * not verify because a URL with `sslmode=verify-ca` names no CA file and libpq's default CA file does
 * not exist. withLibpqSslModes then verifies against the trusted CAs instead, and Node's error for
 * that suggests a Node.js option, which the user cannot set. libpq instead names the file it looked
 * for. Undefined for any other failure.
 * @param exists Tells whether a path exists. Overridden in tests.
 */
export async function findMissingRootCertificate(
	connectionString: string,
	error: unknown,
	exists: (candidate: string) => Promise<boolean> = pathExists
): Promise<string | undefined> {
	const url = parsePostgresUrl(connectionString);
	const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
	if (!url || url.searchParams.get('sslmode') !== 'verify-ca' || url.searchParams.get('sslrootcert') ||
		url.searchParams.has('uselibpqcompat') || !code || !CERTIFICATE_ERROR_CODES.has(code)) {
		return undefined;
	}
	const candidate = defaultRootCertificatePath();
	return await exists(candidate) ? undefined : candidate;
}

/**
 * Returns a URL connection string that asks pg to read `sslmode` as libpq does. pg 8 treats
 * `prefer`, `require` and `verify-ca` as `verify-full`, so a provider URL with `sslmode=require`
 * fails against a server whose certificate is not publicly trusted (Amazon RDS, for example), while
 * libpq connects. The `uselibpqcompat` parameter turns on pg's libpq reading and is not sent to the
 * server. It does not cover three cases, which are changed here:
 * - `allow` (try without SSL, then with it) becomes `prefer` (try with SSL, then without it; see
 *   withoutPreferredSsl), so that it connects to the same servers.
 * - `verify-ca` with no `sslrootcert` gets libpq's default CA file. When there is none, libpq fails
 *   and pg throws; it becomes `verify-full` instead, which pg used before and which also checks the
 *   host name.
 * - A server that refuses SSL under `prefer` (see withoutPreferredSsl).
 * A string that already sets `uselibpqcompat`, or that is not a PostgreSQL URL, is returned unchanged.
 * @param defaultRootCertificate libpq's default CA file, when it exists (see
 *   findDefaultRootCertificate).
 */
export function withLibpqSslModes(connectionString: string, defaultRootCertificate?: string): string {
	const url = parsePostgresUrl(connectionString);
	if (!url || url.searchParams.has('uselibpqcompat')) {
		return connectionString;
	}
	const sslmode = url.searchParams.get('sslmode');
	if (sslmode === 'allow') {
		url.searchParams.set('sslmode', 'prefer');
	} else if (sslmode === 'verify-ca' && !url.searchParams.get('sslrootcert')) {
		if (defaultRootCertificate) {
			url.searchParams.set('sslrootcert', defaultRootCertificate);
		} else {
			url.searchParams.set('sslmode', 'verify-full');
		}
	}
	url.searchParams.set('uselibpqcompat', 'true');
	return url.toString();
}

/**
 * Returns a copy of a PostgreSQL URL with `sslmode=prefer` (or `allow`, which withLibpqSslModes reads
 * as `prefer`) changed to `sslmode=disable`, for the second attempt that libpq makes when the server
 * refuses SSL. pg makes no second attempt: with `uselibpqcompat`, `prefer` only skips the certificate
 * check, so a server without SSL ends the connection. Undefined for any other string, so that no
 * other mode falls back to an unencrypted connection.
 */
export function withoutPreferredSsl(connectionString: string): string | undefined {
	const url = parsePostgresUrl(connectionString);
	const sslmode = url?.searchParams.get('sslmode');
	if (!url || (sslmode !== 'prefer' && sslmode !== 'allow')) {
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
 * How long to wait for a Unix domain socket to accept a connection. A running local server accepts
 * at once and a stale socket file is refused at once, so this bounds only a server that is hung.
 */
const SOCKET_CHECK_TIMEOUT_MS = 1_000;

/**
 * Whether a Unix domain socket accepts a connection. A socket file stays behind when a server stops
 * without cleaning up (a crash, or an uninstall), and connecting to it fails. The check connects and
 * closes at once, which the server logs as an incomplete startup packet.
 */
function socketAcceptsConnections(socketPath: string): Promise<boolean> {
	return new Promise(resolve => {
		const socket = net.connect({ path: socketPath });
		const finish = (accepted: boolean) => {
			socket.destroy();
			resolve(accepted);
		};
		socket.setTimeout(SOCKET_CHECK_TIMEOUT_MS, () => finish(false));
		socket.once('connect', () => finish(true));
		socket.once('error', () => finish(false));
	});
}

/**
 * Finds the directory of the local server's Unix domain socket for the given port: the first of
 * `directories` whose `.s.PGSQL.<port>` accepts a connection. libpq looks for the socket in its
 * compiled-in directory when no host is given, but pg connects over TCP to localhost instead. On
 * Debian and Ubuntu the default server configuration allows passwordless (peer) login only over the
 * socket, so without this the local-server mechanism fails there. A socket file that refuses
 * connections is skipped, so that a stale file does not hide a server that listens on TCP (in a
 * container, for example). Undefined when no socket accepts a connection.
 * @param port The server port, which names the socket file.
 * @param directories The directories to look in, in order.
 * @param accepts Tells whether a socket accepts a connection. Overridden in tests.
 */
export async function findLocalSocketDirectory(
	port: number,
	directories: readonly string[] = DEFAULT_SOCKET_DIRECTORIES,
	accepts: (socketPath: string) => Promise<boolean> = socketAcceptsConnections
): Promise<string | undefined> {
	for (const directory of directories) {
		if (await accepts(path.join(directory, `.s.PGSQL.${port}`))) {
			return directory;
		}
	}
	return undefined;
}

/**
 * Returns a PostgreSQL URL that connects through the local server's Unix domain socket when it names
 * no host, as libpq does. pg connects over TCP to localhost instead, so a URL such as
 * `postgresql:///sales` (or `dbname=sales`) would fail where the generated code connects. The socket
 * directory goes in the `host` query parameter. The string is returned unchanged when it names a
 * host, when PGHOST is set (pg reads it, as libpq does), or when no local socket accepts a connection.
 * @param env The environment, for PGHOST and PGPORT. Overridden in tests.
 * @param findSocket Finds the socket directory for a port. Overridden in tests.
 */
export async function withLocalSocketHost(
	connectionString: string,
	env: NodeJS.ProcessEnv = process.env,
	findSocket: (port: number) => Promise<string | undefined> = findLocalSocketDirectory
): Promise<string> {
	const url = parsePostgresUrl(connectionString);
	if (!url || url.hostname || url.searchParams.get('host') || env.PGHOST) {
		return connectionString;
	}
	const port = Number(url.searchParams.get('port') || url.port || env.PGPORT) || 5432;
	const directory = await findSocket(port);
	if (!directory) {
		return connectionString;
	}
	url.searchParams.set('host', directory);
	return url.toString();
}

/** The operating system account, or undefined when the system has no entry for it. */
function operatingSystemUser(): string | undefined {
	try {
		return os.userInfo().username || undefined;
	} catch {
		return undefined;
	}
}

/**
 * Returns a PostgreSQL URL that names the operating system account as the user when it names no user,
 * as libpq does. pg uses the USER environment variable (USERNAME on Windows) instead, which is not set
 * in every environment (a container that runs as root, for example), and pg then connects with no
 * user and fails. The user goes in the `user` query parameter. The string is returned unchanged when
 * it names a user, or when PGUSER is set (pg reads it, as libpq does).
 * @param env The environment, for PGUSER. Overridden in tests.
 * @param defaultUser Returns the operating system account. Overridden in tests.
 */
export function withDefaultUser(
	connectionString: string,
	env: NodeJS.ProcessEnv = process.env,
	defaultUser: () => string | undefined = operatingSystemUser
): string {
	const url = parsePostgresUrl(connectionString);
	if (!url || url.username || url.searchParams.get('user') || env.PGUSER) {
		return connectionString;
	}
	const user = defaultUser();
	if (!user) {
		return connectionString;
	}
	url.searchParams.set('user', user);
	return url.toString();
}
