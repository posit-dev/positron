/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { POSITRON_DATA_CONNECTIONS_ENABLED_KEY } from './positronDataConnectionsConfiguration.js';
import { parseCompactPath, quoteCompactToken } from '../../../services/positronDataConnections/common/dataConnectionCompactFormat.js';
import { IDataConnectionInstance } from '../../../services/positronDataConnections/common/interfaces/dataConnectionInstance.js';
import { IDataConnectionNodeStep, IPositronDataConnectionsService } from '../../../services/positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { DataConnectionNodeKind, DataConnectionParameterValues, IDataConnectionDriver, IDataConnectionLineageRequest, IDataConnectionProfile, resolveDataConnectionMechanism } from '../../../services/positronDataConnections/common/interfaces/dataConnectionDriver.js';
import { IDataConnectionSchemaSummary, IDataConnectionSchemaSummaryOptions, summarizeDataConnectionSchema } from '../../../services/positronDataConnections/common/dataConnectionSchemaSummary.js';
import { describeDataConnectionNode } from '../../../services/positronDataConnections/common/dataConnectionDetailsSummary.js';
import { renderLineageLines } from '../../../services/positronDataConnections/common/dataConnectionLineageSummary.js';
import { isRuntimeDataConnectionDriverId, RUNTIME_CONNECTION_ID_PARAMETER } from '../../../services/positronConnections/common/runtimeDataConnections.js';
import { IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';

/**
 * Whether the data connections commands should produce a payload at all: they go quiet when the
 * dataConnections.enabled feature flag is off. The commands stay registered either way, so
 * Assistant-side feature detection is a simple getCommands() check.
 *
 * Deliberately not gated on the ai.enabled main switch. These commands report the user's own
 * connection configuration and schema; they don't call a model or surface an AI action, which is
 * what ai.enabled is for. No other agentCompatible command in the workbench gates on it either --
 * agentCompatible drives discovery, and Assistant is itself gated on ai.enabled, so gating here
 * only takes the inspect actions in positronDataConnectionsInspectActions.ts away from a user who
 * turned AI off for unrelated reasons.
 * @param configurationService The configuration service.
 */
export function isDataConnectionsCommandEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(POSITRON_DATA_CONNECTIONS_ENABLED_KEY) === true;
}

/**
 * Payload for a single language a data connection profile supports: the generated code for the
 * profile's preferred (or default) variant, and the name of the variable that code binds the
 * connection to.
 *
 * The code carries no value the profile's mechanism declares secret -- those live in secret storage
 * (saved) or are held aside by the service (discovered), and neither is passed to the driver's code
 * generator. That is the whole of the guarantee: unlike the catalog summary, nothing here is
 * redacted, so a driver that lets a credential ride along in a parameter it has not declared secret
 * puts that credential in this code. Declaring such a parameter secret is the driver's job; see
 * IDataConnectionDriver.redactParameterValue.
 */
export interface IDataConnectionCodeLanguageResult {
	// The generated connection code for the profile's preferred variant (falling back to the
	// driver's default, variants[0], when unset or stale). Meant to be run verbatim, and carrying no
	// value the mechanism declares secret -- so code for a connection with a stored password needs
	// the user to supply it.
	code: string;

	// The name of the variable the generated code binds the connection/board/engine to (e.g.
	// 'conn', 'con', 'engine', 'board'), parsed from the code's first top-level assignment.
	// Undefined if no such assignment could be found.
	variableName?: string;
}

/**
 * Payload for a single data connection profile, as returned by the getConnections command: the
 * catalog entry for one saved or discovered connection, with no generated code. Everything
 * Assistant needs to discover a configured connection cold (with no live instance) and decide
 * which one the user means; the code to open it comes from getConnectionCode, for the one profile
 * it settles on.
 *
 * The two fields a caller acts on -- the id it passes to getConnectionCode or getSchema, and
 * whether the connection is already live -- stay structured. Everything descriptive is folded into
 * one `summary` line (see {@link formatConnectionSummary}), because a field-per-fact object spends
 * a large share of a profile's size on JSON keys that repeat for every profile.
 */
export interface IDataConnectionsGetConnectionsResult {
	profileId: string;

	// Whether a live instance currently exists for this profile.
	connected: boolean;

	// The profile's name, driver, mechanism, code languages and parameter values, as a single line.
	// Never contains cleartext secrets; see {@link formatConnectionSummary}.
	summary: string;
}

// The characters a summary line uses as delimiters: `|` between its fields, `,` between parameters,
// and `=` between a parameter and its value. Notably not `.`, which is unsafe in a schema path but
// ordinary inside a hostname. A value containing one of these is quoted; see quoteCompactToken.
const SUMMARY_UNSAFE_CHARACTERS = '|,=';

/**
 * Renders a profile's descriptive fields as one line:
 *
 *     name=<connectionName> | driver=<driverId> | mechanism=<mechanismId> | discovered=true | description=<text> | languages=<id>, ... | parameters=<key>=<value>, ...
 *
 * `discovered=true` marks a connection the driver detected on this machine (e.g. an ODBC data
 * source), or one an R or Python session opened, rather than one the user saved; the field is
 * absent for saved profiles, so its absence means "saved" without spending a token on every
 * ordinary profile. `description` is the driver's own one-line summary of where a discovered
 * connection points (for a session's connection, the session name and host), present only when the
 * driver supplied one (and only ever on discovered connections).
 *
 * The keys are spelled out rather than left positional so the line stays self-describing if it is
 * ever read out of context (a truncated payload, a log line). The driver's display name is left
 * out: it is a prettier spelling of the id ("Snowflake" for `snowflake`), which a consumer can say
 * for itself.
 *
 * The parameters are nested inside a single `parameters=` field rather than appended as fields of
 * their own, so that a driver free to name its parameters anything can't collide with the reserved
 * keys: an extension whose parameter id is `driver` would otherwise emit a second `driver=` token
 * on the same line, and a consumer reading the line by key would take either one for the driver id.
 * Only the first `=` in the field separates the key from the parameter list.
 *
 * `languages` lists the language ids the driver can generate connection code for -- what
 * getConnectionCode can be asked for, and which sessions this connection is usable from. It is
 * absent when the driver is unregistered (extension not installed, or not yet activated), which is
 * the same condition that makes getConnectionCode report `no-driver`. A registered driver that
 * supports no languages at all still gets the field, empty, so "driver missing" and "driver
 * generates no code" (getConnectionCode's `no-code`) stay distinguishable in the line.
 *
 * The parameter values are the display-safe set from
 * {@link IPositronDataConnectionsService.getDisplayParameterValues}: every value the driver can
 * redact appears masked, and a secret parameter it cannot redact is left out entirely.
 * @param profile The data connection profile.
 * @param mechanismId The id of the mechanism the profile was configured with.
 * @param languageIds The language ids the profile's driver supports, or undefined when the driver is
 * unregistered.
 * @param parameterValues The profile's display-safe parameter values.
 */
function formatConnectionSummary(
	profile: IDataConnectionProfile,
	mechanismId: string,
	languageIds: readonly string[] | undefined,
	parameterValues: DataConnectionParameterValues,
): string {
	const quote = (value: string) => quoteCompactToken(value, SUMMARY_UNSAFE_CHARACTERS);

	const fields = [
		`name=${quote(profile.connectionName)}`,
		`driver=${quote(profile.driverMetadata.id)}`,
		`mechanism=${quote(mechanismId)}`,
	];
	if (profile.discovered) {
		fields.push('discovered=true');
		if (profile.description) {
			fields.push(`description=${quote(profile.description)}`);
		}
	}
	if (languageIds !== undefined) {
		fields.push(`languages=${languageIds.map(quote).join(', ')}`);
	}

	const parameters = Object.entries(parameterValues)
		.map(([key, value]) => `${quote(key)}=${quote(String(value))}`)
		.join(', ');
	if (parameters) {
		fields.push(`parameters=${parameters}`);
	}

	return fields.join(' | ');
}

/**
 * The mechanism to generate code for: the profile's configured mechanism when the driver still
 * offers it, falling back to the stored id when it has gone stale. Shared by the catalog's
 * `mechanism=` field and getConnectionCode, so the mechanism the catalog reports is always the one
 * code is generated for.
 * @param driver The registered driver for the profile.
 * @param profile The data connection profile.
 */
function resolveMechanismId(driver: IDataConnectionDriver, profile: IDataConnectionProfile): string {
	return resolveDataConnectionMechanism(driver.metadata, profile.mechanismId)?.id ?? profile.mechanismId;
}

// Matches a top-level (unindented) `name = ...` (Python) or `name <- ...` (R) assignment -- the
// pattern every built-in driver's generateConnectionCode uses to bind the connection, board, or
// engine it creates. Indented lines (e.g. keyword arguments inside a multi-line call) don't
// match, since \w excludes the leading whitespace.
const CONNECTION_VARIABLE_PATTERN = /^(?<variableName>\w+)\s*(?:=|<-)\s*\S/gm;

/**
 * Parses the name of the variable a generated connection code snippet binds. Takes the last
 * top-level assignment rather than the first: built-in drivers only ever emit one, but a driver
 * is free to emit a preparatory statement (e.g. a config variable) before the real bind line, and
 * the bind is always the final top-level assignment in the snippet.
 * @param code The generated connection code.
 */
function extractConnectionVariableName(code: string): string | undefined {
	let variableName: string | undefined;
	for (const match of code.matchAll(CONNECTION_VARIABLE_PATTERN)) {
		variableName = match.groups?.variableName;
	}
	return variableName;
}

/**
 * Builds the per-language connection code payload for a profile, using the profile's preferred
 * variant per language (falling back to the driver's default) -- the same generateConnectionCode
 * call dataConnectionEntryRow.tsx uses to populate the Connect With dialog. A driver that throws
 * for one language (e.g. it doesn't support code generation for the given parameters) only omits
 * that language; it doesn't fail the rest of the payload.
 * @param profile The data connection profile.
 * @param mechanismId The id of the mechanism the profile was configured with.
 * @param driver The registered driver for the profile.
 * @param supportedLanguageIds The languages this connection can generate code for.
 * @param logService The log service.
 * @param requestedLanguageId The only language to generate code for. Omitted, every language the
 * connection supports is generated -- one round trip to the driver each, which is why the catalog
 * (getConnections) asks for none of them.
 */
async function getLanguagePayloads(
	profile: IDataConnectionProfile,
	mechanismId: string,
	driver: IDataConnectionDriver,
	supportedLanguageIds: readonly string[],
	logService: ILogService,
	requestedLanguageId?: string,
): Promise<Record<string, IDataConnectionCodeLanguageResult>> {
	const languages: Record<string, IDataConnectionCodeLanguageResult> = {};
	const languageIds = requestedLanguageId === undefined
		? supportedLanguageIds
		: supportedLanguageIds.includes(requestedLanguageId) ? [requestedLanguageId] : [];

	await Promise.all(languageIds.map(async languageId => {
		// The profile's own parameterValues never contains a value the mechanism declares secret -- a
		// saved profile's live in secret storage, and the service splits a discovery's out at
		// discovery time -- so the generated code carries none of them. It is not redacted, though:
		// a credential a driver leaves in an undeclared parameter reaches the code as typed.
		let variants;
		try {
			variants = await driver.generateConnectionCode(mechanismId, languageId, profile.parameterValues);
		} catch (err) {
			logService.error(`[DataConnections] generateConnectionCode failed for ${profile.id}/${languageId}: ${err}`);
			return;
		}
		if (variants.length === 0) {
			return;
		}

		const preferredVariantId = profile.preferredCodeVariants?.[languageId];
		const variant = variants.find(v => v.id === preferredVariantId) ?? variants[0];

		languages[languageId] = {
			code: variant.code,
			variableName: extractConnectionVariableName(variant.code),
		};
	}));

	return languages;
}

/**
 * Builds the getDataConnections payload: the catalog of every saved data connection profile, plus
 * the connections drivers discovered on this machine (e.g. ODBC data sources) and the connections
 * R and Python sessions have open, for cold-start Assistant awareness (no live connection
 * required). Discovered connections come after the saved
 * profiles, matching the pane's ordering, and are marked `discovered=true` in their summary line.
 * Their ids work everywhere a saved profile's id does -- getConnectionCode, getSchema, and the
 * connect it performs all resolve them -- so a caller doesn't need to treat them differently. The
 * service has already dropped any discovery the user has saved, so a connection saved from the pane
 * does not appear twice. Returns an empty list when the commands are gated off -- see
 * {@link isDataConnectionsCommandEnabled}.
 *
 * Deliberately carries no generated connection code. Generating it costs a round trip to the driver
 * per profile per language, and the answer to "which connections do I have?" needs none of it: a
 * caller that has settled on one profile asks getConnectionCode for that profile alone.
 * @param accessor The services accessor.
 */
export async function getDataConnections(accessor: ServicesAccessor): Promise<IDataConnectionsGetConnectionsResult[]> {
	if (!isDataConnectionsCommandEnabled(accessor.get(IConfigurationService))) {
		return [];
	}

	const dataConnectionsService = accessor.get(IPositronDataConnectionsService);

	// The service's full catalog: saved profiles first, discovered connections after, with the
	// discoveries already saved dropped -- the same rows, in the same order, the pane presents. Discovered profiles go through the same display-safe
	// parameter path as saved ones: their driver-reported secrets are held in the service rather
	// than secret storage, but they redact identically.
	return Promise.all(dataConnectionsService.getAllProfiles().map(async profile => {
		// The driver may be unregistered (extension not installed, or not yet activated); fall back
		// to the profile's own mechanismId and report no code languages in that case.
		const driver = dataConnectionsService.driverManager.getDriver(profile.driverMetadata.id);
		const mechanismId = driver ? resolveMechanismId(driver, profile) : profile.mechanismId;

		const parameterValues = await dataConnectionsService.getDisplayParameterValues(profile);
		// A driver can support a language for only some of its connections, so ask about this one.
		const languageIds = await driver?.getSupportedLanguageIds(mechanismId, profile.parameterValues);

		return {
			profileId: profile.id,
			connected: dataConnectionsService.getInstanceForProfile(profile.id) !== undefined,
			summary: formatConnectionSummary(profile, mechanismId, languageIds, parameterValues),
		};
	}));
}

/**
 * Arguments for the getConnectionCode command.
 */
export interface IDataConnectionCodeCommandArgs {
	// The profile to generate connection code for, saved or discovered, as reported by
	// getConnections. Required: this command exists to generate code for one profile, and
	// generating it for a profile the caller did not name is exactly the cost the catalog avoids.
	profileId: string;

	// The only language to generate code for. Omitted, every language the profile's driver supports
	// is generated -- usually two, so naming the session's language halves the payload.
	languageId?: string;
}

/**
 * Why getConnectionCode produced no code. Each reason calls for a different next step, and none of
 * them is fixed by retrying the same call.
 *
 * - `disabled`: the dataConnections.enabled feature flag is off.
 * - `not-found`: no saved or discovered profile has the id the caller named, or the caller named
 *   none at all.
 * - `no-driver`: the profile's driver is unregistered -- its extension isn't installed, or hasn't
 *   activated yet -- so there is nothing to generate code with.
 * - `no-code`: the driver is registered but produced no code. Either the caller named a language it
 *   doesn't support, or code generation failed for the profile's current parameters.
 * - `runtime-connection`: the connection is already open in an R or Python session, which is
 *   named. The caller should use that session's existing connection object rather than open a new
 *   one. No code is given: what the session recorded can hold the user's credentials (Decision 7).
 */
export type DataConnectionCodeUnavailableReason =
	| 'disabled'
	| 'not-found'
	| 'no-driver'
	| 'no-code'
	| 'runtime-connection';

/**
 * What getConnectionCode returns in place of code. `available: false` is the discriminant against
 * {@link IDataConnectionCodeResult} (which has no such field).
 */
export interface IDataConnectionCodeUnavailableResult {
	available: false;

	reason: DataConnectionCodeUnavailableReason;

	// The languages the driver does support, present when `reason` is `no-code`. Turns a dead end
	// into a retry when the caller simply named the wrong language.
	supportedLanguageIds?: string[];

	// The name of the session the connection is open in, present when `reason` is
	// `runtime-connection`.
	sessionName?: string;

	// What to do instead, present when `reason` is `runtime-connection`.
	message?: string;
}

/**
 * The connection code for one profile: the code to run to open it, per language.
 */
export interface IDataConnectionCodeResult {
	profileId: string;

	// The profile's connection code, keyed by language id. Never empty -- a payload with no code is
	// reported as {@link IDataConnectionCodeUnavailableResult} instead.
	languages: Record<string, IDataConnectionCodeLanguageResult>;
}

/**
 * What getConnectionCode resolves to: the code, or the reason there isn't any.
 */
export type DataConnectionCodeCommandResult =
	IDataConnectionCodeResult | IDataConnectionCodeUnavailableResult;

/**
 * Builds the getConnectionCode payload: the code that opens one saved or discovered connection, in
 * the language(s) asked for, with every value the mechanism declares secret left out (see
 * {@link IDataConnectionCodeLanguageResult}). Split out of getConnections because the code is the bulk of what a
 * profile carries and generating it costs a round trip to the driver per language -- so it is
 * generated for the one profile a caller has settled on, rather than for every profile on every
 * "what connections do I have?" call.
 * @param accessor The services accessor.
 * @param args The command arguments; see {@link IDataConnectionCodeCommandArgs}.
 */
export async function getDataConnectionCode(
	accessor: ServicesAccessor,
	// Optional despite profileId being required, because the argument object arrives from a command
	// invocation: a caller that passes nothing gets the same reason as one that passes an id no
	// profile has, rather than a TypeError.
	args?: IDataConnectionCodeCommandArgs,
): Promise<DataConnectionCodeCommandResult> {
	if (!isDataConnectionsCommandEnabled(accessor.get(IConfigurationService))) {
		return { available: false, reason: 'disabled' };
	}

	const dataConnectionsService = accessor.get(IPositronDataConnectionsService);
	const logService = accessor.get(ILogService);

	const profile = args?.profileId === undefined
		? undefined
		: dataConnectionsService.getProfile(args.profileId);
	if (!profile) {
		logService.warn(args?.profileId === undefined
			? '[DataConnections] getConnectionCode: called without a profileId.'
			: `[DataConnections] getConnectionCode: no profile with id ${args.profileId}.`);
		return { available: false, reason: 'not-found' };
	}

	// A connection an R or Python session opened is already live there, and the code its package
	// recorded can carry the user's credentials, so the reply names the session instead.
	if (isRuntimeDataConnectionDriverId(profile.driverMetadata.id)) {
		const sessionName = runtimeConnectionSessionName(accessor.get(IRuntimeSessionService), profile);
		return {
			available: false,
			reason: 'runtime-connection',
			sessionName,
			message: localize(
				'positron.dataConnections.getConnectionCode.runtimeConnection',
				"This connection is already open in the session '{0}'. Use that session's existing connection object instead of opening a new connection.",
				sessionName
			),
		};
	}

	const driver = dataConnectionsService.driverManager.getDriver(profile.driverMetadata.id);
	if (!driver) {
		logService.warn(`[DataConnections] getConnectionCode: driver ${profile.driverMetadata.id} is not registered.`);
		return { available: false, reason: 'no-driver' };
	}

	// A driver can support a language for only some of its connections, so ask about this one.
	const mechanismId = resolveMechanismId(driver, profile);
	const supportedLanguageIds = await driver.getSupportedLanguageIds(mechanismId, profile.parameterValues);
	const languages = await getLanguagePayloads(profile, mechanismId, driver, supportedLanguageIds, logService, args?.languageId);
	if (Object.keys(languages).length === 0) {
		// Either the requested language isn't supported, or generation failed (which
		// getLanguagePayloads has already logged). Naming what the connection does support lets the
		// caller retry the first case without another round trip to find out.
		return {
			available: false,
			reason: 'no-code',
			supportedLanguageIds: [...supportedLanguageIds],
		};
	}

	return { profileId: profile.id, languages };
}

/**
 * Gets the name of the session a runtime connection is open in. The connection id is
 * `<sessionId>:<clientId>`, so the session is the active one whose id prefixes it. Read live, so a
 * renamed session is named as it is now; falls back to the description the driver gave the row,
 * which starts with the session name.
 * @param runtimeSessionService The runtime session service.
 * @param profile The runtime connection's discovered profile.
 */
function runtimeConnectionSessionName(runtimeSessionService: IRuntimeSessionService, profile: IDataConnectionProfile): string {
	const connectionId = String(profile.parameterValues[RUNTIME_CONNECTION_ID_PARAMETER]);
	const session = runtimeSessionService.activeSessions.find(candidate => connectionId.startsWith(`${candidate.sessionId}:`));
	return session?.dynState.sessionName ?? profile.description ?? profile.connectionName;
}

/**
 * Arguments for the getSchema command. Extends the summarizer's own bounds so a caller can cap the
 * walk, and the field docs live in one place (see {@link IDataConnectionSchemaSummaryOptions}).
 */
export interface IDataConnectionSchemaCommandArgs extends Omit<IDataConnectionSchemaSummaryOptions, 'rootPath'> {
	// The profile to summarize, saved or discovered. The profile is connected automatically when
	// it isn't live yet. Optional: when omitted, the one live connection is summarized -- or, when
	// nothing is live, the one saved or discovered connection is connected and summarized.
	profileId?: string;

	// The object to summarize below (a catalog or schema, say), as the dot-joined path a getSchema
	// line starts with. Optional: when omitted, the whole connection is summarized.
	objectName?: string;
}

/**
 * Why getSchema produced no summary. Distinguishing these is the point: each one calls for a
 * different next step from the caller, and Assistant can't read the log line that says which
 * happened.
 *
 * - `disabled`: the dataConnections.enabled feature flag is off.
 * - `not-found`: no saved or discovered profile has the id the caller named.
 * - `no-driver`: the target profile's driver is unregistered -- its extension isn't installed, or
 *   hasn't activated yet -- so there is nothing to connect with.
 * - `connect-failed`: the target profile isn't live and the automatic connection attempt failed.
 * - `no-connections`: nothing is live and no connection is saved or discovered, so there is
 *   nothing to summarize or connect.
 * - `ambiguous`: the caller named no profile and there are several candidates -- the live
 *   connections, or every saved and discovered connection when none is live.
 * - `invalid-arguments`: objectName is not a path in the form getSchema prints.
 * - `object-not-found`: objectName names no object in the connection.
 */
export type DataConnectionSchemaUnavailableReason =
	| 'invalid-arguments'
	| 'object-not-found'
	| 'disabled'
	| 'not-found'
	| 'no-driver'
	| 'connect-failed'
	| 'no-connections'
	| 'ambiguous';

/**
 * What getSchema returns in place of a summary. `connected: false` is the discriminant against
 * {@link IDataConnectionSchemaSummary} (which has no such field); `reason` says which of the
 * no-summary cases occurred.
 */
export interface IDataConnectionSchemaUnavailableResult {
	connected: false;

	reason: DataConnectionSchemaUnavailableReason;

	// The profiles the caller could name, present when `reason` is `ambiguous`: the live
	// connections, or every saved and discovered connection when none is live. Turns a dead end
	// into a retry: the caller can pick one of these and call again.
	candidateProfileIds?: string[];

	// Present when `reason` is `object-not-found`: the leading part of objectName that did resolve,
	// rendered the way getSchema prints a path (empty when not even the first name matched), and the
	// names that do exist where the next name was looked for, closest to it first.
	resolvedPath?: string;
	candidateNames?: string[];
}

/**
 * Renders a list of names as getSchema prints a path, quoting any name that holds a delimiter.
 * @param names The names, root first.
 */
function renderPath(names: readonly string[]): string {
	return names.map(name => quoteCompactToken(name, '.,:()[] ')).join('.');
}

/**
 * What getSchema resolves to: a summary, or the reason there isn't one.
 */
export type DataConnectionSchemaCommandResult =
	IDataConnectionSchemaSummary | IDataConnectionSchemaUnavailableResult;

/**
 * Why a command that needs a live connection found none to use. Shared by getSchema and getLineage,
 * which resolve their target the same way (see {@link resolveCommandTarget}) and each report these
 * under their own result shape.
 *
 * - `not-found`: no saved or discovered profile has the id the caller named.
 * - `no-driver`: the target profile's driver is unregistered -- its extension isn't installed, or
 *   hasn't activated yet -- so there is nothing to connect with.
 * - `connect-failed`: the target profile isn't live and the automatic connection attempt failed.
 * - `no-connections`: nothing is live and no connection is saved or discovered, so there is
 *   nothing to use or connect.
 * - `ambiguous`: the caller named no profile and there are several candidates -- the live
 *   connections, or every saved and discovered connection when none is live.
 */
type DataConnectionTargetUnavailableReason =
	| 'not-found'
	| 'no-driver'
	| 'connect-failed'
	| 'no-connections'
	| 'ambiguous';

// What resolveCommandTarget found: a connection to use, or the reason there isn't one. Tagged
// rather than returning the instance or the reason directly, so narrowing reads `kind` off a plain
// object instead of probing a property on the instance.
type CommandTarget =
	| { readonly kind: 'instance'; readonly instance: IDataConnectionInstance }
	| {
		readonly kind: 'unavailable';
		readonly reason: DataConnectionTargetUnavailableReason;
		// The profiles the caller could name, present when `reason` is `ambiguous`.
		readonly candidateProfileIds?: string[];
	};

/**
 * Produces a live connection for the given profile, connecting it when it isn't live yet. The
 * connect is the service's own -- it resolves the profile's stored secrets itself, so nothing
 * secret passes through here -- and it is attempted only after the cheap checks that would make it
 * throw, so `not-found` and `no-driver` come back as their own reasons rather than folding into
 * `connect-failed`.
 * @param dataConnectionsService The data connections service.
 * @param profileId The profile to use.
 * @param commandName The calling command's name, for log lines.
 * @param logService The log service.
 */
async function connectCommandTarget(
	dataConnectionsService: IPositronDataConnectionsService,
	profileId: string,
	commandName: string,
	logService: ILogService,
): Promise<CommandTarget> {
	// An already-live connection is used as-is: it shouldn't stop working because its driver was
	// unregistered after it connected, so the driver check below applies only to a new connect.
	const instance = dataConnectionsService.getInstanceForProfile(profileId);
	if (instance) {
		return { kind: 'instance', instance };
	}

	const profile = dataConnectionsService.getProfile(profileId);
	if (!profile) {
		logService.warn(`[DataConnections] ${commandName}: no profile with id ${profileId}.`);
		return { kind: 'unavailable', reason: 'not-found' };
	}

	if (!dataConnectionsService.driverManager.getDriver(profile.driverMetadata.id)) {
		logService.warn(`[DataConnections] ${commandName}: driver ${profile.driverMetadata.id} is not registered.`);
		return { kind: 'unavailable', reason: 'no-driver' };
	}

	try {
		return { kind: 'instance', instance: await dataConnectionsService.connect(profileId) };
	} catch (err) {
		logService.error(`[DataConnections] ${commandName}: connecting profile ${profileId} failed: ${err}`);
		return { kind: 'unavailable', reason: 'connect-failed' };
	}
}

/**
 * Resolves which connection a command should use, connecting it first when it isn't live. A named
 * profile is always the target; unnamed, the target is the one live connection, or -- when nothing
 * is live -- the one saved or discovered connection. Reports the reason rather than guessing when
 * there's no unambiguous answer, since an answer about the wrong connection is worse for the caller
 * than none at all.
 * @param dataConnectionsService The data connections service.
 * @param profileId The requested profile id, if the caller named one.
 * @param commandName The calling command's name, for log lines.
 * @param logService The log service.
 */
async function resolveCommandTarget(
	dataConnectionsService: IPositronDataConnectionsService,
	profileId: string | undefined,
	commandName: string,
	logService: ILogService,
): Promise<CommandTarget> {
	if (profileId !== undefined) {
		return connectCommandTarget(dataConnectionsService, profileId, commandName, logService);
	}

	const instances = dataConnectionsService.getInstances();
	if (instances.length === 1) {
		return { kind: 'instance', instance: instances[0] };
	}

	if (instances.length > 1) {
		logService.warn(`[DataConnections] ${commandName}: ${instances.length} live data connections; pass profileId to choose one.`);
		return {
			kind: 'unavailable',
			reason: 'ambiguous',
			candidateProfileIds: instances.map(instance => instance.profileId),
		};
	}

	// Nothing is live, so fall back to the catalog getConnections reports (getAllProfiles: the
	// saved profiles plus the connections drivers discovered on this machine, e.g. ODBC data
	// sources). A single entry across both is as unambiguous a target as a single live connection,
	// and connecting it is the point of the auto-connect -- a discovered id connects just like a
	// saved one. A saved profile alongside discovered connections is ambiguous, not a tiebreak:
	// the user's one saved profile says nothing about which connection they mean now. Discovery
	// refreshes asynchronously as driver extensions activate, so early in a session this fallback
	// can see fewer candidates than a moment later; either way an ambiguous reply lists the
	// candidates, so the caller can retry with an explicit id.
	const profiles = dataConnectionsService.getAllProfiles();
	if (profiles.length === 1) {
		return connectCommandTarget(dataConnectionsService, profiles[0].id, commandName, logService);
	}

	if (profiles.length === 0) {
		logService.warn(`[DataConnections] ${commandName}: no data connections to use.`);
		return { kind: 'unavailable', reason: 'no-connections' };
	}

	logService.warn(`[DataConnections] ${commandName}: ${profiles.length} configured data connections and none live; pass profileId to choose one.`);
	return {
		kind: 'unavailable',
		reason: 'ambiguous',
		candidateProfileIds: profiles.map(profile => profile.id),
	};
}

/**
 * Builds the getSchema payload: a bounded, JSON-serializable summary of a connection's schema tree,
 * for Assistant to reason about the tables and columns a connection exposes. The walk needs a live
 * connection -- it reads the real schema over RPC -- but the target doesn't have to be live up
 * front: an unambiguous target that isn't connected yet is connected automatically first (see
 * {@link connectCommandTarget}). When there is no unambiguous target, or the connect fails, it
 * reports why instead (see {@link IDataConnectionSchemaUnavailableResult}).
 * @param accessor The services accessor.
 * @param args The command arguments; see {@link IDataConnectionSchemaCommandArgs}.
 */
export async function getDataConnectionSchema(
	accessor: ServicesAccessor,
	args: IDataConnectionSchemaCommandArgs = {},
): Promise<DataConnectionSchemaCommandResult> {
	// The payload command has no precondition (see its registration below), so this is how a caller
	// -- Assistant included -- finds out the feature is off: a reason it can act on, rather than an
	// empty summary indistinguishable from a connection with no tables.
	if (!isDataConnectionsCommandEnabled(accessor.get(IConfigurationService))) {
		return { connected: false, reason: 'disabled' };
	}

	// An objectName that is not a path is rejected before connecting anything.
	let rootPath: string[] | undefined;
	if (typeof args.objectName === 'string' && args.objectName.trim().length > 0) {
		rootPath = parseCompactPath(args.objectName.trim());
		if (rootPath === undefined) {
			return { connected: false, reason: 'invalid-arguments' };
		}
	}

	const target = await resolveCommandTarget(
		accessor.get(IPositronDataConnectionsService),
		args.profileId,
		'getSchema',
		accessor.get(ILogService),
	);
	if (target.kind === 'unavailable') {
		return target.candidateProfileIds === undefined
			? { connected: false, reason: target.reason }
			: { connected: false, reason: target.reason, candidateProfileIds: target.candidateProfileIds };
	}

	const summary = await summarizeDataConnectionSchema(target.instance.connectionHandle, {
		maxDepth: args.maxDepth,
		maxNodesPerLevel: args.maxNodesPerLevel,
		maxTotalNodes: args.maxTotalNodes,
		rootPath,
	});
	if (summary.rootNotFound) {
		return {
			connected: false,
			reason: 'object-not-found',
			resolvedPath: renderPath(summary.rootNotFound.resolvedPath),
			candidateNames: [...summary.rootNotFound.candidateNames],
		};
	}
	return summary;
}

// The lineage bounds. Depth is capped at Snowflake's own limit for GET_LINEAGE, and defaults lower
// so a first call stays small; the edge cap keeps a busy object's lineage from flooding the reply.
const LINEAGE_MIN_DEPTH = 1;
const LINEAGE_MAX_DEPTH = 5;
const LINEAGE_DEFAULT_DEPTH = 2;
const LINEAGE_MAX_EDGES = 1000;
const LINEAGE_DEFAULT_MAX_EDGES = 200;

/**
 * Arguments for the getLineage command.
 */
export interface IDataConnectionLineageCommandArgs {
	// The profile whose connection to read lineage from, saved or discovered. Connected
	// automatically when it isn't live yet. Optional on the same terms as getSchema's profileId.
	profileId?: string;

	// The fully qualified object name, as a schema summary or lineage line spells it:
	// database.schema.table, or database.schema.table.column, with a name containing a delimiter
	// quoted as a JSON string. Parsed into exact names, so `SALES.PUBLIC.orders` means the table
	// whose name is lowercase `orders`.
	objectName: string;

	// Which way to follow the data: where it comes from, or where it goes.
	direction: 'upstream' | 'downstream';

	// Whether objectName names a table (or view, or other table-like object) or a column. Defaults
	// to 'table'.
	domain?: 'table' | 'column';

	// How many hops to follow, clamped to 1-5. Defaults to 2.
	depth?: number;

	// The most edges to return, nearest first, clamped to 1-1000. Defaults to 200.
	maxEdges?: number;
}

/**
 * Why getLineage produced no lineage. As with getSchema, each reason calls for a different next
 * step, and Assistant can't read the log line that says which happened.
 *
 * - `disabled`: the dataConnections.enabled feature flag is off.
 * - `invalid-arguments`: objectName is missing or isn't a dot-joined name, or direction or domain
 *   isn't one of the allowed values.
 * - `not-found`, `no-driver`, `connect-failed`, `no-connections`, `ambiguous`: there is no
 *   connection to read from; see {@link DataConnectionTargetUnavailableReason}.
 * - `unsupported-driver`: the connection's driver doesn't provide lineage.
 * - `lineage-unavailable`: the data source declined the request -- the object doesn't exist or
 *   isn't accessible, doesn't support lineage, or the account lacks the feature. `message` carries
 *   the data source's own explanation.
 * - `query-failed`: the connection failed while reading the lineage.
 */
export type DataConnectionLineageUnavailableReason =
	| 'disabled'
	| 'invalid-arguments'
	| DataConnectionTargetUnavailableReason
	| 'unsupported-driver'
	| 'lineage-unavailable'
	| 'query-failed';

/**
 * What getLineage returns in place of lineage. `available: false` is the discriminant against
 * {@link IDataConnectionLineageCommandResult} (which has no such field). Not getSchema's
 * `connected: false`: most of these reasons arise on a connection that is live.
 */
export interface IDataConnectionLineageUnavailableResult {
	available: false;

	reason: DataConnectionLineageUnavailableReason;

	// The profiles the caller could name, present when `reason` is `ambiguous`.
	candidateProfileIds?: string[];

	// The data source's explanation, present when `reason` is `lineage-unavailable`.
	message?: string;
}

/**
 * An object's lineage, as returned by getLineage: the request as it was carried out (with depth
 * after clamping), and one line per edge -- see {@link renderLineageLines} for the grammar.
 */
export interface IDataConnectionLineageCommandResult {
	profileId: string;
	objectName: string;
	domain: 'table' | 'column';
	direction: 'upstream' | 'downstream';
	depth: number;
	lines: string[];

	// True when maxEdges left edges out.
	truncated: boolean;
}

/**
 * What getLineage resolves to: the lineage, or the reason there isn't any.
 */
export type DataConnectionLineageCommandResult =
	IDataConnectionLineageCommandResult | IDataConnectionLineageUnavailableResult;

/**
 * Narrows a value to one of the allowed strings, case-insensitively -- an agent is as likely to
 * send `UPSTREAM`, as Snowflake spells it, as `upstream`.
 */
function parseChoice<T extends string>(value: unknown, choices: readonly T[]): T | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const lower = value.toLowerCase();
	return choices.find(choice => choice === lower);
}

/**
 * Clamps a numeric bound into range, rounding a fraction. Undefined or null takes the default;
 * anything else that isn't a finite number is rejected.
 */
function parseBound(value: unknown, min: number, max: number, defaultValue: number): number | undefined {
	if (value === undefined || value === null) {
		return defaultValue;
	}
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return undefined;
	}
	return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Narrows getLineage's arguments, which arrive untyped from an agent, to a profile id and a request
 * the driver can run. Out-of-range bounds are clamped rather than rejected (the result reports the
 * depth actually used); a missing or malformed value that has no sensible default is rejected. An
 * optional argument sent as null is treated as left out, since tool-calling models often fill
 * every field of a schema.
 * @param args The raw command arguments.
 */
function parseLineageArgs(args: unknown): { profileId?: string; objectName: string; request: IDataConnectionLineageRequest } | undefined {
	if (typeof args !== 'object' || args === null) {
		return undefined;
	}
	const { profileId, objectName, direction, domain, depth, maxEdges } = args as Record<string, unknown>;
	if (profileId !== undefined && profileId !== null && typeof profileId !== 'string') {
		return undefined;
	}
	if (typeof objectName !== 'string') {
		return undefined;
	}
	// The name in the form getSchema and getLineage print it, split back into the exact names it was
	// built from -- so a driver can quote each one, and a lowercase or mixed-case name resolves to
	// the object it names rather than to its uppercased namesake.
	const path = parseCompactPath(objectName.trim());
	if (path === undefined) {
		return undefined;
	}

	const parsedDirection = parseChoice(direction, ['upstream', 'downstream'] as const);
	const parsedDomain = domain === undefined || domain === null ? 'table' : parseChoice(domain, ['table', 'column'] as const);
	const parsedDepth = parseBound(depth, LINEAGE_MIN_DEPTH, LINEAGE_MAX_DEPTH, LINEAGE_DEFAULT_DEPTH);
	const parsedMaxEdges = parseBound(maxEdges, 1, LINEAGE_MAX_EDGES, LINEAGE_DEFAULT_MAX_EDGES);
	if (parsedDirection === undefined || parsedDomain === undefined || parsedDepth === undefined || parsedMaxEdges === undefined) {
		return undefined;
	}

	return {
		profileId: profileId ?? undefined,
		objectName: objectName.trim(),
		request: {
			path,
			domain: parsedDomain,
			direction: parsedDirection,
			depth: parsedDepth,
			maxEdges: parsedMaxEdges,
		},
	};
}

/**
 * Builds the getLineage payload: the objects an object's data comes from (upstream) or flows into
 * (downstream), one compact line per edge, for Assistant to answer "where does this come from?"
 * and "what breaks if I change this?". The target connection is resolved -- and connected, if it
 * isn't live -- exactly as getSchema's is (see {@link resolveCommandTarget}). Only drivers whose data
 * source tracks lineage provide it; every other connection reports `unsupported-driver`.
 *
 * Never throws for an expected condition: a failure in the driver comes back as `query-failed`,
 * since an opaque error tells Assistant nothing it can act on.
 * @param accessor The services accessor.
 * @param args The command arguments; see {@link IDataConnectionLineageCommandArgs}.
 */
export async function getDataConnectionLineage(
	accessor: ServicesAccessor,
	args?: unknown,
): Promise<DataConnectionLineageCommandResult> {
	if (!isDataConnectionsCommandEnabled(accessor.get(IConfigurationService))) {
		return { available: false, reason: 'disabled' };
	}

	const dataConnectionsService = accessor.get(IPositronDataConnectionsService);
	const logService = accessor.get(ILogService);

	const parsed = parseLineageArgs(args);
	if (!parsed) {
		logService.warn('[DataConnections] getLineage: malformed arguments.');
		return { available: false, reason: 'invalid-arguments' };
	}

	const target = await resolveCommandTarget(dataConnectionsService, parsed.profileId, 'getLineage', logService);
	if (target.kind === 'unavailable') {
		return target.candidateProfileIds === undefined
			? { available: false, reason: target.reason }
			: { available: false, reason: target.reason, candidateProfileIds: target.candidateProfileIds };
	}

	const { instance } = target;
	let lineage;
	try {
		lineage = await instance.connectionHandle.getLineage(parsed.request);
	} catch (err) {
		logService.error(`[DataConnections] getLineage: reading lineage from profile ${instance.profileId} failed: ${err}`);
		return { available: false, reason: 'query-failed' };
	}

	if (lineage === undefined) {
		return { available: false, reason: 'unsupported-driver' };
	}
	if (!lineage.available) {
		return { available: false, reason: 'lineage-unavailable', message: lineage.message };
	}

	return {
		profileId: instance.profileId,
		objectName: parsed.objectName,
		domain: parsed.request.domain,
		direction: parsed.request.direction,
		depth: parsed.request.depth,
		lines: renderLineageLines(lineage.edges),
		truncated: lineage.truncated,
	};
}

/**
 * Why getDetails produced no details. The target reasons are getSchema's (see
 * {@link resolveCommandTarget}); the rest are its own:
 *
 * - `invalid-arguments`: objectName is missing or is not a path in the form getSchema prints.
 * - `object-not-found`: no object has that path; `resolvedPath` says how much of it did resolve.
 * - `no-details`: the object exists but its driver offers no details for it.
 * - `query-failed`: the driver failed while reading the object or its details.
 */
export type DataConnectionDetailsUnavailableReason =
	| DataConnectionTargetUnavailableReason
	| 'disabled'
	| 'invalid-arguments'
	| 'object-not-found'
	| 'no-details'
	| 'query-failed';

/**
 * What getDetails returns in place of details. `available: false` is the discriminant.
 */
export interface IDataConnectionDetailsUnavailableResult {
	available: false;
	reason: DataConnectionDetailsUnavailableReason;

	// The profiles the caller could name, present when `reason` is `ambiguous`.
	candidateProfileIds?: string[];

	// The leading part of objectName that did resolve, present when `reason` is `object-not-found`,
	// rendered the way getSchema prints a path (empty when not even the first name matched).
	resolvedPath?: string;

	// Present with resolvedPath: the names that do exist where the next name was looked for,
	// closest to it first.
	candidateNames?: string[];
}

/**
 * An object's details, as returned by getDetails.
 */
export interface IDataConnectionDetailsCommandResult {
	profileId: string;
	objectName: string;

	// The object's node kind, as getSchema prints it.
	kind: string;

	// Everything the details editor shows for the object, every tab included, as Markdown lines.
	lines: string[];

	// True when the details ran past maxLines and were cut short.
	truncated: boolean;
}

/**
 * What getDetails resolves to: the details, or the reason there aren't any.
 */
export type DataConnectionDetailsCommandResult =
	IDataConnectionDetailsCommandResult | IDataConnectionDetailsUnavailableResult;

const DETAILS_MAX_LINES = 2000;
const DETAILS_DEFAULT_MAX_LINES = 400;

/**
 * Builds the getDetails payload: what the Data Connections details editor shows for one object --
 * its properties, comments, definition, members and, for a semantic layer object such as a
 * Snowflake semantic view or a Databricks metric view, how to query it -- as Markdown lines. The
 * target connection is resolved, and connected if need be, exactly as getSchema's is.
 * @param accessor The services accessor.
 * @param args The raw command arguments: profileId, objectName and maxLines.
 */
export async function getDataConnectionDetails(
	accessor: ServicesAccessor,
	args?: unknown,
): Promise<DataConnectionDetailsCommandResult> {
	if (!isDataConnectionsCommandEnabled(accessor.get(IConfigurationService))) {
		return { available: false, reason: 'disabled' };
	}

	const dataConnectionsService = accessor.get(IPositronDataConnectionsService);
	const logService = accessor.get(ILogService);

	const { profileId, objectName, maxLines } = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
	const path = typeof objectName === 'string' ? parseCompactPath(objectName.trim()) : undefined;
	const parsedMaxLines = parseBound(maxLines, 1, DETAILS_MAX_LINES, DETAILS_DEFAULT_MAX_LINES);
	if (path === undefined
		|| parsedMaxLines === undefined
		|| (profileId !== undefined && profileId !== null && typeof profileId !== 'string')) {
		logService.warn('[DataConnections] getDetails: malformed arguments.');
		return { available: false, reason: 'invalid-arguments' };
	}

	const target = await resolveCommandTarget(dataConnectionsService, profileId ?? undefined, 'getDetails', logService);
	if (target.kind === 'unavailable') {
		return target.candidateProfileIds === undefined
			? { available: false, reason: target.reason }
			: { available: false, reason: target.reason, candidateProfileIds: target.candidateProfileIds };
	}

	const { instance } = target;
	let summary;
	try {
		summary = await describeDataConnectionNode(instance.connectionHandle, path, { maxLines: parsedMaxLines });
	} catch (err) {
		logService.error(`[DataConnections] getDetails: reading details from profile ${instance.profileId} failed: ${err}`);
		return { available: false, reason: 'query-failed' };
	}

	switch (summary.status) {
		case 'not-found':
			return {
				available: false,
				reason: 'object-not-found',
				resolvedPath: renderPath(summary.resolvedPath),
				candidateNames: [...summary.candidateNames],
			};
		case 'no-details':
			return { available: false, reason: 'no-details' };
		case 'described':
			return {
				profileId: instance.profileId,
				objectName: (objectName as string).trim(),
				kind: summary.kind,
				lines: summary.lines,
				truncated: summary.truncated,
			};
	}
}

/**
 * Arguments for the reveal command: which connection, and the path of the row within it.
 */
export interface IDataConnectionRevealCommandArgs {
	profileId?: string;
	path?: IDataConnectionNodeStep[];
}

/**
 * Narrows the reveal command's arguments, which arrive untyped.
 *
 * This command is reachable from a `command:` link in any document, not just the SQL editor links
 * it exists for, so the shape is checked rather than trusted. Nothing here can do damage -- the
 * worst a malformed request achieves is selecting the wrong row of the user's own pane -- but a
 * command that throws on a hand-written link is still a bug.
 * @param args The raw command arguments.
 */
function parseRevealArgs(args: unknown): { profileId: string; path: IDataConnectionNodeStep[] } | undefined {
	if (typeof args !== 'object' || args === null) {
		return undefined;
	}

	const { profileId, path } = args as IDataConnectionRevealCommandArgs;
	if (typeof profileId !== 'string' || !profileId || !Array.isArray(path)) {
		return undefined;
	}

	const steps: IDataConnectionNodeStep[] = [];
	for (const step of path) {
		if (typeof step?.kind !== 'string' || !step.kind || typeof step?.name !== 'string' || !step.name) {
			return undefined;
		}
		// Any kind is let through, not just the enum's: a path is built from getSchema, which passes
		// on whatever kind the driver reported, and the walk only prefers a kind rather than requiring
		// it. Cast at this boundary the same way extHostDataConnections casts a driver's kinds.
		steps.push({ kind: step.kind as DataConnectionNodeKind, name: step.name });
	}
	return { profileId, path: steps };
}

/**
 * Reveals a table, view or column in the Data Connections pane: opens the view, expands down to
 * the row and selects it.
 *
 * Exists for the document links the SQL language server puts on table and column names, so that
 * ctrl/cmd-clicking a name in a query shows where it lives.
 * @param accessor The services accessor.
 * @param args Which connection and which row; see {@link IDataConnectionRevealCommandArgs}.
 */
export async function revealDataConnectionNode(accessor: ServicesAccessor, args: unknown): Promise<void> {
	if (!isDataConnectionsCommandEnabled(accessor.get(IConfigurationService))) {
		return;
	}

	const request = parseRevealArgs(args);
	if (request === undefined) {
		accessor.get(ILogService).warn('[DataConnections] revealNode: malformed arguments.');
		return;
	}

	await accessor.get(IPositronDataConnectionsService).revealNode(request);
}

// The ids of the five payload commands. One command per payload, matching every other
// agentCompatible command in the workbench, so each carries its own argument schema and each shows
// up on its own in the positron-commands skill's reference file (#15343).
export const GET_CONNECTIONS_COMMAND_ID = 'positronDataConnections.getConnections';
export const GET_CONNECTION_CODE_COMMAND_ID = 'positronDataConnections.getConnectionCode';
export const GET_SCHEMA_COMMAND_ID = 'positronDataConnections.getSchema';
export const GET_LINEAGE_COMMAND_ID = 'positronDataConnections.getLineage';
export const GET_DETAILS_COMMAND_ID = 'positronDataConnections.getDetails';

// The id of the reveal command. Followed from a `command:` document link, so the id is part of
// the contract with the SQL extension (see extensions/positron-sql/src/links.ts).
export const REVEAL_NODE_COMMAND_ID = 'positronDataConnections.revealNode';

// Registered through CommandsRegistry rather than registerAction2, so no payload command takes a
// Command Palette slot: running one would show the user nothing, since the return value is for a
// programmatic caller. The Command Palette entries that display these payloads live in
// positronDataConnectionsInspectActions.ts.
//
// All five payload commands are marked readOnly, so Assistant runs them without asking the user each
// time: they report the user's connections, connection code, schema and lineage and change nothing.
// getConnectionCode returns code but doesn't run it. getSchema and getLineage may open a connection
// that isn't live yet, and run a metadata query on it -- a change to what the pane shows, which
// readOnly allows, rather than to the user's work or data.
//
// That also means none has a precondition -- registerAction2 only records one in MenuRegistry when
// f1 is set, and MenuRegistry is the only place the agent path reads preconditions from. This is the
// always-registered pattern these payloads want: Assistant discovers them once, and learns the
// feature is off from the payload itself (an empty list, or reason 'disabled') rather than by the
// command vanishing from getAgentAllowedCommands() mid-session.
CommandsRegistry.registerCommand({
	id: GET_CONNECTIONS_COMMAND_ID,
	handler: getDataConnections,
	metadata: {
		title: localize('positron.dataConnections.getConnections.title', "Get Data Connections"),
		description: localize(
			'positron.dataConnections.getConnections.description',
			"Read the data connections the user has configured, that were detected on this machine, or that an R or Python session has open, whether or not they are currently connected."
		),
		// Advertise this command to AI agents (positron.ai.getAgentAllowedCommands).
		agentCompatible: true,
		// Read-only, so an agent may run it without asking; see the note above the registrations.
		readOnly: true,
		returns: 'An array of connection profiles -- the user\'s saved connections first, then discovered connections: those detected on this machine (e.g. ODBC data sources) and those an R or Python session opened -- without connection code (ask positronDataConnections.getConnectionCode for that, once you know which profile you want). Each entry has profileId, connected, and a one-line summary of the rest: name=<name> | driver=<id> | mechanism=<id>[ | discovered=true][ | description=<one line on where a discovered connection points; for a session\'s connection, the session name and host>] | languages=<languageId>, ... | parameters=<key>=<value>, ... -- the driver\'s own parameters all nest inside the single parameters= field (split it at its first = only), with every value the driver can redact shown in that redacted form and a secret it cannot redact left out. discovered=true marks a discovered connection: one detected on this machine, or one an R or Python session opened (driver=runtime-r or runtime-python). Its profileId works with getConnectionCode and getSchema just like a saved one, but it is ephemeral -- it stops resolving when the user saves that connection (the saved profile gets a fresh profileId) or the driver stops reporting it, and a session\'s connection disappears when the session closes it or ends -- so re-read this catalog rather than reusing a stored one. A session\'s connection is always connected and has no code: use the session\'s existing connection object rather than opening a new one. `languages` is absent when the driver\'s extension is not installed or has not activated, and present but empty when the driver generates no code (as for a session\'s connection). Empty when no connection is configured or discovered, or when the dataConnections.enabled setting is off.',
	},
});

CommandsRegistry.registerCommand({
	id: GET_CONNECTION_CODE_COMMAND_ID,
	handler: getDataConnectionCode,
	metadata: {
		title: localize('positron.dataConnections.getConnectionCode.title', "Get Data Connection Code"),
		description: localize(
			'positron.dataConnections.getConnectionCode.description',
			"Read the code that opens one of the data connections the user has configured."
		),
		// Advertise this command to AI agents (positron.ai.getAgentAllowedCommands).
		agentCompatible: true,
		// Read-only, so an agent may run it without asking; see the note above the registrations.
		readOnly: true,
		args: [{
			name: 'args',
			description: 'Which connection to generate code for, and for which language.',
			schema: {
				type: 'object',
				required: ['profileId'],
				properties: {
					profileId: {
						type: 'string',
						description: 'The profile to generate connection code for, as reported by positronDataConnections.getConnections (saved or discovered; a connection an R or Python session opened gives no code).',
					},
					languageId: {
						type: 'string',
						description: 'The only language to generate code for, e.g. \'r\' or \'python\'. Omitted, every language the driver supports is generated; naming the language of the session you will run the code in roughly halves the payload.',
					},
				},
			},
		}],
		returns: 'The profileId, plus the connection code per language under languages[<languageId>].code and the variable that code binds under .variableName. The code is meant to be run verbatim, and omits every parameter the connection stores as a secret -- so code for a connection with a stored password needs the user to supply it before it will run. When there is no code to give, an object with available: false and a reason of \'disabled\', \'not-found\', \'no-driver\', \'no-code\', or \'runtime-connection\'. \'no-code\' also lists supportedLanguageIds, in case the language asked for was simply the wrong one. \'runtime-connection\' means the connection is already open in an R or Python session: it names that session in sessionName, and you should use the session\'s existing connection object instead of opening a new connection.',
	},
});

CommandsRegistry.registerCommand({
	id: GET_DETAILS_COMMAND_ID,
	handler: getDataConnectionDetails,
	metadata: {
		title: localize('positron.dataConnections.getDetails.title', "Get Data Connection Object Details"),
		description: localize(
			'positron.dataConnections.getDetails.description',
			"Read what the Data Connections details view shows for one object -- a catalog, schema, table, view, column, volume, or a semantic view or metric view and its dimensions and measures: its comments, owner, properties, definition, members and their expressions, and for a semantic or metric view how to query it -- connecting it first when it is not live yet."
		),
		// Advertise this command to AI agents (positron.ai.getAgentAllowedCommands).
		agentCompatible: true,
		// Read-only, so an agent may run it without asking; see the note above the registrations.
		readOnly: true,
		args: [{
			name: 'args',
			description: 'Which object to describe.',
			schema: {
				type: 'object',
				required: ['objectName'],
				properties: {
					profileId: {
						type: 'string',
						description: 'The profile whose connection to read from, as reported by positronDataConnections.getConnections; it is connected automatically when it is not live yet. Optional on the same terms as for positronDataConnections.getSchema.',
					},
					objectName: {
						type: 'string',
						description: 'The object\'s path exactly as a positronDataConnections.getSchema line starts with it, keeping its case and any JSON-quoted parts -- e.g. `main.sales.orders`, or `main.sales.orders_metrics."Total Revenue"` for a metric view\'s measure.',
					},
					maxLines: {
						type: 'number',
						description: 'The most lines to return, 1 to 2000. Defaults to 400.',
					},
				},
			},
		}],
		returns: 'profileId, objectName, the object\'s kind, and its details as Markdown in `lines`: headings for each tab and section, `- Name: value` lines for properties, `- name [kind] type: description -- `expression`` lines for members, fenced code blocks for definitions and example queries, and Markdown tables. Read a semantic or metric view\'s details before querying it: such views are not queried with SELECT * -- the details give the syntax (e.g. MEASURE() and GROUP BY ALL for a Databricks metric view) and an example query. `truncated` is set when maxLines cut the details short. When there are no details, an object with available: false and a reason: \'disabled\', \'invalid-arguments\', \'object-not-found\' (with resolvedPath, the part of objectName that did resolve, and candidateNames, the names that exist where the next one was looked for, closest first), \'no-details\', \'query-failed\', or a connection reason as for getSchema (\'not-found\', \'no-driver\', \'connect-failed\', \'no-connections\', \'ambiguous\' with candidateProfileIds).',
	},
});

// Not agentCompatible: this moves the user's UI rather than reporting anything, so there is no
// payload for an agent to read and nothing it should be doing with the pane's selection.
CommandsRegistry.registerCommand({
	id: REVEAL_NODE_COMMAND_ID,
	handler: revealDataConnectionNode,
	metadata: {
		description: localize(
			'positron.dataConnections.revealNode.description',
			"Reveal a table, view or column in the Data Connections pane."
		),
		args: [{
			name: 'args',
			description: 'Which connection, and the path of the row within it.',
			schema: {
				type: 'object',
				required: ['profileId', 'path'],
				properties: {
					profileId: {
						type: 'string',
						description: 'The profile whose tree holds the row. Its connection must be open.',
					},
					path: {
						type: 'array',
						description: 'The row\'s path from the connection down, as {kind, name} steps.'
							+ ' Grouping rows such as "Tables" are left out.',
						items: {
							type: 'object',
							required: ['kind', 'name'],
							properties: {
								kind: { type: 'string' },
								name: { type: 'string' },
							},
						},
					},
				},
			},
		}],
	},
});

CommandsRegistry.registerCommand({
	id: GET_SCHEMA_COMMAND_ID,
	handler: getDataConnectionSchema,
	metadata: {
		title: localize('positron.dataConnections.getSchema.title', "Get Data Connection Schema"),
		description: localize(
			'positron.dataConnections.getSchema.description',
			"Read the schema -- the tables and columns -- of a data connection, connecting it first when it is not live yet."
		),
		// Advertise this command to AI agents (positron.ai.getAgentAllowedCommands).
		agentCompatible: true,
		// Read-only, so an agent may run it without asking; see the note above the registrations.
		readOnly: true,
		args: [{
			name: 'args',
			description: 'Which connection to summarize, and how far to walk its schema.',
			// Every property below is optional, so the argument object as a whole is too. Saying so
			// keeps the agent path from reporting it as required (see #15343).
			isOptional: true,
			schema: {
				type: 'object',
				required: [],
				properties: {
					profileId: {
						type: 'string',
						description: 'The profile to summarize, as reported by positronDataConnections.getConnections (saved or discovered, including a connection an R or Python session opened); it is connected automatically when it is not live yet. Optional when exactly one connection is live, or when nothing is live and exactly one connection is saved or discovered.',
					},
					maxDepth: {
						type: 'number',
						description: 'How many levels of the schema tree to walk.',
					},
					maxNodesPerLevel: {
						type: 'number',
						description: 'How many nodes to return under any one parent.',
					},
					maxTotalNodes: {
						type: 'number',
						description: 'How many nodes to return across the whole tree.',
					},
					objectName: {
						type: 'string',
						description: 'Summarize only below this object -- a catalog, database or schema, say -- given as the path a getSchema line starts with (e.g. `main.sales`), keeping its case and any JSON-quoted parts. The caps then apply below it, so a large connection can be read one schema at a time. Omit it to summarize the whole connection.',
					},
				},
			},
		}],
		returns: 'The schema as one line per object in `lines`, each of the form `<path> [<kind>][ <dataType>][ PK][ (<column>:<type>, ...)][ +<n> more][ !unreadable "<reason>"]`: a dot-joined path from the root, the object\'s kind, a table\'s columns folded onto its own line, a count of children a cap left out, and, for an object whose contents the database would not list (an unreachable foreign catalog, say), why -- the rest of the schema is still returned (root-level objects a cap left out appear as a bare trailing `+<n> more` line). A name containing a delimiter is quoted as a JSON string. `truncated` is set when any cap applied. Each line gives names and types only: for an object\'s comments, definition and properties -- and, for a [semantic-view] (a Snowflake semantic view or a Databricks metric view), the expressions behind its dimensions and metrics and how it must be queried -- call positronDataConnections.getDetails with the line\'s path. When there is no summary to give, an object with connected: false and a reason of \'disabled\', \'not-found\', \'no-driver\', \'connect-failed\', \'no-connections\', or \'ambiguous\' -- the last of which also lists candidateProfileIds to choose from -- or \'invalid-arguments\' or \'object-not-found\' for an objectName that is malformed or names nothing. With \'object-not-found\' come resolvedPath, the part of objectName that did resolve, and candidateNames, the names that exist where the next one was looked for, closest first: retry with one of them rather than guessing again.',
	},
});

CommandsRegistry.registerCommand({
	id: GET_LINEAGE_COMMAND_ID,
	handler: getDataConnectionLineage,
	metadata: {
		title: localize('positron.dataConnections.getLineage.title', "Get Data Lineage"),
		description: localize(
			'positron.dataConnections.getLineage.description',
			"Read the lineage of a table, view or column in a data connection -- the objects its data comes from, or the objects it flows into -- connecting it first when it is not live yet."
		),
		// Advertise this command to AI agents (positron.ai.getAgentAllowedCommands).
		agentCompatible: true,
		// Read-only, so an agent may run it without asking; see the note above the registrations.
		readOnly: true,
		args: [{
			name: 'args',
			description: 'Which object to trace, in which direction, and how far.',
			schema: {
				type: 'object',
				required: ['objectName', 'direction'],
				properties: {
					profileId: {
						type: 'string',
						description: 'The profile whose connection to read from, as reported by positronDataConnections.getConnections (saved or discovered, including a connection an R or Python session opened); it is connected automatically when it is not live yet. Optional on the same terms as for positronDataConnections.getSchema.',
					},
					objectName: {
						type: 'string',
						description: 'The fully qualified object name: database.schema.table for a table or view, database.schema.table.column for a column. Copy it from the start of a positronDataConnections.getSchema line (or a getLineage line) exactly, keeping its case and any JSON-quoted parts: each part is matched exactly, so `SALES.PUBLIC.orders` names a table called lowercase `orders`.',
					},
					direction: {
						type: 'string',
						enum: ['upstream', 'downstream'],
						description: '\'upstream\' for where the data comes from; \'downstream\' for what is built from it (what breaks if it changes).',
					},
					domain: {
						type: 'string',
						enum: ['table', 'column'],
						description: 'Whether objectName names a table (including views) or a column. Defaults to \'table\'.',
					},
					depth: {
						type: 'number',
						description: 'How many hops to follow, 1 to 5. Defaults to 2.',
					},
					maxEdges: {
						type: 'number',
						description: 'The most edges to return, nearest first, 1 to 1000. Defaults to 200.',
					},
				},
			},
		}],
		returns: 'The request as carried out (profileId, objectName, domain, direction, and depth after clamping), plus one line per edge in `lines`, nearest first, of the form `<distance> <source> -> <target>`: data flows from source to target whichever direction was asked for, and distance 1 is a direct relationship. Each end is a dot-joined path (database.schema.object, plus .column for a column edge), followed by ` [<domain>]` when it is not a table or column (a stage, say) -- on a column edge, the kind of object holding the column (e.g. [view]); an object the role may not see shows as `<masked>`, and a name containing a delimiter is quoted as a JSON string. `truncated` is set when maxEdges left edges out. An empty `lines` means no lineage in that direction. When there is no lineage to give, an object with available: false and a reason of \'disabled\', \'invalid-arguments\', \'not-found\', \'no-driver\', \'connect-failed\', \'no-connections\', \'ambiguous\' (with candidateProfileIds), \'unsupported-driver\', \'lineage-unavailable\' (with the data source\'s message), or \'query-failed\'.',
	},
});
