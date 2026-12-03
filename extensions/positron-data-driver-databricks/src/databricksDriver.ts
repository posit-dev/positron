/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The Databricks data connection driver. It offers the three auth mechanisms Databricks documents for
// SQL clients, all backed by @databricks/sql:
//   - Workbench Managed Credentials: on Posit Workbench, the OAuth credential Workbench provisions for
//     the session, read through the Authentication extension at connect time and sent as a bearer
//     token. The workspace host comes with the credential, so only the HTTP path is asked for. Offered
//     only when Workbench is supplying that credential.
//   - Personal Access Token (PAT): a token minted in the workspace, sent as a bearer token.
//   - OAuth User-to-Machine (U2M): interactive sign-in; Positron opens the user's browser and
//     completes the authorization-code flow (databricksSignIn.ts), then hands the SDK the token.
//   - OAuth Machine-to-Machine (M2M): a service principal's client id and secret, exchanged for a
//     token with no user interaction.
// Every mechanism takes the compute resource's HTTP path and the same optional session settings
// (catalog, schema) -- plus, except for the Workbench credential, the workspace hostname -- and hands
// off to the same reconnecting DatabricksClient.

import { readFileSync } from 'fs';
import * as path from 'path';
import * as positron from 'positron';
import * as vscode from 'vscode';
import { DatabricksConnection } from './databricksConnection.js';
import { DatabricksAuthType, DatabricksConnectionOptions } from './databricksClient.js';
import { DatabricksDataExplorerRpcHandler } from './databricksDataExplorerRpcHandler.js';
import { DATABRICKS_ODBC_DRIVER_PATHS, ggsqlOdbcConnectLine, resolveOdbcDriver } from './ggsqlOdbc.js';
import { signInToDatabricks } from './databricksSignIn.js';
import { getManagedCredential, isWorkbenchManaged, resolveManagedCredential } from './workbenchCredentials.js';

/** The id of the mechanism that uses the credentials Posit Workbench provisions for the session. */
const WORKBENCH_MECHANISM_ID = 'workbench-oauth';
/** The Authentication extension's provider id for the Workbench-managed Databricks credential. */
const DATABRICKS_AUTH_PROVIDER_ID = 'databricks';
/** The environment variable Workbench points at its managed Databricks config file. */
const DATABRICKS_MANAGED_ENV_VAR = 'DATABRICKS_CONFIG_FILE';
/** The id of the personal-access-token connection mechanism. */
const PAT_MECHANISM_ID = 'pat';
/** The id of the OAuth user-to-machine (interactive browser) connection mechanism. */
const OAUTH_U2M_MECHANISM_ID = 'oauth-u2m';
/** The id of the OAuth machine-to-machine (service principal) connection mechanism. */
const OAUTH_M2M_MECHANISM_ID = 'oauth-m2m';

/** Maps a mechanism id to the auth flow the client should use. */
const MECHANISM_AUTH_TYPES = new Map<string, DatabricksAuthType>([
	[PAT_MECHANISM_ID, 'pat'],
	[OAUTH_U2M_MECHANISM_ID, 'u2m'],
	[OAUTH_M2M_MECHANISM_ID, 'm2m'],
]);

/** Type guard for a non-empty string. */
function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

/**
 * Normalizes the Server Hostname field to a bare hostname. Accepts a bare hostname
 * (`dbc-abc123.cloud.databricks.com`), a full workspace URL
 * (`https://adb-1234.5.azuredatabricks.net/?o=1234`), or either with a trailing path, and strips the
 * scheme, any path or query, and an explicit port (the SDK supplies its own). So pasting whichever
 * form the browser shows just works.
 */
export function parseDatabricksHost(input: string): string {
	let s = input.trim();
	// Strip an optional scheme (everything up to and including "://").
	const schemeIdx = s.indexOf('://');
	if (schemeIdx !== -1) {
		s = s.slice(schemeIdx + 3);
	}
	// Cut at the first path, query, or fragment delimiter -- the host is everything before it.
	const stopIdx = s.search(/[/?#]/);
	if (stopIdx !== -1) {
		s = s.slice(0, stopIdx);
	}
	// Drop an explicit port; @databricks/sql takes the port as its own option and defaults to 443.
	const colonIdx = s.indexOf(':');
	return colonIdx !== -1 ? s.slice(0, colonIdx) : s;
}

/**
 * Normalizes the HTTP Path field to the form @databricks/sql expects. Accepts:
 *   - an API path, returned unchanged (`/sql/1.0/warehouses/abc123`, or an all-purpose cluster's
 *     `/sql/protocolv1/o/<workspace>/<cluster>`), with a missing leading slash added;
 *   - a bare warehouse id (`abc123def456`), expanded to the warehouse path;
 *   - a warehouse URL or console path copied from the Databricks UI
 *     (`https://host/sql/warehouses/abc123`), whose `/sql/warehouses/` prefix is rewritten to the
 *     API's `/sql/1.0/warehouses/`.
 * A `?o=<workspace-id>` query is preserved, since the SDK reads it for account-level routing.
 */
export function parseDatabricksHttpPath(input: string): string {
	let s = input.trim();
	// A full URL: keep only its path (and query), discarding scheme and host.
	const schemeIdx = s.indexOf('://');
	if (schemeIdx !== -1) {
		const afterScheme = s.slice(schemeIdx + 3);
		const slashIdx = afterScheme.indexOf('/');
		s = slashIdx === -1 ? '' : afterScheme.slice(slashIdx);
	}
	if (s.length === 0) {
		return '';
	}
	// A bare warehouse id has no path separator at all; expand it to the full warehouse path.
	if (!s.includes('/')) {
		return `/sql/1.0/warehouses/${s}`;
	}
	if (!s.startsWith('/')) {
		s = `/${s}`;
	}
	// Drop a trailing slash so the path matches the canonical form.
	if (s.length > 1 && s.endsWith('/')) {
		s = s.slice(0, -1);
	}
	// The UI's warehouse URL omits the API version; the SQL endpoint requires it.
	return s.replace(/^\/sql\/warehouses\//, '/sql/1.0/warehouses/');
}

/** A host ggsql can put in `Host=`: a bare hostname, with no user, port, or path. */
const BARE_HOSTNAME = /^[A-Za-z0-9.-]+$/;

/** An HTTP path ggsql can put in `HTTPPath=`: an API path with no query. */
const BARE_HTTP_PATH = /^\/[A-Za-z0-9/_.-]+$/;

/**
 * The HTTP path for a ggsql line, or undefined when there is none or ggsql cannot take it. A query
 * is dropped: the Databricks UI shows warehouse URLs with `?o=<workspace id>`, which the ODBC driver
 * does not need (the host names the workspace), and ggsql cuts the line at the first `?`.
 *
 * @param params The mechanism's parameter values.
 */
function ggsqlHttpPath(params: positron.DataConnectionParameterValues): string | undefined {
	const httpPath = isNonEmptyString(params.httpPath) ? parseDatabricksHttpPath(params.httpPath).split('?')[0] : '';
	return BARE_HTTP_PATH.test(httpPath) ? httpPath : undefined;
}

/**
 * The ggsql connection code for the Workbench-managed credential. The line goes through ggsql's ODBC
 * reader and carries no token: ggsql adds the Workbench token at connect time when `Host=` names
 * the workspace Workbench issued it for. So the line stays the same when Workbench rotates the token,
 * and the token never shows in the console.
 *
 * @param locator The workspace host or URL the Workbench credential was issued for.
 * @param params The mechanism's parameter values, for the HTTP path and the session settings.
 * @param driver The ODBC `Driver=` value (see {@link resolveOdbcDriver}).
 */
export function databricksWorkbenchGgsqlCode(
	locator: string,
	params: positron.DataConnectionParameterValues,
	driver: string
): positron.ConnectionCodeVariant[] {
	const host = parseDatabricksHost(locator);
	const httpPath = ggsqlHttpPath(params);
	if (!BARE_HOSTNAME.test(host) || !httpPath) {
		return [];
	}
	const common = commonFields(params);
	const code = ggsqlOdbcConnectLine([
		['Driver', driver],
		['Host', host],
		['Port', '443'],
		['HTTPPath', httpPath],
		['SSL', '1'],
		['ThriftTransport', '2'],
		['Catalog', common.catalog],
		['Schema', common.schema],
	]);
	return code ? [{ id: 'ggsql', label: 'ggsql', code }] : [];
}

/**
 * The first ggsql version that adds the Workbench token to a Databricks ODBC line (posit-dev/ggsql#625).
 * ggsql 0.5.2, the latest release when this was written, adds it only for Snowflake.
 * The ggsql maintainers expect posit-dev/ggsql#625 to ship in 0.6.0.
 * TODO: confirm this matches the ggsql release that ships posit-dev/ggsql#625.
 */
const GGSQL_DATABRICKS_TOKEN_VERSION: readonly [number, number, number] = [0, 6, 0];

/**
 * Whether a ggsql of the given version adds the Workbench token to a Databricks line. A ggsql that
 * does not would get a line that cannot sign in. A version that cannot be read is treated as too old.
 *
 * With no ggsql runtime (no version), the answer depends on the ggsql extension. With no extension,
 * the answer is yes: offering ggsql then leads to Positron's dialog that tells the user to install
 * it. With the extension, its runtime is not registered yet (the extension activates after startup,
 * and discovery takes time), and its version is not known, so the answer is no until it registers.
 *
 * @param version The `languageVersion` of the preferred ggsql runtime, or undefined when there is none.
 * @param ggsqlExtensionInstalled Whether an enabled extension contributes a ggsql language runtime.
 */
export function ggsqlAddsDatabricksToken(version: string | undefined, ggsqlExtensionInstalled: boolean): boolean {
	if (version === undefined) {
		return !ggsqlExtensionInstalled;
	}
	const match = /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)/.exec(version.trim());
	if (!match?.groups) {
		return false;
	}
	const parts = [match.groups.major, match.groups.minor, match.groups.patch].map(Number);
	for (let i = 0; i < parts.length; i++) {
		if (parts[i] !== GGSQL_DATABRICKS_TOKEN_VERSION[i]) {
			return parts[i] > GGSQL_DATABRICKS_TOKEN_VERSION[i];
		}
	}
	return true;
}

/** Whether an enabled extension contributes a language runtime for ggsql. */
function ggsqlExtensionInstalled(): boolean {
	return vscode.extensions.all.some(extension => {
		const runtimes: unknown = extension.packageJSON?.contributes?.languageRuntimes;
		return Array.isArray(runtimes) && runtimes.some(runtime => runtime?.languageId === 'ggsql');
	});
}

/** Whether the ggsql that Connect With would run adds the Workbench token to a Databricks line. */
async function preferredGgsqlAddsDatabricksToken(): Promise<boolean> {
	try {
		const runtime = await positron.runtime.getPreferredRuntime('ggsql');
		return ggsqlAddsDatabricksToken(runtime?.languageVersion, ggsqlExtensionInstalled());
	} catch {
		return false;
	}
}

/**
 * A stand-in for the workspace host when checking whether a connection's settings make a ggsql line.
 * The real host comes from the Workbench credential, which is read only when code is generated.
 */
const GGSQL_CHECK_HOST = 'workspace.cloud.databricks.com';

/**
 * The languages one connection can generate code for, for Connect With. R has no inline form for a
 * service principal's credentials, and ggsql works only with the Workbench credential and settings
 * that make a line (the same check {@link databricksWorkbenchGgsqlCode} makes).
 *
 * @param mechanismId The connection's mechanism.
 * @param params The connection's parameter values.
 */
export function databricksConnectionLanguageIds(mechanismId: string, params: positron.DataConnectionParameterValues): string[] {
	switch (mechanismId) {
		case WORKBENCH_MECHANISM_ID:
			return databricksWorkbenchGgsqlCode(GGSQL_CHECK_HOST, params, 'Databricks').length > 0
				? ['python', 'r', 'ggsql']
				: ['python', 'r'];
		case OAUTH_M2M_MECHANISM_ID:
			return ['python'];
		default:
			return ['python', 'r'];
	}
}

/**
 * Escapes a value for embedding in a double-quoted Python or R string literal. Both languages treat
 * backslash as an escape character in double-quoted strings, so values containing backslashes or
 * quotes must be escaped.
 */
function escapeDoubleQuoted(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** The optional session settings shared by every mechanism. */
interface DatabricksCommonFields {
	catalog?: string;
	schema?: string;
}

/** Reads the optional session settings from the mechanism's parameter values. */
function commonFields(params: positron.DataConnectionParameterValues): DatabricksCommonFields {
	return {
		catalog: isNonEmptyString(params.catalog) ? params.catalog : undefined,
		schema: isNonEmptyString(params.schema) ? params.schema : undefined,
	};
}

/** The optional session-setting parameters, shared across all mechanisms. */
function commonParameters(): positron.DataConnectionParameter[] {
	return [
		{
			id: 'catalog',
			label: vscode.l10n.t('Catalog'),
			description: vscode.l10n.t('The initial current catalog. Optional; the workspace default is used when unset.'),
			type: positron.DataConnectionParameterType.String,
		},
		{
			id: 'schema',
			label: vscode.l10n.t('Schema'),
			description: vscode.l10n.t('The initial current schema. Optional.'),
			type: positron.DataConnectionParameterType.String,
		},
	];
}

/** The Server Hostname parameter, shared across all mechanisms. */
function hostParameter(): positron.DataConnectionParameter {
	return {
		id: 'host',
		label: vscode.l10n.t('Server Hostname'),
		description: vscode.l10n.t('The workspace hostname (e.g. dbc-a1b2c3d4.cloud.databricks.com). You can paste the full workspace URL.'),
		type: positron.DataConnectionParameterType.String,
		placeholder: '<workspace>.cloud.databricks.com',
		required: true,
	};
}

/** The HTTP Path parameter, shared across all mechanisms. */
function httpPathParameter(): positron.DataConnectionParameter {
	return {
		id: 'httpPath',
		label: vscode.l10n.t('HTTP Path'),
		description: vscode.l10n.t("The SQL warehouse or cluster's HTTP path. You can paste the warehouse URL or its id."),
		type: positron.DataConnectionParameterType.String,
		placeholder: '/sql/1.0/warehouses/<warehouse-id>',
		required: true,
	};
}

// --- Normalized codegen fields ---

/** Normalized fields for generating connection code, tagged by the mechanism that produced them. */
interface DatabricksCodegenFields extends DatabricksCommonFields {
	mechanism: typeof WORKBENCH_MECHANISM_ID | typeof PAT_MECHANISM_ID | typeof OAUTH_U2M_MECHANISM_ID | typeof OAUTH_M2M_MECHANISM_ID;
	host: string;
	httpPath: string;
	/** The Databricks config profile Workbench provisions (Workbench mechanism). */
	profile?: string;
	token?: string;
	clientId?: string;
	clientSecret?: string;
}

/** Renders databricks-sql-connector (the `databricks.sql` Python package) connection code. */
function renderPythonCode(fields: DatabricksCodegenFields): positron.ConnectionCodeVariant {
	const imports = ['from databricks import sql'];
	const prelude: string[] = [];
	const args: string[] = [
		`server_hostname="${escapeDoubleQuoted(fields.host)}"`,
		`http_path="${escapeDoubleQuoted(fields.httpPath)}"`,
	];

	switch (fields.mechanism) {
		case WORKBENCH_MECHANISM_ID:
			// The SDK's Config reads the Workbench-provisioned profile and hands the connector a
			// credentials provider, so no credential is embedded.
			imports.push('from databricks.sdk.core import Config');
			prelude.push(`config = Config(profile="${escapeDoubleQuoted(fields.profile ?? '')}")`);
			args.push('credentials_provider=lambda: config.authenticate');
			break;
		case PAT_MECHANISM_ID:
			if (fields.token) { args.push(`access_token="${escapeDoubleQuoted(fields.token)}"`); }
			break;
		case OAUTH_U2M_MECHANISM_ID:
			// The connector opens the system browser to complete sign-in.
			args.push('auth_type="databricks-oauth"');
			break;
		case OAUTH_M2M_MECHANISM_ID:
			// The connector has no inline client-credentials option; it takes a credentials provider
			// built from the SDK's Config, which performs the token exchange.
			imports.push('from databricks.sdk.core import Config, oauth_service_principal');
			prelude.push(
				'def credential_provider():',
				'\tconfig = Config(',
				`\t\thost="https://${escapeDoubleQuoted(fields.host)}",`,
				`\t\tclient_id="${escapeDoubleQuoted(fields.clientId ?? '')}",`,
				`\t\tclient_secret="${escapeDoubleQuoted(fields.clientSecret ?? '')}",`,
				'\t)',
				'\treturn oauth_service_principal(config)',
			);
			args.push('credentials_provider=credential_provider');
			break;
	}

	if (fields.catalog) { args.push(`catalog="${escapeDoubleQuoted(fields.catalog)}"`); }
	if (fields.schema) { args.push(`schema="${escapeDoubleQuoted(fields.schema)}"`); }

	const preludeBlock = prelude.length > 0 ? `${prelude.join('\n')}\n\n` : '';
	return {
		id: 'databricks-sql-connector',
		label: 'databricks.sql',
		code: `${imports.join('\n')}\n\n${preludeBlock}conn = sql.connect(\n${args.map(arg => `\t${arg},`).join('\n')}\n)\n`,
	};
}

/**
 * Renders DBI/odbc connection code via the odbc package's Databricks helper. The machine-to-machine
 * flow is Python-only: `odbc::databricks()` reads a service principal's credentials from the
 * environment (DATABRICKS_CLIENT_ID / DATABRICKS_CLIENT_SECRET) rather than from inline arguments, so
 * there is nothing faithful to generate for it.
 */
function renderRCode(fields: DatabricksCodegenFields): positron.ConnectionCodeVariant | undefined {
	if (fields.mechanism === OAUTH_M2M_MECHANISM_ID) {
		return undefined;
	}
	const args: string[] = [
		'odbc::databricks()',
		`workspace = "https://${escapeDoubleQuoted(fields.host)}"`,
		`httpPath = "${escapeDoubleQuoted(fields.httpPath)}"`,
	];
	if (fields.mechanism === PAT_MECHANISM_ID && fields.token) {
		// The Databricks ODBC driver takes a personal access token as the password, with the literal
		// user name "token".
		args.push('uid = "token"', `pwd = "${escapeDoubleQuoted(fields.token)}"`);
	}
	// With no credentials supplied, odbc::databricks() detects Workbench managed credentials, and
	// otherwise runs the interactive OAuth (U2M) flow itself.
	if (fields.catalog) { args.push(`catalog = "${escapeDoubleQuoted(fields.catalog)}"`); }
	if (fields.schema) { args.push(`schema = "${escapeDoubleQuoted(fields.schema)}"`); }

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
function codegenFields(mechanismId: string, params: positron.DataConnectionParameterValues): DatabricksCodegenFields | undefined {
	if (!isNonEmptyString(params.host) || !isNonEmptyString(params.httpPath)) {
		return undefined;
	}
	const host = parseDatabricksHost(params.host);
	const httpPath = parseDatabricksHttpPath(params.httpPath);
	if (!host || !httpPath) {
		return undefined;
	}
	const common = commonFields(params);
	switch (mechanismId) {
		case PAT_MECHANISM_ID:
			if (!isNonEmptyString(params.token)) {
				return undefined;
			}
			return { mechanism: PAT_MECHANISM_ID, host, httpPath, ...common, token: params.token };
		case WORKBENCH_MECHANISM_ID:
			// The credential comes from the profile Workbench provisions; the host is the one it was
			// issued for.
			return { mechanism: WORKBENCH_MECHANISM_ID, host, httpPath, ...common, profile: workbenchProfileName() };
		case OAUTH_U2M_MECHANISM_ID:
			// Only the locators are needed; the browser sign-in establishes the identity.
			return { mechanism: OAUTH_U2M_MECHANISM_ID, host, httpPath, ...common };
		case OAUTH_M2M_MECHANISM_ID:
			if (!isNonEmptyString(params.clientId) || !isNonEmptyString(params.clientSecret)) {
				return undefined;
			}
			return {
				mechanism: OAUTH_M2M_MECHANISM_ID, host, httpPath, ...common,
				clientId: params.clientId,
				clientSecret: params.clientSecret,
			};
		default:
			return undefined;
	}
}

/**
 * The Databricks config profile Workbench provisions, for generated code that references it by name.
 * Honors the SDK's own profile override and otherwise uses the name Workbench conventionally writes.
 */
function workbenchProfileName(): string {
	return process.env.DATABRICKS_CONFIG_PROFILE?.trim() || 'workbench';
}

/**
 * Generates the connection code variants for a mechanism's parameter values in the given language, or
 * an empty array when the language is unsupported or a required parameter is missing. Exported (and
 * called by the driver's `generateConnectionCode`) so it can be tested without an extension context.
 */
export function generateConnectionCode(mechanismId: string, languageId: string, params: positron.DataConnectionParameterValues): positron.ConnectionCodeVariant[] {
	return generateConnectionCodeForFields(languageId, codegenFields(mechanismId, params));
}

/** Generates the connection code variants for the given language and normalized fields. */
function generateConnectionCodeForFields(languageId: string, fields: DatabricksCodegenFields | undefined): positron.ConnectionCodeVariant[] {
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

/**
 * Builds the normalized connection options for the Workbench-managed mechanism. The workspace host is
 * read together with the token from the credential Workbench provisions. The token is sent as a
 * bearer token, like a PAT, and re-read whenever the SDK's cached one nears expiry so Workbench's
 * rotations are picked up mid-session.
 */
async function workbenchConnectionConfig(params: positron.DataConnectionParameterValues): Promise<DatabricksConnectionOptions> {
	const { locator, tokenProvider } = await resolveManagedCredential(DATABRICKS_AUTH_PROVIDER_ID, 'Databricks', parseDatabricksHost);
	return {
		host: locator,
		httpPath: parseDatabricksHttpPath(params.httpPath as string),
		authType: 'pat',
		tokenProvider,
		...commonFields(params),
	};
}

/** Whether a workspace host is on Azure Government, where Databricks' own OAuth is unsupported. */
export function isAzureGovernmentHost(host: string): boolean {
	return host.toLowerCase().endsWith('.databricks.azure.us');
}

/**
 * Builds the normalized connection options for the U2M mechanism: signs the user in through the
 * browser first, then pairs the options with the session's token provider so the SDK, and every
 * reconnect, reuses that one sign-in. Azure Government workspaces are left to the SDK's Entra flow.
 */
async function u2mConnectionConfig(params: positron.DataConnectionParameterValues, logger?: positron.DataConnectionLogger): Promise<DatabricksConnectionOptions> {
	const base = connectionConfig(OAUTH_U2M_MECHANISM_ID, params);
	if (isAzureGovernmentHost(base.host)) {
		return base;
	}
	const session = await signInToDatabricks(base.host, logger);
	const tokenProvider = async () => {
		try {
			return await session.getAccessToken();
		} catch (err) {
			throw new Error(vscode.l10n.t('The Databricks sign-in has expired ({0}). Connect again to sign in.', err instanceof Error ? err.message : String(err)));
		}
	};
	return { ...base, tokenProvider };
}

/** Builds the normalized connection options for a mechanism's parameter values. */
function connectionConfig(mechanismId: string, params: positron.DataConnectionParameterValues): DatabricksConnectionOptions {
	const authType = MECHANISM_AUTH_TYPES.get(mechanismId);
	if (!authType) {
		throw new Error(vscode.l10n.t("Unknown connection mechanism '{0}'.", mechanismId));
	}
	const base: DatabricksConnectionOptions = {
		host: parseDatabricksHost(params.host as string),
		httpPath: parseDatabricksHttpPath(params.httpPath as string),
		authType,
		...commonFields(params),
	};
	switch (mechanismId) {
		case PAT_MECHANISM_ID:
			return { ...base, token: params.token as string };
		case OAUTH_U2M_MECHANISM_ID:
			return base;
		case OAUTH_M2M_MECHANISM_ID:
			return {
				...base,
				clientId: params.clientId as string,
				clientSecret: params.clientSecret as string,
			};
		default:
			throw new Error(vscode.l10n.t("Unknown connection mechanism '{0}'.", mechanismId));
	}
}

/**
 * Validates that the required parameters for a mechanism are present, throwing a localized error for
 * the first missing one.
 */
export function validateRequired(mechanismId: string, params: positron.DataConnectionParameterValues): void {
	// The Workbench-managed mechanism gets its token and host from the credential Workbench
	// provisions; only the compute resource's HTTP path is asked for.
	if (mechanismId !== WORKBENCH_MECHANISM_ID && !isNonEmptyString(params.host)) {
		throw new Error(vscode.l10n.t('Server Hostname is required'));
	}
	if (!isNonEmptyString(params.httpPath)) {
		throw new Error(vscode.l10n.t('HTTP Path is required'));
	}
	switch (mechanismId) {
		case WORKBENCH_MECHANISM_ID:
			break;
		case PAT_MECHANISM_ID:
			if (!isNonEmptyString(params.token)) {
				throw new Error(vscode.l10n.t('Access Token is required'));
			}
			break;
		case OAUTH_U2M_MECHANISM_ID:
			// Only the locators are required; the browser sign-in establishes the identity.
			break;
		case OAUTH_M2M_MECHANISM_ID:
			if (!isNonEmptyString(params.clientId)) {
				throw new Error(vscode.l10n.t('Client ID is required'));
			}
			if (!isNonEmptyString(params.clientSecret)) {
				throw new Error(vscode.l10n.t('Client Secret is required'));
			}
			break;
		default:
			throw new Error(vscode.l10n.t("Unknown connection mechanism '{0}'.", mechanismId));
	}
}

/**
 * Creates the Databricks DataConnectionDriver.
 * @param context The extension context, used to locate the icon asset.
 * @param dataExplorerHandler Hosts table views previewed from Databricks connections.
 * @param logger Optional diagnostic log sink, threaded to each connection.
 */
export function createDatabricksDriver(
	context: vscode.ExtensionContext,
	dataExplorerHandler: DatabricksDataExplorerRpcHandler,
	logger?: positron.DataConnectionLogger
): positron.DataConnectionDriver {
	// Load the SVG icon once at registration time.
	const iconPath = path.join(context.extensionPath, 'media', 'logo', 'databricks.svg');
	// The driver is built synchronously during activation and needs its icon before it registers.
	// This is one small file bundled with the extension, read once.
	// eslint-disable-next-line local/code-no-sync-fs
	const iconSvg = readFileSync(iconPath, 'utf-8');

	// Workbench Managed Credentials: the credential Posit Workbench provisions for this session. Its
	// workspace host comes with it, so only the compute resource's HTTP path is asked for. Whether
	// Workbench supplies the credential is fixed by the session's environment, so it is decided once
	// here; the credential itself is read lazily at connect time.
	const workbenchMechanism: positron.DataConnectionMechanism | undefined = isWorkbenchManaged(DATABRICKS_MANAGED_ENV_VAR) ? {
		id: WORKBENCH_MECHANISM_ID,
		label: vscode.l10n.t('Workbench Managed Credentials'),
		description: vscode.l10n.t('Connect with the Databricks credentials Posit Workbench provisioned for this session.'),
		parameters: [
			httpPathParameter(),
			...commonParameters(),
		],
	} : undefined;

	// Personal Access Token: a token minted in the workspace, sent as a bearer token.
	const patMechanism: positron.DataConnectionMechanism = {
		id: PAT_MECHANISM_ID,
		label: vscode.l10n.t('Personal Access Token'),
		description: vscode.l10n.t('Connect with a personal access token generated in your Databricks workspace.'),
		parameters: [
			hostParameter(),
			httpPathParameter(),
			{
				id: 'token',
				label: vscode.l10n.t('Access Token'),
				description: vscode.l10n.t('The personal access token.'),
				type: positron.DataConnectionParameterType.Password,
				secret: true,
				required: true,
			},
			...commonParameters(),
		],
	};

	// OAuth User-to-Machine: interactive sign-in through the system browser.
	const u2mMechanism: positron.DataConnectionMechanism = {
		id: OAUTH_U2M_MECHANISM_ID,
		label: vscode.l10n.t('OAuth User-to-Machine (U2M)'),
		description: vscode.l10n.t('Sign in interactively through your web browser.'),
		parameters: [
			hostParameter(),
			httpPathParameter(),
			...commonParameters(),
		],
	};

	// OAuth Machine-to-Machine: a service principal's client id and secret.
	const m2mMechanism: positron.DataConnectionMechanism = {
		id: OAUTH_M2M_MECHANISM_ID,
		label: vscode.l10n.t('OAuth Machine-to-Machine (M2M)'),
		description: vscode.l10n.t("Connect as a service principal using its OAuth client id and secret."),
		parameters: [
			hostParameter(),
			httpPathParameter(),
			{
				id: 'clientId',
				label: vscode.l10n.t('Client ID'),
				description: vscode.l10n.t("The service principal's application (client) id."),
				type: positron.DataConnectionParameterType.String,
				required: true,
			},
			{
				id: 'clientSecret',
				label: vscode.l10n.t('Client Secret'),
				description: vscode.l10n.t("The service principal's OAuth secret."),
				type: positron.DataConnectionParameterType.Password,
				secret: true,
				required: true,
			},
			...commonParameters(),
		],
	};

	// Dialog order: the token flow leads (it needs no identity-provider round-trip), then interactive
	// sign-in, then the service-principal flow.
	const mechanisms = [patMechanism, u2mMechanism, m2mMechanism];
	// The Workbench-managed credential leads when present: it is the one the session was provisioned
	// with and it needs no credential input.
	if (workbenchMechanism) {
		mechanisms.unshift(workbenchMechanism);
	}

	return {
		id: 'positron-data-driver-databricks',
		name: 'Databricks',
		description: vscode.l10n.t('Connect to a Databricks workspace'),
		iconSvg,
		// ggsql reaches Databricks only through the Workbench credential, so it is offered only when
		// Workbench supplies one. That is fixed for the session.
		supportedLanguageIds: workbenchMechanism ? ['python', 'r', 'ggsql'] : ['python', 'r'],
		mechanisms,
		async connect(mechanismId: string, params: positron.DataConnectionParameterValues): Promise<positron.DataConnection> {
			validateRequired(mechanismId, params);
			const config = mechanismId === WORKBENCH_MECHANISM_ID
				? await workbenchConnectionConfig(params)
				: mechanismId === OAUTH_U2M_MECHANISM_ID
					? await u2mConnectionConfig(params, logger)
					: connectionConfig(mechanismId, params);
			const connection = new DatabricksConnection(config, dataExplorerHandler, logger);
			await connection.connect();
			return connection;
		},
		async getSupportedLanguageIds(mechanismId: string, params: positron.DataConnectionParameterValues): Promise<string[]> {
			const languageIds = databricksConnectionLanguageIds(mechanismId, params);
			if (languageIds.includes('ggsql') && !(await preferredGgsqlAddsDatabricksToken())) {
				return languageIds.filter(languageId => languageId !== 'ggsql');
			}
			return languageIds;
		},
		async generateConnectionCode(mechanismId: string, languageId: string, params: positron.DataConnectionParameterValues): Promise<positron.ConnectionCodeVariant[]> {
			// Every mechanism other than the Workbench credential has no ggsql line.
			if (languageId === 'ggsql' && mechanismId !== WORKBENCH_MECHANISM_ID) {
				return [];
			}
			if (mechanismId === WORKBENCH_MECHANISM_ID) {
				// The workspace host has no form field; it is the one Workbench's credential was issued
				// for. With no credential to read, there is no code to generate.
				let host: string;
				try {
					host = (await getManagedCredential(DATABRICKS_AUTH_PROVIDER_ID, 'Databricks')).locator;
				} catch {
					return [];
				}
				if (languageId === 'ggsql') {
					// An older ggsql would get a line it cannot sign in with.
					if (!(await preferredGgsqlAddsDatabricksToken())) {
						return [];
					}
					return databricksWorkbenchGgsqlCode(host, params, await resolveOdbcDriver(DATABRICKS_ODBC_DRIVER_PATHS, 'Databricks'));
				}
				return generateConnectionCode(mechanismId, languageId, { ...params, host });
			}
			return generateConnectionCode(mechanismId, languageId, params);
		},
	};
}
