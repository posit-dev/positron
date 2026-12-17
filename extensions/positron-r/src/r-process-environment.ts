/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as positron from 'positron';
import * as fs from 'fs';
import { posix, win32 } from 'path';
import which from 'which';
import { LOGGER, supervisorApi } from './extension';
import { PackagerMetadata, RMetadataExtra, isModuleMetadata, isRVersionsMetadata } from './r-installation';
import { EnvVar, RSession, getEnvVars } from './session';
import { RSessionManager } from './session-manager';
import { prepCliEnvVars } from './uri-handler';

/**
 * How a value combines with any existing value. These are the names of the
 * `replace`/`prepend`/`append` methods on VS Code's
 * `EnvironmentVariableCollection`.
 */
type EnvVarAction = 'replace' | 'prepend' | 'append';

/**
 * A single mutation to an environment variable.
 */
export interface EnvVarMutation {
	readonly name: string;
	readonly value: string;
	readonly action: EnvVarAction;
}

/**
 * Compute the terminal environment variable mutations that make a terminal use
 * the same R installation as the active console.
 *
 * Extension features such as Quarto's preview and Shiny's Run App start R in a
 * terminal to do background work. Without these mutations, that work runs
 * against the system default R rather than the version selected in the console.
 *
 * @param metadataExtra Extra metadata for the active R installation.
 * @param onPath Whether `R` on PATH already resolves to this installation.
 * @param platform The platform to compute mutations for. Defaults to the
 *   current platform; overridable for testing.
 * @returns The mutations to apply to the terminal environment collection.
 */
export function getRTerminalEnvironmentMutations(
	metadataExtra: RMetadataExtra,
	onPath: boolean,
	platform: NodeJS.Platform = process.platform
): EnvVarMutation[] {
	const mutations: EnvVarMutation[] = [];
	// Parse paths with the flavor matching the target platform, not the host
	// running this code, so that Windows backslash paths are handled correctly
	// even when computing mutations on a posix host (e.g. in tests).
	const path = platform === 'win32' ? win32 : posix;
	const pathSeparator = platform === 'win32' ? ';' : ':';

	// Prepend the directory containing the selected R binary to PATH so that
	// `R`, `Rscript`, and tools that shell out to them resolve to the version
	// selected in the console rather than the system default. This is the
	// primary mechanism by which the terminal's R matches the console's R, and
	// mirrors how rig makes a selected R version available (symlinks on PATH).
	//
	// Skip this when R on PATH is already the selected R. The prepend would be
	// redundant, and when R lives in a shared directory such as /usr/bin it
	// would move every tool in that directory ahead of other PATH entries, such
	// as an activated Python virtual environment.
	if (metadataExtra.binpath && !onPath) {
		mutations.push({
			action: 'prepend',
			name: 'PATH',
			value: path.dirname(metadataExtra.binpath) + pathSeparator,
		});
	}

	// We do not set R_HOME here: R's launcher scripts (`R`/`Rscript`) derive it
	// themselves from their own location, so once PATH points at the selected R,
	// R_HOME is redundant.

	// Point QUARTO_R at the directory containing Rscript so that `quarto render`
	// (and the bundled Quarto extension) use the selected R version. Note that
	// `scriptpath` is the full path to the Rscript binary (foo/bar/Rscript), but
	// Quarto expects the directory (foo/bar).
	if (metadataExtra.scriptpath) {
		mutations.push({
			action: 'replace',
			name: 'QUARTO_R',
			value: path.dirname(metadataExtra.scriptpath),
		});
	}

	// We intentionally do NOT set DYLD_LIBRARY_PATH (macOS) or LD_LIBRARY_PATH
	// (Linux) here, even though the Ark kernel sets them. Those variables affect
	// dynamic linking for *every* program run in the terminal, not just R, and
	// can cause unrelated tools to load R's bundled copies of common libraries
	// (libcurl, libz, etc.). R's own launcher scripts (`R`/`Rscript`) already
	// configure their library paths, so the variables are unnecessary for R to
	// work from the terminal. This mirrors rig, which scopes DYLD_LIBRARY_PATH to
	// R's launcher script rather than exporting it to the shell. Ark needs the
	// variables because it is a compiled binary that loads libR directly,
	// bypassing the launcher scripts.

	return mutations;
}

/**
 * Whether `R` on the extension host's PATH resolves to the given R binary.
 *
 * @param binpath The path to an R binary.
 */
export function isROnPath(binpath: string): boolean {
	const found = which.sync('R', { nothrow: true });
	if (!found) {
		return false;
	}
	try {
		return fs.realpathSync(found) === fs.realpathSync(binpath);
	} catch {
		return false;
	}
}

/**
 * Apply mutations to a process environment, in place.
 *
 * Prepend and append concatenate directly: the mutation's value carries any
 * separator it needs.
 *
 * Mirrors applyToProcessEnvironment in environmentVariableCollection.ts, minus
 * the parts that don't apply here: we get a flat, already-filtered list from
 * getEnvironmentContributions, so there are no scopes, no per-variable mutator
 * stacks, and no Python activation filtering.
 *
 * @param env The environment to mutate.
 * @param mutations The mutations to apply.
 */
function applyMutationsToProcessEnv(
	env: NodeJS.ProcessEnv,
	mutations: readonly EnvVarMutation[],
	platform: NodeJS.Platform = process.platform
): void {
	for (const mutation of mutations) {
		const name = envVarName(env, mutation.name, platform);
		switch (mutation.action) {
			case 'replace':
				env[name] = mutation.value;
				break;
			case 'prepend':
				env[name] = mutation.value + (env[name] ?? '');
				break;
			case 'append':
				env[name] = (env[name] ?? '') + mutation.value;
				break;
			default: {
				const unhandled: never = mutation.action;
				LOGGER.error(`Unhandled environment variable action ${unhandled} for ${name}`);
				break;
			}
		}
	}
}

/**
 * The name under which an environment holds a variable.
 *
 * Windows environment variable names are case-insensitive, but a plain object
 * copy of process.env is not: the copy can hold `Path` while a contribution
 * names `PATH`. Writing the contributed spelling would hand the child both
 * names, and reading it would find nothing, so use the spelling the
 * environment already has.
 *
 * @param env The environment.
 * @param name The variable's name, in any case.
 * @param platform The platform. Defaults to the current platform.
 * @returns The name the environment uses, or `name` if it has no such variable.
 */
function envVarName(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform = process.platform): string {
	if (platform !== 'win32' || env[name] !== undefined) {
		return name;
	}
	const lower = name.toLowerCase();
	return Object.keys(env).find(key => key.toLowerCase() === lower) ?? name;
}

function toEnvVarAction(type: vscode.EnvironmentVariableMutatorType): EnvVarAction | undefined {
	switch (type) {
		case vscode.EnvironmentVariableMutatorType.Replace:
			return 'replace';
		case vscode.EnvironmentVariableMutatorType.Prepend:
			return 'prepend';
		case vscode.EnvironmentVariableMutatorType.Append:
			return 'append';
		default:
			return undefined;
	}
}

/**
 * The environment variable contributions of every extension, as mutations.
 *
 * These are what a terminal gets from core and a kernel gets from the
 * supervisor: RSTUDIO_PANDOC from positron-environment, PATH and QUARTO_R from
 * this extension, JUPYTER_PATH so Quarto can find the bundled ark kernel, plus
 * anything the user configured.
 *
 * KallichoreSession.ts does the same translation for kernels. It's a separate
 * implementation, so a change here is worth checking there and vice versa.
 *
 * @returns The contributed mutations, in no particular order.
 */
async function getContributedMutations(): Promise<EnvVarMutation[]> {
	// This process is spawned directly (no shell integration), like a kernel, so
	// request only contributions applied at process creation.
	const contributions = await positron.environment.getEnvironmentContributions(
		positron.EnvironmentContributionFilter.ProcessCreation);
	const mutations: EnvVarMutation[] = [];
	for (const [extensionId, actions] of Object.entries(contributions)) {
		for (const action of actions) {
			const mutationAction = toEnvVarAction(action.action);
			if (mutationAction === undefined) {
				LOGGER.warn(
					`Ignoring environment variable ${action.name} contributed by ${extensionId}: ` +
					`unknown action ${action.action}`
				);
				continue;
			}
			mutations.push({ action: mutationAction, name: action.name, value: action.value });
		}
	}
	return mutations;
}

/**
 * Environment variables read from the R console session and forwarded to the R
 * processes that run package tests: the "Test R Package in Terminal" task and
 * the test explorer's runner. The other package tasks do not get these. This is
 * the authoritative list; add to it here rather than at a call site.
 */
const FORWARDED_R_SESSION_ENV_VARS = [
	// https://github.com/posit-dev/positron/pull/2488
	// On macOS, a bare spawn() from the extension host has no LANG, so R falls
	// back to the C locale. This can cause spurious failure of locale-sensitive
	// tests. This only affects the test explorer and not the "Test R Package in
	// Terminal" command. However, it should be neutral-to-positive everywhere
	// and it's cleaner to always forward the same env vars.
	'LANG',
	// testthat gives up after this many failures. A user who raised the limit
	// in the console expects the same limit when Positron runs their tests.
	'TESTTHAT_MAX_FAILS',
];

/**
 * Read {@link FORWARDED_R_SESSION_ENV_VARS} from an R session.
 *
 * @param session The R session to read from. Defaults to the console session.
 * @returns The variables that are actually set in that session.
 */
export async function getForwardedSessionEnvVars(session?: RSession): Promise<EnvVar> {
	const envVars = await getEnvVars(FORWARDED_R_SESSION_ENV_VARS, session);
	// Sys.getenv() reports an unset variable as "", so drop empties rather than
	// passing an empty value along as if the user had set one.
	return Object.fromEntries(
		Object.entries(envVars).filter(([, value]) => value !== '')
	);
}

/**
 * How an R installation's environment is set up when its console starts,
 * beyond what Positron sets for every R: the modules to load, the script to
 * source, and the variables to set. The same shape as the setup parts of an
 * interpreter definition.
 */
export interface REnvironmentSetup {
	readonly modules?: string[];
	readonly startupScript?: string;
	readonly env?: Record<string, string>;
}

/**
 * The environment setup that an R installation's packager metadata asks for.
 * This matches what kernel-spec.ts does when the console starts: modules for
 * an R discovered in a module (not on Windows or macOS), and the module,
 * script, and library of an r-versions entry. Conda and Pixi are not covered.
 *
 * @param packagerMetadata The R installation's packager metadata, if any.
 * @param platform The platform. Defaults to the current platform.
 * @returns The setup, or undefined if there is nothing to set up.
 */
export function getPackagerEnvironmentSetup(
	packagerMetadata: PackagerMetadata | undefined,
	platform: NodeJS.Platform = process.platform
): REnvironmentSetup | undefined {
	if (!packagerMetadata) {
		return undefined;
	}
	if (isModuleMetadata(packagerMetadata)) {
		if (platform === 'win32' || platform === 'darwin' || packagerMetadata.modules.length === 0) {
			return undefined;
		}
		return { modules: packagerMetadata.modules };
	}
	if (isRVersionsMetadata(packagerMetadata)) {
		const { module, script, library } = packagerMetadata;
		if (!module && !script && !library) {
			return undefined;
		}
		return {
			...(module ? { modules: [module] } : {}),
			...(script ? { startupScript: script } : {}),
			...(library ? { env: { R_LIBS: library } } : {}),
		};
	}
	return undefined;
}

/**
 * Turn complete variable values into changes to a base environment. A value
 * that only adds to the start or end of the base value (as `module load` does
 * to PATH) becomes a prepend or append of the added part, so the change
 * layers onto other changes to the same variable. Mirrors getTerminalMutation
 * in the supervisor, which treats definitions this way for kernels.
 *
 * @param values The complete values, by name.
 * @param base The environment the values were computed from.
 * @param platform The platform. Defaults to the current platform.
 * @returns The changes.
 */
export function valuesToMutations(
	values: Record<string, string>,
	base: NodeJS.ProcessEnv,
	platform: NodeJS.Platform = process.platform
): EnvVarMutation[] {
	return Object.entries(values).map(([name, value]): EnvVarMutation => {
		const current = base[envVarName(base, name, platform)];
		if (current && value !== current && value.endsWith(current)) {
			return { name, value: value.slice(0, -current.length), action: 'prepend' };
		}
		if (current && value !== current && value.startsWith(current)) {
			return { name, value: value.slice(current.length), action: 'append' };
		}
		return { name, value, action: 'replace' };
	});
}

/**
 * Where the environment of an R runtime comes from. See
 * {@link getRuntimeEnvMutations}.
 */
export interface RuntimeEnvSources {
	/**
	 * Get the variables the runtime's interpreter definition sets, as complete
	 * values.
	 */
	getDefinitionEnv(): Promise<Record<string, string>>;

	/**
	 * Get the variables an environment setup sets, as complete values.
	 */
	resolveSetup(setup: REnvironmentSetup): Promise<Record<string, string>>;
}

/**
 * Get the environment variables that an R runtime's console gets from its
 * environment modules, startup script, r-versions library, and interpreter
 * definition, so that an R process Positron starts for that runtime can load
 * the shared libraries (and find the tools and packages) they provide, as the
 * console can.
 *
 * The console gets this environment when its kernel starts: from a startup
 * command for an R discovered in a module or listed in r-versions, and from
 * the supervisor for a runtime from the `interpreters.definitions` setting. A
 * definition can be a variant of an R discovered in a module, in which case
 * the console gets both. R tasks and the test runner start R some other way,
 * so they need it applied explicitly. It is not a global environment
 * contribution because it belongs to one runtime: applied to every process,
 * it would also reach kernels for other languages and other R installations.
 *
 * @param metadata The runtime's metadata.
 * @param sources Where to get the variables.
 * @param base The environment the variables are resolved from. Defaults to
 *   this process's environment.
 * @param platform The platform. Defaults to the current platform.
 * @returns The changes to make to `base`, the packager's setup first and the
 *   definition's on top.
 */
export async function getRuntimeEnvMutations(
	metadata: Pick<positron.LanguageRuntimeMetadata, 'interpreterDefinition' | 'extraRuntimeData'>,
	sources: RuntimeEnvSources,
	base: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform
): Promise<EnvVarMutation[]> {
	const mutations: EnvVarMutation[] = [];
	const extra = metadata.extraRuntimeData as RMetadataExtra | undefined;
	const setup = getPackagerEnvironmentSetup(extra?.packagerMetadata, platform);
	if (setup) {
		mutations.push(...valuesToMutations(await sources.resolveSetup(setup), base, platform));
	}
	// A definition's environment also covers its startup script and `env`.
	if (metadata.interpreterDefinition) {
		mutations.push(...valuesToMutations(await sources.getDefinitionEnv(), base, platform));
	}
	return mutations;
}

/**
 * The values that variables end up with when mutations are applied to an
 * environment.
 *
 * @param mutations The mutations.
 * @param base The environment to apply them to.
 * @param platform The platform. Defaults to the current platform.
 * @returns The final value of each variable the mutations change, under the
 *   name `base` uses for it.
 */
export function resolveMutatedValues(
	mutations: readonly EnvVarMutation[],
	base: NodeJS.ProcessEnv,
	platform: NodeJS.Platform = process.platform
): Record<string, string> {
	const env = { ...base };
	applyMutationsToProcessEnv(env, mutations, platform);
	const values: Record<string, string> = {};
	for (const mutation of mutations) {
		const name = envVarName(env, mutation.name, platform);
		values[name] = env[name] ?? '';
	}
	return values;
}

/**
 * Packager environments resolved for R sessions, by session ID. Resolving one
 * starts a shell that loads modules or sources a script, so it is done once
 * per session. (The supervisor keeps definition environments itself.)
 */
const packagerEnvs = new Map<string, Promise<Record<string, string>>>();

/**
 * Get the environment variables that an R session's console gets from its
 * modules, startup script, r-versions library, and interpreter definition.
 * See {@link getRuntimeEnvMutations}.
 *
 * @param session The R session.
 * @returns The changes to make to the environment of this process. None if
 *   they cannot be determined; the failure is logged.
 */
async function getSessionEnvMutations(session: RSession): Promise<EnvVarMutation[]> {
	const sessionId = session.metadata.sessionId;
	try {
		return await getRuntimeEnvMutations(session.runtimeMetadata, {
			getDefinitionEnv: async () => (await supervisorApi()).getInterpreterDefinitionEnv(session),
			resolveSetup: setup => {
				let resolved = packagerEnvs.get(sessionId);
				if (!resolved) {
					resolved = supervisorApi().then(api => api.resolveEnvironmentSetup(setup));
					packagerEnvs.set(sessionId, resolved);
					// Try again next time rather than keep a failure.
					resolved.catch(() => packagerEnvs.delete(sessionId));
				}
				return resolved;
			},
		});
	} catch (err) {
		LOGGER.warn(`Could not get the environment of R session ${sessionId}'s interpreter: ${err}`);
		return [];
	}
}

/**
 * Get the environment variables that the R session's console gets from its
 * modules, startup script, r-versions library, and interpreter definition, as
 * final values, for R processes that Positron starts in a terminal, such as R
 * tasks.
 *
 * @param session The R session. Defaults to the last started session.
 * @returns The variables, by name.
 */
export async function getRuntimeEnvVars(
	session: RSession | undefined = RSessionManager.instance.getLastSession()
): Promise<Record<string, string>> {
	if (!session) {
		return {};
	}
	return resolveMutatedValues(await getSessionEnvMutations(session), process.env);
}

/**
 * Build the environment for an R process that Positron launches outside of a
 * terminal, such as the test explorer's test runner.
 *
 * A terminal (and therefore an R package task) gets the contributed environment
 * from core, and a kernel gets it from the supervisor. A directly spawned
 * process gets nothing, so we assemble the same layers here: the extension host
 * environment, the contributions, the environment of the R runtime's modules,
 * startup script, and interpreter definition, and the variables that come
 * from the R console session itself.
 *
 * @param session The R session whose R the process runs. Defaults to the last
 *   started session.
 * @returns The environment to spawn with.
 */
export async function buildRProcessEnv(
	session: RSession | undefined = RSessionManager.instance.getLastSession()
): Promise<NodeJS.ProcessEnv> {
	const env: NodeJS.ProcessEnv = { ...process.env };

	applyMutationsToProcessEnv(env, await getContributedMutations());

	// The interpreter's own environment goes on top of the contributions, as
	// in the kernel: there, the supervisor applies a definition's variables
	// after the contributions, and a startup command runs in the environment
	// they produce.
	if (session) {
		applyMutationsToProcessEnv(env, await getSessionEnvMutations(session));
	}

	Object.assign(
		env,
		await getForwardedSessionEnvVars(),
		await prepCliEnvVars()
	);

	return env;
}
