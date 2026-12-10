/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as semver from 'semver';
import * as vscode from 'vscode';
import which from 'which';
import * as positron from 'positron';
import * as crypto from 'crypto';

import { RInstallation, RMetadataExtra, getRHomePath, ReasonDiscovered, friendlyReason, PackagerMetadata, isPixiMetadata, isModuleMetadata, isCondaMetadata, isRVersionsMetadata, ModuleMetadata } from './r-installation';
import { LOGGER } from './extension';
import { EXTENSION_ROOT_DIR, MINIMUM_R_VERSION } from './constants';
import { getInterpreterOverridePaths, getResolvedExcludePaths, getInterpreterDefinitionPaths, interpreterDefinitionPathFor, isDefinitionsOnlyDiscovery, printInterpreterSettingsInfo, userRBinaries, userRHeadquarters } from './interpreter-settings.js';
import { arePathsSame, isDirectory, isFile, isParentPath } from './path-utils.js';
import { discoverCondaBinaries } from './provider-conda.js';
import { discoverPixiBinaries } from './provider-pixi.js';
import { discoverModuleBinaries, getEnvironmentModulesApi, moduleEnvironmentsConfiguredForR } from './provider-module.js';
import { discoverRVersionsBinaries, findRVersionsFile, parseRVersionsFile } from './provider-rversions.js';
import { packagerMetadataForPath } from './packager-detection.js';
import { compareRInstallations, createSharedSearch, RFullSearchTriggers, rVersionsMayListR } from './startup-choice.js';

// We don't give this a type so it's compatible with both the VS Code
// and the LSP types
export const R_DOCUMENT_SELECTORS = [
	{ language: 'r', scheme: 'untitled' },
	{ language: 'r', scheme: 'inmemory' },  // Console
	// Assistant code confirmation widget: https://github.com/posit-dev/positron/issues/7750
	{ language: 'r', scheme: 'assistant-code-confirmation-widget' },
	{ language: 'r', pattern: '**/*.{r,R}' },
	{ language: 'r', pattern: '**/*.{rprofile,Rprofile}' },
];

export interface RBinary {
	path: string;
	reasons: ReasonDiscovered[];
	packagerMetadata?: PackagerMetadata;
}

interface DiscoveredBinaries {
	binaries: RBinary[];
	currentBinary?: string;
}

/**
 * The source for the R runtime, in the order that we display these sources in the quick pick.
 */
export enum RRuntimeSource {
	system = 'System',
	user = 'User',
	homebrew = 'Homebrew',
	conda = 'Conda',
	pixi = 'Pixi',
	module = 'Module',
}

/**
 * Hard-coded server-installation root directories that the R discoverer
 * (see `discoverServerBinaries`) walks on POSIX. Listed here so the warm-start
 * root-signature snapshot covers the same surface the discoverer does.
 *
 * Conda/Pixi/Module roots are intentionally excluded: those discovery paths
 * use subprocess calls or per-project state that can't be fingerprinted with
 * a cheap directory stat. They fall back to the periodic-refresh trigger.
 */
const R_SERVER_ROOTS_POSIX: readonly string[] = [
	'/usr/lib/R',
	'/usr/lib64/R',
	'/usr/local/lib/R',
	'/usr/local/lib64/R',
	'/opt/local/lib/R',
	'/opt/local/lib64/R',
	'/opt/local/R',
];

/**
 * Hard-coded ad-hoc R binary paths that `getBinaries()` walks regardless of
 * platform. Mirrors the list passed to `discoverAdHocBinaries` in
 * `getBinaries()`. Listed here so the warm-start root-signature snapshot
 * covers them too.
 */
const R_AD_HOC_BINARIES: readonly string[] = [
	'/usr/bin/R',
	'/usr/local/bin/R',
	'/opt/local/bin/R',
	'/opt/homebrew/bin/R',
];

/**
 * One root that contributes to the R discovery-root signature. The path is
 * resolved (symlinks followed) before being reported; `mtimeMs` is 0 when
 * `exists` is false.
 */
export interface RRootEntry {
	path: string;
	exists: boolean;
	mtimeMs: number;
}

/**
 * Stat each candidate root, follow symlinks, and dedupe by resolved path into
 * an ordered list of signature entries. Extracted as a pure function (it only
 * touches `fs`, no settings or platform globals) so it can be tested against a
 * real temporary directory with real symlinks, rather than mocking `fs`.
 *
 * A non-existent candidate still contributes an entry (with `exists: false`):
 * if it later starts existing, that flips `exists` to true and the signature
 * changes, triggering discovery. Following symlinks before recording the
 * resolved path means distinct candidates pointing at the same physical
 * location (e.g. an `/opt/R/current` symlink and the version dir it targets)
 * collapse to one entry, and -- crucially for rig -- a repointed
 * `current`/`Current` symlink changes the recorded resolved path, flipping the
 * signature even when the parent directory's mtime did not move.
 *
 * @param candidates Ordered candidate root paths; order is preserved in the
 *   output (it is part of the signature).
 * @returns One entry per unique resolved path, in first-seen order.
 */
export function computeRootSignatureEntries(candidates: readonly string[]): RRootEntry[] {
	const seen = new Set<string>();
	const entries: RRootEntry[] = [];
	for (const candidate of candidates) {
		let resolved = candidate;
		let exists = false;
		let mtimeMs = 0;
		try {
			const st = fs.statSync(candidate);
			try {
				resolved = fs.realpathSync(candidate);
			} catch {
				resolved = candidate;
			}
			exists = true;
			mtimeMs = st.mtimeMs;
		} catch {
			// ENOENT (or any other stat failure): treat as non-existent.
			resolved = candidate;
		}
		if (seen.has(resolved)) {
			continue;
		}
		seen.add(resolved);
		entries.push({ path: resolved, exists, mtimeMs });
	}
	return entries;
}

/**
 * Snapshot the directories and files this extension scans for R installations.
 * Cheap (one stat per root); used by Positron's discovery cache to decide
 * whether a warm start needs a full discovery pass to pick up newly-installed
 * R binaries.
 *
 * Sources covered:
 *   - System headquarters (`rHeadquarters()`).
 *   - The `current`/`Current` default-version symlink inside each
 *     headquarters directory (see `rCurrentSymlinks()`), resolved to its
 *     target version directory. This makes a `rig default <ver>` switch -- a
 *     symlink repoint that may not move a headquarters mtime the signature
 *     already captured -- flip the signature and trigger a clean
 *     re-discovery, instead of relying on the per-binary fingerprint path.
 *   - User-specified `positron.r.customRootFolders`.
 *   - User-specified `positron.r.customBinaries`.
 *   - User-specified `positron.r.interpreters.override`.
 *   - Hard-coded server-installation roots (POSIX only).
 *   - Hard-coded ad-hoc binary paths.
 *   - Discovery-gating settings (`positron.r.interpreters.exclude` /
 *     `.condaDiscovery` / `.pixiDiscovery` / `.pathDiscoveryMode`)
 *     folded into the opaque digest so a settings change flips the signature
 *     and re-runs discovery.
 *
 * Sources intentionally excluded (fall back to the periodic-refresh trigger):
 *   - Conda environments (require `conda env list`).
 *   - Pixi environments (per-project store).
 *   - Module-managed binaries (depend on env-modules state at session start).
 *   - Windows registry (not statable; an `opaque` digest could be added later).
 */
export async function getRDiscoveryRootSignature(): Promise<positron.RuntimeRootSignature> {
	// Compose the full ordered list of root paths. Order is part of the
	// signature, so we keep it stable across runs to avoid spurious deltas.
	const candidates: string[] = [];
	const addAll = (paths: readonly string[]) => {
		for (const p of paths) {
			if (p) {
				candidates.push(p);
			}
		}
	};
	addAll(rHeadquarters());
	addAll(rCurrentSymlinks(rHeadquarters()));
	addAll(userRHeadquarters());
	addAll(rCurrentSymlinks(userRHeadquarters()));
	addAll(userRBinaries());
	addAll(getInterpreterOverridePaths());
	addAll(getInterpreterDefinitionPaths());
	if (process.platform !== 'win32') {
		addAll(R_SERVER_ROOTS_POSIX);
	}
	addAll(R_AD_HOC_BINARIES);

	return { entries: computeRootSignatureEntries(candidates), opaque: getRFilterSettingsDigest() };
}

/**
 * Digest of every R setting that gates discovery but doesn't move an on-disk
 * root. Folded into the signature's opaque blob so a settings change flips
 * the signature even though no scan-root mtime moved.
 *
 * Settings covered:
 *   - `interpreters.exclude`: post-discovery filter; without this an
 *     excluded R would outlive the setting via the cache.
 *   - `interpreters.condaDiscovery` / `.pixiDiscovery`: per-provider toggles;
 *     enabling either should produce a discovery run that picks up envs
 *     these providers find (their results are non-cacheable, so the only
 *     way they appear in the registered set is a fresh discovery pass).
 *   - `interpreters.pathDiscoveryMode`: `'on'`/`'off'`/`'auto'` toggle for
 *     PATH-based current-binary lookup; affects which binary discovery
 *     marks as "current".
 *   - Positron's `interpreters.discovery`: switching to or from
 *     `definitionsOnly` changes which installations exist at all.
 *
 * `interpreters.override` contributes as path entries above, not here.
 *
 * `interpreters.default` is left out: discovery doesn't depend on it, and
 * hashing it would make every switch between projects with different defaults
 * re-run discovery.
 *
 * `interpreters.exclude` is hashed after replacing `${workspaceFolder}`, so
 * two workspaces with the same setting text don't share a cache entry.
 */
function getRFilterSettingsDigest(): string {
	const config = vscode.workspace.getConfiguration('positron.r');
	// Adding or removing a key changes every user's digest, which clears R's cached runtimes on their next launch.
	const payload = {
		exclude: getResolvedExcludePaths(),
		condaDiscovery: config.get<boolean>('interpreters.condaDiscovery') ?? false,
		pixiDiscovery: config.get<boolean>('interpreters.pixiDiscovery') ?? false,
		pathDiscoveryMode: config.get<string>('interpreters.pathDiscoveryMode') ?? '',
		// Only included when set, so the digest is unchanged for everyone else.
		...(isDefinitionsOnlyDiscovery() ? { definitionsOnly: true } : {}),
	};
	return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Discovers R binaries and promotes them to R installations, without filtering
 * on `usable`. Callers that only want startable runtimes should filter
 * themselves; the health check needs the rejects in order to explain them.
 */
export async function discoverRInstallations(): Promise<RInstallation[]> {
	const { binaries, currentBinary } = await getBinaries();
	return binaries.map(rbin => new RInstallation(
		rbin.path,
		rbin.path === currentBinary,
		rbin.reasons,
		rbin.packagerMetadata
	));
}

/**
 * The full R search that R's recommendation runs when it can't use the current
 * R. When the discovery cache is out of date, Positron runs R's interpreter
 * search once the recommended console has started, and that search reuses
 * this one, so conda, pixi, and module commands only run once per launch.
 * When the cache is up to date, nothing reuses it, so it's dropped 15 seconds
 * after it finishes and a later refresh, such as R's interpreter picker,
 * searches again.
 */
const sharedSearch = createSharedSearch(discoverRInstallations, 15_000);

/**
 * How long R's recommendation waits for the full R search. Every language's
 * first console waits for R's recommendation, so slow module or conda
 * commands can't hold them up for longer.
 */
const FULL_SEARCH_TIMEOUT_MS = 3000;

/**
 * Same as `discoverRInstallations()`, and holds the result for the
 * interpreter search that follows (see `sharedSearch`).
 * @returns undefined if the search ran out of time. It keeps running, so the
 *   interpreter search can still reuse it.
 */
export async function discoverRInstallationsForRecommendation(): Promise<RInstallation[] | undefined> {
	const installs = await sharedSearch.forRecommendation(FULL_SEARCH_TIMEOUT_MS);
	if (!installs) {
		LOGGER.info(`Stopped waiting for the search for R installations after ${FULL_SEARCH_TIMEOUT_MS} ms, so R won't start on its own. Running R code starts it.`);
	}
	return installs;
}

/**
 * Discovers R language runtimes for Positron; implements positron.LanguageRuntimeDiscoverer.
 *
 * @param context The extension context.
 */
export async function* rRuntimeDiscoverer(): AsyncGenerator<positron.LanguageRuntimeMetadata> {
	// Discover R binaries on the system and promote them to R installations,
	// reusing the search R's recommendation just ran, if any
	const rAll = await sharedSearch.forDiscovery();

	// If no R binaries are found, log to output and end discovery.
	if (rAll.length === 0) {
		LOGGER.warn('Positron could not find any R installations. Please verify that you have R installed and review any custom settings.');
		await printInterpreterSettingsInfo();
		return;
	}

	// Filter out rejected R installations
	const rejectedRInstallations: RInstallation[] = [];
	const rInstallations: RInstallation[] = rAll.filter(r => {
		if (!r.usable) {
			LOGGER.info(`Filtering out ${r.binpath}, reason: ${friendlyReason(r.reasonRejected)}.`);
			rejectedRInstallations.push(r);
			return false;
		}
		return true;
	});

	// Log info about rejected R installations or lack of usable R installations
	if (rejectedRInstallations.length > 0) {
		if (rInstallations.length === 0) {
			LOGGER.warn(`All discovered R installations are unusable by Positron.`);
			LOGGER.warn('Learn more about R discovery at https://positron.posit.co/r-installations');
			const showLog = await positron.window.showSimpleModalDialogPrompt(
				vscode.l10n.t('No usable R installations'),
				vscode.l10n.t('All discovered R installations are unusable by Positron. Learn more about R discovery at <br><a href="https://positron.posit.co/r-installations">https://positron.posit.co/r-installations</a>'),
				vscode.l10n.t('View logs'),
				vscode.l10n.t('Dismiss')
			);
			if (showLog) {
				LOGGER.show();
			}
		} else {
			LOGGER.warn(`Some discovered R installations are unusable by Positron.`);
			LOGGER.warn('Learn more about R discovery at https://positron.posit.co/r-installations');
		}
	}

	// Sort the R installations
	rInstallations.sort(compareRInstallations);

	// Construct and yield the metadata for each R installation, with the
	// startup behavior that discoveredStartupBehavior gives it.
	for (const rInst of rInstallations) {
		// If there is another R installation with the same version but different architecture,
		// we need to disambiguate the runtime name by appending the architecture.
		// For example, if x86_64 and arm64 versions of R 4.4.0 exist simultaneously.
		let needsArch = false;
		for (const otherRInst of rInstallations) {
			if (rInst.version === otherRInst.version && rInst.arch !== otherRInst.arch) {
				needsArch = true;
				break;
			}
		}

		const metadata = makeMetadata(rInst, discoveredStartupBehavior(rInst), needsArch);

		// Create an adapter for the kernel to fulfill the LanguageRuntime interface.
		yield metadata;
	}
}

/**
 * Yields metadata for R binaries named in `interpreters.definitions` that
 * discovery did not find. Positron hides these and shows only the variants
 * created from the definitions. The binary path is not resolved through
 * symlinks, so it still matches the definition's path.
 *
 * @param discoveredPaths Runtime paths already yielded by discovery.
 */
export async function* rDefinitionOnlyRuntimes(discoveredPaths: ReadonlySet<string>): AsyncGenerator<positron.LanguageRuntimeMetadata> {
	// Discovery lists paths normalized, and a definition may be written
	// another way, so compare in the definitions' own spelling.
	const discoveredDefinitions = new Set([...discoveredPaths]
		.map(discovered => interpreterDefinitionPathFor(discovered)));
	for (const binpath of getInterpreterDefinitionPaths()) {
		if (discoveredDefinitions.has(binpath)) {
			continue;
		}
		if (!fs.existsSync(binpath)) {
			LOGGER.warn(`Ignoring R binary ${binpath} from interpreters.definitions because it does not exist.`);
			continue;
		}
		const rInst = new RInstallation(binpath, false, [ReasonDiscovered.userSetting]);
		if (!rInst.usable) {
			LOGGER.warn(`Ignoring R binary ${binpath} from interpreters.definitions, reason: ${friendlyReason(rInst.reasonRejected)}.`);
			continue;
		}
		const metadata = await makeMetadata(rInst, positron.LanguageRuntimeStartupBehavior.Explicit);
		yield { ...metadata, definitionOnly: true };
	}
}

/**
 * Yields metadata for the R installations in the Pixi environments of the
 * open workspace folders, without the rest of R discovery.
 *
 * Pixi runtimes are never cached, so on a warm start, when Positron serves R
 * from its discovery cache and skips `rRuntimeDiscoverer()`, this is the only
 * way they are found. Pixi runtime IDs depend only on the binary path and
 * version, so a runtime found by both this and full discovery is registered once.
 */
export async function* rPixiRuntimeDiscoverer(): AsyncGenerator<positron.LanguageRuntimeMetadata> {
	const binaries = deduplicateRBinaries(await discoverPixiBinaries());
	for (const rbin of binaries) {
		const rInst = new RInstallation(rbin.path, false, rbin.reasons, rbin.packagerMetadata);
		if (!rInst.usable) {
			LOGGER.info(`Filtering out ${rInst.binpath}, reason: ${friendlyReason(rInst.reasonRejected)}.`);
			continue;
		}
		const metadata = await makeMetadata(rInst, discoveredStartupBehavior(rInst));
		yield metadata;
	}
}

/**
 * Register a module runtime with the environment-modules API for tracking.
 */
export async function registerModuleRuntimeWithApi(
	environmentName: string,
	interpreterPath: string
): Promise<void> {
	try {
		const api = await getEnvironmentModulesApi();
		if (api) {
			api.registerDiscoveredRuntime(environmentName, 'r', interpreterPath);
			LOGGER.info(
				`Registered module runtime ${interpreterPath} for environment "${environmentName}" with environment-modules API`
			);
		}
	} catch (error) {
		LOGGER.warn(`Failed to register module runtime with environment-modules API: ${error}`);
	}
}

/**
 * Discover binaries on the system based on various sources and return them.
 * @returns A list of unique R binaries and the current binary if it exists.
 */
async function getBinaries(): Promise<DiscoveredBinaries> {
	// If the override paths are specified, use them exclusively
	const overrideBinaries = discoverOverrideBinaries();
	if (overrideBinaries !== undefined) {
		const uniqueBinaries = deduplicateRBinaries(overrideBinaries);
		return { binaries: uniqueBinaries, currentBinary: undefined };
	}

	// Consult various sources of R binaries
	const currentBinaries = await currentRBinaryCandidates();
	const rVersionsBinaries = await discoverRVersionsBinaries();
	const systemBinaries = discoverSystemBinaries();
	const condaBinaries = await discoverCondaBinaries();
	const pixiBinaries = await discoverPixiBinaries();
	const moduleBinaries = await discoverModuleBinaries();
	const registryBinaries = await discoverRegistryBinaries();
	const moreBinaries = discoverAdHocBinaries([
		'/usr/bin/R',
		'/usr/local/bin/R',
		'/opt/local/bin/R',
		'/opt/homebrew/bin/R'
	]);
	const userBinaries = discoverUserSpecifiedBinaries();
	const serverBinaries = discoverServerBinaries();

	// Combine all the binaries we've found
	const rBinaries: RBinary[] = [
		...currentBinaries,
		...rVersionsBinaries,
		...systemBinaries,
		...condaBinaries,
		...pixiBinaries,
		...moduleBinaries,
		...registryBinaries,
		...moreBinaries,
		...userBinaries,
		...serverBinaries
	];

	// Deduplicate the binaries
	const uniqueBinaries = deduplicateRBinaries(rBinaries);

	// Return the array of unique binaries and the current binary if it exists
	return {
		binaries: uniqueBinaries,
		currentBinary: currentBinaries.length > 0 ? currentBinaries[0].path : undefined
	};
}

/**
 * The kinds of packager metadata an R binary can carry, declared in ascending
 * order of precedence. When a single binary path is contributed by multiple
 * sources, the surviving metadata is the one whose kind is declared latest here.
 * The ordering reflects how much each kind determines correct launch behavior:
 * metadata that injects a startup command or activates an environment (Module,
 * Conda, Pixi) outranks the merely descriptive RVersions metadata, which in turn
 * outranks no metadata at all (a plain system/PATH discovery).
 *
 * To add a packager source, declare its kind at the right position here and add
 * the matching branch to {@link classifyMetadata}; precedence follows declaration
 * order, so no separate ranking needs maintaining.
 */
enum MetadataKind {
	None = 'none',
	RVersions = 'rversions',
	Conda = 'conda',
	Pixi = 'pixi',
	Module = 'module',
}

/** Precedence lookup derived from {@link MetadataKind} declaration order. */
const METADATA_PRECEDENCE: readonly MetadataKind[] = Object.values(MetadataKind);

/**
 * Classify packager metadata into one of the {@link MetadataKind} values. The
 * trailing `never` assignment makes this exhaustive: adding a new PackagerMetadata
 * variant without handling it here is a compile error.
 */
function classifyMetadata(metadata: PackagerMetadata | undefined): MetadataKind {
	if (!metadata) {
		return MetadataKind.None;
	}
	if (isModuleMetadata(metadata)) {
		return MetadataKind.Module;
	}
	if (isPixiMetadata(metadata)) {
		return MetadataKind.Pixi;
	}
	if (isCondaMetadata(metadata)) {
		return MetadataKind.Conda;
	}
	if (isRVersionsMetadata(metadata)) {
		return MetadataKind.RVersions;
	}
	const unhandled: never = metadata;
	throw new Error(`Unhandled packager metadata: ${JSON.stringify(unhandled)}`);
}

/**
 * Rank packager metadata by its position in {@link METADATA_PRECEDENCE}; higher wins.
 *
 * @param metadata The packager metadata to rank, or `undefined` if none.
 * @returns A numeric priority; higher wins.
 */
function metadataPriority(metadata: PackagerMetadata | undefined): number {
	return METADATA_PRECEDENCE.indexOf(classifyMetadata(metadata));
}

/**
 * Deduplicate a list of R binaries, merging the reasons for each binary.
 * When the same binary is found via multiple sources, retain the metadata that
 * most affects how the runtime launches (see {@link metadataPriority}). Ties keep
 * the first-seen metadata for stability.
 * @param binaries Binaries to deduplicate
 * @returns Deduplicated binaries
 */
export function deduplicateRBinaries(binaries: RBinary[]) {
	const binariesMap = binaries.reduce((acc, binary) => {
		if (acc.has(binary.path)) {
			const existingBinary = acc.get(binary.path)!;
			const mergedReasons = Array.from(new Set([...existingBinary.reasons, ...binary.reasons]));

			// Keep whichever metadata most affects how the runtime launches. The
			// incoming entry only wins on a strictly higher priority, so ties
			// preserve the first-seen metadata.
			const preferredMetadata =
				metadataPriority(binary.packagerMetadata) > metadataPriority(existingBinary.packagerMetadata)
					? binary.packagerMetadata
					: existingBinary.packagerMetadata;

			acc.set(binary.path, { ...existingBinary, reasons: mergedReasons, packagerMetadata: preferredMetadata });
		} else {
			acc.set(binary.path, binary);
		}
		return acc;
	}, new Map<string, RBinary>());

	return Array.from(binariesMap.values());
}

/**
 * Reasons that mean the R binary's behavior depends on per-workspace state we
 * can't fingerprint from disk: Pixi envs are project-local, and Module-managed
 * binaries depend on environment-modules state loaded at session start.
 */
const NON_CACHEABLE_REASONS: ReadonlySet<ReasonDiscovered> = new Set([
	ReasonDiscovered.PIXI,
	ReasonDiscovered.MODULE,
]);

/**
 * Reasons that identify a binary as a real, system-scoped R installation that
 * is safe to persist across sessions in the discovery cache.
 */
const SYSTEM_REASONS: ReadonlySet<ReasonDiscovered> = new Set([
	ReasonDiscovered.HQ,
	ReasonDiscovered.CONDA,
	ReasonDiscovered.PATH,
	ReasonDiscovered.RVERSIONS,
	ReasonDiscovered.registry,
	ReasonDiscovered.userSetting,
	ReasonDiscovered.server,
]);

/**
 * Decide whether this R installation should be eligible for Positron's cross-window
 * discovery cache. Cacheable runtimes are persisted across windows and short-circuit
 * full discovery on warm starts; project-bound, dynamic, or proxy runtimes must be
 * rediscovered every open and so are excluded.
 */
function isRRuntimeCacheable(rInst: RInstallation): boolean {
	// Need a real on-disk binary to fingerprint.
	if (!rInst.binpath) {
		return false;
	}

	const reasons = rInst.reasonDiscovered;
	if (!reasons || reasons.length === 0) {
		return false;
	}

	// Pixi/Module metadata disqualifies regardless of discovery reason. The
	// metadata is the source of truth for whether launch depends on dynamic,
	// per-workspace state: a runtime can carry it without the matching reason
	// (e.g. an affiliated module runtime restored as `[affiliated, PATH]` -- see
	// RuntimeManager.validateMetadata), so checking reasons alone would wrongly
	// cache it across windows.
	const metadata = rInst.packagerMetadata;
	if (metadata !== undefined && (isModuleMetadata(metadata) || isPixiMetadata(metadata))) {
		return false;
	}

	// Pixi/Module reasons disqualify regardless of any other reason on the
	// merged binary record.
	for (const r of reasons) {
		if (NON_CACHEABLE_REASONS.has(r)) {
			return false;
		}
	}

	// At least one reason must be a recognized system-scoped source. adHoc and
	// affiliated alone aren't enough -- they're rediscovery markers.
	if (!reasons.some((r) => SYSTEM_REASONS.has(r))) {
		return false;
	}

	// Anything inside a workspace folder is project-scoped (e.g. an R install
	// dropped under the project tree), regardless of how it was discovered.
	// `isParentPath` / `arePathsSame` normalize case so this works on Windows
	// where the user may have typed a drive letter in either case.
	const folders = vscode.workspace.workspaceFolders ?? [];
	for (const folder of folders) {
		const folderPath = folder.uri.fsPath;
		if (folderPath && (arePathsSame(rInst.binpath, folderPath) || isParentPath(rInst.binpath, folderPath))) {
			return false;
		}
	}

	return true;
}

/**
 * Matches a Homebrew Cellar path component followed by a formula directory, as in
 * `/opt/homebrew/Cellar/r/4.6.1/bin/R`. Matching the Cellar rather than the prefix
 * keeps this working across Homebrew prefixes, which differ by platform.
 */
const HOMEBREW_CELLAR_RE = /\/Cellar\/[^/]+\//;

/**
 * Decide whether an R binary path belongs to a Homebrew-managed installation.
 *
 * Discovery resolves symlinks before classification (see `discoverAdHocBinaries`
 * and `discoverHQBinaries`), so this normally sees the real install path rather
 * than a `bin/R` symlink.
 *
 * @param binpath The R binary path.
 * @returns Whether the path is a Homebrew-managed R installation.
 */
function isHomebrewPath(binpath: string): boolean {
	// A cask is just an installer Homebrew downloads and runs; whatever lands
	// under Caskroom is managed by that installer, not by Homebrew. Miniforge is
	// the case that motivated this check: `brew install --cask miniforge` puts a
	// conda distribution at /opt/homebrew/Caskroom/miniforge/base, so R in one of
	// its environments is a conda R that merely happens to sit under the Homebrew
	// prefix. See https://github.com/posit-dev/positron/issues/15300.
	if (binpath.includes('/Caskroom/')) {
		return false;
	}

	// Formula installs live in a Cellar under the Homebrew prefix. The prefix
	// varies (/opt/homebrew on Apple Silicon, /usr/local on Intel macOS,
	// /home/linuxbrew/.linuxbrew on Linux), so key off the Cellar instead.
	if (HOMEBREW_CELLAR_RE.test(binpath)) {
		return true;
	}

	// Fall back to the Apple Silicon prefix, which is unambiguous even for an
	// unresolved symlink such as /opt/homebrew/bin/R (reachable when the path
	// comes straight from a setting rather than from discovery). We deliberately
	// don't match the Intel prefix here: /usr/local/bin/R is also where CRAN's
	// installer symlinks R, so it can't identify Homebrew on its own.
	return binpath.includes('/opt/homebrew/');
}

/**
 * Classify the source/packager that governs an R installation, used for the
 * runtime's display source (System, Module, Conda, ...) and name amendment.
 *
 * Packager metadata takes precedence over the discovery reason: the metadata is
 * the source of truth for how the runtime launches (it carries the module
 * startup command, or the conda/pixi environment), and a runtime can carry this
 * metadata without the matching discovery reason. For example, an affiliated
 * runtime restored from storage is rebuilt with the `affiliated` reason (see
 * RuntimeManager.validateMetadata) but keeps its module metadata; keying the
 * source off the discovery reason alone would mislabel it as System even though
 * it launches via `module load`. We fall back to the discovery reason for
 * installations discovered without metadata.
 *
 * The Module/Pixi/Conda checks come first because such installations can also
 * live under a Homebrew or user path.
 *
 * @param binpath The R binary path (used to detect Homebrew installations).
 * @param packagerMetadata The packager metadata, if any.
 * @param reasonDiscovered How the binary was discovered, if known.
 * @param isUserInstallation Whether the binary lives under the user's home dir.
 * @returns The runtime source to display.
 */
export function classifyRRuntimeSource(
	binpath: string,
	packagerMetadata: PackagerMetadata | undefined,
	reasonDiscovered: ReasonDiscovered[] | null,
	isUserInstallation: boolean
): RRuntimeSource {
	const hasReason = (reason: ReasonDiscovered) => reasonDiscovered?.includes(reason) ?? false;
	const isModuleInstallation =
		(packagerMetadata !== undefined && isModuleMetadata(packagerMetadata)) || hasReason(ReasonDiscovered.MODULE);
	const isPixiInstallation =
		(packagerMetadata !== undefined && isPixiMetadata(packagerMetadata)) || hasReason(ReasonDiscovered.PIXI);
	const isCondaInstallation =
		(packagerMetadata !== undefined && isCondaMetadata(packagerMetadata)) || hasReason(ReasonDiscovered.CONDA);
	const isHomebrewInstallation = isHomebrewPath(binpath);

	if (isModuleInstallation) {
		return RRuntimeSource.module;
	} else if (isPixiInstallation) {
		return RRuntimeSource.pixi;
	} else if (isCondaInstallation) {
		return RRuntimeSource.conda;
	} else if (isHomebrewInstallation) {
		return RRuntimeSource.homebrew;
	} else if (isUserInstallation) {
		return RRuntimeSource.user;
	}
	return RRuntimeSource.system;
}

/**
 * The startup behavior of an R that discovery finds. Most discovered Rs start
 * only when picked: the discovery cache shares their records with every
 * folder, so whether R starts in this folder, and which R, is decided by R's
 * recommendation instead (see chooseStartupR). A Pixi R is never cached and
 * belongs to the project, so it starts when an R file opens, as before. As
 * for the cache (see isRRuntimeCacheable), either Pixi metadata or the Pixi
 * reason marks a Pixi R.
 */
export function discoveredStartupBehavior(rInst: RInstallation): positron.LanguageRuntimeStartupBehavior {
	const isPixi = (rInst.packagerMetadata !== undefined && isPixiMetadata(rInst.packagerMetadata)) ||
		rInst.reasonDiscovered?.includes(ReasonDiscovered.PIXI) === true;
	return isPixi ?
		positron.LanguageRuntimeStartupBehavior.Implicit :
		positron.LanguageRuntimeStartupBehavior.Explicit;
}

/**
 * Builds the runtime metadata for an R installation.
 *
 * @param startupBehavior `Explicit` unless the R is R's recommendation or the
 *   pinned R, so opening an R file starts the recommendation rather than
 *   whichever R registered first.
 */
export async function makeMetadata(
	rInst: RInstallation,
	startupBehavior: positron.LanguageRuntimeStartupBehavior = positron.LanguageRuntimeStartupBehavior.Explicit,
	includeArch: boolean = false
): Promise<positron.LanguageRuntimeMetadata> {
	// Is the runtime path within the user's home directory?
	const homedir = os.homedir();
	const isUserInstallation = rInst.binpath.startsWith(homedir);

	const runtimePath = rInst.binpath;

	// Create the Rscript path.
	// The Rscript path is the same as the R binary path, but with the 'R' or 'R.exe' executable
	// replaced with 'Rscript' or 'Rscript.exe, respectively.
	const scriptPath = rInst.binpath.replace(/R(\.exe)?$/, 'Rscript$1');

	// Determine the source/packager that governs this installation (System,
	// Module, Conda, etc.). See classifyRRuntimeSource for the precedence rules.
	const runtimeSource = classifyRRuntimeSource(
		rInst.binpath,
		rInst.packagerMetadata,
		rInst.reasonDiscovered,
		isUserInstallation
	);

	// Short name shown to users (when disambiguating within a language)
	const runtimeShortName = includeArch ? `${rInst.version} (${rInst.arch})` : rInst.version;

	// Full name shown to users
	// If r-versions metadata has a custom label, use it as the complete runtime name
	let runtimeName: string;
	if (rInst.packagerMetadata && isRVersionsMetadata(rInst.packagerMetadata) && rInst.packagerMetadata.label) {
		runtimeName = rInst.packagerMetadata.label;
	} else {
		const packagerText = packagerDescription(rInst, runtimeSource);
		const packagerAmendment = packagerText ? ` (${packagerText})` : '';
		runtimeName = `R ${runtimeShortName}${packagerAmendment}`;
	}

	// Get the version of this extension from package.json so we can pass it
	// to the adapter as the implementation version.
	const packageJson = require('../package.json');

	const rVersion = rInst.version;

	// Create a stable ID for the runtime based on the interpreter path and
	// version, and the module environment, since one R can be used with or
	// without modules.
	const digest = crypto.createHash('sha256');
	digest.update(rInst.binpath);
	digest.update(rVersion);
	if (rInst.packagerMetadata && isModuleMetadata(rInst.packagerMetadata)) {
		digest.update(rInst.packagerMetadata.environmentName);
	}
	const runtimeId = digest.digest('hex').substring(0, 32);

	// Save the R home path, binary path and Rscript path as extra data.
	// Also, whether this R installation is the "current" R version.
	const extraRuntimeData: RMetadataExtra = {
		homepath: rInst.homepath,
		binpath: rInst.binpath,
		scriptpath: scriptPath,
		arch: rInst.arch || undefined,
		current: rInst.current,
		reasonDiscovered: rInst.reasonDiscovered,
		packagerMetadata: rInst.packagerMetadata,
	};

	// Check the kernel supervisor's configuration; if it's configured to
	// persist sessions, mark the session location as 'machine' so that
	// Positron will reattach to the session after Positron is reopened.
	const config = vscode.workspace.getConfiguration('kernelSupervisor');
	const sessionLocation =
		config.get<string>('shutdownTimeout', 'immediately') !== 'immediately' ?
			positron.LanguageRuntimeSessionLocation.Machine : positron.LanguageRuntimeSessionLocation.Workspace;

	// Subscribe to UI notifications of interest
	const uiSubscriptions = [positron.UiRuntimeNotifications.DidChangePlotsRenderSettings];

	const cacheable = isRRuntimeCacheable(rInst);

	const metadata: positron.LanguageRuntimeMetadata = {
		runtimeId,
		runtimeName,
		runtimeShortName,
		runtimePath,
		runtimeVersion: packageJson.version,
		runtimeSource,
		languageId: 'r',
		languageName: 'R',
		languageVersion: rVersion,
		base64EncodedIconSvg:
			fs.readFileSync(
				path.join(EXTENSION_ROOT_DIR, 'resources', 'branding', 'r-icon.svg')
			).toString('base64'),
		sessionLocation,
		startupBehavior,
		uiSubscriptions,
		extraRuntimeData,
		cacheable,
		picker: createRPickerInfo(rInst, runtimeSource, includeArch),
	};

	return metadata;
}

/**
 * Text naming the packager that governs an R installation (e.g. "Conda: myenv"),
 * or an empty string when there is none.
 */
function packagerDescription(rInst: RInstallation, runtimeSource: RRuntimeSource): string {
	const metadata = rInst.packagerMetadata;
	if (runtimeSource === RRuntimeSource.module && metadata && isModuleMetadata(metadata)) {
		return `Module: ${metadata.environmentName}`;
	} else if (runtimeSource === RRuntimeSource.conda && metadata && isCondaMetadata(metadata)) {
		return `Conda: ${path.basename(metadata.environmentPath)}`;
	} else if (runtimeSource === RRuntimeSource.pixi && metadata && isPixiMetadata(metadata)) {
		return `Pixi: ${metadata.environmentName || path.basename(metadata.environmentPath)}`;
	} else if (runtimeSource === RRuntimeSource.homebrew) {
		return 'Homebrew';
	}
	return '';
}

/**
 * Builds the interpreter picker info for an R installation: one "R" group with
 * the current R first. The R a rig project names says so, which also tells
 * Positron that the project needs it (see `pinnedWorkspaceRuntime`).
 */
export function createRPickerInfo(
	rInst: RInstallation,
	runtimeSource: RRuntimeSource,
	includeArch: boolean
): positron.RuntimePickerInfo {
	const metadata = rInst.packagerMetadata;
	const label = metadata && isRVersionsMetadata(metadata) && metadata.label
		? metadata.label
		: `R ${rInst.version}`;
	const parts = [packagerDescription(rInst, runtimeSource)];
	if (includeArch) {
		parts.push(rInst.arch);
	}
	const description = parts.filter(part => part).join(' \u00B7 ');
	return {
		group: 'R',
		groupOrder: 0,
		rowOrder: rInst.current ? 0 : 1,
		label,
		description: description || undefined,
		recommendationReason: rInst.reasonDiscovered?.includes(ReasonDiscovered.rigProject) ?
			vscode.l10n.t('rig project') :
			undefined,
	};
}

// functions relating to the current R binary
let cachedRBinaryCurrent: RBinary | undefined;

export async function currentRBinary(): Promise<RBinary | undefined> {
	if (cachedRBinaryCurrent !== undefined) {
		return cachedRBinaryCurrent;
	}

	const candidates = await currentRBinaryCandidates();
	if (candidates.length === 0) {
		return undefined;
	} else {
		cachedRBinaryCurrent = candidates[0];
		return cachedRBinaryCurrent;
	}
}

function isPathDiscoveryEnabled(): boolean {
	const mode = vscode.workspace.getConfiguration('positron.r')
		.get<'auto' | 'on' | 'off'>('interpreters.pathDiscoveryMode', 'auto');
	if (mode === 'on') { return true; }
	if (mode === 'off') { return false; }
	return os.platform() !== 'win32';
}

/**
 * Get the current R binary(ies) for various definitions of "current".
 * The first item of the returned list will eventually be marked as The Current R Binary.
 * @returns List of current R binaries from various sources.
 */
async function currentRBinaryCandidates(): Promise<RBinary[]> {
	const candidates: RBinary[] = [];
	let candidate: RBinary | undefined;

	if (os.platform() === 'win32') {
		candidate = await currentRBinaryFromRegistry();
		if (candidate) {
			candidates.push(candidate);
		}
	}

	if (isPathDiscoveryEnabled()) {
		candidate = await currentRBinaryFromPATH();
		if (candidate) {
			candidates.push(candidate);
		}
	} else {
		LOGGER.info('Skipping PATH-based R discovery (change this behavior with positron.r.interpreters.pathDiscoveryMode).');
	}

	if (os.platform() !== 'win32') {
		candidate = currentRBinaryFromHq(rHeadquarters());
		if (candidate) {
			candidates.push(candidate);
		}
	}

	return candidates;
}

let cachedRBinaryFromRegistry: RBinary | undefined;

async function currentRBinaryFromRegistry(): Promise<RBinary | undefined> {
	if (os.platform() !== 'win32') {
		LOGGER.info('Skipping registry check on non-Windows platform');
		return undefined;
	}

	if (cachedRBinaryFromRegistry !== undefined) {
		return cachedRBinaryFromRegistry;
	}


	const Registry = await import('@vscode/windows-registry');

	const hives: any[] = ['HKEY_CURRENT_USER', 'HKEY_LOCAL_MACHINE'];
	const wows = ['', 'WOW6432Node'];

	let installPath = undefined;

	for (const hive of hives) {
		for (const wow of wows) {
			const R64_KEY: string = `SOFTWARE\\${wow ? wow + '\\' : ''}R-core\\R64`;
			try {
				const key = Registry.GetStringRegKey(hive, R64_KEY, 'InstallPath');
				if (key) {
					installPath = key;
					LOGGER.info(`Registry key ${hive}\\${R64_KEY}\\InstallPath reports the current R installation is at ${key}`);
					break;
				}
			} catch { }
		}
	}

	if (installPath === undefined) {
		LOGGER.info('Cannot determine current version of R from the registry.');
		return undefined;
	}

	const binPath = firstExisting(installPath, binFragments());
	if (!binPath) {
		return undefined;
	}

	LOGGER.info(`Identified the current R binary: ${binPath}`);
	cachedRBinaryFromRegistry = { path: binPath, reasons: [ReasonDiscovered.registry] };
	return cachedRBinaryFromRegistry;
}

let cachedRBinaryFromPATH: RBinary | undefined;

async function currentRBinaryFromPATH(): Promise<RBinary | undefined> {
	if (cachedRBinaryFromPATH !== undefined) {
		return cachedRBinaryFromPATH;
	}

	const whichR = await which('R', { nothrow: true }) as string;
	if (whichR) {
		LOGGER.info(`Possibly found R on PATH: ${whichR}.`);
		if (os.platform() === 'win32') {
			cachedRBinaryFromPATH = await currentRBinaryFromPATHWindows(whichR);
		} else {
			cachedRBinaryFromPATH = await currentRBinaryFromPATHNotWindows(whichR);
		}
	} else {
		cachedRBinaryFromPATH = undefined;
	}

	return cachedRBinaryFromPATH;
}

export async function currentRBinaryFromPATHWindows(whichR: string): Promise<RBinary | undefined> {
	// The CRAN Windows installer does NOT put R on the PATH.
	// If we are here, it is because the user has arranged it so.
	const ext = path.extname(whichR).toLowerCase();
	if (ext !== '.exe') {
		// rig can put put something on the PATH that results in whichR being 'a/path/to/R.bat'
		// but we aren't going to handle that.
		LOGGER.info(`Unsupported extension: ${ext}.`);
		return undefined;
	}

	// Overall idea: a discovered binpath --> homepath --> our preferred binpath
	// This might just be a no-op.
	// But if the input binpath is this:
	// "C:\Program Files\R\R-4.3.2\bin\R.exe"
	// we want to convert it to this, if it exists:
	// "C:\Program Files\R\R-4.3.2\bin\x64\R.exe"
	// It typically does exist for x86_64 R installations.
	// It will not exist for arm64 R installations.
	const whichRHome = getRHomePath(whichR);
	if (!whichRHome) {
		LOGGER.info(`Failed to get R home path from ${whichR}.`);
		return undefined;
	}
	const binpathNormalized = firstExisting(whichRHome, binFragments());
	if (binpathNormalized) {
		LOGGER.info(`Resolved R binary at ${binpathNormalized}.`);
		return { path: binpathNormalized, reasons: [ReasonDiscovered.PATH] };
	} else {
		LOGGER.info(`Can't find R binary within ${whichRHome}.`);
		return undefined;
	}
}

async function currentRBinaryFromPATHNotWindows(whichR: string): Promise<RBinary | undefined> {
	const whichRCanonical = fs.realpathSync(whichR);
	LOGGER.info(`Resolved R binary at ${whichRCanonical}`);
	return { path: whichRCanonical, reasons: [ReasonDiscovered.PATH] };
}

function currentRBinaryFromHq(hqDirs: string[]): RBinary | undefined {
	// this is not relevant on Windows
	if (os.platform() === 'win32') {
		return undefined;
	}

	// and, on not-Windows, hqDirs is expected to be a singleton
	if (hqDirs.length > 1) {
		LOGGER.error('Expected exactly one R HQ directory on this platform.');
	}
	const hqDir = hqDirs[0];

	if (!fs.existsSync(hqDir)) {
		return undefined;
	}

	const currentDirs = fs.readdirSync(hqDir)
		.map(file => path.join(hqDir, file))
		// macOS: 'Current' (uppercase 'C'), if it exists, is a symlink to an actual version
		// linux: 'current' (lowercase 'c'), if it exists, is a symlink to an actual version
		.filter(path => path.toLowerCase().endsWith('current'));

	if (currentDirs.length !== 1) {
		return undefined;
	}
	const currentDir = currentDirs[0];

	const binpath = firstExisting(currentDir, binFragments());
	if (!binpath) {
		return undefined;
	}

	const binary = { path: fs.realpathSync(binpath), reasons: [ReasonDiscovered.HQ] };
	return binary;
}

// Consult various sources of other, perhaps non-current, R binaries
function discoverHQBinaries(hqDirs: string[]): RBinary[] {
	const existingHqDirs = hqDirs.filter(dir => {
		if (!fs.existsSync(dir)) {
			LOGGER.info(`Ignoring R headquarters directory ${dir} because it does not exist.`);
			return false;
		}
		return true;
	});
	if (existingHqDirs.length === 0) {
		return [];
	}

	const versionDirs = existingHqDirs
		.map(hqDir => fs.readdirSync(hqDir).map(file => path.join(hqDir, file)))
		// Windows: rig creates 'bin/', which is a directory of .bat files (at least, for now)
		// https://github.com/r-lib/rig/issues/189
		.map(listing => listing.filter(path => !path.endsWith('bin')))
		// macOS: 'Current' (uppercase 'C'), if it exists, is a symlink to an actual version
		// linux: 'current' (lowercase 'c'), if it exists, is a symlink to an actual version
		.map(listing => listing.filter(path => !path.toLowerCase().endsWith('current')));

	// On Windows:
	// In the case that both (1) and (2) exist we prefer (1).
	// (1) C:\Program Files\R\R-4.3.2\bin\x64\R.exe
	// (2) C:\Program Files\R\R-4.3.2\bin\R.exe
	// Because we require R >= 4.2, we don't need to consider bin\i386\R.exe.
	const binaries = versionDirs
		.map(vd => vd.map(x => firstExisting(x, binFragments())))
		.flat()
		// macOS: By default, the CRAN installer deletes previous R installations, but sometimes
		// it doesn't do a thorough job of it and a nearly-empty version directory lingers on.
		.filter(b => fs.existsSync(b))
		.map(b => ({ path: b, reasons: [ReasonDiscovered.HQ] }));
	return binaries;
}

async function discoverRegistryBinaries(): Promise<RBinary[]> {
	if (os.platform() !== 'win32') {
		LOGGER.info('Skipping registry check on non-Windows platform');
		return [];
	}


	const Registry = await import('@vscode/windows-registry');

	const hives: any[] = ['HKEY_CURRENT_USER', 'HKEY_LOCAL_MACHINE'];
	// R's install path is written to a WOW (Windows on Windows) node when e.g. an x86 build of
	// R is installed on an ARM version of Windows.
	const wows = ['', 'WOW6432Node'];

	// The @vscode/windows-registry module is so minimalistic that it can't list the registry.
	// Therefore we explicitly generate the R versions that might be there and check for each one.
	const versions = generateVersions();

	const discoveredKeys: string[] = [];

	for (const hive of hives) {
		for (const wow of wows) {
			for (const version of versions) {
				const R64_KEY: string = `SOFTWARE\\${wow ? wow + '\\' : ''}R-core\\R64\\${version}`;
				try {
					const key = Registry.GetStringRegKey(hive, R64_KEY, 'InstallPath');
					if (key) {
						LOGGER.info(`Registry key ${hive}\\${R64_KEY}\\InstallPath reports an R installation at ${key}`);
						discoveredKeys.push(key);
					}
				} catch { }
			}
		}
	}

	const binPaths = discoveredKeys
		.map(installPath => firstExisting(installPath, binFragments()))
		.filter(binPath => binPath !== undefined)
		.map(binPath => ({ path: binPath, reasons: [ReasonDiscovered.registry] }));

	return binPaths;
}

function discoverAdHocBinaries(paths: string[]): RBinary[] {
	return paths
		.filter(b => {
			if (!fs.existsSync(b)) {
				LOGGER.info(`Ignoring ad hoc R binary ${b} because it does not exist.`);
				return false;
			}
			return true;
		})
		.map(b => fs.realpathSync(b))
		.map(b => ({ path: b, reasons: [ReasonDiscovered.adHoc] }));
}

/**
 * Scour the system for all R binaries we can find.
 * @returns System R binaries.
 */
function discoverSystemBinaries(): RBinary[] {
	return discoverHQBinaries(rHeadquarters());
}

/**
 * Discovers optional, user-specified root directories or binaries.
 * @returns R binaries that the user has specified.
 */
function discoverUserSpecifiedBinaries(): RBinary[] {
	const userHqBinaries = discoverHQBinaries(userRHeadquarters());
	const userMoreBinaries = discoverAdHocBinaries(userRBinaries());
	const userBinaries = userHqBinaries.concat(userMoreBinaries);
	// Return the binaries, overwriting the ReasonDiscovered with ReasonDiscovered.userSetting
	return userBinaries.map(b => ({
		path: b.path,
		reasons: [ReasonDiscovered.userSetting],
		packagerMetadata: packagerMetadataForPath(b.path),
	}));
}

/**
 * Discovers R binaries that are installed in conventional locations on servers, such as Posit
 * Workbench.
 * Paths are from: https://docs.posit.co/ide/server-pro/r/using_multiple_versions_of_r.html
 * These locations are also searched by RStudio/Posit Workbench on POSIX platforms, such as Linux and macOS.
 * See https://github.com/rstudio/rstudio/blob/bb8cbf17bb415467f87d6e415f9e3777fa46e583/src/cpp/core/r_util/RVersionsPosix.cpp#L121-L147
 * @returns R binaries that are installed in conventional locations on servers.
 */
function discoverServerBinaries(): RBinary[] {
	if (os.platform() === 'win32') {
		return [];
	}

	const serverBinaries = discoverHQBinaries([
		'/usr/lib/R',
		'/usr/lib64/R',
		'/usr/local/lib/R',
		'/usr/local/lib64/R',
		'/opt/local/lib/R',
		'/opt/local/lib64/R',
		// '/opt/R', // Already checked for in rHeadquarters
		'/opt/local/R'
	]);

	// Return the binaries, overwriting the ReasonDiscovered with ReasonDiscovered.server
	return serverBinaries.map(b => ({ path: b.path, reasons: [ReasonDiscovered.server] }));
}

/**
 * Discovers R binaries that are specified via the `positron.r.interpreters.override` setting.
 * @returns R binaries that are installed in the settings-specified locations.
 */
function discoverOverrideBinaries(): RBinary[] | undefined {
	const overridePaths = getInterpreterOverridePaths();
	if (overridePaths.length === 0) {
		return undefined;
	}

	// Filter the override paths into directories and files
	const overrideDirs = overridePaths.filter((item) => isDirectory(item));
	const overrideFiles = overridePaths.filter((item) => isFile(item));

	// Discover the binaries in the override directories and files and combine them
	const overrideHqBinaries = discoverHQBinaries(overrideDirs);
	const overrideAdHocBinaries = discoverAdHocBinaries(overrideFiles);
	const overrideBinaries = overrideHqBinaries.concat(overrideAdHocBinaries);

	// Return the binaries, overwriting the ReasonDiscovered with ReasonDiscovered.userSetting
	return overrideBinaries.map(b => ({ path: b.path, reasons: [ReasonDiscovered.userSetting] }));
}

// R discovery helpers

// directory(ies) where this OS is known to keep its R installations
function rHeadquarters(): string[] {
	switch (process.platform) {
		case 'darwin':
			return [path.join('/Library', 'Frameworks', 'R.framework', 'Versions')];
		case 'linux':
			return [path.join('/opt', 'R')];
		case 'win32': {
			// If the environment variable PROGRAMFILES is set, use that.
			const programFilesDirs = new Set<string>();
			const programFilesEnv = process.env['PROGRAMFILES'] || process.env['ProgramFiles'];
			if (programFilesEnv) {
				programFilesDirs.add(programFilesEnv);
			}

			// Respect the PROGRAMW6432 environment variable if it is set, too
			if (process.env['ProgramW6432']) {
				programFilesDirs.add(process.env['ProgramW6432']);
			}

			// If no environment variables provided a location to look, fall
			// back to C:\Program Files
			if (programFilesDirs.size === 0) {
				programFilesDirs.add('C:\\Program Files');
			}

			// In each of the Program Files directories, look for R installations
			// in both R\ and R-aarch64\ (on ARM64 Windows)
			// Also look in %LOCALAPPDATA%\Programs\R and R-aarch64
			// (on ARM64 Windows)
			const paths: string[] = [];
			for (const baseDir of programFilesDirs) {
				paths.push(path.join(baseDir, 'R'));
				if (process.arch === 'arm64') {
					// also look in R-aarch64 on ARM64 Windows
					paths.push(path.join(baseDir, 'R-aarch64'));
				}
			}
			if (process.env['LOCALAPPDATA']) {
				paths.push(path.join(process.env['LOCALAPPDATA'], 'Programs', 'R'));
				if (process.arch === 'arm64') {
					// also look in R-aarch64 on ARM64 Windows
					paths.push(path.join(process.env['LOCALAPPDATA'], 'Programs', 'R-aarch64'));
				}
			}
			return [...new Set(paths)];
		}
		default:
			throw new Error(`Unsupported platform: ${process.platform}`);
	}
}

/**
 * The `current`/`Current` default-version symlink that rig (and the macOS R
 * framework) keep inside each headquarters directory to mark the default R
 * version. Returned so the discovery-root signature can resolve and record the
 * symlink's target: a `rig default <ver>` switch repoints this symlink, which
 * changes the resolved target path and therefore flips the signature, forcing
 * a clean re-discovery rather than depending on the per-binary fingerprint and
 * revalidation path (which re-resolves `current: true` entries and can leave
 * the cache holding a stale or wrong default).
 *
 * Windows is excluded: rig has no `current` symlink there (the default comes
 * from the registry, which discovery probes directly).
 *
 * @param hqDirs Headquarters directories to look in.
 * @returns The candidate `current`/`Current` symlink paths, one per directory.
 */
export function rCurrentSymlinks(hqDirs: readonly string[]): string[] {
	if (process.platform === 'win32') {
		return [];
	}
	// macOS uses 'Current' (uppercase 'C'); Linux uses 'current' (lowercase).
	const name = process.platform === 'darwin' ? 'Current' : 'current';
	return hqDirs.map(dir => path.join(dir, name));
}

/**
 * The R binary that discovery lists for the R at `binpath`. On Windows, CRAN's
 * installer puts R at both `bin\R.exe` and `bin\x64\R.exe`, and discovery
 * lists the one `binFragments()` prefers. Elsewhere, `binpath` itself.
 *
 * @param binpath The path to an R binary
 */
export function listedRBinary(binpath: string): string {
	if (process.platform !== 'win32') {
		return binpath;
	}
	const home = getRHomePath(binpath);
	return (home && firstExisting(home, binFragments())) || binpath;
}

function firstExisting(base: string, fragments: string[]): string {
	const potentialPaths = fragments.map(f => path.join(base, f));
	const existingPath = potentialPaths.find(p => fs.existsSync(p));
	return existingPath || '';
}

function binFragments(): string[] {
	switch (process.platform) {
		case 'darwin':
			return [path.join('Resources', 'bin', 'R')];
		case 'linux':
			return [path.join('bin', 'R')];
		case 'win32':
			return [
				path.join('bin', 'x64', 'R.exe'),
				path.join('bin', 'R.exe')
			];
		default:
			throw new Error('Unsupported platform');
	}
}

/**
 * Generates all possible R versions that we might find recorded in the Windows registry.
 * Sort of.
 * Only considers the major version of Positron's current minimum R version and that major
 * version plus one.
 * Naively tacks " Pre-release" onto each version numbers, because that's how r-devel shows up.
*/
function generateVersions(): string[] {
	const minimumSupportedVersion = semver.coerce(MINIMUM_R_VERSION)!;
	const major = minimumSupportedVersion.major;
	const minor = minimumSupportedVersion.minor;
	const patch = minimumSupportedVersion.patch;

	const versions: string[] = [];
	for (let x = major; x <= major + 1; x++) {
		for (let y = (x === major ? minor : 0); y <= 9; y++) {
			for (let z = (x === major && y === minor ? patch : 0); z <= 9; z++) {
				versions.push(`${x}.${y}.${z}`);
				versions.push(`${x}.${y}.${z} Pre-release`);
			}
		}
	}

	return versions;
}


/**
 * The current R, built the same way the search builds it, so its record gets
 * the same runtime ID. Undefined if there is no current R.
 */
export async function currentRInstallation(): Promise<RInstallation | undefined> {
	const current = (await currentRBinaryCandidates())[0];
	if (!current) {
		return undefined;
	}
	// A file check tells whether the current R lives in a conda or pixi
	// environment, without listing every environment.
	return new RInstallation(current.path, true, current.reasons, packagerMetadataForPath(current.path));
}

/**
 * Which settings and files are set that can make the full search pick a
 * different R than the current R. Each mirrors how `getBinaries()` decides
 * whether to consult that source.
 */
export function rFullSearchTriggers(current: RInstallation | undefined): RFullSearchTriggers {
	return {
		overrideListSet: getInterpreterOverridePaths().length > 0,
		rVersionsListsCurrentR: current !== undefined && rVersionsMayListCurrentR(current.binpath),
		modulesConfiguredForR: moduleEnvironmentsConfiguredForR(),
	};
}

/**
 * Whether the r-versions file may describe the current R. Reading and parsing
 * the file is cheap, unlike the module commands the full search runs.
 */
function rVersionsMayListCurrentR(binpath: string): boolean {
	const rVersionsPath = process.platform !== 'win32' ? findRVersionsFile() : undefined;
	if (!rVersionsPath) {
		return false;
	}
	let content: string;
	try {
		content = fs.readFileSync(rVersionsPath, 'utf-8');
	} catch {
		// The full search skips an unreadable file too.
		return false;
	}
	return rVersionsMayListR(parseRVersionsFile(content), binpath);
}

/**
 * Folders that hold installed packages and Python environments rather than
 * your own code. The search for R files skips them to stay fast. Conda and
 * pixi environments are searched, as they always have been, so a project with
 * R installed in one counts as an R project.
 */
const NON_PROJECT_FOLDERS = ['node_modules', '.venv', 'venv', '.virtualenv'];

/**
 * What the check for an empty folder skips. Only node_modules, so a folder
 * holding only a .venv doesn't count as empty.
 */
const EMPTY_FOLDER_EXCLUDE = '**/node_modules/**';

/**
 * How long each folder search may run. Every language's first console waits
 * for R's recommendation, so a slow disk can't hold them up for longer.
 */
const FOLDER_SEARCH_TIMEOUT_MS = 2000;

/**
 * Whether the open folder looks like an R project: it has R files at any
 * depth, or it's empty and you've used RStudio in the last 30 days. A search
 * that runs out of time counts as no R files, and as not empty.
 * @param folder A folder to search instead of the open folder, for tests.
 * @param timeoutMs How long each search may run, for tests.
 */
export async function looksLikeRProject(folder?: vscode.Uri, timeoutMs = FOLDER_SEARCH_TIMEOUT_MS): Promise<boolean> {
	// Check if the workspace contains R-related files.
	const globs = [
		'**/*.R',
		'**/*.Rmd',
		'.Rprofile',
		'renv.lock',
		'.Rbuildignore',
		'.Renviron',
		'*.Rproj',
		'rproj.toml'
	];
	// Convert to the glob format used by vscode.workspace.findFiles.
	const glob = `{${globs.join(',')}}`;
	const hasRFiles = await hasFiles(glob, `**/{${NON_PROJECT_FOLDERS.join(',')}}/**`, timeoutMs, folder);
	if (hasRFiles) {
		return true;
	}
	if (hasRFiles === undefined) {
		LOGGER.info(`Stopped searching the folder for R files after ${timeoutMs} ms, so R won't start on its own. Running R code starts it.`);
		return false;
	}

	// Check if the user is an RStudio user and the workspace is empty.
	if (isRStudioUser() && (await hasFiles('**/*', EMPTY_FOLDER_EXCLUDE, timeoutMs, folder)) === false) {
		return true;
	}

	return false;
}

/**
 * Whether the current workspace, or the given folder, contains files matching
 * a glob pattern.
 * @returns undefined if the search ran out of time without finding a match.
 */
async function hasFiles(glob: string, exclude: string, timeoutMs: number, folder?: vscode.Uri): Promise<boolean | undefined> {
	const include = folder ? new vscode.RelativePattern(folder, glob) : glob;
	const cts = new vscode.CancellationTokenSource();
	const timer = setTimeout(() => cts.cancel(), timeoutMs);
	try {
		const files = await vscode.workspace.findFiles(include, exclude, 1, cts.token);
		if (files.length > 0) {
			return true;
		}
		if (cts.token.isCancellationRequested) {
			return undefined;
		}
		return false;
	} catch (err) {
		if (cts.token.isCancellationRequested) {
			return undefined;
		}
		throw err;
	} finally {
		clearTimeout(timer);
		cts.dispose();
	}
}

/**
 * Attempts to heuristically determine if the user is an RStudio user by
 * checking for recently modified files in RStudio's state directory.
 *
 * @returns true if the user is an RStudio user, false otherwise
 */
function isRStudioUser(): boolean {
	try {
		const filenames = fs.readdirSync(rstudioStateFolderPath());
		const today = new Date();
		const thirtyDaysAgo = new Date(new Date().setDate(today.getDate() - 30));
		const isRecentlyModified = filenames.some(file => {
			const stats = fs.statSync(rstudioStateFolderPath(file));
			return stats.mtime > thirtyDaysAgo;
		});
		return isRecentlyModified;
	} catch { }
	return false;
}

/**
 * Returns the path to RStudio's state folder directory. Currently checks only the default for each
 * OS. A more earnest effort would require fully implementing the logic in RStudio's `userDataDir()`
 * functions (there are implementations in both C++ and Typescript). That would add logic to
 * check the variables RSTUDIO_DATA_HOME and XDG_DATA_HOME.
 *
 * @param pathToAppend The path to append, if any
 * @returns The path to RStudio's state folder directory.
 */
function rstudioStateFolderPath(pathToAppend = ''): string {
	let newPath: string;
	switch (process.platform) {
		case 'darwin':
		case 'linux':
			newPath = path.join(process.env.HOME!, '.local/share/rstudio', pathToAppend);
			break;
		case 'win32':
			newPath = path.join(process.env.LOCALAPPDATA!, 'RStudio', pathToAppend);
			break;
		default:
			throw new Error('Unsupported platform');
	}
	return newPath;
}
