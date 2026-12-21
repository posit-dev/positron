/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fsPromises, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as positron from 'positron';
import * as vscode from 'vscode';
import { azurePostgresEndpoint } from './azureClouds.js';
import { ConnectionStringProblem, findConnectionStringProblem, findLocalSocketDirectory, redactConnectionString, toPostgresUrl, withDefaultUser, withLocalSocketHost } from './libpqDefaults.js';
import { PostgreSQLConnection } from './postgresqlConnection.js';
import { PostgresDataExplorerRpcHandler } from './postgresqlDataExplorerRpcHandler.js';
import { azureTokenProvider, cachedAzureTokenFailure, isWorkbenchAzureAvailable } from './workbenchCredentials.js';

/**
 * Type guard for a non-empty string.
 */
function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

/**
 * Escapes a value for embedding in a double-quoted Python or R string literal. Both languages
 * treat backslash as an escape character in double-quoted strings, so values containing
 * backslashes or quotes must be escaped.
 */
function escapeDoubleQuoted(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * The characters that oblige an ODBC-style connection string value to be brace-wrapped, from the
 * ODBC specification. A password is free to contain any of them.
 */
const ODBC_VALUE_NEEDS_BRACES = /[[\]{}(),;?*=!@]/;

/**
 * The attribute names always written brace-wrapped, whatever their value. Only the driver name: it is
 * quoted this way universally, and some drivers parse an unbraced name containing a space wrongly --
 * which ASSUMED_ODBC_DRIVER_NAME is.
 */
const ODBC_ALWAYS_BRACED_KEYS = new Set(['driver']);

/**
 * Escapes one ODBC-style connection string value, brace-wrapping it when it contains a character
 * from ODBC_VALUE_NEEDS_BRACES, when it has leading or trailing whitespace (which the driver manager
 * would otherwise trim -- silently changing a password), or when the key is always braced. A closing
 * brace inside a brace-wrapped value is doubled, which is how the ODBC specification says to escape
 * it.
 *
 * Kept in step with escapeValue in positron-data-driver-odbc/src/odbcConnectionString.ts, which is
 * the tested copy; ggsql hands everything after `odbc://` to the driver manager verbatim, so these
 * rules have to match.
 * @param value The raw value, unbraced.
 * @param forceBraces Whether to wrap even when the value contains nothing that requires it.
 */
function escapeOdbcValue(value: string, forceBraces: boolean): string {
	const needsBraces = forceBraces || ODBC_VALUE_NEEDS_BRACES.test(value) || value !== value.trim();
	if (!needsBraces) {
		return value;
	}
	return `{${value.replace(/\}/g, '}}')}}`;
}

/**
 * Builds an ODBC-style `KEY=VALUE;KEY=VALUE` connection string from attributes, skipping any whose
 * value is undefined or empty.
 */
function buildOdbcConnectionString(attributes: ReadonlyArray<readonly [string, string | number | undefined]>): string {
	return attributes
		.filter((entry): entry is [string, string | number] => {
			const value = entry[1];
			return value !== undefined && String(value).length > 0;
		})
		.map(([key, value]) => `${key}=${escapeOdbcValue(String(value), ODBC_ALWAYS_BRACED_KEYS.has(key.toLowerCase()))}`)
		.join(';');
}

/**
 * The psqlODBC driver name assumed for the ggsql connection code, since this driver connects
 * natively via `pg` and has no installed-ODBC-driver discovery (unlike positron-data-driver-odbc,
 * which reads the real installed driver name from odbcinst). "PostgreSQL Unicode" is the name used
 * by the official psqlODBC installers on Windows and most Linux distributions; a user whose driver
 * is registered under a different name will need to edit this before the code will connect.
 */
const ASSUMED_ODBC_DRIVER_NAME = 'PostgreSQL Unicode';

/**
 * The id of the user/password connection mechanism. Used both in the driver's mechanism list
 * and in the connect/generate switches, so they stay in sync.
 */
const PASSWORD_MECHANISM_ID = 'password';

/**
 * The id of the local-server connection mechanism. Connects over a local Unix domain socket as the
 * operating system account with no password, relying on the server's local socket authentication
 * (PostgreSQL peer or trust). Used both in the driver's mechanism list and in the connect/generate
 * switches, so they stay in sync.
 */
const LOCAL_SERVER_MECHANISM_ID = 'localServer';

/**
 * The id of the client-certificate connection mechanism. The client authenticates over SSL by
 * presenting a certificate and key rather than a password. Used both in the driver's mechanism list
 * and in the connect/generate switches, so they stay in sync.
 */
const CERT_MECHANISM_ID = 'clientCert';

/**
 * The id of the connection-string mechanism. The user pastes a single libpq connection string (URL
 * or keyword/value settings), which is converted to the URL form that pg reads, with libpq's
 * meaning (see libpqDefaults.ts). Used both in the driver's mechanism list and in the
 * connect/generate switches, so they stay in sync.
 */
const CONNECTION_STRING_MECHANISM_ID = 'connectionString';

/**
 * The id of the Microsoft Entra ID mechanism for Azure Database for PostgreSQL. On Posit Workbench, the
 * password is a delegated Entra ID access token Workbench issues for the signed-in user. Used both in
 * the driver's mechanism list and in the connect/generate switches, so they stay in sync.
 */
const ENTRA_MECHANISM_ID = 'workbench-entra';

/** The service name shown in Azure credential errors. */
const AZURE_POSTGRES_SERVICE_NAME = 'Azure Database for PostgreSQL';

/**
 * Fetches a Workbench-delegated Entra ID token for an Azure resource. The Authentication extension
 * caches tokens per resource, so calling this on every connect, reconnect, and code preview costs one
 * token exchange per token lifetime.
 */
function entraToken(resource: string): Promise<string> {
	return azureTokenProvider(resource, AZURE_POSTGRES_SERVICE_NAME)();
}

/** The error shown when the Entra ID mechanism's host is not an Azure Database for PostgreSQL server. */
function notAzureHostMessage(): string {
	return vscode.l10n.t("Microsoft Entra ID credentials are only sent to Azure Database for PostgreSQL servers. Enter the server's Azure host name, such as myserver.postgres.database.azure.com.");
}

/**
 * The Entra ID user name an access token was issued to, from the first of its `upn`, `preferred_username`
 * or `unique_name` claims that is a non-empty string, which is the role name Azure Database for
 * PostgreSQL expects. Undefined when the token is not a JWT or carries none of them. The token is decoded, not verified; the server verifies it.
 */
function entraUserFromToken(token: string): string | undefined {
	const payload = token.split('.')[1];
	if (!payload) {
		return undefined;
	}
	try {
		const claims: Record<string, unknown> = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
		return [claims.upn, claims.preferred_username, claims.unique_name].find(isNonEmptyString);
	} catch {
		return undefined;
	}
}

// --- Parameter fragments ---
//
// Mechanisms are assembled from these shared fragments rather than repeating parameter definitions.
// They are functions (not constants) because they call vscode.l10n.t, which must run after the l10n
// bundle is initialized; each is invoked while building the driver inside createPostgreSQLDriver.

/** The TCP endpoint parameters (host and port), shared by the password and client-cert mechanisms. */
function hostPortParams(): positron.DataConnectionParameter[] {
	return [
		{
			id: 'host',
			label: vscode.l10n.t('Host'),
			type: positron.DataConnectionParameterType.String,
			required: true,
			defaultValue: 'localhost',
		},
		{
			id: 'port',
			label: vscode.l10n.t('Port'),
			type: positron.DataConnectionParameterType.Number,
			required: true,
			defaultValue: 5432,
		},
	];
}

/** The optional database parameter, shared by every mechanism. Blank connects to the whole server. */
function databaseParam(): positron.DataConnectionParameter {
	return {
		id: 'database',
		label: vscode.l10n.t('Database'),
		description: vscode.l10n.t('Leave empty to connect to the server and browse all databases.'),
		type: positron.DataConnectionParameterType.String,
	};
}

/** The optional user parameter, shared by every mechanism. Blank defaults to the OS account. */
function userParam(): positron.DataConnectionParameter {
	return {
		// Blank lets the pg client default to the operating system account (via PGUSER).
		id: 'user',
		label: vscode.l10n.t('User'),
		description: vscode.l10n.t('Leave empty to use your operating system account.'),
		type: positron.DataConnectionParameterType.String,
	};
}

/** The optional password parameter, used by the user/password mechanism. */
function passwordParam(): positron.DataConnectionParameter {
	return {
		// Blank connects without a password, which works when the server does not require one for this
		// user (e.g. trust authentication, or credentials supplied via .pgpass or PGPASSWORD).
		id: 'password',
		label: vscode.l10n.t('Password'),
		description: vscode.l10n.t('Leave empty if the server does not require a password for this user.'),
		type: positron.DataConnectionParameterType.Password,
		secret: true,
	};
}

/** The optional "Use SSL" toggle, used by the user/password mechanism. */
function sslParam(): positron.DataConnectionParameter {
	return {
		id: 'ssl',
		label: vscode.l10n.t('Use SSL'),
		type: positron.DataConnectionParameterType.Boolean,
		defaultValue: false,
	};
}

/** The client-certificate parameters (CA, client cert, client key), used by the cert mechanism. */
function clientCertParams(): positron.DataConnectionParameter[] {
	return [
		{
			// Blank skips server certificate verification; the connection is still encrypted.
			id: 'sslrootcert',
			label: vscode.l10n.t('CA Certificate'),
			description: vscode.l10n.t('Leave empty to skip server certificate verification.'),
			type: positron.DataConnectionParameterType.File,
		},
		{
			id: 'sslcert',
			label: vscode.l10n.t('Client Certificate'),
			type: positron.DataConnectionParameterType.File,
			required: true,
		},
		{
			id: 'sslkey',
			label: vscode.l10n.t('Client Key'),
			type: positron.DataConnectionParameterType.File,
			required: true,
		},
	];
}

/** The single connection-string parameter, used by the connection-string mechanism. */
function connectionStringParam(): positron.DataConnectionParameter {
	return {
		// Secret: a connection string typically embeds a password, so it must go to secret storage
		// rather than plain settings.
		id: 'connectionString',
		label: vscode.l10n.t('Connection String'),
		description: vscode.l10n.t('The connection string from your database provider: a URL that starts with postgresql://, or keyword=value settings such as host=localhost dbname=mydb.'),
		type: positron.DataConnectionParameterType.String,
		secret: true,
		// Render in plaintext so the user can read back the string they paste. It still goes to
		// secret storage because it typically embeds a password.
		masked: false,
		required: true,
		placeholder: 'postgresql://user:password@host:5432/database',
	};
}

// --- Connection code generation ---
//
// Each mechanism maps its parameter values to a normalized PostgresConnectionFields, and the shared
// renderers turn those fields into client-library code. Only fields that are set are emitted, so the
// same renderers serve every mechanism; the renderers own the per-library argument-name differences
// (e.g. dbname vs database, user vs username).

/**
 * Normalized PostgreSQL connection fields, independent of any client library. The renderers map
 * these to each library's argument names. Optional fields are omitted from the generated code.
 */
interface PostgresConnectionFields {
	host?: string;
	port?: number;
	user?: string;
	password?: string;
	// Optional: when blank, the connection targets the whole server and databases are browsable as
	// the top-level nodes. When set, the connection is scoped to that single database.
	database?: string;
	sslmode?: string;
	sslrootcert?: string;
	sslcert?: string;
	sslkey?: string;
	// When set, the password is a delegated Entra ID access token for this Azure resource, fetched from
	// Posit Workbench by the generated code rather than written into it.
	entraResource?: string;
}

/**
 * The comment and statement that fetch a Workbench-delegated Entra ID token into `token`, for the
 * generated Python code. posit-sdk 0.15.1 is the first release whose get_delegated_azure_token() sends
 * the request Workbench expects (0.14.0 added it; posit-dev/posit-sdk-py#447).
 */
function pythonEntraTokenLines(resource: string): string {
	return `# Requires posit-sdk 0.15.1 or later. The token is valid for about an hour.\ntoken = Client().oauth.get_delegated_azure_token("${escapeDoubleQuoted(resource)}")["access_token"]\n`;
}

/** Renders psycopg2 connection code from normalized fields. */
function renderPsycopg2Code(fields: PostgresConnectionFields): positron.ConnectionCodeVariant {
	const args: string[] = [];
	if (fields.host) { args.push(`host="${escapeDoubleQuoted(fields.host)}"`); }
	if (fields.port !== undefined) { args.push(`port=${fields.port}`); }
	if (fields.user) { args.push(`user="${escapeDoubleQuoted(fields.user)}"`); }
	if (fields.entraResource) {
		args.push('password=token');
	} else if (fields.password) {
		args.push(`password="${escapeDoubleQuoted(fields.password)}"`);
	}
	if (fields.database) { args.push(`dbname="${escapeDoubleQuoted(fields.database)}"`); }
	if (fields.sslmode) { args.push(`sslmode="${escapeDoubleQuoted(fields.sslmode)}"`); }
	if (fields.sslrootcert) { args.push(`sslrootcert="${escapeDoubleQuoted(fields.sslrootcert)}"`); }
	if (fields.sslcert) { args.push(`sslcert="${escapeDoubleQuoted(fields.sslcert)}"`); }
	if (fields.sslkey) { args.push(`sslkey="${escapeDoubleQuoted(fields.sslkey)}"`); }
	const preamble = fields.entraResource
		? `import psycopg2\nfrom posit.workbench import Client\n\n${pythonEntraTokenLines(fields.entraResource)}\n`
		: 'import psycopg2\n\n';
	return {
		id: 'psycopg2',
		label: 'psycopg2',
		code: `${preamble}conn = psycopg2.connect(\n${args.map(arg => `\t${arg},`).join('\n')}\n)\n`,
	};
}

/**
 * Renders SQLAlchemy connection code from normalized fields. We build the engine from
 * sa.URL.create(...) rather than a URL string so the credentials are escaped by SQLAlchemy instead
 * of requiring manual percent-encoding of special characters; SSL options go in the query dict.
 */
function renderSqlAlchemyCode(fields: PostgresConnectionFields): positron.ConnectionCodeVariant {
	const args: string[] = [`"postgresql+psycopg2"`];
	if (fields.host) { args.push(`host="${escapeDoubleQuoted(fields.host)}"`); }
	if (fields.port !== undefined) { args.push(`port=${fields.port}`); }
	if (fields.user) { args.push(`username="${escapeDoubleQuoted(fields.user)}"`); }
	// An Entra ID token expires, so it is supplied per connection by the do_connect hook below rather
	// than fixed in the URL, where the pool's later connections would reuse a stale token.
	if (fields.password && !fields.entraResource) { args.push(`password="${escapeDoubleQuoted(fields.password)}"`); }
	if (fields.database) { args.push(`database="${escapeDoubleQuoted(fields.database)}"`); }

	const queryEntries: string[] = [];
	if (fields.sslmode) { queryEntries.push(`"sslmode": "${escapeDoubleQuoted(fields.sslmode)}"`); }
	if (fields.sslrootcert) { queryEntries.push(`"sslrootcert": "${escapeDoubleQuoted(fields.sslrootcert)}"`); }
	if (fields.sslcert) { queryEntries.push(`"sslcert": "${escapeDoubleQuoted(fields.sslcert)}"`); }
	if (fields.sslkey) { queryEntries.push(`"sslkey": "${escapeDoubleQuoted(fields.sslkey)}"`); }
	if (queryEntries.length > 0) { args.push(`query={${queryEntries.join(', ')}}`); }

	const engine = `engine = sa.create_engine(sa.URL.create(\n${args.map(arg => `\t${arg},`).join('\n')}\n))\n`;
	if (fields.entraResource) {
		return {
			id: 'sqlalchemy',
			label: 'SQLAlchemy',
			code: `import sqlalchemy as sa\nfrom posit.workbench import Client\n\n${engine}\n` +
				`# Requires posit-sdk 0.15.1 or later. Fetches a fresh token for each new connection in the pool.\n` +
				`@sa.event.listens_for(engine, "do_connect")\n` +
				`def provide_token(dialect, conn_rec, cargs, cparams):\n` +
				`\tcparams["password"] = Client().oauth.get_delegated_azure_token("${escapeDoubleQuoted(fields.entraResource)}")["access_token"]\n`,
		};
	}
	return {
		id: 'sqlalchemy',
		label: 'SQLAlchemy',
		code: `import sqlalchemy as sa\n\n${engine}`,
	};
}

/** Renders DBI/RPostgres connection code from normalized fields. */
function renderDbiCode(fields: PostgresConnectionFields): positron.ConnectionCodeVariant {
	const args: string[] = [`RPostgres::Postgres()`];
	if (fields.host) { args.push(`host = "${escapeDoubleQuoted(fields.host)}"`); }
	if (fields.port !== undefined) { args.push(`port = ${fields.port}`); }
	if (fields.user) { args.push(`user = "${escapeDoubleQuoted(fields.user)}"`); }
	if (fields.entraResource) {
		args.push('password = token');
	} else if (fields.password) {
		args.push(`password = "${escapeDoubleQuoted(fields.password)}"`);
	}
	if (fields.database) { args.push(`dbname = "${escapeDoubleQuoted(fields.database)}"`); }
	if (fields.sslmode) { args.push(`sslmode = "${escapeDoubleQuoted(fields.sslmode)}"`); }
	if (fields.sslrootcert) { args.push(`sslrootcert = "${escapeDoubleQuoted(fields.sslrootcert)}"`); }
	if (fields.sslcert) { args.push(`sslcert = "${escapeDoubleQuoted(fields.sslcert)}"`); }
	if (fields.sslkey) { args.push(`sslkey = "${escapeDoubleQuoted(fields.sslkey)}"`); }
	// rstudioapi 0.18.0 is the first release whose getDelegatedAzureToken() works outside RStudio.
	const preamble = fields.entraResource
		? `library(DBI)\n\n# Requires rstudioapi 0.18.0 or later. The token is valid for about an hour.\ntoken <- rstudioapi::getDelegatedAzureToken("${escapeDoubleQuoted(fields.entraResource)}")$access_token\n\n`
		: 'library(DBI)\n\n';
	return {
		id: 'dbi',
		label: 'DBI',
		// R does not allow a trailing comma, so join the arguments with commas.
		code: `${preamble}con <- dbConnect(\n${args.map(arg => `\t${arg}`).join(',\n')}\n)\n`,
	};
}

/**
 * Renders a ggsql `@connect` directive as an ODBC connection string. ggsql has no native Postgres
 * reader yet (only `duckdb://`, `sqlite://`, and `odbc://` are implemented; see
 * src/reader/connection.rs in the ggsql repository), so this goes through its ODBC reader instead,
 * the same way positron-data-driver-odbc's ggsql code does. Unlike that driver, this one has no
 * installed-ODBC-driver discovery, so the driver name is a guess (see ASSUMED_ODBC_DRIVER_NAME)
 * rather than a name known to be installed. Replace this with a `postgres://` URI once ggsql
 * implements a native Postgres reader.
 *
 * Returns undefined for connections psqlODBC cannot express, rather than emitting a directive that
 * silently connects somewhere else:
 *
 * - No host, or a host that is a directory path, means a Unix domain socket. Omitting `Servername` does not
 *   produce a socket connection; psqlODBC falls back to TCP on localhost, which is a different
 *   server with different authentication.
 * - Any of the certificate paths are libpq keywords. psqlODBC accepts `sslmode` but not
 *   `sslcert`/`sslkey`/`sslrootcert`, so forwarding just the `sslmode` would change what is
 *   verified rather than merely weaken it: a client certificate would be dropped and the connection
 *   would fall back to password authentication, and a `verify-full` that named its own CA would
 *   instead be checked against psqlODBC's default root store.
 */
function renderGgsqlCode(fields: PostgresConnectionFields): positron.ConnectionCodeVariant | undefined {
	// An Entra ID token cannot be fetched from inside an ODBC connection string either.
	if (!fields.host || fields.host.startsWith('/') || fields.sslrootcert || fields.sslcert || fields.sslkey || fields.entraResource) {
		return undefined;
	}
	const dsn = buildOdbcConnectionString([
		['Driver', ASSUMED_ODBC_DRIVER_NAME],
		['Servername', fields.host],
		['Port', fields.port],
		['Database', fields.database],
		['UID', fields.user],
		['PWD', fields.password],
		// sslmode is the one SSL keyword psqlODBC shares with libpq. The certificate paths
		// (sslrootcert / sslcert / sslkey) are libpq-only and are deliberately not forwarded; a
		// connection that depends on them is rejected above instead.
		['sslmode', fields.sslmode],
	]);
	return {
		id: 'ggsql',
		label: 'ggsql',
		code: `-- @connect: odbc://${dsn}`,
	};
}

/** The languages that the driver can generate connection code for. */
const SUPPORTED_LANGUAGE_IDS = ['python', 'r', 'ggsql'];

/**
 * Returns the languages that Connect With offers for a connection, leaving out ggsql when
 * renderGgsqlCode cannot express the connection as an ODBC string: no host or a socket-directory host
 * (always for Local Server), certificate files (always for a client certificate), or a token (always
 * for Workbench Entra ID). The parameters have no secrets, which these checks do not need. A
 * connection string is secret, so it is not available here, and ggsql stays offered for it.
 */
export function postgresqlConnectionLanguageIds(mechanismId: string, params: positron.DataConnectionParameterValues): string[] {
	let fields: PostgresConnectionFields | undefined;
	switch (mechanismId) {
		case PASSWORD_MECHANISM_ID:
			fields = passwordConnectionFields(params);
			break;
		case LOCAL_SERVER_MECHANISM_ID:
			fields = localServerConnectionFields(params);
			break;
		case CERT_MECHANISM_ID:
			fields = certConnectionFields(params);
			break;
		case ENTRA_MECHANISM_ID:
			fields = entraConnectionFields(params);
			break;
		default:
			return SUPPORTED_LANGUAGE_IDS;
	}
	return fields && renderGgsqlCode(fields)
		? SUPPORTED_LANGUAGE_IDS
		: SUPPORTED_LANGUAGE_IDS.filter(languageId => languageId !== 'ggsql');
}

/**
 * Generates the connection code variants for the given language from normalized fields. Returns an
 * empty array when the fields could not be built (a required parameter was missing), the language is
 * unsupported, or -- for ggsql -- the connection cannot be expressed as an ODBC string. An empty
 * result leaves the caller with no code to preview, which is the honest answer.
 */
function generateConnectionCodeForFields(languageId: string, fields: PostgresConnectionFields | undefined): positron.ConnectionCodeVariant[] {
	if (!fields) {
		return [];
	}
	switch (languageId) {
		case 'python':
			return [renderPsycopg2Code(fields), renderSqlAlchemyCode(fields)];
		case 'r':
			return [renderDbiCode(fields)];
		case 'ggsql': {
			const ggsqlVariant = renderGgsqlCode(fields);
			return ggsqlVariant ? [ggsqlVariant] : [];
		}
		default:
			return [];
	}
}

/**
 * Maps the usern/password mechanism's parameter values to normalized fields. The database, user, and
 * password are optional; a blank database targets the whole server. Returns undefined when the host
 * is missing.
 */
function passwordConnectionFields(params: positron.DataConnectionParameterValues): PostgresConnectionFields | undefined {
	const host = isNonEmptyString(params.host) ? params.host : undefined;
	if (!host) {
		return undefined;
	}
	return {
		host,
		port: typeof params.port === 'number' ? params.port : 5432,
		user: isNonEmptyString(params.user) ? params.user : undefined,
		password: isNonEmptyString(params.password) ? params.password : undefined,
		database: isNonEmptyString(params.database) ? params.database : undefined,
		sslmode: params.ssl === true ? 'require' : undefined,
	};
}

/**
 * Maps the Entra ID mechanism's parameter values to normalized fields. SSL is always required, as
 * Azure Database for PostgreSQL requires it. The user falls back to the one named in `defaultUser`
 * (taken from the token) when the form leaves it blank. Returns undefined when the host is missing or
 * is not an Azure Database for PostgreSQL server, so no code is generated that would send the token
 * elsewhere.
 */
function entraConnectionFields(params: positron.DataConnectionParameterValues, defaultUser?: string, caBundle?: string): PostgresConnectionFields | undefined {
	const endpoint = isNonEmptyString(params.host) ? azurePostgresEndpoint(params.host) : undefined;
	if (!endpoint) {
		return undefined;
	}
	return {
		// The normalized host, as at connect time.
		host: endpoint.host,
		port: typeof params.port === 'number' ? params.port : 5432,
		user: isNonEmptyString(params.user) ? params.user : defaultUser,
		database: isNonEmptyString(params.database) ? params.database : undefined,
		// The password is a bearer token, so the server must prove it is the one named.
		sslmode: 'verify-full',
		sslrootcert: caBundle,
		entraResource: endpoint.resource,
	};
}

/**
 * Where the supported Linux distributions keep the operating system's trusted CAs as one PEM file,
 * including any an administrator added. Debian and Ubuntu; RHEL and its rebuilds; SLES and openSUSE.
 */
const SYSTEM_CA_BUNDLES = [
	'/etc/ssl/certs/ca-certificates.crt',
	'/etc/pki/tls/certs/ca-bundle.crt',
	'/var/lib/ca-certificates/ca-bundle.pem',
] as const;

/**
 * The operating system's CA bundle, for libpq's `sslrootcert` in generated code. A file path works
 * with every libpq; the `system` keyword needs libpq 16, which RHEL 8 and 9 and Ubuntu 22.04 do not
 * ship, and R links the system libpq. The code runs where it is generated (the Workbench session), so
 * the path found here is the one the code will see. Undefined when none exists, in which case libpq
 * looks for `~/.postgresql/root.crt` and refuses to connect without it rather than skip verification.
 */
async function findSystemCaBundle(): Promise<string | undefined> {
	for (const candidate of SYSTEM_CA_BUNDLES) {
		try {
			await fsPromises.access(candidate);
			return candidate;
		} catch {
			// Not on this distribution; try the next.
		}
	}
	return undefined;
}

/**
 * Maps the local-server mechanism's parameter values to normalized fields. The connection is over a
 * local socket, so no host, port, or password is emitted; the user is included only when set
 * (otherwise the client defaults to the OS account). The database is optional; a blank database
 * targets the whole server.
 */
function localServerConnectionFields(params: positron.DataConnectionParameterValues): PostgresConnectionFields | undefined {
	return {
		user: isNonEmptyString(params.user) ? params.user : undefined,
		database: isNonEmptyString(params.database) ? params.database : undefined,
	};
}

/**
 * Maps the client-certificate mechanism's parameter values to normalized fields. The server
 * certificate is verified (sslmode "verify-full") only when a CA certificate is supplied; otherwise
 * the connection is encrypted but unverified (sslmode "require"). The database is optional; a blank
 * database targets the whole server. Returns undefined when the host, client certificate, or client
 * key is missing.
 */
function certConnectionFields(params: positron.DataConnectionParameterValues): PostgresConnectionFields | undefined {
	const host = isNonEmptyString(params.host) ? params.host : undefined;
	const sslcert = isNonEmptyString(params.sslcert) ? params.sslcert : undefined;
	const sslkey = isNonEmptyString(params.sslkey) ? params.sslkey : undefined;
	if (!host || !sslcert || !sslkey) {
		return undefined;
	}
	const sslrootcert = isNonEmptyString(params.sslrootcert) ? params.sslrootcert : undefined;
	return {
		host,
		port: typeof params.port === 'number' ? params.port : 5432,
		user: isNonEmptyString(params.user) ? params.user : undefined,
		database: isNonEmptyString(params.database) ? params.database : undefined,
		sslmode: sslrootcert ? 'verify-full' : 'require',
		sslrootcert,
		sslcert,
		sslkey,
	};
}

/**
 * Parses a connection string into normalized fields so the same renderers can generate code for it.
 * A libpq keyword/value string is first converted to a URL, as at connect time. The host, port, user
 * and password can be in the URL or in its query parameters; a query parameter wins, as it does in
 * pg. The database is decoded with decodeURI, as pg decodes it, so the code names the database that
 * the pane browses. A missing database is allowed (the connection targets the whole server). Returns
 * undefined when the string is not a PostgreSQL connection string, or holds an escape that does not
 * decode.
 */
function parseConnectionString(connectionString: string): PostgresConnectionFields | undefined {
	const postgresUrl = toPostgresUrl(connectionString);
	let url: URL;
	let database: string;
	let user: string | undefined;
	let password: string | undefined;
	try {
		url = new URL(postgresUrl ?? '');
		database = decodeURI(url.pathname.replace(/^\//, ''));
		user = url.username ? decodeURIComponent(url.username) : undefined;
		password = url.password ? decodeURIComponent(url.password) : undefined;
	} catch {
		return undefined;
	}
	const query = (name: string) => url.searchParams.get(name) || undefined;
	const port = query('port') ?? url.port;
	return {
		host: query('host') ?? (url.hostname || undefined),
		port: port ? Number(port) : undefined,
		user: query('user') ?? user,
		password: query('password') ?? password,
		database: database || undefined,
		sslmode: url.searchParams.get('sslmode') ?? undefined,
		sslrootcert: url.searchParams.get('sslrootcert') ?? undefined,
		sslcert: url.searchParams.get('sslcert') ?? undefined,
		sslkey: url.searchParams.get('sslkey') ?? undefined,
	};
}

// --- Connect-time validators ---

/** Validates and returns the required TCP endpoint (host and port), throwing if either is missing. */
function requireTcpEndpoint(params: positron.DataConnectionParameterValues): { host: string; port: number } {
	const host = params.host;
	if (!isNonEmptyString(host)) {
		throw new Error(vscode.l10n.t('Host is required'));
	}
	const port = params.port;
	if (typeof port !== 'number') {
		throw new Error(vscode.l10n.t('Port is required'));
	}
	return { host, port };
}

/**
 * Validates and returns the Entra ID mechanism's endpoint and the Entra ID resource to request a
 * token for, throwing if the host is not an Azure Database for PostgreSQL server. Checked before any
 * token is fetched, so the token is never sent to another server. The host returned is the normalized
 * one that passed the check, not the text entered, so it is exactly the host connected to.
 */
function requireAzureEndpoint(params: positron.DataConnectionParameterValues): { host: string; port: number; resource: string } {
	const { host, port } = requireTcpEndpoint(params);
	const endpoint = azurePostgresEndpoint(host);
	if (!endpoint) {
		throw new Error(notAzureHostMessage());
	}
	return { host: endpoint.host, port, resource: endpoint.resource };
}

/** The error message for a connection string that cannot be used. */
function connectionStringProblemMessage(problem: ConnectionStringProblem): string {
	switch (problem.kind) {
		case 'unknownKeyword':
			return vscode.l10n.t("The connection string has a setting that PostgreSQL does not recognize: {0}. Enter a URL that starts with postgresql://, or keyword=value settings such as host=localhost dbname=mydb.", problem.keyword);
		case 'unsupportedKeyword':
			return vscode.l10n.t("The connection string uses {0}, which PostgreSQL connections in Positron do not support. Remove {0} and try again.", problem.keyword);
		case 'multipleHosts':
			return vscode.l10n.t("The connection string names more than one host or port. Enter only one host and one port.");
		case 'syntax':
			return vscode.l10n.t("The connection string is not valid. Enter a URL that starts with postgresql://, or keyword=value settings such as host=localhost dbname=mydb.");
	}
}

/**
 * Creates the PostgreSQL DataConnectionDriver.
 * @param context The extension context, used to locate the icon asset.
 */
export function createPostgreSQLDriver(
	context: vscode.ExtensionContext,
	dataExplorerHandler: PostgresDataExplorerRpcHandler,
	logger?: positron.DataConnectionLogger
): positron.DataConnectionDriver {
	// Load the SVG icon once at registration time.
	const iconPath = path.join(context.extensionPath, 'media', 'logo', 'postgresql.svg');
	const iconSvg = readFileSync(iconPath, 'utf-8');

	// User & password mechanism: a standard host/port/database/user/password connection.
	const passwordMechanism: positron.DataConnectionMechanism = {
		id: PASSWORD_MECHANISM_ID,
		label: vscode.l10n.t('User & Password'),
		description: vscode.l10n.t('Connect to a server over the network with a user and password.'),
		parameters: [
			...hostPortParams(),
			userParam(),
			passwordParam(),
			databaseParam(),
			sslParam(),
		],
	};

	// Example socket directory shown as a placeholder. The default location is platform-specific:
	// Debian/Ubuntu use /var/run/postgresql, while macOS (Homebrew, Postgres.app) and most other
	// builds use /tmp. This is only an example; leaving the field blank looks for the socket in the
	// default locations of both (see findLocalSocketDirectory).
	const exampleSocketDirectory = process.platform === 'darwin' ? '/tmp' : '/var/run/postgresql';

	// Local-server mechanism: connect over a local Unix domain socket as the operating system account,
	// relying on the server's local socket authentication (PostgreSQL peer or trust), so no password
	// is required.
	const localServerMechanism: positron.DataConnectionMechanism = {
		id: LOCAL_SERVER_MECHANISM_ID,
		label: vscode.l10n.t('Local Server (No Password)'),
		description: vscode.l10n.t('Connect to a PostgreSQL server running on this computer using your operating system account.'),
		parameters: [
			userParam(),
			databaseParam(),
			{
				// Blank uses the platform default socket location (see exampleSocketDirectory above).
				id: 'socketDirectory',
				label: vscode.l10n.t('Socket Directory'),
				description: vscode.l10n.t('Leave empty to use the default socket location.'),
				placeholder: exampleSocketDirectory,
				type: positron.DataConnectionParameterType.File,
			},
		],
	};

	// Client-certificate mechanism: authenticate over SSL with a client certificate and key instead
	// of a password. Available on all platforms, since it runs over TCP/TLS.
	const certMechanism: positron.DataConnectionMechanism = {
		id: CERT_MECHANISM_ID,
		label: vscode.l10n.t('Client Certificate (SSL)'),
		description: vscode.l10n.t('Connect over SSL and authenticate with a client certificate.'),
		parameters: [
			...hostPortParams(),
			userParam(),
			databaseParam(),
			...clientCertParams(),
		],
	};

	// Connection-string mechanism: paste a single libpq URL or keyword/value string. It works over TCP
	// or a local socket and is available on all platforms.
	const connectionStringMechanism: positron.DataConnectionMechanism = {
		id: CONNECTION_STRING_MECHANISM_ID,
		label: vscode.l10n.t('Connection String'),
		description: vscode.l10n.t('Connect by pasting a connection string from your database provider.'),
		parameters: [connectionStringParam()],
	};

	// Microsoft Entra ID through Posit Workbench: the password is an access token Workbench issues
	// for the signed-in user. Offered on every Workbench session that can request one; whether
	// Workbench signs in with Entra ID (and the admin has granted the permission) is only known when
	// a token is requested, which fails with a message saying what to ask the administrator.
	const entraMechanism: positron.DataConnectionMechanism | undefined = isWorkbenchAzureAvailable() ? {
		id: ENTRA_MECHANISM_ID,
		label: vscode.l10n.t('Entra ID (Workbench Managed Credentials)'),
		description: vscode.l10n.t('Connect to Azure Database for PostgreSQL with the Microsoft Entra ID credentials Posit Workbench manages for you.'),
		parameters: [
			{
				id: 'host',
				label: vscode.l10n.t('Host'),
				type: positron.DataConnectionParameterType.String,
				required: true,
				placeholder: 'myserver.postgres.database.azure.com',
			},
			{
				id: 'port',
				label: vscode.l10n.t('Port'),
				type: positron.DataConnectionParameterType.Number,
				required: true,
				defaultValue: 5432,
			},
			{
				id: 'user',
				label: vscode.l10n.t('User'),
				description: vscode.l10n.t('Leave empty to use your Microsoft Entra ID user name.'),
				type: positron.DataConnectionParameterType.String,
			},
			databaseParam(),
		],
	} : undefined;

	// Local socket authentication is only available over Unix domain sockets; Windows has no
	// equivalent (its analogue is SSPI), so only offer the local-server mechanism on macOS and Linux.
	// The password, connection-string, and client-cert mechanisms are available everywhere.
	const mechanisms = process.platform === 'win32'
		? [passwordMechanism, connectionStringMechanism, certMechanism]
		: [passwordMechanism, connectionStringMechanism, localServerMechanism, certMechanism];
	if (entraMechanism) {
		mechanisms.push(entraMechanism);
	}

	// Return the driver.
	return {
		id: 'positron-data-driver-postgresql',
		name: 'PostgreSQL',
		description: vscode.l10n.t('Connect to a PostgreSQL database server'),
		iconSvg,
		supportedLanguageIds: SUPPORTED_LANGUAGE_IDS,
		mechanisms,
		async getSupportedLanguageIds(mechanismId: string, params: positron.DataConnectionParameterValues): Promise<string[]> {
			return postgresqlConnectionLanguageIds(mechanismId, params);
		},
		async connect(mechanismId: string, params: positron.DataConnectionParameterValues): Promise<positron.DataConnection> {
			switch (mechanismId) {
				case PASSWORD_MECHANISM_ID: {
					// Only the host and port are required: a blank database targets the whole server (so
					// databases become the top-level nodes), a blank user defaults to the operating system
					// account (via PGUSER), and a blank password connects without one, which works when the
					// server does not require a password.
					const { host, port } = requireTcpEndpoint(params);

					// Create the connection.
					const connection = new PostgreSQLConnection({
						kind: 'fields',
						host,
						port,
						user: isNonEmptyString(params.user) ? params.user : undefined,
						password: isNonEmptyString(params.password) ? params.password : undefined,
						database: isNonEmptyString(params.database) ? params.database : undefined,
						ssl: params.ssl === true,
					}, dataExplorerHandler, logger);

					// Connect the connection.
					await connection.connect();

					// Return the connection.
					return connection;
				}
				case LOCAL_SERVER_MECHANISM_ID: {
					// Nothing is required: a blank database targets the whole server (so databases become
					// the top-level nodes), a blank user defaults to the operating system account, and a
					// blank socket directory is found in the default socket locations. If PGHOST is set,
					// or no socket accepts a connection, the host stays undefined and pg uses PGHOST or TCP on
					// localhost (a server in a container, for example, often has no local socket).
					let socketDirectory = isNonEmptyString(params.socketDirectory) ? params.socketDirectory : undefined;
					if (!socketDirectory && !process.env.PGHOST) {
						socketDirectory = await findLocalSocketDirectory(Number(process.env.PGPORT) || 5432);
					}

					// Create the connection. No password, port, or SSL: this mechanism is local-socket only.
					const connection = new PostgreSQLConnection({
						kind: 'fields',
						host: socketDirectory,
						user: isNonEmptyString(params.user) ? params.user : os.userInfo().username,
						database: isNonEmptyString(params.database) ? params.database : undefined,
					}, dataExplorerHandler, logger);

					// Connect the connection.
					await connection.connect();

					// Return the connection.
					return connection;
				}
				case CERT_MECHANISM_ID: {
					// The host, port, client certificate, and client key are required; a blank database
					// targets the whole server (so databases become the top-level nodes), and the CA
					// certificate is optional and, when omitted, the server certificate is not verified.
					const { host, port } = requireTcpEndpoint(params);
					const sslCert = params.sslcert;
					if (!isNonEmptyString(sslCert)) {
						throw new Error(vscode.l10n.t('Client Certificate is required'));
					}
					const sslKey = params.sslkey;
					if (!isNonEmptyString(sslKey)) {
						throw new Error(vscode.l10n.t('Client Key is required'));
					}

					// Create the connection. SSL is implied by the client certificate.
					const connection = new PostgreSQLConnection({
						kind: 'fields',
						host,
						port,
						user: isNonEmptyString(params.user) ? params.user : undefined,
						database: isNonEmptyString(params.database) ? params.database : undefined,
						ssl: true,
						sslRootCert: isNonEmptyString(params.sslrootcert) ? params.sslrootcert : undefined,
						sslCert,
						sslKey,
					}, dataExplorerHandler, logger);

					// Connect the connection.
					await connection.connect();

					// Return the connection.
					return connection;
				}
				case ENTRA_MECHANISM_ID: {
					const { host, port, resource } = requireAzureEndpoint(params);

					// Fetch a token now so a refusal surfaces before any client is built, and so a blank
					// user can be filled from the token. Each client fetches its own (cached) token after.
					const user = isNonEmptyString(params.user) ? params.user : entraUserFromToken(await entraToken(resource));
					if (!user) {
						throw new Error(vscode.l10n.t('Could not read your Microsoft Entra ID user name from the token. Enter the user name.'));
					}

					const connection = new PostgreSQLConnection({
						kind: 'fields',
						host,
						port,
						user,
						password: () => entraToken(resource),
						database: isNonEmptyString(params.database) ? params.database : undefined,
						// The password is a bearer token: verify the server before sending it.
						ssl: true,
						sslVerify: true,
					}, dataExplorerHandler, logger);
					await connection.connect();
					return connection;
				}
				case CONNECTION_STRING_MECHANISM_ID: {
					// The connection string is the only parameter. pg parses only URLs, so a libpq
					// keyword/value string is converted to a URL first.
					if (!isNonEmptyString(params.connectionString)) {
						throw new Error(vscode.l10n.t('Connection string is required'));
					}
					const problem = findConnectionStringProblem(params.connectionString);
					const postgresUrl = toPostgresUrl(params.connectionString);
					if (problem || !postgresUrl) {
						throw new Error(connectionStringProblemMessage(problem ?? { kind: 'syntax' }));
					}

					// With no host, libpq uses the local socket; pg would use TCP on localhost. With no
					// user, libpq uses the operating system account; pg would use the USER variable.
					const connectionString = withDefaultUser(await withLocalSocketHost(postgresUrl));

					// Create the connection.
					const connection = new PostgreSQLConnection({ kind: 'connectionString', connectionString }, dataExplorerHandler, logger);

					// Connect the connection.
					await connection.connect();

					// Return the connection.
					return connection;
				}
				default:
					return Promise.reject(new Error(vscode.l10n.t("Unknown connection mechanism '{0}'.", mechanismId)));
			}
		},
		async generateConnectionCode(mechanismId: string, languageId: string, params: positron.DataConnectionParameterValues): Promise<positron.ConnectionCodeVariant[]> {
			switch (mechanismId) {
				case PASSWORD_MECHANISM_ID:
					return generateConnectionCodeForFields(languageId, passwordConnectionFields(params));
				case LOCAL_SERVER_MECHANISM_ID:
					return generateConnectionCodeForFields(languageId, localServerConnectionFields(params));
				case CERT_MECHANISM_ID:
					return generateConnectionCodeForFields(languageId, certConnectionFields(params));
				case CONNECTION_STRING_MECHANISM_ID:
					return generateConnectionCodeForFields(languageId, isNonEmptyString(params.connectionString) ? parseConnectionString(params.connectionString) : undefined);
				case ENTRA_MECHANISM_ID: {
					// A blank user is filled from the token, as at connect time. If no token can be had,
					// the code omits the user and the client library's default applies.
					// No token is fetched for a host that is not an Azure server; no code is generated then.
					const resource = isNonEmptyString(params.host) ? azurePostgresEndpoint(params.host)?.resource : undefined;
					let defaultUser: string | undefined;
					if (!isNonEmptyString(params.user) && resource) {
						defaultUser = await entraToken(resource).then(entraUserFromToken, () => undefined);
					}
					return generateConnectionCodeForFields(languageId, entraConnectionFields(params, defaultUser, await findSystemCaBundle()));
				}
				default:
					return [];
			}
		},
		async validateParameters(mechanismId: string, params: positron.DataConnectionParameterValues): Promise<positron.DataConnectionParameterValidation> {
			if (mechanismId === ENTRA_MECHANISM_ID) {
				// A blank host is left to the dialog's required-field check.
				if (isNonEmptyString(params.host) && !azurePostgresEndpoint(params.host)) {
					return { errors: { host: notAzureHostMessage() } };
				}
				// If Workbench has already said this session it does not sign in with Entra ID, say so
				// here rather than on connect. Sends no token request. Shown on the first field, as the
				// error is about the session, not any one parameter.
				const failure = cachedAzureTokenFailure(AZURE_POSTGRES_SERVICE_NAME);
				if (failure) {
					return { errors: { host: failure } };
				}
			}
			return {};
		},
		redactParameterValue(mechanismId: string, parameterId: string, value: string): string | undefined {
			// The connection string is the only parameter shown in plaintext while embedding a
			// secret, so it is the only one with a meaningful redacted preview.
			if (mechanismId === CONNECTION_STRING_MECHANISM_ID && parameterId === 'connectionString') {
				return redactConnectionString(value);
			}
			return undefined;
		},
	};
}
