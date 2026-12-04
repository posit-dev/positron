/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The Snowflake data connection driver. It offers several auth mechanisms, all backed by
// snowflake-sdk:
//   - Workbench Managed Credentials: on Posit Workbench, the OAuth token Workbench provisions for the
//     session, read through the Authentication extension at connect time (authenticator OAUTH).
//     Offered only when Workbench is supplying that credential.
//   - External Browser: interactive single sign-on (authenticator EXTERNALBROWSER); the SDK opens the
//     system browser to complete the identity-provider handshake.
//   - Connections File: reuse a named connection from ~/.snowflake/connections.toml, whose own
//     authenticator (including interactive ones) is passed through to the SDK.
//   - Programmatic Access Token (PAT): a token minted in Snowflake, supplied where a password is
//     expected (Snowflake accepts a PAT anywhere a password is accepted).
//   - Key Pair: an RSA private key file (+ optional passphrase), authenticator SNOWFLAKE_JWT.
//   - OAuth Client Credentials (M2M): a client id/secret and token URL; the SDK performs the token
//     exchange itself (authenticator OAUTH_CLIENT_CREDENTIALS).
// Password auth is intentionally omitted. Every mechanism shares the same optional session settings
// (warehouse, database, schema, role) and hands off to the same reconnecting SnowflakeClient.

import { readFileSync } from 'fs';
import * as path from 'path';
import * as positron from 'positron';
import * as vscode from 'vscode';
import { SnowflakeConnection } from './snowflakeConnection.js';
import { SnowflakeConnectionOptions } from './snowflakeClient.js';
import { displayPath, SnowflakeConnectionsFileEntry, readConnectionsFile } from './snowflakeConnectionsFile.js';
import { SnowflakeDataExplorerRpcHandler } from './snowflakeDataExplorerRpcHandler.js';
import { ggsqlOdbcConnectLine, resolveOdbcDriver, SNOWFLAKE_ODBC_DRIVER_PATHS } from './ggsqlOdbc.js';
import { getManagedCredential, isWorkbenchManaged, ManagedCredential, resolveManagedCredential } from './workbenchCredentials.js';

/** The id of the mechanism that uses the credentials Posit Workbench provisions for the session. */
const WORKBENCH_MECHANISM_ID = 'workbench-oauth';
/** The id of the external-browser (interactive SSO) connection mechanism. */
const EXTERNAL_BROWSER_MECHANISM_ID = 'externalbrowser';
/** The id of the mechanism that reuses a named connection from ~/.snowflake/connections.toml. */
const CONNECTIONS_FILE_MECHANISM_ID = 'connections-file';
/** The id of the programmatic-access-token connection mechanism. */
const PAT_MECHANISM_ID = 'pat';
/** The id of the key-pair (SNOWFLAKE_JWT) connection mechanism. */
const KEYPAIR_MECHANISM_ID = 'keypair';
/** The id of the OAuth client-credentials (machine-to-machine) connection mechanism. */
const OAUTH_CC_MECHANISM_ID = 'oauth-client-credentials';

/** The Authentication extension's provider id for the Workbench-managed Snowflake credential. */
const SNOWFLAKE_AUTH_PROVIDER_ID = 'snowflake-cortex';
/** The environment variable Workbench points at its managed Snowflake credential directory. */
const SNOWFLAKE_MANAGED_ENV_VAR = 'SNOWFLAKE_HOME';
/** The snowflake-sdk authenticator constant for a pre-issued OAuth access token. */
const AUTHENTICATOR_OAUTH = 'OAUTH';
/** The snowflake-sdk authenticator constant for interactive external-browser SSO. */
const AUTHENTICATOR_EXTERNAL_BROWSER = 'EXTERNALBROWSER';
/** The snowflake-sdk authenticator constant for key-pair auth. */
const AUTHENTICATOR_JWT = 'SNOWFLAKE_JWT';
/** The snowflake-sdk authenticator constant for the OAuth client-credentials flow. */
const AUTHENTICATOR_OAUTH_CC = 'OAUTH_CLIENT_CREDENTIALS';

/** Type guard for a non-empty string. */
function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

/**
 * Normalizes the Account field to a Snowflake account identifier. Accepts:
 *   - a bare identifier (`myorg-myacct` or `xy12345.us-east-1`), returned unchanged;
 *   - a legacy account URL whose host is the account (`https://myorg-myacct.snowflakecomputing.com`),
 *     stripping the scheme, path, and `.snowflakecomputing.*` host suffix (any realm);
 *   - a Snowsight console URL (`https://app.snowflake.com/<org>/<account>/...`), whose account lives in
 *     the path rather than the host, resolved to the upper-cased `ORG-ACCOUNT` identifier.
 * So pasting whichever form the browser shows just works.
 */
export function parseSnowflakeAccount(input: string): string {
	let s = input.trim();
	// Strip an optional scheme (everything up to and including "://").
	const schemeIdx = s.indexOf('://');
	if (schemeIdx !== -1) {
		s = s.slice(schemeIdx + 3);
	}
	// Split the host from any path.
	const slashIdx = s.indexOf('/');
	const host = slashIdx !== -1 ? s.slice(0, slashIdx) : s;
	const pathPart = slashIdx !== -1 ? s.slice(slashIdx + 1) : '';

	// Snowsight URLs (app.snowflake.com/<org>/<account>/...) identify the account by org and account
	// name in the path, not the host. Join them into the org-account identifier the connector expects,
	// upper-cased to the canonical form Snowflake shows.
	if (host.toLowerCase() === 'app.snowflake.com') {
		const segments = pathPart.split('/').filter(segment => segment.length > 0);
		if (segments.length >= 2) {
			return `${segments[0]}-${segments[1]}`.toUpperCase();
		}
	}

	// Otherwise the host is the account. Strip its realm suffix, case-insensitively, matching every
	// realm's domain (.snowflakecomputing.com, .snowflakecomputing.cn, etc.) by cutting at the marker
	// rather than a single hard-coded suffix.
	const marker = '.snowflakecomputing.';
	const markerIdx = host.toLowerCase().indexOf(marker);
	return markerIdx !== -1 ? host.slice(0, markerIdx) : host;
}

/**
 * Escapes a value for embedding in a double-quoted Python or R string literal. Both languages treat
 * backslash as an escape character in double-quoted strings, so values containing backslashes or
 * quotes must be escaped. (Notably relevant here for Windows private-key paths.)
 */
function escapeDoubleQuoted(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** The optional session settings shared by every mechanism. */
interface SnowflakeCommonFields {
	warehouse?: string;
	database?: string;
	schema?: string;
	role?: string;
}

/** Reads the optional session settings from the mechanism's parameter values. */
function commonFields(params: positron.DataConnectionParameterValues): SnowflakeCommonFields {
	return {
		warehouse: isNonEmptyString(params.warehouse) ? params.warehouse : undefined,
		database: isNonEmptyString(params.database) ? params.database : undefined,
		schema: isNonEmptyString(params.schema) ? params.schema : undefined,
		role: isNonEmptyString(params.role) ? params.role : undefined,
	};
}

/** The optional session-setting parameters, shared across all mechanisms. */
function commonParameters(): positron.DataConnectionParameter[] {
	return [
		{
			id: 'warehouse',
			label: vscode.l10n.t('Warehouse'),
			description: vscode.l10n.t('The virtual warehouse to use for queries. Optional; the account default is used when unset.'),
			type: positron.DataConnectionParameterType.String,
		},
		{
			id: 'database',
			label: vscode.l10n.t('Database'),
			description: vscode.l10n.t('The initial current database. Optional.'),
			type: positron.DataConnectionParameterType.String,
		},
		{
			id: 'schema',
			label: vscode.l10n.t('Schema'),
			description: vscode.l10n.t('The initial current schema. Optional.'),
			type: positron.DataConnectionParameterType.String,
		},
		{
			id: 'role',
			label: vscode.l10n.t('Role'),
			description: vscode.l10n.t('The role to activate for the session. Optional.'),
			type: positron.DataConnectionParameterType.String,
		},
	];
}

/** The Account parameter, shared across all mechanisms. */
function accountParameter(): positron.DataConnectionParameter {
	return {
		id: 'account',
		label: vscode.l10n.t('Account'),
		description: vscode.l10n.t('The Snowflake account identifier (e.g. myorg-myacct). You can paste the full account URL.'),
		type: positron.DataConnectionParameterType.String,
		required: true,
	};
}

// --- Normalized codegen fields ---

/** Normalized fields for generating connection code, tagged by the mechanism that produced them. */
interface SnowflakeCodegenFields extends SnowflakeCommonFields {
	mechanism: typeof EXTERNAL_BROWSER_MECHANISM_ID | typeof PAT_MECHANISM_ID | typeof KEYPAIR_MECHANISM_ID | typeof OAUTH_CC_MECHANISM_ID;
	account: string;
	user?: string;
	privateKeyPath?: string;
	privateKeyPass?: string;
	oauthClientId?: string;
	oauthClientSecret?: string;
	oauthTokenRequestUrl?: string;
	oauthScope?: string;
	token?: string;
}

/** Renders snowflake.connector (snowflake-connector-python) connection code. */
function renderPythonCode(fields: SnowflakeCodegenFields): positron.ConnectionCodeVariant {
	const args: string[] = [`account="${escapeDoubleQuoted(fields.account)}"`];
	if (fields.user) { args.push(`user="${escapeDoubleQuoted(fields.user)}"`); }

	const notes: string[] = [];
	switch (fields.mechanism) {
		case EXTERNAL_BROWSER_MECHANISM_ID:
			// The connector opens the system browser to complete SSO.
			args.push(`authenticator="externalbrowser"`);
			break;
		case PAT_MECHANISM_ID:
			// Snowflake accepts a programmatic access token wherever a password is expected.
			if (fields.token) { args.push(`password="${escapeDoubleQuoted(fields.token)}"`); }
			break;
		case KEYPAIR_MECHANISM_ID:
			if (fields.privateKeyPath) { args.push(`private_key_file="${escapeDoubleQuoted(fields.privateKeyPath)}"`); }
			if (fields.privateKeyPass) { args.push(`private_key_file_pwd="${escapeDoubleQuoted(fields.privateKeyPass)}"`); }
			break;
		case OAUTH_CC_MECHANISM_ID:
			args.push(`authenticator="OAUTH_CLIENT_CREDENTIALS"`);
			if (fields.oauthClientId) { args.push(`oauth_client_id="${escapeDoubleQuoted(fields.oauthClientId)}"`); }
			if (fields.oauthClientSecret) { args.push(`oauth_client_secret="${escapeDoubleQuoted(fields.oauthClientSecret)}"`); }
			if (fields.oauthTokenRequestUrl) { args.push(`oauth_token_request_url="${escapeDoubleQuoted(fields.oauthTokenRequestUrl)}"`); }
			if (fields.oauthScope) { args.push(`oauth_scope="${escapeDoubleQuoted(fields.oauthScope)}"`); }
			notes.push('# OAuth client-credentials support requires a recent snowflake-connector-python.');
			break;
	}

	if (fields.warehouse) { args.push(`warehouse="${escapeDoubleQuoted(fields.warehouse)}"`); }
	if (fields.database) { args.push(`database="${escapeDoubleQuoted(fields.database)}"`); }
	if (fields.schema) { args.push(`schema="${escapeDoubleQuoted(fields.schema)}"`); }
	if (fields.role) { args.push(`role="${escapeDoubleQuoted(fields.role)}"`); }

	const prefix = notes.length > 0 ? `${notes.join('\n')}\n` : '';
	return {
		id: 'snowflake-connector-python',
		label: 'snowflake.connector',
		code: `import snowflake.connector\n\n${prefix}conn = snowflake.connector.connect(\n${args.map(arg => `\t${arg},`).join('\n')}\n)\n`,
	};
}

/**
 * Renders DBI/odbc connection code via the odbc package's Snowflake helper. Only the mechanisms that
 * map cleanly onto the Snowflake ODBC driver are rendered (key-pair and PAT); OAuth client
 * credentials is Python-only.
 */
function renderRCode(fields: SnowflakeCodegenFields): positron.ConnectionCodeVariant | undefined {
	const args: string[] = ['odbc::snowflake()', `account = "${escapeDoubleQuoted(fields.account)}"`];
	if (fields.user) { args.push(`uid = "${escapeDoubleQuoted(fields.user)}"`); }

	switch (fields.mechanism) {
		case EXTERNAL_BROWSER_MECHANISM_ID:
			// The ODBC driver opens the system browser to complete SSO.
			args.push(`authenticator = "externalbrowser"`);
			break;
		case PAT_MECHANISM_ID:
			// The PAT is supplied where a password is expected.
			if (fields.token) { args.push(`pwd = "${escapeDoubleQuoted(fields.token)}"`); }
			break;
		case KEYPAIR_MECHANISM_ID:
			args.push(`authenticator = "SNOWFLAKE_JWT"`);
			if (fields.privateKeyPath) { args.push(`priv_key_file = "${escapeDoubleQuoted(fields.privateKeyPath)}"`); }
			if (fields.privateKeyPass) { args.push(`priv_key_file_pwd = "${escapeDoubleQuoted(fields.privateKeyPass)}"`); }
			break;
		case OAUTH_CC_MECHANISM_ID:
			// The OAuth client-credentials flow has no clean odbc::snowflake() mapping; use Python.
			return undefined;
	}

	if (fields.warehouse) { args.push(`warehouse = "${escapeDoubleQuoted(fields.warehouse)}"`); }
	if (fields.database) { args.push(`database = "${escapeDoubleQuoted(fields.database)}"`); }
	if (fields.schema) { args.push(`schema = "${escapeDoubleQuoted(fields.schema)}"`); }
	if (fields.role) { args.push(`role = "${escapeDoubleQuoted(fields.role)}"`); }

	return {
		id: 'dbi',
		label: 'DBI',
		// R does not allow a trailing comma, so join the arguments with commas.
		code: `library(DBI)\n\ncon <- dbConnect(\n${args.map(arg => `\t${arg}`).join(',\n')}\n)\n`,
	};
}

/**
 * Maps a mechanism's parameter values to normalized codegen fields, or undefined when a field
 * required for that mechanism is missing.
 */
function codegenFields(mechanismId: string, params: positron.DataConnectionParameterValues): SnowflakeCodegenFields | undefined {
	const account = isNonEmptyString(params.account) ? parseSnowflakeAccount(params.account) : undefined;
	if (!account) {
		return undefined;
	}
	const common = commonFields(params);
	const user = isNonEmptyString(params.user) ? params.user : undefined;
	switch (mechanismId) {
		case EXTERNAL_BROWSER_MECHANISM_ID:
			// Only the account is required; the browser SSO handshake establishes the user.
			return { mechanism: EXTERNAL_BROWSER_MECHANISM_ID, account, user, ...common };
		case PAT_MECHANISM_ID:
			if (!user || !isNonEmptyString(params.token)) {
				return undefined;
			}
			return { mechanism: PAT_MECHANISM_ID, account, user, ...common, token: params.token };
		case KEYPAIR_MECHANISM_ID:
			if (!user || !isNonEmptyString(params.privateKeyPath)) {
				return undefined;
			}
			return {
				mechanism: KEYPAIR_MECHANISM_ID, account, user, ...common,
				privateKeyPath: params.privateKeyPath,
				privateKeyPass: isNonEmptyString(params.privateKeyPass) ? params.privateKeyPass : undefined,
			};
		case OAUTH_CC_MECHANISM_ID:
			if (!isNonEmptyString(params.oauthClientId) || !isNonEmptyString(params.oauthClientSecret) || !isNonEmptyString(params.oauthTokenRequestUrl)) {
				return undefined;
			}
			return {
				mechanism: OAUTH_CC_MECHANISM_ID, account, user, ...common,
				oauthClientId: params.oauthClientId,
				oauthClientSecret: params.oauthClientSecret,
				oauthTokenRequestUrl: params.oauthTokenRequestUrl,
				oauthScope: isNonEmptyString(params.oauthScope) ? params.oauthScope : undefined,
			};
		default:
			return undefined;
	}
}

/**
 * Generates connection code for the connections-file mechanism, which references the named connection
 * rather than inlining its fields. Only Python is emitted: snowflake-connector-python reads
 * connections.toml via `connection_name`, whereas R's odbc/DBI has no equivalent, so R yields nothing.
 */
function generateConnectionsFileCode(languageId: string, connectionName: string): positron.ConnectionCodeVariant[] {
	if (languageId !== 'python' || !connectionName) {
		return [];
	}
	return [{
		id: 'snowflake-connector-python',
		label: 'snowflake.connector',
		code: `import snowflake.connector\n\nconn = snowflake.connector.connect(\n\tconnection_name="${escapeDoubleQuoted(connectionName)}",\n)\n`,
	}];
}

/**
 * The name of the connection Workbench provisions in its managed connections.toml, for generated code
 * that references it by name. Honors the connector's own default-connection override and otherwise
 * uses the name Workbench conventionally writes.
 */
function workbenchConnectionName(): string {
	return process.env.SNOWFLAKE_DEFAULT_CONNECTION_NAME?.trim() || 'workbench';
}

/**
 * The connections.toml entry ggsql reads the Workbench token from. ggsql always reads this entry, so
 * the connector's `SNOWFLAKE_DEFAULT_CONNECTION_NAME` does not change it.
 */
const GGSQL_WORKBENCH_ENTRY = 'workbench';

/** The session settings a ggsql line carries. */
const GGSQL_SESSION_SETTINGS = ['warehouse', 'database', 'schema', 'role'] as const;

/**
 * Whether a mechanism's connection uses the Workbench-managed credential, and so gets a ggsql line:
 * the Workbench mechanism, and the `workbench` entry of connections.toml (which carries the same
 * credential) while Workbench manages this session's credentials.
 *
 * @param mechanismId The connection's mechanism.
 * @param params The mechanism's parameter values.
 * @param workbenchManaged Whether Workbench supplies the Snowflake credential in this session.
 */
export function isWorkbenchGgsqlTarget(
	mechanismId: string,
	params: positron.DataConnectionParameterValues,
	workbenchManaged: boolean
): boolean {
	if (mechanismId === WORKBENCH_MECHANISM_ID) {
		return true;
	}
	return mechanismId === CONNECTIONS_FILE_MECHANISM_ID && workbenchManaged && params.connectionName === GGSQL_WORKBENCH_ENTRY;
}

/**
 * A stand-in for the Workbench account when checking whether a connection's settings make a ggsql
 * line. The real account comes from the Workbench credential, which is read only when code is
 * generated.
 */
const GGSQL_CHECK_CREDENTIAL = { locator: 'account' };

/**
 * The languages one connection can generate code for, for Connect With. A connections.toml entry has
 * Python code only, and ggsql works only with the Workbench credential and settings that make a line
 * (the same check {@link snowflakeWorkbenchGgsqlCode} makes).
 *
 * @param mechanismId The connection's mechanism.
 * @param params The mechanism's parameter values.
 * @param workbenchManaged Whether Workbench supplies the Snowflake credential in this session.
 * @param fileConnections The named connections now in connections.toml.
 */
export function snowflakeConnectionLanguageIds(
	mechanismId: string,
	params: positron.DataConnectionParameterValues,
	workbenchManaged: boolean,
	fileConnections: Record<string, SnowflakeConnectionsFileEntry>
): string[] {
	const languageIds = mechanismId === CONNECTIONS_FILE_MECHANISM_ID ? ['python'] : ['python', 'r'];
	if (isWorkbenchGgsqlTarget(mechanismId, params, workbenchManaged)
		&& snowflakeWorkbenchGgsqlCode(GGSQL_CHECK_CREDENTIAL, workbenchGgsqlSessionParams(mechanismId, params, fileConnections), 'Snowflake').length > 0) {
		languageIds.push('ggsql');
	}
	return languageIds;
}

/**
 * The session settings for a Workbench ggsql line. A connections.toml entry carries only its name in
 * the parameters, so its warehouse, database, schema, and role come from the entry itself.
 *
 * @param mechanismId The connection's mechanism.
 * @param params The mechanism's parameter values.
 * @param fileConnections The named connections now in connections.toml.
 */
export function workbenchGgsqlSessionParams(
	mechanismId: string,
	params: positron.DataConnectionParameterValues,
	fileConnections: Record<string, SnowflakeConnectionsFileEntry>
): positron.DataConnectionParameterValues {
	if (mechanismId !== CONNECTIONS_FILE_MECHANISM_ID) {
		return params;
	}
	const entry = typeof params.connectionName === 'string' ? fileConnections[params.connectionName] : undefined;
	const settings: positron.DataConnectionParameterValues = {};
	for (const key of GGSQL_SESSION_SETTINGS) {
		const value = entry?.[key];
		if (typeof value === 'string') {
			settings[key] = value;
		}
	}
	return settings;
}

/** An account ggsql can put in `Server=`: a bare account identifier, not a URL or a hostname. */
const BARE_ACCOUNT = /^[A-Za-z0-9_.-]+$/;

/**
 * The hostname of the Workbench account for a ggsql line, or undefined when the account is not a
 * bare identifier. ggsql adds the token only when `Server=` is the account as Workbench wrote it
 * plus the Snowflake domain, so an account in another form (a URL, or a full hostname) has no line
 * that both gets the token and names a real server. Underscores become hyphens: Snowflake serves
 * the account at both hostnames, ggsql accepts both, and a hostname with an underscore can fail
 * TLS host checks.
 *
 * @param account The account as Workbench wrote it.
 */
function ggsqlAccountServer(account: string): string | undefined {
	const bare = account.trim();
	if (!BARE_ACCOUNT.test(bare) || bare.toLowerCase().includes('.snowflakecomputing.')) {
		return undefined;
	}
	return `${bare.replace(/_/g, '-')}.snowflakecomputing.com`;
}

/**
 * The ggsql connection code for the Workbench-managed credential. The line goes through ggsql's ODBC
 * reader and carries no token: ggsql adds the Workbench token at connect time when `Server=` names
 * the Workbench account. So the line stays the same when Workbench rotates the token, and the token
 * never shows in the console.
 *
 * @param credential The account (as Workbench wrote it) and the host Workbench names, if any.
 * @param params The mechanism's parameter values, for the optional session settings.
 * @param driver The ODBC `Driver=` value (see {@link resolveOdbcDriver}).
 */
export function snowflakeWorkbenchGgsqlCode(
	credential: Pick<ManagedCredential, 'locator' | 'host'>,
	params: positron.DataConnectionParameterValues,
	driver: string
): positron.ConnectionCodeVariant[] {
	const common = commonFields(params);
	const server = credential.host?.trim() || ggsqlAccountServer(credential.locator);
	if (!server) {
		return [];
	}
	const code = ggsqlOdbcConnectLine([
		['Driver', driver],
		['Server', server],
		['Warehouse', common.warehouse],
		['Database', common.database],
		['Schema', common.schema],
		['Role', common.role],
	]);
	return code ? [{ id: 'ggsql', label: 'ggsql', code }] : [];
}

/**
 * Generates connection code for the Workbench-managed mechanism. Neither snippet embeds a credential:
 * snowflake-connector-python reads the Workbench-provisioned connections.toml via `connection_name`,
 * and odbc::snowflake() detects Workbench managed credentials on its own. Only the optional session
 * settings are inlined.
 */
function generateWorkbenchCode(languageId: string, params: positron.DataConnectionParameterValues): positron.ConnectionCodeVariant[] {
	const common = commonFields(params);
	switch (languageId) {
		case 'python': {
			const args = [`connection_name="${escapeDoubleQuoted(workbenchConnectionName())}"`];
			if (common.warehouse) { args.push(`warehouse="${escapeDoubleQuoted(common.warehouse)}"`); }
			if (common.database) { args.push(`database="${escapeDoubleQuoted(common.database)}"`); }
			if (common.schema) { args.push(`schema="${escapeDoubleQuoted(common.schema)}"`); }
			if (common.role) { args.push(`role="${escapeDoubleQuoted(common.role)}"`); }
			return [{
				id: 'snowflake-connector-python',
				label: 'snowflake.connector',
				code: `import snowflake.connector\n\nconn = snowflake.connector.connect(\n${args.map(arg => `\t${arg},`).join('\n')}\n)\n`,
			}];
		}
		case 'r': {
			const args = ['odbc::snowflake()'];
			if (common.warehouse) { args.push(`warehouse = "${escapeDoubleQuoted(common.warehouse)}"`); }
			if (common.database) { args.push(`database = "${escapeDoubleQuoted(common.database)}"`); }
			if (common.schema) { args.push(`schema = "${escapeDoubleQuoted(common.schema)}"`); }
			if (common.role) { args.push(`role = "${escapeDoubleQuoted(common.role)}"`); }
			return [{
				id: 'dbi',
				label: 'DBI',
				// R does not allow a trailing comma, so join the arguments with commas.
				code: `library(DBI)\n\ncon <- dbConnect(\n${args.map(arg => `\t${arg}`).join(',\n')}\n)\n`,
			}];
		}
		default:
			return [];
	}
}

/** Generates the connection code variants for the given language and normalized fields. */
function generateConnectionCodeForFields(languageId: string, fields: SnowflakeCodegenFields | undefined): positron.ConnectionCodeVariant[] {
	if (!fields) {
		return [];
	}
	switch (languageId) {
		case 'python':
			return [renderPythonCode(fields)];
		case 'r': {
			const variant = renderRCode(fields);
			return variant ? [variant] : [];
		}
		default:
			return [];
	}
}

/** Reads a key from a connections.toml entry as a non-empty string, or undefined. */
function tomlString(entry: SnowflakeConnectionsFileEntry, key: string): string | undefined {
	const value = entry[key];
	return isNonEmptyString(value) ? value : undefined;
}

/**
 * Builds a one-line summary of where a named connection points, for the pane to show beneath its
 * name (e.g. "myorg-myacct/ANALYTICS/PUBLIC"). The account is normalized the same way the connect
 * path normalizes it, so a file holding an account URL reads as the identifier it resolves to.
 *
 * A schema is only appended alongside a database, since a schema name on its own does not say where
 * the connection points. Returns undefined when the entry names no account, the one field a
 * Snowflake connection cannot do without; the caller says so explicitly instead.
 */
function summarizeConnection(entry: SnowflakeConnectionsFileEntry): string | undefined {
	const account = tomlString(entry, 'account');
	if (!account) {
		return undefined;
	}

	const parts = [parseSnowflakeAccount(account)];
	const database = tomlString(entry, 'database');
	if (database) {
		parts.push(database);
		const schema = tomlString(entry, 'schema');
		if (schema) {
			parts.push(schema);
		}
	}
	return parts.join('/');
}

/**
 * Maps a raw connections.toml entry to normalized snowflake-sdk options. Reads the connector's
 * snake_case keys (with the common aliases the SDK accepts) and passes whatever authenticator the file
 * names -- including interactive ones like `externalbrowser` -- upper-cased so the client routes it
 * correctly. Throws if the entry has no account, the one field always required. Exported for unit tests.
 */
export function connectionOptionsFromToml(name: string, entry: SnowflakeConnectionsFileEntry): SnowflakeConnectionOptions {
	const account = tomlString(entry, 'account');
	if (!account) {
		throw new Error(vscode.l10n.t("Connection '{0}' in connections.toml has no account.", name));
	}
	const authenticator = tomlString(entry, 'authenticator')?.toUpperCase();
	const token = tomlString(entry, 'token');
	// snowflake-sdk's OAUTH authenticator reads only `token`. Otherwise a token is a PAT, which
	// Snowflake accepts where a password is expected.
	const readsToken = authenticator === AUTHENTICATOR_OAUTH;
	return {
		account: parseSnowflakeAccount(account),
		host: tomlString(entry, 'host'),
		username: tomlString(entry, 'user') ?? tomlString(entry, 'username'),
		password: tomlString(entry, 'password') ?? (readsToken ? undefined : token),
		token: readsToken ? token : undefined,
		authenticator,
		privateKeyPath: tomlString(entry, 'private_key_file') ?? tomlString(entry, 'private_key_path'),
		privateKeyPass: tomlString(entry, 'private_key_file_pwd') ?? tomlString(entry, 'private_key_pwd'),
		warehouse: tomlString(entry, 'warehouse'),
		database: tomlString(entry, 'database'),
		schema: tomlString(entry, 'schema'),
		role: tomlString(entry, 'role'),
	};
}

/** Looks up a named connection in connections.toml, throwing a localized error if it is not found. */
function tomlConnectionEntry(filePath: string, name: string): SnowflakeConnectionsFileEntry {
	const entry = readConnectionsFile(filePath)[name];
	if (!entry) {
		throw new Error(vscode.l10n.t("Connection '{0}' was not found in connections.toml.", name));
	}
	return entry;
}

/**
 * Builds the normalized snowflake-sdk connection options for a named connection in connections.toml.
 * An OAuth entry's token expires and is rewritten in the file (Posit Workbench rotates the one it
 * provisions), so it is re-read on every (re)connect, and a token since written for a different account
 * or host is refused rather than sent to the original one. Exported for unit tests.
 * @param filePath The connections.toml path.
 * @param name The connection's table name in the file.
 */
export function connectionsFileOptions(filePath: string, name: string): SnowflakeConnectionOptions {
	const options = connectionOptionsFromToml(name, tomlConnectionEntry(filePath, name));
	if (options.authenticator !== AUTHENTICATOR_OAUTH) {
		return options;
	}
	const tokenProvider = async () => {
		const current = connectionOptionsFromToml(name, tomlConnectionEntry(filePath, name));
		if (current.account !== options.account || current.host !== options.host || current.authenticator !== options.authenticator) {
			throw new Error(vscode.l10n.t("Connection '{0}' in connections.toml now names a different account, host, or authenticator. Connect again to use it.", name));
		}
		if (!current.token) {
			throw new Error(vscode.l10n.t("Connection '{0}' in connections.toml has no token.", name));
		}
		return current.token;
	};
	return { ...options, tokenProvider };
}

/**
 * Builds the normalized snowflake-sdk connection options for the Workbench-managed mechanism. The
 * account is read together with the token from the credential Workbench provisions, and the token is
 * re-read on every (re)connect so Workbench's rotations are picked up.
 */
async function workbenchConnectionOptions(params: positron.DataConnectionParameterValues): Promise<SnowflakeConnectionOptions> {
	const { locator, host, tokenProvider } = await resolveManagedCredential(SNOWFLAKE_AUTH_PROVIDER_ID, 'Snowflake', parseSnowflakeAccount);
	return {
		account: locator,
		host,
		authenticator: AUTHENTICATOR_OAUTH,
		tokenProvider,
		...commonFields(params),
	};
}

/**
 * Builds the normalized snowflake-sdk connection options for a mechanism's parameter values.
 * @param filePath The connections.toml path, read for the Connections File mechanism.
 */
function connectionOptions(filePath: string, mechanismId: string, params: positron.DataConnectionParameterValues): SnowflakeConnectionOptions {
	if (mechanismId === CONNECTIONS_FILE_MECHANISM_ID) {
		return connectionsFileOptions(filePath, params.connectionName as string);
	}
	const account = parseSnowflakeAccount(params.account as string);
	const common = commonFields(params);
	const base: SnowflakeConnectionOptions = { account, ...common };
	switch (mechanismId) {
		case EXTERNAL_BROWSER_MECHANISM_ID:
			return {
				...base,
				username: isNonEmptyString(params.user) ? params.user : undefined,
				authenticator: AUTHENTICATOR_EXTERNAL_BROWSER,
			};
		case PAT_MECHANISM_ID:
			// Snowflake accepts a programmatic access token wherever a password is expected, so no
			// special authenticator is set.
			return {
				...base,
				username: params.user as string,
				password: params.token as string,
			};
		case KEYPAIR_MECHANISM_ID:
			return {
				...base,
				username: params.user as string,
				authenticator: AUTHENTICATOR_JWT,
				privateKeyPath: params.privateKeyPath as string,
				privateKeyPass: isNonEmptyString(params.privateKeyPass) ? params.privateKeyPass : undefined,
			};
		case OAUTH_CC_MECHANISM_ID:
			return {
				...base,
				username: isNonEmptyString(params.user) ? params.user : undefined,
				authenticator: AUTHENTICATOR_OAUTH_CC,
				oauthClientId: params.oauthClientId as string,
				oauthClientSecret: params.oauthClientSecret as string,
				oauthTokenRequestUrl: params.oauthTokenRequestUrl as string,
				oauthScope: isNonEmptyString(params.oauthScope) ? params.oauthScope : undefined,
			};
		default:
			throw new Error(vscode.l10n.t("Unknown connection mechanism '{0}'.", mechanismId));
	}
}

/**
 * Validates that the required parameters for a mechanism are present, throwing a localized error for
 * the first missing one.
 */
function validateRequired(mechanismId: string, params: positron.DataConnectionParameterValues): void {
	// The Workbench-managed mechanism has no required parameters: account and token both come from
	// the credential Workbench provisions.
	if (mechanismId === WORKBENCH_MECHANISM_ID) {
		return;
	}
	// The connections-file mechanism takes a connection name rather than an account and its own
	// credentials; everything else is read from connections.toml at connect time.
	if (mechanismId === CONNECTIONS_FILE_MECHANISM_ID) {
		if (!isNonEmptyString(params.connectionName)) {
			throw new Error(vscode.l10n.t('Connection is required'));
		}
		return;
	}
	if (!isNonEmptyString(params.account)) {
		throw new Error(vscode.l10n.t('Account is required'));
	}
	switch (mechanismId) {
		case EXTERNAL_BROWSER_MECHANISM_ID:
			// Only the account is required; the browser SSO handshake establishes the user.
			break;
		case PAT_MECHANISM_ID:
			if (!isNonEmptyString(params.user)) {
				throw new Error(vscode.l10n.t('User is required'));
			}
			if (!isNonEmptyString(params.token)) {
				throw new Error(vscode.l10n.t('Token is required'));
			}
			break;
		case KEYPAIR_MECHANISM_ID:
			if (!isNonEmptyString(params.user)) {
				throw new Error(vscode.l10n.t('User is required'));
			}
			if (!isNonEmptyString(params.privateKeyPath)) {
				throw new Error(vscode.l10n.t('Private Key File is required'));
			}
			break;
		case OAUTH_CC_MECHANISM_ID:
			if (!isNonEmptyString(params.oauthClientId)) {
				throw new Error(vscode.l10n.t('Client ID is required'));
			}
			if (!isNonEmptyString(params.oauthClientSecret)) {
				throw new Error(vscode.l10n.t('Client Secret is required'));
			}
			if (!isNonEmptyString(params.oauthTokenRequestUrl)) {
				throw new Error(vscode.l10n.t('Token Request URL is required'));
			}
			break;
		default:
			throw new Error(vscode.l10n.t("Unknown connection mechanism '{0}'.", mechanismId));
	}
}

/** The Snowflake driver, whose connections.toml connections can be replaced while it is registered. */
export interface SnowflakeDriver extends positron.DataConnectionDriver, vscode.Disposable {
	/**
	 * Replaces the named connections read from connections.toml, updating the connection picker and
	 * the discovered connections in place. Open connections are left as they are.
	 * @param fileConnections The named connections now in connections.toml.
	 */
	setFileConnections(fileConnections: Record<string, SnowflakeConnectionsFileEntry>): void;
}

/**
 * Creates the Snowflake DataConnectionDriver.
 * @param context The extension context, used to locate the icon asset.
 * @param dataExplorerHandler Hosts table views previewed from Snowflake connections.
 * @param filePath The connections.toml path, read again at connect time for the Connections File
 * mechanism.
 * @param fileConnections The named connections read from connections.toml. Taken as a snapshot
 * rather than re-read here, so the connection picker and the discovered connections always describe
 * the same reading of the file; setFileConnections replaces it when the file changes.
 * @param logger Optional diagnostic log sink, threaded to each connection.
 */
export function createSnowflakeDriver(
	context: vscode.ExtensionContext,
	dataExplorerHandler: SnowflakeDataExplorerRpcHandler,
	filePath: string,
	fileConnections: Record<string, SnowflakeConnectionsFileEntry>,
	logger?: positron.DataConnectionLogger
): SnowflakeDriver {
	// Load the SVG icon once at registration time.
	const iconPath = path.join(context.extensionPath, 'media', 'logo', 'snowflake.svg');
	// The driver is built synchronously during activation and needs its icon before it registers.
	// This is one small file bundled with the extension, read once.
	// eslint-disable-next-line local/code-no-sync-fs
	const iconSvg = readFileSync(iconPath, 'utf-8');

	// Workbench Managed Credentials: the token Posit Workbench provisions for this session. Nothing to
	// fill in beyond the optional session settings. Whether Workbench supplies the credential is fixed
	// by the session's environment, so it is decided once here; the credential itself is read lazily
	// at connect time.
	const workbenchMechanism: positron.DataConnectionMechanism | undefined = isWorkbenchManaged(SNOWFLAKE_MANAGED_ENV_VAR) ? {
		id: WORKBENCH_MECHANISM_ID,
		label: vscode.l10n.t('Workbench Managed Credentials'),
		description: vscode.l10n.t('Connect with the Snowflake credentials Posit Workbench provisioned for this session.'),
		parameters: [
			...commonParameters(),
		],
	} : undefined;

	const userParameter = (required: boolean): positron.DataConnectionParameter => ({
		id: 'user',
		label: vscode.l10n.t('User'),
		type: positron.DataConnectionParameterType.String,
		required,
	});

	// External Browser: interactive SSO. The user supplies an account (and optionally a user); the
	// SDK opens the system browser to complete the identity-provider handshake.
	const externalBrowserMechanism: positron.DataConnectionMechanism = {
		id: EXTERNAL_BROWSER_MECHANISM_ID,
		label: vscode.l10n.t('External Browser'),
		description: vscode.l10n.t('Sign in interactively through your web browser (single sign-on).'),
		parameters: [
			accountParameter(),
			userParameter(false),
			...commonParameters(),
		],
	};

	// Connections File: reuse a named connection already configured in connections.toml. Only
	// offered when the file defines at least one connection. The description names the file that was
	// actually read, which is not ~/.snowflake/connections.toml when $SNOWFLAKE_HOME is set.
	const connectionsFileMechanism = (connectionNames: string[]): positron.DataConnectionMechanism | undefined => connectionNames.length > 0 ? {
		id: CONNECTIONS_FILE_MECHANISM_ID,
		label: vscode.l10n.t('Connections File'),
		description: vscode.l10n.t('Reuse a named connection from {0}.', displayPath(filePath)),
		parameters: [
			{
				id: 'connectionName',
				label: vscode.l10n.t('Connection'),
				description: vscode.l10n.t('The named connection to use from connections.toml.'),
				type: positron.DataConnectionParameterType.Option,
				options: connectionNames,
				required: true,
			},
		],
	} : undefined;

	// Programmatic Access Token: a token minted in Snowflake, supplied like a password.
	const patMechanism: positron.DataConnectionMechanism = {
		id: PAT_MECHANISM_ID,
		label: vscode.l10n.t('Programmatic Access Token'),
		description: vscode.l10n.t('Connect with a programmatic access token (PAT) minted in Snowflake.'),
		parameters: [
			accountParameter(),
			userParameter(true),
			{
				id: 'token',
				label: vscode.l10n.t('Token'),
				description: vscode.l10n.t('The programmatic access token.'),
				type: positron.DataConnectionParameterType.Password,
				secret: true,
				required: true,
			},
			...commonParameters(),
		],
	};

	// Key Pair (SNOWFLAKE_JWT): account, user, private key file, optional passphrase.
	const keyPairMechanism: positron.DataConnectionMechanism = {
		id: KEYPAIR_MECHANISM_ID,
		label: vscode.l10n.t('Key Pair'),
		description: vscode.l10n.t('Connect with an RSA private key file (key-pair / JWT authentication).'),
		parameters: [
			accountParameter(),
			userParameter(true),
			{
				id: 'privateKeyPath',
				label: vscode.l10n.t('Private Key File'),
				description: vscode.l10n.t('Path to the PEM-encoded private key file.'),
				type: positron.DataConnectionParameterType.File,
				filters: { 'Private Key Files': ['pem', 'p8', 'key'] },
				required: true,
			},
			{
				id: 'privateKeyPass',
				label: vscode.l10n.t('Private Key Passphrase'),
				description: vscode.l10n.t('Passphrase protecting the private key file, if any.'),
				type: positron.DataConnectionParameterType.Password,
				secret: true,
			},
			...commonParameters(),
		],
	};

	// OAuth Client Credentials (machine-to-machine): client id/secret and token URL.
	const oauthCcMechanism: positron.DataConnectionMechanism = {
		id: OAUTH_CC_MECHANISM_ID,
		label: vscode.l10n.t('OAuth Client Credentials'),
		description: vscode.l10n.t('Connect with a machine-to-machine OAuth client (client credentials grant).'),
		parameters: [
			accountParameter(),
			{
				id: 'oauthClientId',
				label: vscode.l10n.t('Client ID'),
				type: positron.DataConnectionParameterType.String,
				required: true,
			},
			{
				id: 'oauthClientSecret',
				label: vscode.l10n.t('Client Secret'),
				type: positron.DataConnectionParameterType.Password,
				secret: true,
				required: true,
			},
			{
				id: 'oauthTokenRequestUrl',
				label: vscode.l10n.t('Token Request URL'),
				description: vscode.l10n.t('The OAuth token endpoint the client-credentials grant posts to.'),
				type: positron.DataConnectionParameterType.String,
				required: true,
			},
			{
				id: 'oauthScope',
				label: vscode.l10n.t('Scope'),
				description: vscode.l10n.t('The OAuth scope requested for the token, if any.'),
				type: positron.DataConnectionParameterType.String,
			},
			userParameter(false),
			...commonParameters(),
		],
	};

	// Every implemented mechanism, in dialog order: External Browser, Programmatic Access Token, Key
	// Pair, then the machine-to-machine OAuth client-credentials flow. Key Pair and OAuth Client
	// Credentials remain fully implemented but are intentionally withheld from the connect dialog for
	// now; add their ids to `enabledMechanismIds` to offer them again.
	const allMechanisms = [externalBrowserMechanism, patMechanism, keyPairMechanism, oauthCcMechanism];
	const enabledMechanismIds = new Set<string>([EXTERNAL_BROWSER_MECHANISM_ID, PAT_MECHANISM_ID]);
	const buildMechanisms = (connections: Record<string, SnowflakeConnectionsFileEntry>) => {
		const mechanisms = allMechanisms.filter(mechanism => enabledMechanismIds.has(mechanism.id));
		// The connections file slots in just after External Browser (when present): External Browser
		// leads, then the connections file since it reuses credentials the user has already configured.
		const fileMechanism = connectionsFileMechanism(Object.keys(connections));
		if (fileMechanism) {
			mechanisms.splice(1, 0, fileMechanism);
		}
		// The Workbench-managed credential leads when present: it is the one the session was provisioned
		// with and it needs no input.
		if (workbenchMechanism) {
			mechanisms.unshift(workbenchMechanism);
		}
		return mechanisms;
	};

	// Tells Positron to re-read the mechanisms and the discovered connections.
	const onDidChange = new vscode.EventEmitter<void>();

	const driver: SnowflakeDriver = {
		id: 'positron-data-driver-snowflake',
		name: 'Snowflake',
		description: vscode.l10n.t('Connect to a Snowflake account'),
		iconSvg,
		// ggsql reaches Snowflake only through the Workbench credential, so it is offered only when
		// Workbench supplies one. That is fixed for the session.
		supportedLanguageIds: isWorkbenchManaged(SNOWFLAKE_MANAGED_ENV_VAR) ? ['python', 'r', 'ggsql'] : ['python', 'r'],
		mechanisms: buildMechanisms(fileConnections),
		onDidChange: onDidChange.event,
		setFileConnections(connections: Record<string, SnowflakeConnectionsFileEntry>) {
			fileConnections = connections;
			driver.mechanisms = buildMechanisms(connections);
			onDidChange.fire();
		},
		dispose() {
			onDidChange.dispose();
		},
		async connect(mechanismId: string, params: positron.DataConnectionParameterValues): Promise<positron.DataConnection> {
			validateRequired(mechanismId, params);
			const options = mechanismId === WORKBENCH_MECHANISM_ID
				? await workbenchConnectionOptions(params)
				: connectionOptions(filePath, mechanismId, params);
			const connection = new SnowflakeConnection(options, dataExplorerHandler, logger);
			await connection.connect();
			return connection;
		},
		async getSupportedLanguageIds(mechanismId: string, params: positron.DataConnectionParameterValues): Promise<string[]> {
			return snowflakeConnectionLanguageIds(mechanismId, params, isWorkbenchManaged(SNOWFLAKE_MANAGED_ENV_VAR), fileConnections);
		},
		async generateConnectionCode(mechanismId: string, languageId: string, params: positron.DataConnectionParameterValues): Promise<positron.ConnectionCodeVariant[]> {
			if (languageId === 'ggsql') {
				// Every mechanism other than the Workbench credential has no ggsql line.
				if (!isWorkbenchGgsqlTarget(mechanismId, params, isWorkbenchManaged(SNOWFLAKE_MANAGED_ENV_VAR))) {
					return [];
				}
				let credential: ManagedCredential;
				try {
					credential = await getManagedCredential(SNOWFLAKE_AUTH_PROVIDER_ID, 'Snowflake');
				} catch {
					return [];
				}
				const sessionParams = workbenchGgsqlSessionParams(mechanismId, params, fileConnections);
				return snowflakeWorkbenchGgsqlCode(credential, sessionParams, await resolveOdbcDriver(SNOWFLAKE_ODBC_DRIVER_PATHS, 'Snowflake'));
			}
			if (mechanismId === WORKBENCH_MECHANISM_ID) {
				return generateWorkbenchCode(languageId, params);
			}
			if (mechanismId === CONNECTIONS_FILE_MECHANISM_ID) {
				return generateConnectionsFileCode(languageId, params.connectionName as string);
			}
			return generateConnectionCodeForFields(languageId, codegenFields(mechanismId, params));
		},

		/**
		 * Every connection named in connections.toml, surfaced in the pane without the user
		 * configuring anything. This is what makes a Snowflake account the user has already set up
		 * for the CLI or the Python connector visible in Positron too, with no credentials retyped.
		 *
		 * Only the name is carried in the parameters: everything else is read from the file at
		 * connect time, so the credentials used are whatever the file holds then, and no secret from
		 * it is copied into a profile.
		 */
		async discoverConnections(): Promise<positron.DiscoveredDataConnection[]> {
			return Object.entries(fileConnections).map(([name, entry]) => ({
				// Stable across restarts, so a discovered connection keeps its identity (and its
				// expansion state in the pane) from session to session.
				id: `snowflake-connection:${name}`,
				name,
				// An entry with no account is a stub that cannot be connected to. Saying so is the
				// difference between a row the user can tell is unconfigured and one that reads
				// exactly like a working connection.
				description: summarizeConnection(entry) ?? vscode.l10n.t('No account configured'),
				mechanismId: CONNECTIONS_FILE_MECHANISM_ID,
				parameters: { connectionName: name },
			}));
		},
	};
	return driver;
}
