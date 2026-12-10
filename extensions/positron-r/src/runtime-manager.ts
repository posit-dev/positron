/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as positron from 'positron';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as semver from 'semver';
import { RBinary, currentRBinary, currentRInstallation, discoverRInstallationsForRecommendation, discoveredStartupBehavior, getRDiscoveryRootSignature, listedRBinary, looksLikeRProject, makeMetadata, rDefinitionOnlyRuntimes, registerModuleRuntimeWithApi, rFullSearchTriggers, rPixiRuntimeDiscoverer, rRuntimeDiscoverer } from './provider';
import { PackagerMetadata, RInstallation, RMetadataExtra, ReasonDiscovered, friendlyReason, isModuleMetadata, isRVersionsMetadata } from './r-installation';
import { RSession, createJupyterKernelExtra } from './session';
import { createJupyterKernelSpec } from './kernel-spec';
import { LOGGER, supervisorApi } from './extension';
import { POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY } from './constants';
import { DefaultInterpreter, getDefaultInterpreter, interpreterDefinitionPathFor, isDefinitionsOnlyDiscovery } from './interpreter-settings.js';
import { getEnvironmentModulesApi, resolveModuleBinary } from './provider-module.js';
import { packagerMetadataForPath } from './packager-detection.js';
import { rVersionsMetadataForPath } from './provider-rversions.js';
import { setupArkJupyterKernel } from './kernel';
import { getRTerminalEnvironmentMutations, isROnPath } from './r-process-environment';
import { RSessionManager } from './session-manager';
import { choosePinnedR, chooseStartupR, firstListedR, InFlightLookup, listedRPath } from './startup-choice.js';
import { arePathsSameFile, followLink } from './path-utils.js';
import { RigProject, isInRigProject, matchesRMinor, readRigProject, rigEnvironment } from './rig-project.js';
import { rigWorkspaceRoot } from './workspace-root.js';

/**
 * Whether the R binary at a path is the current R. The current R's path has
 * its symlinks followed, and a path from a setting often doesn't, such as
 * `/usr/local/bin/R` from CRAN's installer, so compare the files.
 *
 * @param curBin The current R binary, if there is one.
 * @param binpath The path to the R binary.
 */
function isCurrentR(curBin: RBinary | undefined, binpath: string): boolean {
	return curBin !== undefined && arePathsSameFile(curBin.path, binpath);
}

/**
 * Extract the list of environment modules to load from an R installation's
 * packager metadata, if it is module-based. Module-discovered installations
 * carry the full list of modules; r-versions entries with a `Module:` field
 * carry a single module.
 *
 * @param packagerMetadata The packager metadata to inspect.
 * @returns The modules to load, or an empty array if not module-based.
 */
function getModulesFromMetadata(packagerMetadata: PackagerMetadata | undefined): string[] {
	if (!packagerMetadata) {
		return [];
	}
	if (isModuleMetadata(packagerMetadata)) {
		return packagerMetadata.modules;
	}
	if (isRVersionsMetadata(packagerMetadata) && packagerMetadata.module) {
		return [packagerMetadata.module];
	}
	return [];
}

/**
 * Whether `positron.r.interpreters.default` names an environment module.
 */
async function isModulePinned(): Promise<boolean> {
	return (await getDefaultInterpreter())?.kind === 'module';
}

/**
 * Where `positron.r.interpreters.default` is set, for the log: undefined if
 * it isn't set. The extension API has no `policyValue`: a value a policy or
 * `POSITRON_ENFORCED_SETTINGS` on Posit Workbench enforces arrives as
 * `defaultValue`, since the setting's own default is null.
 */
function defaultRSource(): string | undefined {
	const inspected = vscode.workspace.getConfiguration().inspect<string>(POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY);
	const isSet = (value: string | undefined) => typeof value === 'string' && value !== '';
	if (isSet(inspected?.defaultValue)) {
		return `enforced by an administrator as '${inspected?.defaultValue}'`;
	}
	const value = inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue;
	return isSet(value) ? `set to '${value}'` : undefined;
}

export class RRuntimeManager implements positron.LanguageRuntimeManager {

	private readonly onDidDiscoverRuntimeEmitter = new vscode.EventEmitter<positron.LanguageRuntimeMetadata>();
	private readonly _onDidCompleteDiscoveryEmitter = new vscode.EventEmitter<void>();

	/** Whether R runtime discovery has completed */
	private _discoveryComplete = false;

	/** The number of R runtimes discovered */
	private _discoveredRuntimeCount = 0;

	/** The R and setting source last logged as the rig project's R winning over the pin. */
	private _loggedRigPrecedence: string | undefined;

	/**
	 * The names of the environment variables most recently applied to the
	 * terminal environment collection from a module-based interpreter. Tracked
	 * so they can be removed when the active interpreter changes (or the feature
	 * is disabled), rather than clearing the whole collection, which also holds
	 * QUARTO_R and JUPYTER_PATH.
	 */
	private _appliedModuleEnvKeys = new Set<string>();

	/**
	 * The pinned R lookup that is running. The pinned check and the
	 * recommendation share it when Positron asks for both at once.
	 */
	private readonly _pinnedRLookup = new InFlightLookup<string | undefined, RInstallation | undefined>();

	/**
	 * The lookup of the R the workspace's rig project names that is running.
	 * The pinned check and the recommendation share it.
	 */
	private readonly _rigProjectRLookup = new InFlightLookup<string | undefined, RInstallation | undefined>();

	/**
	 * Each pinned module's R, looked up once per session, since each lookup
	 * runs shells that load the module. Failed lookups are dropped so they are
	 * retried. Cleared when the module settings change.
	 */
	private readonly _moduleRBinaries = new Map<string, Promise<RBinary>>();

	/** The pinned modules that failed to load and that the user was told about. */
	private readonly _reportedModuleFailures = new Set<string>();

	/**
	 * Positron uses the recommendation when it needs an R runtime, but must
	 * not save it as the workspace's default: whether R starts right away is
	 * decided again in the open folder every time it opens.
	 */
	readonly recommendationIsProjectDefault = false;

	/**
	 * When discovery is limited to definitions and no defined R is pinned,
	 * R recommends nothing and Positron picks the first defined R.
	 */
	readonly defersToFirstDefinition = true;

	constructor(private readonly _context: vscode.ExtensionContext) {
		this.onDidDiscoverRuntime = this.onDidDiscoverRuntimeEmitter.event;
		this.onDidCompleteDiscovery = this._onDidCompleteDiscoveryEmitter.event;

		// Keep the contributed terminal environment in sync with the active R
		// console. Creating or restoring a session updates it (see
		// createSession/restoreSession); this handles the case where the user
		// switches the foreground session between R consoles that are already
		// running different R versions, so a newly launched terminal matches the
		// console the user is currently working in. We ride the session
		// manager's console-activation event rather than the raw foreground
		// event so this inherits its console-only filtering and change
		// deduplication (notebook sessions must not drive the terminal
		// environment). When multiple R consoles exist, the most recently
		// focused one wins; this ambiguity is expected
		// (https://github.com/posit-dev/positron/issues/7403).
		this._context.subscriptions.push(
			RSessionManager.instance.onDidActivateConsoleSession((session) => {
				this.updateEnvironment(session.runtimeMetadata);
			}),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('positron.environmentModules')) {
					this._moduleRBinaries.clear();
				}
			})
		);
	}

	/**
	 * An event that fires when a new R language runtime is discovered.
	 */
	onDidDiscoverRuntime: vscode.Event<positron.LanguageRuntimeMetadata>;

	/**
	 * An event that fires when R runtime discovery has completed.
	 */
	onDidCompleteDiscovery: vscode.Event<void>;

	/**
	 * Whether R runtime discovery has completed.
	 */
	get isDiscoveryComplete(): boolean {
		return this._discoveryComplete;
	}

	/**
	 * The number of R runtimes discovered.
	 */
	get discoveredRuntimeCount(): number {
		return this._discoveredRuntimeCount;
	}

	async *discoverAllRuntimes(): AsyncGenerator<positron.LanguageRuntimeMetadata> {
		// Wrap the discoverer to track completion
		const discoveredPaths = new Set<string>();
		try {
			// When discovery is limited to definitions, skip all other discovery.
			const discoverer = isDefinitionsOnlyDiscovery() ? [] : rRuntimeDiscoverer();
			for await (const runtime of discoverer) {
				this._discoveredRuntimeCount++;
				discoveredPaths.add(runtime.runtimePath);
				yield runtime;
			}
			// Interpreters named in interpreters.definitions that discovery missed
			for await (const runtime of rDefinitionOnlyRuntimes(discoveredPaths)) {
				this._discoveredRuntimeCount++;
				yield runtime;
			}
		} finally {
			this._discoveryComplete = true;
			this._onDidCompleteDiscoveryEmitter.fire();
		}
	}

	registerLanguageRuntime(runtime: positron.LanguageRuntimeMetadata): void {
		this.onDidDiscoverRuntimeEmitter.fire(runtime);
	}

	/**
	 * Register the R installations in the open workspace folders' Pixi
	 * environments, outside the discovery pass.
	 *
	 * Pixi runtimes are workspace-scoped and never cached, so when a warm
	 * discovery cache lets Positron skip `discoverAllRuntimes()`, nothing else
	 * registers them. Scanning just the Pixi environments keeps the discovery
	 * root signature machine-global. When a full pass runs too, registering a
	 * runtime it already registered is a no-op.
	 */
	async registerPixiRuntimes(): Promise<void> {
		// When discovery is limited to definitions, skip all other discovery.
		if (isDefinitionsOnlyDiscovery()) {
			return;
		}
		try {
			for await (const runtime of rPixiRuntimeDiscoverer()) {
				this.registerLanguageRuntime(runtime);
			}
		} catch (err) {
			LOGGER.error(`Failed to register Pixi R runtimes: ${err}`);
		}
	}

	/**
	 * Snapshot the directories this extension scans for R installations. Used
	 * by Positron to detect newly-installed R interpreters between startups
	 * without having to rerun a full discovery pass. See
	 * `getRDiscoveryRootSignature` for the source list and what's excluded.
	 */
	async getDiscoveryRootSignature(): Promise<positron.RuntimeRootSignature> {
		return getRDiscoveryRootSignature();
	}

	async recommendedWorkspaceRuntime(afterDiscovery?: boolean): Promise<positron.LanguageRuntimeMetadata | undefined> {
		// When discovery is limited to definitions, nothing outside them is
		// recommended. A pin is only found when it is one of them. After
		// discovery, without a defined pin, R answers nothing and Positron
		// picks the first defined R. Otherwise, a pinned module is never
		// replaced by another R.

		// Decide here, in the folder that's open now, whether R starts right
		// away: Positron never caches the recommendation. The search's records
		// are cached and shared by every folder.
		try {
			if (afterDiscovery) {
				return await this.recommendationAfterDiscovery(
					await this.rigProjectStartupR() ?? await this.pinnedRInstallation());
			}
			const pinOnly = isDefinitionsOnlyDiscovery() || await isModulePinned();
			const projectLookup = this.rigProjectStartupR();
			// Look up the pin only if `chooseStartupR` asks: it doesn't when
			// the project's R wins, and a module pin's lookup can be slow or
			// fail.
			let pinnedLookup: Promise<RInstallation | undefined> | undefined;
			const choice = await chooseStartupR({
				projectR: () => projectLookup,
				pinnedR: () => pinnedLookup ??= this.pinnedRInstallation(),
				manualStartup: vscode.workspace.getConfiguration('interpreters', { languageId: 'r' }).get<string>('startupBehavior') === 'manual',
				pinOnly,
				looksLikeRProject,
				currentR: currentRInstallation,
				fullSearchTriggers: rFullSearchTriggers,
				fullSearch: discoverRInstallationsForRecommendation,
			});
			if (!choice) {
				return undefined;
			}
			const project = await projectLookup;
			const pinned = choice.installation === project ? undefined : await pinnedLookup;
			const which = choice.installation === project ? `R ${project.version}, which the rig project needs,` :
				choice.installation === pinned ? `the pinned R ${pinned.version}` : `R ${choice.installation.version}`;
			const when = choice.startupBehavior === 'implicit' ? 'when R is needed' :
				choice.installation === project ? 'right away, because the folder is a rig project' :
					'right away, because the folder looks like an R project';
			LOGGER.info(`[recommendedWorkspaceRuntime] Recommending ${which} at ${choice.installation.binpath} to start ${when}`);
			return await makeMetadata(choice.installation, choice.startupBehavior as positron.LanguageRuntimeStartupBehavior);
		} catch (err) {
			// Positron asks every language at once and waits for all of them,
			// so a throw here would lose every language's recommendation.
			LOGGER.error(`[recommendedWorkspaceRuntime] Failed to recommend an R runtime: ${err}`);
			return undefined;
		}
	}

	/**
	 * R's recommendation when Positron asks again after discovery, which it
	 * does when R has no recommendation yet: either a console had already
	 * started, so Positron didn't ask before discovery, or R recommended
	 * nothing then. The answer is the R the rig project needs, or the pinned
	 * R, or else the R the search lists first among the Rs Positron has
	 * registered. Either starts when R is
	 * needed. When discovery is limited to definitions and no defined R is
	 * pinned, there is no answer: Positron picks the first defined R, with the
	 * same rules it uses to register them (see `defersToFirstDefinition`). Doesn't search: discovery, or the
	 * discovery cache, has registered every R by now.
	 *
	 * @param pinned The R the rig project needs, or else the pinned R, if it
	 *   can start here.
	 */
	private async recommendationAfterDiscovery(pinned: RInstallation | undefined): Promise<positron.LanguageRuntimeMetadata | undefined> {
		const implicit = positron.LanguageRuntimeStartupBehavior.Implicit;
		if (pinned) {
			LOGGER.info(`[recommendedWorkspaceRuntime] Recommending the ${pinned.reasonDiscovered?.includes(ReasonDiscovered.rigProject) ? 'rig project\'s' : 'pinned'} R ${pinned.version} at ${pinned.binpath} to start when R is needed`);
			return makeMetadata(pinned, implicit);
		}
		// Under definitionsOnly a pinned module is ignored, so this comes first.
		if (isDefinitionsOnlyDiscovery() || await isModulePinned()) {
			return undefined;
		}
		const registered = (await positron.runtime.getRegisteredRuntimes())
			.filter(runtime => runtime.languageId === 'r')
			.filter(runtime => !runtime.interpreterDefinition)
			.map(metadata => {
				// Another extension can register an R runtime without R's extra data.
				const extra = metadata.extraRuntimeData as RMetadataExtra | undefined;
				return {
					metadata,
					usable: true,
					current: extra?.current === true,
					arch: extra?.arch ?? '',
					semVersion: semver.coerce(metadata.languageVersion) ?? new semver.SemVer('0.0.0'),
				};
			});
		const first = firstListedR(registered);
		if (!first) {
			return undefined;
		}
		LOGGER.info(`[recommendedWorkspaceRuntime] Recommending R ${first.metadata.languageVersion} at ${first.metadata.runtimePath} to start when R is needed`);
		return { ...first.metadata, startupBehavior: implicit };
	}

	/**
	 * The R the workspace's rig project needs, or else the R that
	 * `positron.r.interpreters.default` names, with `implicit` startup
	 * behavior. Positron writes it over the workspace's affiliated R. The rig
	 * project's R comes first: with another minor version of R, rig keeps the
	 * project library off. Its picker info carries a recommendation reason,
	 * so Positron says the project needs it.
	 */
	async pinnedWorkspaceRuntime(): Promise<positron.LanguageRuntimeMetadata | undefined> {
		const project = await this.rigProjectStartupR();
		if (project) {
			LOGGER.info(`[pinnedWorkspaceRuntime] R ${project.version} at ${project.binpath} is needed by the rig project in this workspace`);
			return makeMetadata(project, positron.LanguageRuntimeStartupBehavior.Implicit);
		}
		const inst = await this.pinnedRInstallation();
		if (!inst) {
			return undefined;
		}
		LOGGER.info(`[pinnedWorkspaceRuntime] R ${inst.version} at ${inst.binpath} is pinned by '${POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY}'`);
		return makeMetadata(inst, positron.LanguageRuntimeStartupBehavior.Implicit);
	}

	/**
	 * The runtime for the R the workspace's rig project needs, registered so
	 * it can be selected, or undefined if the workspace isn't a synced rig
	 * project or that R can't start here.
	 *
	 * When discovery is limited to definitions, Positron registers only the
	 * variants that `interpreters.definitions` creates for an R, so this
	 * returns the variant of the first definition for that R, as startup does.
	 */
	async rigProjectRuntime(): Promise<positron.LanguageRuntimeMetadata | undefined> {
		const inst = await this.rigProjectRInstallation();
		if (!inst) {
			return undefined;
		}
		const metadata = await makeMetadata(inst, positron.LanguageRuntimeStartupBehavior.Implicit);
		this.registerLanguageRuntime(metadata);
		if (!isDefinitionsOnlyDiscovery()) {
			return metadata;
		}
		// Variants keep their base's runtimePath, and Positron registers a
		// base's variants in the order of their definitions.
		const variant = (await positron.runtime.getRegisteredRuntimes()).find(runtime =>
			runtime.languageId === 'r' &&
			runtime.interpreterDefinition !== undefined &&
			arePathsSameFile(runtime.runtimePath, metadata.runtimePath));
		if (!variant) {
			LOGGER.warn(`[rigProject] No interpreters.definitions entry is registered for R at ${metadata.runtimePath}, and discovery is limited to them`);
		}
		return variant;
	}

	/**
	 * The synced rig project in the first workspace folder, if any.
	 */
	private async rigProject(): Promise<RigProject | undefined> {
		const root = rigWorkspaceRoot();
		if (!root) {
			return undefined;
		}
		return readRigProject(root, message => LOGGER.warn(`[rigProject] ${message}`));
	}

	/**
	 * The R the workspace's rig project needs, for choosing which R starts.
	 * It takes precedence over `positron.r.interpreters.default`, even an
	 * enforced one: the project's config is more specific. The log says so,
	 * to make clear why this R started.
	 */
	private async rigProjectStartupR(): Promise<RInstallation | undefined> {
		const inst = await this.rigProjectRInstallation();
		const source = inst && defaultRSource();
		if (!inst || !source) {
			return inst;
		}
		// Startup asks for this R several times, so log each precedence once,
		// and not when the setting names the same R.
		const pinnedPath = vscode.workspace.getConfiguration().get<string>(POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY)?.trim();
		const key = `${inst.binpath}\0${source}`;
		if (key !== this._loggedRigPrecedence && !(pinnedPath && arePathsSameFile(pinnedPath, inst.binpath))) {
			this._loggedRigPrecedence = key;
			LOGGER.info(`[rigProject] R ${inst.version} at ${inst.binpath}, which the rig project's .rvenv/rvenv.cfg names, takes precedence over '${POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY}', which is ${source}`);
		}
		return inst;
	}

	/**
	 * The R installation that the workspace's rig project names in
	 * `.rvenv/rvenv.cfg`, if that R can start here.
	 */
	async rigProjectRInstallation(): Promise<RInstallation | undefined> {
		const project = await this.rigProject();
		return this._rigProjectRLookup.run(project?.rBinary, async () => {
			if (!project) {
				return undefined;
			}
			const inst = await this.lookUpRByPath(project.rBinary, ReasonDiscovered.rigProject, `the rig project's .rvenv/rvenv.cfg`);
			if (inst && !matchesRMinor(inst.version, project.rMinor)) {
				LOGGER.warn(`[rigProject] .rvenv/rvenv.cfg says the project needs R ${project.rMinor}, but R at ${inst.binpath} is R ${inst.version}. Using it anyway, as rig's own wrappers do. Run \`rig proj sync\` to update the project.`);
			}
			return inst;
		});
	}

	/**
	 * The R installation that `positron.r.interpreters.default` names, if that
	 * R can start here. See `choosePinnedR()`.
	 */
	private async pinnedRInstallation(): Promise<RInstallation | undefined> {
		const pin = await getDefaultInterpreter();
		const key = pin && (pin.kind === 'module' ? `module:${pin.module}` : pin.path);
		return this._pinnedRLookup.run(key, () => this.lookUpPinnedR(pin));
	}

	/**
	 * Looks up the pinned R installation. Use `pinnedRInstallation()`, which
	 * shares a lookup that is running.
	 *
	 * @param pin The resolved value of `positron.r.interpreters.default`.
	 */
	private async lookUpPinnedR(pin: DefaultInterpreter | undefined): Promise<RInstallation | undefined> {
		const definitionsOnly = isDefinitionsOnlyDiscovery();
		if (pin?.kind === 'module') {
			if (definitionsOnly) {
				LOGGER.info(`[pinnedRInstallation] Ignoring module '${pin.module}' from '${POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY}' because discovery is limited to interpreters.definitions`);
				return undefined;
			}
			return this.lookUpModulePinnedR(pin.module);
		}
		return this.lookUpRByPath(pin?.path, ReasonDiscovered.userSetting, `'${POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY}'`);
	}

	/**
	 * Builds the R installation at a path that a setting or a file names, if
	 * that R can start here. See `choosePinnedR()`.
	 *
	 * @param binpath The path to the R binary, or undefined if none is named.
	 * @param reason How the path was found, saved with the installation.
	 * @param source Where the path comes from, for the log.
	 */
	private async lookUpRByPath(binpath: string | undefined, reason: ReasonDiscovered, source: string): Promise<RInstallation | undefined> {
		const definitionsOnly = isDefinitionsOnlyDiscovery();
		return choosePinnedR<RInstallation, PackagerMetadata>({
			definitionsOnly,
			pinnedPath: binpath,
			definedPath: definedBinpath => {
				const defined = interpreterDefinitionPathFor(definedBinpath);
				if (!defined) {
					LOGGER.info(`[pinnedRInstallation] Path from ${source} is not in interpreters.definitions, and discovery is limited to it: ${definedBinpath}`);
				}
				return defined;
			},
			exists: existingBinpath => {
				const found = fs.existsSync(existingBinpath);
				if (!found) {
					LOGGER.warn(`[pinnedRInstallation] Path from ${source} does not exist: ${existingBinpath}`);
				}
				return found;
			},
			currentRPath: async () => (await currentRBinary())?.path,
			isSameFile: arePathsSameFile,
			followLink,
			packagerMetadataForPath,
			listedRBinary,
			rVersionsMetadataForPath,
			install: ({ binpath: installBinpath, current, packagerMetadata }) => {
				const inst = new RInstallation(installBinpath, current, [reason], packagerMetadata);
				if (!inst.usable) {
					LOGGER.info(`[pinnedRInstallation] R at ${installBinpath} from ${source} is not usable. Reason: ${friendlyReason(inst.reasonRejected)}`);
				}
				return inst;
			},
		});
	}

	/**
	 * Looks up the R that a pinned environment module provides.
	 *
	 * @param name The module environment or module from `positron.r.interpreters.default`.
	 */
	private async lookUpModulePinnedR(name: string): Promise<RInstallation | undefined> {
		let lookup = this._moduleRBinaries.get(name);
		if (!lookup) {
			lookup = resolveModuleBinary(name);
			this._moduleRBinaries.set(name, lookup);
		}
		let rbin: RBinary;
		try {
			rbin = await lookup;
		} catch (err) {
			this._moduleRBinaries.delete(name);
			LOGGER.error(`[pinnedRInstallation] No R starts, since the module '${name}' from '${POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY}' could not be loaded: ${err}`);
			this.reportModuleFailure(name);
			return undefined;
		}
		const currentPath = (await currentRBinary())?.path;
		const current = currentPath !== undefined && arePathsSameFile(currentPath, rbin.path);
		const inst = new RInstallation(rbin.path, current, rbin.reasons, rbin.packagerMetadata);
		if (!inst.usable) {
			LOGGER.info(`[pinnedRInstallation] R at ${rbin.path} from module '${name}' is not usable. Reason: ${friendlyReason(inst.reasonRejected)}`);
			return undefined;
		}
		return inst;
	}

	/**
	 * Tells the user, once per module, that the pinned module's R didn't start
	 * because the module could not be loaded.
	 *
	 * @param name The module environment or module from `positron.r.interpreters.default`.
	 */
	private async reportModuleFailure(name: string): Promise<void> {
		if (this._reportedModuleFailures.has(name)) {
			return;
		}
		this._reportedModuleFailures.add(name);
		const showLog = vscode.l10n.t('Show Log');
		const openSetting = vscode.l10n.t('Open Setting');
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('The R from environment module \'{0}\' in settings did not start because the module could not be loaded.', name),
			showLog,
			openSetting);
		if (choice === showLog) {
			LOGGER.show();
		} else if (choice === openSetting) {
			await vscode.commands.executeCommand('workbench.action.openSettings', `@id:${POSITRON_R_INTERPRETERS_DEFAULT_SETTING_KEY}`);
		}
	}

	async createSession(
		runtimeMetadata: positron.LanguageRuntimeMetadata,
		sessionMetadata: positron.RuntimeSessionMetadata): Promise<positron.LanguageRuntimeSession> {

		// When creating a session, we need to create a kernel spec and extra
		// data
		const metadataExtra = runtimeMetadata.extraRuntimeData as RMetadataExtra;
		const kernelExtra = createJupyterKernelExtra();
		const kernelSpec = await createJupyterKernelSpec(
			metadataExtra.homepath,
			runtimeMetadata.runtimeName,
			sessionMetadata.sessionMode,
			{
				rBinaryPath: metadataExtra.binpath,
				rArchitecture: metadataExtra.arch,
				packagerMetadata: metadataExtra.packagerMetadata,
				extraEnv: await this.rigEnvironmentFor(metadataExtra.binpath, sessionMetadata),
			});
		const session = new RSession(runtimeMetadata,
			sessionMetadata,
			kernelSpec,
			kernelExtra);

		// Update environment variables for the session
		this.updateEnvironment(runtimeMetadata);

		return Promise.resolve(session);
	}

	/**
	 * The environment variables rig's `.rvenv/bin/R` wrapper sets, if the
	 * workspace is a rig project, the session works in the project, and the
	 * session's R is the R the project names. Another R gets none: its minor
	 * version may not match the project library. A session for a notebook in
	 * another folder gets none either, so it keeps the site library and
	 * doesn't install packages into this project.
	 *
	 * @param binpath The session's R binary.
	 * @param sessionMetadata The session's metadata, for its notebook.
	 */
	private async rigEnvironmentFor(binpath: string | undefined, sessionMetadata: positron.RuntimeSessionMetadata): Promise<Record<string, string> | undefined> {
		const project = await this.rigProject();
		if (!project || !binpath || !arePathsSameFile(project.rBinary, binpath)) {
			return undefined;
		}
		const notebookUri = sessionMetadata.notebookUri;
		const notebook = notebookUri && {
			path: notebookUri.scheme === 'file' ? notebookUri.fsPath : undefined,
			workingDirectory: sessionMetadata.workingDirectory,
		};
		if (!isInRigProject(project.root, notebook)) {
			LOGGER.info(`[createSession] Not setting rig's project environment: the session is outside the project at ${project.root}`);
			return undefined;
		}
		LOGGER.info(`[createSession] Setting rig's project environment for R at ${binpath}`);
		return rigEnvironment(project.root);
	}

	/**
	 * Update the contributed terminal environment variables for a given R
	 * runtime metadata.
	 *
	 * @param metadata The R runtime metadata
	 */
	updateEnvironment(metadata: positron.LanguageRuntimeMetadata) {
		const collection = this._context.environmentVariableCollection;

		const metadataExtra = metadata.extraRuntimeData as RMetadataExtra;
		if (!metadataExtra) {
			return;
		}

		// Contribute environment variables so that terminals launched from
		// Positron use the same R installation as the active console (PATH,
		// QUARTO_R). This ensures that extensions which start R in a
		// terminal (Quarto Preview, Shiny Run App, etc.) run against the R the
		// user selected. Apply at both process creation and shell integration so
		// the variables are present however the terminal resolves them.
		const options = { applyAtProcessCreation: true, applyAtShellIntegration: true };
		const mutations = getRTerminalEnvironmentMutations(metadataExtra, isROnPath(metadataExtra.binpath));
		// Drop a PATH entry left by a previously active R.
		if (!mutations.some(mutation => mutation.name === 'PATH')) {
			collection.delete('PATH');
		}
		for (const mutation of mutations) {
			// Skip variables that already hold the desired value, to avoid
			// needlessly marking open terminals as stale.
			if (collection.get(mutation.name)?.value === mutation.value) {
				continue;
			}
			switch (mutation.action) {
				case 'replace':
					collection.replace(mutation.name, mutation.value, options);
					break;
				case 'prepend':
					collection.prepend(mutation.name, mutation.value, options);
					break;
				case 'append':
					collection.append(mutation.name, mutation.value, options);
					break;
			}
			LOGGER.debug(`Updated terminal environment variable ${mutation.name} (${mutation.action}) to ${mutation.value}`);
		}

		// Update the ark Jupyter kernel spec with this R's environment.
		// This ensures that when Quarto launches ark via Jupyter, it will use
		// the same R installation as the active Positron console.
		if (metadataExtra.homepath) {
			setupArkJupyterKernel(this._context, metadataExtra.homepath);
		}

		// If this R comes from an environment module, capture the environment
		// variables the module sets and apply them to terminals so tools launched
		// there (Shiny, Quarto preview, etc.) use the same R as the console. This
		// runs asynchronously since it involves launching a shell; the terminal
		// environment collection persists and open terminals get a relaunch
		// indicator when it changes.
		void this.applyModuleTerminalEnvironment(collection, metadataExtra.packagerMetadata);
	}

	/**
	 * Capture and apply the environment variables contributed by a module-based
	 * interpreter to the terminal environment collection. Removes any variables
	 * applied for a previous interpreter first, and is a no-op (beyond that
	 * cleanup) when the feature is disabled or the interpreter is not
	 * module-based.
	 *
	 * @param collection The terminal environment variable collection to mutate.
	 * @param packagerMetadata The active interpreter's packager metadata, if any.
	 */
	private async applyModuleTerminalEnvironment(
		collection: vscode.EnvironmentVariableCollection,
		packagerMetadata: PackagerMetadata | undefined
	): Promise<void> {
		// Remove any variables applied for a previously-active interpreter. The
		// collection is keyed by variable name, so a stale variable no longer set
		// by the new interpreter would otherwise linger.
		for (const key of this._appliedModuleEnvKeys) {
			collection.delete(key);
		}
		this._appliedModuleEnvKeys.clear();
		collection.description = undefined;

		// Environment modules are only supported on Linux.
		if (process.platform !== 'linux') {
			return;
		}

		// Respect the setting that guards this behavior.
		const applyToTerminals = vscode.workspace
			.getConfiguration('positron.environmentModules')
			.get<boolean>('applyToTerminals', true);
		if (!applyToTerminals) {
			return;
		}

		const modules = getModulesFromMetadata(packagerMetadata);
		if (modules.length === 0) {
			return;
		}

		const api = await getEnvironmentModulesApi();
		if (!api) {
			return;
		}

		let captured;
		try {
			captured = await api.captureEnvironmentVariables(modules);
		} catch (error) {
			LOGGER.warn(`Failed to capture module environment for terminals: ${error}`);
			return;
		}

		// Apply these only via shell integration, not at process creation. The
		// supervisor reads terminal environment contributions and applies them to
		// kernel processes; if these were applied at process creation they would
		// be layered on top of the `module load` startup command the kernel
		// already runs, double-applying the module environment (and leaking this
		// R interpreter's module environment into other-language kernels). Kernels
		// get their module environment from the startup command instead; these
		// contributions are for interactive terminals only. See
		// getEnvironmentContributions in mainThreadEnvironment.ts: callers that
		// spawn processes pass the ProcessCreation filter to skip these mutators.
		const options = { applyAtProcessCreation: false, applyAtShellIntegration: true };
		for (const v of captured) {
			switch (v.action) {
				case 'prepend':
					collection.prepend(v.name, v.value, options);
					break;
				case 'append':
					collection.append(v.name, v.value, options);
					break;
				default:
					collection.replace(v.name, v.value, options);
					break;
			}
			this._appliedModuleEnvKeys.add(v.name);
		}

		if (captured.length > 0) {
			collection.description = vscode.l10n.t(
				'Environment from modules: {0}', modules.join(', ')
			);
			LOGGER.info(
				`Applied ${captured.length} module environment variable(s) to terminals ` +
				`for modules [${modules.join(', ')}]: ${captured.map(v => v.name).join(', ')}`
			);
		}
	}

	async validateMetadata(metadata: positron.LanguageRuntimeMetadata): Promise<positron.LanguageRuntimeMetadata> {
		const metadataExtra = metadata.extraRuntimeData as RMetadataExtra;

		// Validate that the metadata has all of the extra data we need
		if (!metadataExtra) {
			throw new Error('R metadata is missing extra fields needed for validation');
		}
		if (!metadataExtra.homepath) {
			throw new Error('R metadata is missing home path');
		}
		if (!metadataExtra.binpath) {
			throw new Error('R metadata is missing bin path');
		}
		// metadataExtra.scriptpath may not exist yet and will be constructed via makeMetadata.

		// Look for the current R binary. Note that this can return undefined,
		// if there are no current/default R installations on the system. This
		// is okay.
		const curBin = await currentRBinary();

		let inst: RInstallation;
		if (curBin && metadataExtra.current) {
			// If the metadata says that it represents the "current" version of R, interpret that to
			// mean the current "current" version of R, at this very moment, not whatever it was
			// when this metadata was stored.
			// The motivation for this mindset is immediate launch of an affiliated runtime.
			// More thoughts in this issue:
			// https://github.com/posit-dev/positron/issues/2659
			curBin.reasons.unshift(ReasonDiscovered.affiliated);
			inst = new RInstallation(curBin.path, true, curBin.reasons, metadataExtra.packagerMetadata);
		} else if (curBin && isCurrentR(curBin, metadataExtra.binpath)) {
			// A saved path that is a link to the current R, such as
			// `/usr/local/bin/R`, is built at the current R's own path, so its
			// runtime ID matches discovery's entry for the current R.
			inst = new RInstallation(curBin.path, true, [ReasonDiscovered.affiliated], metadataExtra.packagerMetadata);
		} else {
			inst = new RInstallation(metadataExtra.binpath, false, [ReasonDiscovered.affiliated], metadataExtra.packagerMetadata);
		}

		// Check the installation for validity
		if (!inst.usable) {

			// Possible future improvement:
			//
			// It'd be helpful to select and return a valid installation if it's
			// available and reasonably compatible with the installation we were
			// asked for. This is probably going to be common for cases wherein
			// R is upgraded in place.
			throw new Error(`R installation at ${metadataExtra.binpath} is not usable. Reason: ${friendlyReason(inst.reasonRejected)}`);
		}

		// Looks like a valid R installation. Keep the saved startup behavior:
		// Positron writes the result back into the discovery cache, which every
		// folder shares.
		return makeMetadata(inst, metadata.startupBehavior);
	}

	/**
	 * Registers the R installation at a path and adds it to
	 * `positron.r.customBinaries` so future discovery finds it.
	 *
	 * @param binpath The path to the R binary.
	 * @returns The runtime metadata for the installation.
	 */
	async registerRuntimeFromPath(binpath: string): Promise<positron.LanguageRuntimeMetadata> {
		// Register at the path discovery lists for this R, so the picker
		// doesn't show it twice. See `listedRPath()`.
		const listed = listedRPath(binpath, (await currentRBinary())?.path, {
			isSameFile: arePathsSameFile,
			followLink,
			packagerMetadataForPath,
			listedRBinary,
		});
		const inst = new RInstallation(listed.binpath, listed.current, [ReasonDiscovered.userSetting], listed.condaOrPixi);
		if (!inst.usable) {
			throw new Error(`R installation at ${binpath} is not usable. Reason: ${friendlyReason(inst.reasonRejected)}`);
		}
		// Save the path as given, so a link keeps leading to the R it points
		// to after an upgrade. Discovery follows the link. On Windows, save
		// the `bin\x64\R.exe` that is registered, since discovery of saved
		// paths doesn't make that change.
		const savedPath = listedRBinary(path.normalize(binpath));
		const config = vscode.workspace.getConfiguration('positron.r');
		const binaries = config.inspect<string[]>('customBinaries')?.globalValue ?? [];
		if (!binaries.includes(savedPath)) {
			await config.update('customBinaries', [...binaries, savedPath], vscode.ConfigurationTarget.Global);
		}
		// Discovery finds this R from now on; give it the same behavior.
		return makeMetadata(inst, discoveredStartupBehavior(inst));
	}

	/**
	 * Validate an existing session for a Jupyter-compatible kernel.
	 *
	 * @param sessionId The session ID to validate
	 * @returns True if the session is valid, false otherwise
	 */
	async validateSession(sessionId: string): Promise<boolean> {
		const api = await supervisorApi();
		return await api.validateSession(sessionId);
	}

	restoreSession(
		runtimeMetadata: positron.LanguageRuntimeMetadata,
		sessionMetadata: positron.RuntimeSessionMetadata,
		sessionName: string): Thenable<positron.LanguageRuntimeSession> {

		// When restoring an existing session, the kernelspec is stored.
		const session = new RSession(runtimeMetadata, sessionMetadata, undefined, undefined, sessionName);

		this.updateEnvironment(runtimeMetadata);

		return Promise.resolve(session);
	}
}
