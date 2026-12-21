/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancelablePromise, createCancelablePromise, raceTimeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { localize } from '../../../../nls.js';
import { ILanguageRuntimePackage, ILanguageRuntimeSession, IPackageMetadataOptions, IPackageRepositoryRequest, IPackageRepositoryResponse, IPackageSpec, isBundledOnly } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { ICachedPackageMetadata, isCachedMetadataFor, PackageMetadataAnchor, PackageMetadataCache } from './packageMetadataCache.js';
import { getUpdatablePackages } from './packageSelection.js';
import { IPackageRepositoryAccess, IPackageVulnerabilityResult, IPackageVulnerabilitySource, PackageVulnerabilityLookup, TOTAL_BUDGET_MS } from './packageVulnerabilityLookup.js';

/**
 * How the `outdated` / `latestVersion` state in a packages snapshot was
 * obtained. A caller that can't see the log has no other way to tell "nothing
 * is outdated" apart from "we never found out".
 *
 * - `fresh`: the session's repositories were queried during this call.
 * - `cached`: the persisted metadata was still inside its freshness window, so
 *   the state is as of the last full fetch; only packages missing an entry
 *   were looked up.
 * - `unsupported`: the session's package manager reports no metadata at all,
 *   so no package carries outdated state.
 * - `timed-out`: the fetch outran its budget. The package list is complete;
 *   outdated state is whatever the cache could supply, which may be nothing.
 * - `fetch-failed`: the fetch errored -- repository unreachable, kernel
 *   error. The package list is complete; outdated state is whatever the
 *   cache could supply, which may be nothing.
 */
export type PackagesMetadataStatus = 'fresh' | 'cached' | 'unsupported' | 'timed-out' | 'fetch-failed';

/**
 * How the security advisories in a packages snapshot were obtained. Tracked
 * apart from {@link PackagesMetadataStatus} because the two come from different
 * places -- outdated state from the runtime's package manager, advisories from
 * Posit Package Manager -- and either can fail while the other answers.
 *
 * Shares the metadata vocabulary, and the gap-filling behaviour behind it:
 *
 * - `fresh`: a lookup ran during this call, covering every installed package.
 * - `cached`: the persisted advisories were still inside their freshness
 *   window, so they are as of the last full lookup; only packages missing an
 *   entry were looked up now.
 * - `disabled`: advisory lookups are turned off in settings, so no package
 *   carries advisories regardless of what the cache holds.
 * - `unavailable`: a lookup ran and produced nothing. Either nothing here can
 *   serve advisories -- the runtime can't carry a repository request, or the
 *   environment's repository is not a Package Manager new enough to report
 *   them -- or the lookup itself failed. The lookup swallows its own transport
 *   failures, so these cannot be told apart from here; in both cases asking
 *   again is unlikely to help.
 * - `timed-out`: the lookup ran out of time partway. Whatever it answered
 *   before the budget ran out is kept and persisted; the packages it never
 *   reached carry whatever the cache could supply, which may be nothing, and
 *   a later call fills those gaps.
 */
export type PackagesVulnerabilityStatus =
	| 'fresh'
	| 'cached'
	| 'disabled'
	| 'unavailable'
	| 'timed-out';

/**
 * A point-in-time read of a session's installed packages, with how far its
 * outdated state and its security advisories can be trusted.
 */
export interface IPackagesSnapshot {
	packages: ILanguageRuntimePackage[];
	metadataStatus: PackagesMetadataStatus;
	vulnerabilityStatus: PackagesVulnerabilityStatus;

	/**
	 * Which Package Manager instance served the advisories the snapshot
	 * carries, and when. Undefined when there are none to describe.
	 */
	vulnerabilitySource?: IPackageVulnerabilitySource;
}

/**
 * How long {@link IPositronPackagesInstance.getPackagesSnapshot} waits for each
 * of its two stages. Both default to the constants below; tests override them
 * to keep a timeout case fast.
 */
export interface IPackagesSnapshotOptions {
	/** How long to wait for the installed package list. */
	listTimeoutMs?: number;
	/**
	 * Budget for the outdated/latestVersion stage. Joining a fetch already in
	 * flight and issuing our own share it.
	 */
	metadataTimeoutMs?: number;
	/** Budget for the advisory lookup, when one is run. */
	vulnerabilityTimeoutMs?: number;
	/**
	 * Whether to run the advisory lookup at all. Defaults to true. A caller that
	 * won't report advisories (the compact getAllPackages list) sets this false
	 * to skip a whole-environment fetch it would only throw away; the resulting
	 * snapshot carries no advisories, and its `vulnerabilityStatus` is not a
	 * lookup result.
	 */
	includeVulnerabilities?: boolean;
}

/**
 * How long to wait for the package list. Matches the bound the packages
 * service puts on a refresh: past it, the kernel is not answering.
 */
export const PACKAGES_SNAPSHOT_LIST_TIMEOUT_MS = 5_000;

/**
 * How long to wait for outdated state. Longer than the list bound because this
 * stage leaves the machine -- it queries CRAN/P3M/PyPI -- and a slow answer is
 * still worth having.
 */
export const PACKAGES_SNAPSHOT_METADATA_TIMEOUT_MS = 10_000;

/**
 * How long to wait for security advisories. Longer than the outdated bound
 * because the lookup is chunked -- a large R library is several round trips to
 * Package Manager -- but far short of the lookup's own 90s ceiling, which is
 * sized for the pane's background fetch rather than a caller waiting on an
 * answer. Handed to the lookup as its budget, so a snapshot that runs out of
 * time still keeps the chunks that answered.
 */
export const PACKAGES_SNAPSHOT_VULNERABILITY_TIMEOUT_MS = 15_000;

/**
 * Grace on top of {@link PACKAGES_SNAPSHOT_VULNERABILITY_TIMEOUT_MS} before the
 * snapshot stops waiting on the lookup itself. The lookup is given the budget
 * above and returns the chunks it managed within it, so it is what should
 * expire first; this only covers a request that ignores the timeout it was
 * handed, where waiting forever would hang the caller. Capped at the budget
 * itself, so a caller that can only wait milliseconds doesn't then wait seconds
 * on the backstop.
 */
export const PACKAGES_SNAPSHOT_VULNERABILITY_GRACE_MS = 2_000;

/** The setting that turns off Python's bundled ipykernel. */
export const BUNDLED_IPYKERNEL_SETTING = 'python.useBundledIpykernel';

/**
 * The message for an uninstall that is rejected because only Positron's
 * bundle provides the named packages. Only Python bundles packages today, so
 * only a Python session gets advice on using the environment's own copy.
 * @param names The bundled-only package names, as the package list spells them.
 * @param languageId The session's language.
 */
export function bundledUninstallMessage(names: readonly string[], languageId: string): string {
	const list = names.join(', ');
	if (languageId === 'python') {
		return names.length === 1
			? localize(
				'positron.packages.uninstallBundled',
				"{0} is bundled with Positron and can't be uninstalled from the Packages pane. To use your environment's own copy, turn off the {1} setting, install ipykernel in the environment, and start a new Python session.",
				list,
				BUNDLED_IPYKERNEL_SETTING,
			)
			: localize(
				'positron.packages.uninstallBundledMany',
				"{0} are bundled with Positron and can't be uninstalled from the Packages pane. To use your environment's own copies, turn off the {1} setting, install ipykernel in the environment, and start a new Python session.",
				list,
				BUNDLED_IPYKERNEL_SETTING,
			);
	}
	return names.length === 1
		? localize('positron.packages.uninstallBundledGeneric', "{0} is bundled with Positron and can't be uninstalled from the Packages pane.", list)
		: localize('positron.packages.uninstallBundledGenericMany', "{0} are bundled with Positron and can't be uninstalled from the Packages pane.", list);
}

export interface IPositronPackagesInstance {
	packages: ILanguageRuntimePackage[];
	session: ILanguageRuntimeSession;
	attachRuntime(): void;
	detachRuntime(): void;
	refreshPackages(token?: CancellationToken, forceMetadata?: boolean): Promise<ILanguageRuntimePackage[]>;
	installPackages(packages: IPackageSpec[], token?: CancellationToken): Promise<void>;
	uninstallPackages(packageNames: string[], token?: CancellationToken): Promise<void>;
	updatePackages(packages: IPackageSpec[], token?: CancellationToken): Promise<void>;
	/**
	 * Updates all outdated packages.
	 *
	 * @returns The names of the packages whose installed version actually
	 * changed, sorted alphabetically. Empty when nothing was updated.
	 */
	updateAllPackages(token?: CancellationToken): Promise<string[]>;
	/**
	 * Updates the named packages to their latest known version. Names that
	 * are not outdated are skipped.
	 *
	 * @returns The names of the packages whose installed version actually
	 * changed, sorted alphabetically. Empty when none were updatable or
	 * nothing changed.
	 */
	updateOutdatedPackages(names: readonly string[], token?: CancellationToken): Promise<string[]>;
	searchPackages(name: string, token?: CancellationToken): Promise<ILanguageRuntimePackage[]>;
	searchPackageVersions(name: string, token?: CancellationToken): Promise<string[]>;

	/**
	 * Fetch detail metadata for a single package from the session's package
	 * manager. Resolves undefined when the manager doesn't support it.
	 */
	getPackageDetail(name: string, token?: CancellationToken): Promise<Partial<ILanguageRuntimePackage> | undefined>;

	/**
	 * Which Package Manager instance served the advisories currently shown, and
	 * when. Undefined when the pane holds no advisory data.
	 */
	readonly vulnerabilitySource: IPackageVulnerabilitySource | undefined;

	/**
	 * Drop all cached package metadata -- outdated state and security
	 * advisories -- for this session, in memory and on disk, putting the
	 * instance back into its cold-start state.
	 *
	 * A diagnostic affordance rather than part of any user flow: nothing else
	 * can reproduce what the pane and the getPackages payload look like before
	 * any fetch has landed, because the cache is persisted and refilled within
	 * seconds of a session becoming ready. See
	 * positronPackagesDeveloperActions.ts.
	 */
	clearMetadata(): void;

	/**
	 * Refetch package metadata (outdated state and advisories) for every
	 * installed package, without redoing the kernel-side package list.
	 *
	 * Used when a setting changes what a fetch would return: cached entries are
	 * still inside their freshness window, so without this nothing new would
	 * appear until the window ages out.
	 */
	refreshPackageMetadata(): void;

	/**
	 * Reads the installed packages together with their outdated state, for a
	 * caller that needs an answer rather than a rendered pane -- notably the
	 * positronPackages.getAllPackages and getPackages commands.
	 *
	 * Differs from {@link refreshPackages} in the two ways that matter to such
	 * a caller: it reads the installed list live on every call (an agent can
	 * arrive before the pane was ever opened, or be verifying an install it
	 * just ran in the console), and it *awaits* the outdated/latestVersion
	 * fetch that a refresh deliberately leaves running in the background.
	 * Both stages are bounded, the result says which of them produced the
	 * metadata, and it is read-only toward other callers: a metadata fetch
	 * already in flight (a user's refresh) is joined, never cancelled.
	 *
	 * Security advisories are gap-filled on the same terms as outdated state: a
	 * package with no cached advisory data is looked up now, and a cache still
	 * inside its freshness window is reported as-is. So a caller never has to
	 * ask twice to find out whether its packages have advisories, and a warm
	 * cache still costs nothing. A caller that won't report advisories can skip
	 * the lookup entirely with `options.includeVulnerabilities: false`.
	 */
	getPackagesSnapshot(token?: CancellationToken, options?: IPackagesSnapshotOptions): Promise<IPackagesSnapshot>;

	/**
	 * The newest version of an installed package available to this session.
	 *
	 * Resolves undefined when the session offers nothing newer than what is
	 * installed, when the package isn't installed, or when the package manager
	 * doesn't report metadata. Callers can't tell those apart, which matches
	 * what the packages list shows: no update affordance in any of the three.
	 */
	resolveLatestVersion(name: string, token?: CancellationToken): Promise<string | undefined>;

	readonly onDidRefreshPackagesInstance: Event<ILanguageRuntimePackage[]>;

	/**
	 * Fires after a successful install or update with the names of the packages
	 * the operation added or changed, so the view can scroll to and highlight
	 * them. For install/update these are the requested packages; for update-all
	 * they are the packages whose version actually changed.
	 */
	readonly onDidChangePackages: Event<string[]>;

	readonly onDidChangeRefreshState: Event<boolean>;

	readonly onDidChangeInstallState: Event<boolean>;

	readonly onDidChangeUninstallState: Event<boolean>;

	readonly onDidChangeUpdateState: Event<boolean>;

	readonly onDidChangeUpdateAllState: Event<boolean>;
}

export class PositronPackagesInstance extends Disposable implements IPositronPackagesInstance {

	private _session: ILanguageRuntimeSession;

	/** Raw package list from the kernel (no metadata) */
	private _packages: ILanguageRuntimePackage[] = [];

	/**
	 * Cached outdated state keyed by lowercase package name. Each entry carries
	 * the installed version it was computed against so the getter can ignore a
	 * stale entry (different library context, or a since-changed install).
	 * Seeded from disk in the constructor so indicators render immediately.
	 */
	private readonly _metadataCache = new Map<string, ICachedPackageMetadata>();

	/** Handle to the in-flight metadata fetch so re-entrance can supersede it */
	private _metadataFetch?: CancelablePromise<void>;

	/**
	 * The instance that served the cached advisories, seeded from disk so a warm
	 * start can name the source of what it renders.
	 */
	private _vulnerabilitySource: IPackageVulnerabilitySource | undefined;

	/** Stable per-interpreter key for the persisted cache. */
	private readonly _runtimeId: string;

	private readonly _runtimeDisposableStore = this._register(new DisposableStore());

	private readonly _logService: ILogService;

	private readonly _onDidRefreshPackagesInstance = this._register(new Emitter<ILanguageRuntimePackage[]>());

	private readonly _onDidChangePackages = this._register(new Emitter<string[]>());

	private readonly _onDidChangeRefreshState = this._register(new Emitter<boolean>());

	private readonly _onDidChangeInstallState = this._register(new Emitter<boolean>());

	private readonly _onDidChangeUninstallState = this._register(new Emitter<boolean>());

	private readonly _onDidChangeUpdateState = this._register(new Emitter<boolean>());

	private readonly _onDidChangeUpdateAllState = this._register(new Emitter<boolean>());

	constructor(
		session: ILanguageRuntimeSession,
		logService: ILogService,
		private readonly _cache: PackageMetadataCache,
		private readonly _vulnerabilityLookup: PackageVulnerabilityLookup,
	) {
		super();

		this._session = session;
		this._logService = logService;
		this._runtimeId = session.runtimeMetadata.runtimeId;

		// Seed from the persisted cache so the first refresh can render update
		// indicators immediately, before the live outdated fetch completes.
		const persisted = this._cache.get(this._runtimeId);
		if (persisted) {
			for (const [name, metadata] of Object.entries(persisted.packages)) {
				this._metadataCache.set(name, metadata);
			}
			this._vulnerabilitySource = persisted.vulnerabilitySource;
		}
	}

	readonly onDidRefreshPackagesInstance = this._onDidRefreshPackagesInstance.event;

	readonly onDidChangePackages = this._onDidChangePackages.event;

	readonly onDidChangeRefreshState = this._onDidChangeRefreshState.event;

	readonly onDidChangeInstallState = this._onDidChangeInstallState.event;

	readonly onDidChangeUninstallState = this._onDidChangeUninstallState.event;

	readonly onDidChangeUpdateState = this._onDidChangeUpdateState.event;

	readonly onDidChangeUpdateAllState = this._onDidChangeUpdateAllState.event;

	/**
	 * Gets the packages with metadata merged from the cache.
	 */
	get packages(): ILanguageRuntimePackage[] {
		return this._packages.map((pkg) => {
			const metadata = this._metadataCache.get(pkg.name.toLowerCase());
			// Apply cached outdated state only when it was computed against the
			// version that is installed now. A mismatch means the entry is from
			// a different library context or a since-changed install, so we
			// drop it rather than risk a misleading indicator.
			if (!isCachedMetadataFor(metadata, pkg)) {
				return pkg;
			}
			// Outdated state describes the environment's copy, and a
			// bundled-only package has none, so it gets advisories only.
			if (isBundledOnly(pkg)) {
				return { ...pkg, vulnerabilities: metadata.vulnerabilities };
			}
			return {
				...pkg,
				outdated: metadata.outdated,
				latestVersion: metadata.latestVersion,
				vulnerabilities: metadata.vulnerabilities,
			};
		});
	}

	get vulnerabilitySource(): IPackageVulnerabilitySource | undefined {
		return this._vulnerabilitySource;
	}

	/**
	 * The cached entry for the package's currently-installed version, or
	 * undefined when there is none. A version mismatch means the entry is from a
	 * different library context or a since-changed install, so it doesn't count.
	 */
	private _freshEntryFor(pkg: ILanguageRuntimePackage): ICachedPackageMetadata | undefined {
		const metadata = this._metadataCache.get(pkg.name.toLowerCase());
		return isCachedMetadataFor(metadata, pkg) ? metadata : undefined;
	}

	/**
	 * The first occurrence of each package name, with the installed versions
	 * its cache entry is anchored to.
	 *
	 * The same package can be installed in several library paths (a project
	 * library plus the system one), and the cache holds one entry per name.
	 * The pane shows the first occurrence, following the runtime's search
	 * order, so the first occurrence is the one the entry has to describe: ask
	 * about it, and anchor the entry to its versions. Anchoring to another
	 * copy left the entry describing a copy the pane never shows, and the
	 * version-match guard in `packages` then threw the metadata away.
	 */
	private _visiblePackagesWithAnchors(): { visiblePackages: ILanguageRuntimePackage[]; anchorByName: Map<string, PackageMetadataAnchor> } {
		const visiblePackages: ILanguageRuntimePackage[] = [];
		const anchorByName = new Map<string, PackageMetadataAnchor>();
		for (const pkg of this._packages) {
			const key = pkg.name.toLowerCase();
			if (anchorByName.has(key)) {
				continue;
			}
			anchorByName.set(key, { version: pkg.version, environmentVersion: pkg.environmentVersion });
			visiblePackages.push(pkg);
		}
		return { visiblePackages, anchorByName };
	}

	/**
	 * The packages to ask the runtime for outdated state: all of them when
	 * `fetchAll` is set, otherwise those without a fresh answer. Bundled-only
	 * packages are always left out: the runtime reports on the environment's
	 * copy, and they have none, so asking would leave a gap that is refetched
	 * on every refresh.
	 */
	private _outdatedToFetch(visiblePackages: readonly ILanguageRuntimePackage[], fetchAll: boolean): ILanguageRuntimePackage[] {
		const candidates = visiblePackages.filter((pkg) => !isBundledOnly(pkg));
		return fetchAll ? candidates : candidates.filter((pkg) => this._freshEntryFor(pkg)?.outdated === undefined);
	}

	/**
	 * Gets the session.
	 */
	get session(): ILanguageRuntimeSession {
		return this._session;
	}

	/**
	 * Sets the runtime session and re-attaches the runtime.
	 *
	 * @param session The runtime session.
	 */
	setRuntimeSession(session: ILanguageRuntimeSession): void {
		this._session = session;
		this.attachRuntime();
	}

	private getPackageManagerOrThrow() {
		const packageManager = this._session.getPackageManager?.();
		if (!packageManager) {
			throw new Error('Package management not implemented for this session.');
		}
		return packageManager;
	}

	async refreshPackages(token?: CancellationToken, forceMetadata: boolean = false): Promise<ILanguageRuntimePackage[]> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;

		// Loading
		this._onDidChangeRefreshState.fire(true);
		try {
			await this._refreshPackagesInternal(packageManager, effectiveToken, forceMetadata);
			return this.packages;
		} finally {
			this._onDidChangeRefreshState.fire(false);
		}
	}

	/**
	 * Internal helper to refresh packages with two-stage metadata fetch.
	 * Stage 1: Get basic packages and fire event immediately (with cached metadata).
	 * Stage 2: Fetch outdated metadata asynchronously.
	 */
	private async _refreshPackagesInternal(
		packageManager: ReturnType<typeof this.getPackageManagerOrThrow>,
		token: CancellationToken,
		forceMetadata: boolean = false,
	): Promise<void> {
		// Stage 1: Get basic package list and fire event (getter merges cached metadata)
		this._packages = await packageManager.getPackages(token);
		this._onDidRefreshPackagesInstance.fire(this.packages);

		this._startMetadataStage(packageManager, forceMetadata);
	}

	/**
	 * Stage 2 of a refresh: fetch metadata for the current package list
	 * asynchronously, without blocking the caller.
	 */
	private _startMetadataStage(
		packageManager: ReturnType<typeof this.getPackageManagerOrThrow>,
		forceMetadata: boolean = false,
	): void {
		// Fetch metadata asynchronously (don't block). Refetch every
		// package when `forceMetadata` is set (a user-initiated refresh, which
		// must be authoritative even inside the freshness window) or when the
		// persisted entry has aged past its freshness window (so a new upstream
		// release surfaces even though nothing installed locally changed);
		// otherwise only the packages without a fresh cache hit are fetched
		// (and a fully-fresh warm start makes no network call at all). Use
		// CancellationToken.None since this runs after the main operation
		// completes.
		//
		// Stage 2 runs whenever there are packages: the vulnerability lookup is
		// Positron's own and doesn't need `getPackageMetadata`, so a runtime
		// that reports no outdated state still gets advisories.
		if (this._packages.length > 0) {
			const fetchAll = forceMetadata || !this._cache.isFresh(this._runtimeId);
			this._fetchAndMergeMetadata(packageManager, CancellationToken.None, fetchAll, forceMetadata);
		}
	}

	clearMetadata(): void {
		// Cancel first: a fetch in flight would otherwise merge its result
		// after the clear and refill what was just emptied. _fetchAndMergeMetadata
		// re-checks cancellation before writing, so this makes the clear stick.
		this._metadataFetch?.cancel();
		this._metadataCache.clear();
		this._vulnerabilitySource = undefined;
		this._cache.clear(this._runtimeId);

		// The pane renders from the `packages` getter, which merges the cache
		// that was just emptied, so it needs to hear about this to drop its
		// update indicators and advisory badges.
		this._onDidRefreshPackagesInstance.fire(this.packages);
	}

	refreshPackageMetadata(): void {
		const packageManager = this._session.getPackageManager?.();
		if (!packageManager || this._packages.length === 0) {
			return;
		}
		this._fetchAndMergeMetadata(packageManager, CancellationToken.None, true);
	}

	/**
	 * Fetch package metadata -- outdated state from the runtime, security
	 * advisories from Positron's own lookup -- and store it in the cache,
	 * persisting the result to disk on success. When `fetchAll` is false, only
	 * packages lacking a fresh (version-matching) cache hit are fetched.
	 * `forceRefresh` also tells the runtime not to answer from its own cache.
	 * This runs asynchronously after the initial package list is returned.
	 */
	private async _fetchAndMergeMetadata(
		packageManager: {
			getPackageMetadata?: (packageNames: string[], token?: CancellationToken, options?: IPackageMetadataOptions) => Promise<Map<string, Partial<ILanguageRuntimePackage>> | undefined>;
			packageRepositoryUrl?: (token?: CancellationToken) => Promise<string | undefined>;
			repositoryRequest?: (request: IPackageRepositoryRequest, token?: CancellationToken) => Promise<IPackageRepositoryResponse>;
		},
		externalToken: CancellationToken,
		fetchAll: boolean,
		forceRefresh: boolean = false,
	): Promise<void> {
		// Cancel any prior in-flight fetch so re-entrance supersedes rather than no-ops
		this._metadataFetch?.cancel();

		const { visiblePackages, anchorByName } = this._visiblePackagesWithAnchors();

		// The advisory lookup needs the runtime's host to make its requests
		// (the renderer can't reach a Package Manager API), so a runtime
		// that can't carry one gets no advisories.
		//
		// Both hooks are invoked as methods on the package manager rather
		// than pulled out into locals first: the main-thread adapter reads
		// `this._proxy`, so an unbound call throws.
		const access: IPackageRepositoryAccess | undefined = packageManager.repositoryRequest
			? {
				resolveUrl: (lookupToken) => packageManager.packageRepositoryUrl?.(lookupToken) ?? Promise.resolve(undefined),
				request: (request, requestToken) => packageManager.repositoryRequest!(request, requestToken),
			}
			: undefined;

		// Each source refetches only its own gaps, judged against its own marker:
		// `outdated` for the runtime's metadata, `vulnerabilitiesCheckedAt` for
		// advisories. An entry written by a round where one source failed is fresh
		// for the source that answered and stale for the one that didn't, so a
		// transient advisory failure is retried on the next refresh instead of
		// counting as fresh until the entry ages out -- and retried without
		// redoing the (slow) outdated fetch the runtime already answered.
		const outdatedToFetch = !packageManager.getPackageMetadata
			? []
			: this._outdatedToFetch(visiblePackages, fetchAll);
		const advisoriesToFetch = !access || !this._vulnerabilityLookup.enabled
			? []
			: fetchAll
				? visiblePackages
				: visiblePackages.filter((pkg) => this._freshEntryFor(pkg)?.vulnerabilitiesCheckedAt === undefined);

		if (outdatedToFetch.length === 0 && advisoriesToFetch.length === 0) {
			// Every package already has fresh cached metadata, just fire the event
			this._onDidRefreshPackagesInstance.fire(this.packages);
			return;
		}

		const fetch = createCancelablePromise<void>(async (token) => {
			// Advisories are version-specific, so the lookup gets installed
			// versions; the runtime's own metadata call only needs names.
			const packageSpecs = advisoriesToFetch.map((pkg): IPackageSpec => ({ name: pkg.name, version: pkg.version }));

			// Two independent sources: settle both so a slow or failing
			// vulnerability lookup can't hold up (or discard) the outdated
			// state, which is what the pane mostly renders.
			const [metadataResult, vulnerabilityResult] = await Promise.allSettled([
				packageManager.getPackageMetadata && outdatedToFetch.length > 0
					? packageManager.getPackageMetadata(outdatedToFetch.map((pkg) => pkg.name), token, { forceRefresh })
					: Promise.resolve(undefined),
				access && advisoriesToFetch.length > 0
					? this._vulnerabilityLookup.getVulnerabilities(
						this._session.runtimeMetadata.languageId,
						access,
						packageSpecs,
						token,
					)
					: Promise.resolve(undefined),
			]);

			// Re-check cancellation before writing so a cancelled fetch
			// can't pollute the cache after a caller has cleared it.
			if (token.isCancellationRequested) {
				return;
			}

			if (metadataResult.status === 'rejected' && !isCancellationError(metadataResult.reason)) {
				this._logService.warn(`[Packages] Failed to fetch package metadata: ${metadataResult.reason}`);
			}
			const metadataMap = metadataResult.status === 'fulfilled' ? metadataResult.value : undefined;
			const vulnerabilities = vulnerabilityResult.status === 'fulfilled' ? vulnerabilityResult.value : undefined;

			this._mergeAndPersistMetadata(metadataMap, anchorByName, vulnerabilities);
		});

		this._metadataFetch = fetch;

		const cancelSubscription = externalToken.onCancellationRequested(() => fetch.cancel());

		try {
			await fetch;
		} catch (err) {
			if (!isCancellationError(err)) {
				this._logService.warn(`[Packages] Failed to fetch package metadata: ${err}`);
			}
		} finally {
			cancelSubscription.dispose();
			if (this._metadataFetch === fetch) {
				this._metadataFetch = undefined;
			}
		}
	}

	/**
	 * Write fetched metadata into the in-memory cache, persist it to disk, and
	 * notify listeners. `anchorByName` is the installed versions as of when
	 * the fetch was issued, so each entry stays anchored to the version its
	 * outdated state was computed against even if an install lands mid-fetch
	 * (the `packages` getter drops mismatched entries).
	 *
	 * The two sources are merged independently: a caller that fetched only
	 * outdated state passes no `vulnerabilities`, and the advisories already
	 * cached for that version are kept rather than cleared.
	 */
	private _mergeAndPersistMetadata(
		metadataMap: Map<string, Partial<ILanguageRuntimePackage>> | undefined,
		anchorByName: Map<string, PackageMetadataAnchor>,
		vulnerabilities?: IPackageVulnerabilityResult,
	): void {
		// Only the packages some source answered for get an entry, so a
		// package nobody reported on stays uncached and is retried. For the
		// advisory lookup the queried names are the answered ones, not just
		// the names with advisories: "asked about and not mentioned" is an
		// answer too (the repository doesn't know the version), and the entry
		// records that it was given.
		const keys = new Set<string>();
		for (const name of metadataMap?.keys() ?? []) {
			keys.add(name.toLowerCase());
		}
		for (const name of vulnerabilities?.queried ?? []) {
			keys.add(name);
		}
		if (keys.size === 0) {
			return;
		}

		for (const key of keys) {
			const anchor = anchorByName.get(key);
			if (anchor === undefined) {
				// Not currently installed; nothing to anchor the entry to.
				continue;
			}
			const existing = this._metadataCache.get(key);
			// Start from the cached entry when it describes the versions
			// that are installed now, so a source that failed this round
			// keeps whatever it last reported instead of being cleared.
			const entry: ICachedPackageMetadata = isCachedMetadataFor(existing, anchor)
				? { ...existing }
				: { ...anchor };
			const metadata = metadataMap?.get(key);
			if (metadata) {
				entry.outdated = metadata.outdated;
				entry.latestVersion = metadata.latestVersion;
			}
			if (vulnerabilities?.queried.has(key)) {
				// Unlike the metadata map, an absent key here is an answer:
				// a lookup that asked about the package and didn't mention it
				// means the repository doesn't have it at this version, so any
				// advisories cached earlier can no longer be claimed. Packages
				// the lookup never reached (a failed chunk, a spent budget)
				// keep what they had -- silence there is not an all-clear.
				entry.vulnerabilities = vulnerabilities.vulnerabilities.get(key);
				// Freshness reads this back: without it, "answered with no
				// advisories" and "the lookup failed" both look like a bare
				// entry, and a transient failure would count as fresh until
				// the entry aged out.
				entry.vulnerabilitiesCheckedAt = vulnerabilities.source.fetchedAt;
			}
			this._metadataCache.set(key, entry);
		}

		if (vulnerabilities) {
			this._vulnerabilitySource = vulnerabilities.source;
		}

		// Persist only after a successful fetch so a failed or cancelled
		// fetch leaves the previous on-disk entry intact.
		this._cache.upsert(this._runtimeId, this._snapshotForPersist(), { vulnerabilitySource: this._vulnerabilitySource });

		this._onDidRefreshPackagesInstance.fire(this.packages);
	}

	async installPackages(packages: IPackageSpec[], token?: CancellationToken): Promise<void> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;

		// Loading
		this._onDidChangeInstallState.fire(true);

		try {
			await packageManager.installPackages(packages, effectiveToken);

			// Evict the affected packages so Stage 2 refetches their metadata
			// (latestVersion / outdated may have shifted relative to the install).
			this._evictPackagesFromCache(packages.map((pkg) => pkg.name));

			// Refresh packages with two-stage metadata fetch
			await this._refreshPackagesInternal(packageManager, effectiveToken);

			// Highlight the requested packages in the view. Dependencies the
			// package manager pulled in are not in `packages`, so they are
			// intentionally excluded.
			this._onDidChangePackages.fire(packages.map((pkg) => pkg.name));
		} finally {
			// Completed
			this._onDidChangeInstallState.fire(false);
		}
	}

	async uninstallPackages(packageNames: string[], token?: CancellationToken): Promise<void> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;

		// Loading
		this._onDidChangeUninstallState.fire(true);

		try {
			await this._rejectBundledOnlyUninstall(packageManager, packageNames, effectiveToken);
			await packageManager.uninstallPackages(packageNames, effectiveToken);

			// Drop cached entries for the now-removed packages.
			this._evictPackagesFromCache(packageNames);

			// Refresh packages with two-stage metadata fetch
			await this._refreshPackagesInternal(packageManager, effectiveToken);
		} finally {
			// Completed
			this._onDidChangeUninstallState.fire(false);
		}
	}

	/**
	 * Throw, before anything is uninstalled, when any of the named packages is
	 * provided only by Positron's bundle: there is no copy in the environment
	 * to remove. The list is loaded first if nothing has loaded it yet (an
	 * agent can call this before the pane ever opens), and a bundled-only name
	 * is checked again against a fresh list, since an environment copy may
	 * have been installed from a terminal since the last refresh.
	 */
	private async _rejectBundledOnlyUninstall(
		packageManager: ReturnType<typeof this.getPackageManagerOrThrow>,
		packageNames: readonly string[],
		token: CancellationToken,
	): Promise<void> {
		const requested = new Set(packageNames.map((name) => name.toLowerCase()));
		const bundledOnlyNames = () => this._packages
			.filter((pkg) => isBundledOnly(pkg) && requested.has(pkg.name.toLowerCase()))
			.map((pkg) => pkg.name);
		if (this._packages.length > 0 && bundledOnlyNames().length === 0) {
			return;
		}
		// Only the list is needed to decide. When the uninstall goes ahead,
		// the refresh after it fetches metadata, so fetching it here would be
		// wasted.
		this._packages = await packageManager.getPackages(token);
		this._onDidRefreshPackagesInstance.fire(this.packages);
		const blocked = bundledOnlyNames();
		if (blocked.length > 0) {
			// The uninstall stops here, so this is the refresh: fetch the fresh
			// list's metadata (superseding any fetch in flight).
			this._startMetadataStage(packageManager);
			throw new Error(bundledUninstallMessage(blocked, this._session.runtimeMetadata.languageId));
		}
	}

	async updatePackages(packages: IPackageSpec[], token?: CancellationToken): Promise<void> {
		const completed = await this._updatePackagesAndRefresh(packages, token);
		if (completed) {
			// Highlight the updated packages in the view.
			this._onDidChangePackages.fire(packages.map((pkg) => pkg.name));
		}
	}

	async updateOutdatedPackages(names: readonly string[], token?: CancellationToken): Promise<string[]> {
		// Use the merged `packages` view: the runtime's raw package list carries no
		// outdated state, which lives in the metadata cache and is overlaid there.
		const updatable = getUpdatablePackages(this.packages, names);
		if (updatable.length === 0) {
			return [];
		}

		// Snapshot installed versions so we can report only what changed.
		const versionsBefore = new Map(this._packages.map((pkg) => [pkg.name, pkg.version]));
		const specs: IPackageSpec[] = updatable.map((pkg) => ({ name: pkg.name, version: pkg.latestVersion }));

		const completed = await this._updatePackagesAndRefresh(specs, token);
		if (!completed) {
			return [];
		}

		const requested = new Set(updatable.map((pkg) => pkg.name));
		const updated = this._packages
			.filter((pkg) => {
				const previousVersion = versionsBefore.get(pkg.name);
				return requested.has(pkg.name) && previousVersion !== undefined && previousVersion !== pkg.version;
			})
			.map((pkg) => pkg.name)
			.sort((a, b) => a.localeCompare(b));

		// Highlight only the packages whose version changed.
		this._onDidChangePackages.fire(updated);

		return updated;
	}

	/**
	 * Shared body of `updatePackages` and `updateOutdatedPackages`: runs the
	 * backend update with the update-loading state, evicts the packages from
	 * the cache and refreshes. Does not fire `_onDidChangePackages`; callers
	 * decide what to highlight.
	 *
	 * @returns false if the update was cancelled, true otherwise.
	 */
	private async _updatePackagesAndRefresh(packages: IPackageSpec[], token?: CancellationToken): Promise<boolean> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;

		// Loading
		this._onDidChangeUpdateState.fire(true);

		try {
			await packageManager.updatePackages(packages, effectiveToken);
			if (effectiveToken.isCancellationRequested) {
				return false;
			}

			this._evictPackagesFromCache(packages.map((pkg) => pkg.name));

			// Refresh packages with two-stage metadata fetch
			await this._refreshPackagesInternal(packageManager, effectiveToken);
			return true;
		} finally {
			// Completed
			this._onDidChangeUpdateState.fire(false);
		}
	}

	async updateAllPackages(token?: CancellationToken): Promise<string[]> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;

		// Snapshot installed versions before the update. The backend's
		// updateAllPackages returns void and base R / conda don't report which
		// packages they touched, so a before/after version diff is the only
		// backend-agnostic way to know what actually changed.
		// For a bundled package, the update acts on the environment's copy.
		const versionsBefore = new Map(this._packages.map((pkg) => [pkg.name, pkg.environmentVersion ?? pkg.version]));

		// Loading
		this._onDidChangeUpdateAllState.fire(true);

		try {
			await packageManager.updateAllPackages(effectiveToken);
			if (effectiveToken.isCancellationRequested) {
				return [];
			}

			// Update-all potentially touched every installed package; evict
			// every cached entry so Stage 2 refetches them all.
			this._evictPackagesFromCache(Array.from(this._metadataCache.keys()));

			// Refresh packages with two-stage metadata fetch. Stage 1 repopulates
			// this._packages with fresh versions synchronously before returning.
			await this._refreshPackagesInternal(packageManager, effectiveToken);

			// A package was updated if its installed version changed from the
			// snapshot. Sort for a stable, predictable message.
			const updated = this._packages
				.filter((pkg) => {
					const previousVersion = versionsBefore.get(pkg.name);
					return previousVersion !== undefined && previousVersion !== (pkg.environmentVersion ?? pkg.version);
				})
				.map((pkg) => pkg.name)
				.sort((a, b) => a.localeCompare(b));

			// Highlight every package whose version changed. Update-all may
			// leave many packages untouched (already current), so diffing
			// against the pre-update snapshot avoids flashing the whole list.
			this._onDidChangePackages.fire(updated);

			return updated;
		} finally {
			// Completed
			this._onDidChangeUpdateAllState.fire(false);
		}
	}

	/**
	 * Evict the named packages from the in-memory cache. Used after
	 * install/uninstall/update operations so the upcoming Stage 2 refetches
	 * their metadata. Other packages' cached metadata is preserved.
	 *
	 * Cancels any in-flight metadata fetch so a stale write can't repopulate
	 * the slots we just cleared.
	 */
	private _evictPackagesFromCache(packageNames: readonly string[]): void {
		if (packageNames.length === 0) {
			return;
		}
		this._metadataFetch?.cancel();
		for (const name of packageNames) {
			this._metadataCache.delete(name.toLowerCase());
		}
		// Drop the on-disk entries too so a stale indicator can't outlive the
		// change if the window closes before the follow-up fetch persists.
		this._cache.evict(this._runtimeId, packageNames);
	}

	/**
	 * Build the snapshot to persist: every currently-installed package whose
	 * cached metadata matches its installed version. Excludes uninstalled
	 * packages and stale entries so the on-disk cache stays lean and trusted.
	 */
	private _snapshotForPersist(): Record<string, ICachedPackageMetadata> {
		const snapshot: Record<string, ICachedPackageMetadata> = {};
		for (const pkg of this._packages) {
			const key = pkg.name.toLowerCase();
			const metadata = this._metadataCache.get(key);
			if (isCachedMetadataFor(metadata, pkg)) {
				snapshot[key] = metadata;
			}
		}
		return snapshot;
	}

	async searchPackages(name: string, token?: CancellationToken): Promise<ILanguageRuntimePackage[]> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;
		const results = await packageManager.searchPackages(name, effectiveToken);
		if (effectiveToken.isCancellationRequested) {
			return [];
		}
		return results;
	}

	async searchPackageVersions(name: string, token?: CancellationToken): Promise<string[]> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;
		const results = await packageManager.searchPackageVersions(name, effectiveToken);
		if (effectiveToken.isCancellationRequested) {
			return [];
		}
		return results;
	}

	async getPackageDetail(name: string, token?: CancellationToken): Promise<Partial<ILanguageRuntimePackage> | undefined> {
		const packageManager = this.getPackageManagerOrThrow();
		if (!packageManager.getPackageDetail) {
			return undefined;
		}
		return packageManager.getPackageDetail(name, token);
	}

	async resolveLatestVersion(name: string, token?: CancellationToken): Promise<string | undefined> {
		const packageManager = this.getPackageManagerOrThrow();
		const effectiveToken = token ?? CancellationToken.None;
		if (!packageManager.getPackageMetadata) {
			return undefined;
		}

		// A metadata entry is only recorded for a package whose installed version
		// is known, so the installed list has to be loaded first: a caller that
		// never opened the pane (an agent) can get here before any refresh. It
		// is reloaded even when it is populated, because whether a package is
		// asked about at all depends on it: one listed as bundled only is left
		// out, and an environment copy installed since the last refresh changes
		// that.
		this._packages = await packageManager.getPackages(effectiveToken);
		this._onDidRefreshPackagesInstance.fire(this.packages);

		// Force the fetch rather than trusting the freshness window: "the latest
		// version" has to be answered against the repositories as they are now,
		// not as they were when the cache was last written. Awaited, unlike the
		// background fetch a refresh kicks off, because the answer is the point.
		await this._fetchAndMergeMetadata(packageManager, effectiveToken, true, true);
		if (effectiveToken.isCancellationRequested) {
			return undefined;
		}

		const target = name.toLowerCase();
		return this.packages.find((pkg) => pkg.name.toLowerCase() === target)?.latestVersion;
	}

	async getPackagesSnapshot(
		token: CancellationToken = CancellationToken.None,
		options: IPackagesSnapshotOptions = {},
	): Promise<IPackagesSnapshot> {
		// Unlike every other method here, a missing package manager is not an
		// error: the caller asked what this session has, and "this runtime
		// doesn't do packages" is a real answer.
		const packageManager = this._session.getPackageManager?.();
		if (!packageManager) {
			return this._snapshotResult([], 'unsupported', this._vulnerabilityStatus('cached'));
		}

		const listCts = new CancellationTokenSource(token);
		try {
			// Read the list live on every call rather than trusting
			// this._packages: the command's contract is "what is installed
			// now", and a package installed outside Positron (pip install in
			// the console) would otherwise never appear. Kernel-local and
			// bounded, so a dead kernel can't hang the caller.
			const packages = await raceTimeout(
				packageManager.getPackages(listCts.token),
				options.listTimeoutMs ?? PACKAGES_SNAPSHOT_LIST_TIMEOUT_MS,
				() => listCts.cancel(),
			);
			if (packages === undefined) {
				throw new Error('Timed out reading the installed packages.');
			}
			this._packages = packages;
			// Mirror refreshPackages' stage 1: the pane should show the list
			// this caller was just told about.
			this._onDidRefreshPackagesInstance.fire(this.packages);
		} finally {
			listCts.dispose();
		}

		// A runtime with no outdated state can still have advisories: the
		// lookup is Positron's own and doesn't go through getPackageMetadata.
		// So this labels the outdated stage rather than returning early.
		const outdatedSupported = packageManager.getPackageMetadata !== undefined;

		if (this._packages.length === 0) {
			// Nothing installed, so there is no outdated state to be had and
			// nothing to ask about: the empty list is already current on both
			// counts.
			return this._snapshotResult([], outdatedSupported ? 'fresh' : 'unsupported', this._vulnerabilityStatus('fresh'));
		}

		// The join below and the outdated stage after it share one budget:
		// joining someone else's fetch must not buy the fetch after it a
		// second full timeout.
		const metadataDeadline = Date.now() +
			(options.metadataTimeoutMs ?? PACKAGES_SNAPSHOT_METADATA_TIMEOUT_MS);

		// A metadata fetch already in flight belongs to the pane -- possibly a
		// user-forced refresh, whose recompute must not be dropped. Join it
		// instead of preempting it (or duplicating its repository queries);
		// whatever it caches serves this caller too. Both stages wait on it,
		// since that fetch fills both.
		const inflight = this._metadataFetch;
		if (inflight) {
			const joined = await raceTimeout(
				// Failure is fine here: the stages below are the fallback.
				inflight.then(() => true, () => true),
				metadataDeadline - Date.now(),
			);
			if (joined === undefined) {
				// Not ours to cancel; report what the cache has. Neither stage
				// got to run: the wait this caller was willing to make has
				// already been spent on someone else's fetch.
				return this._snapshotResult(this.packages, 'timed-out', this._vulnerabilityStatus('timed-out'));
			}
		}

		// Anchor entries to the versions installed when the fetch was issued,
		// as _fetchAndMergeMetadata does, so an install landing mid-fetch can't
		// mis-anchor them. Shared by both stages: they were issued together.
		//
		// `visiblePackages` is the first occurrence of each name -- the copy the
		// pane shows, and the one the cache's single entry per name has to
		// describe. The advisory stage asks about these rather than about the
		// map's keys: the keys are lowercased for the cache, and a repository
		// asked about 'matrix' has not been asked about 'Matrix'.
		const { visiblePackages, anchorByName } = this._visiblePackagesWithAnchors();

		// A cache still inside its freshness window is exactly what the pane
		// shows, so only refetch everything once it has aged out; gap-filling
		// happens either way. Read once and shared: both stages judge staleness
		// against the same entry, and reading it twice would re-parse the
		// persisted blob for the same answer.
		const fetchAll = !this._cache.isFresh(this._runtimeId);

		// Run the two stages concurrently, as the pane's background fetch does:
		// they read different sources, so a caller waits the longer budget
		// rather than the sum, and neither can discard or delay the other's
		// answer. Each holds its own cancellation source, so one stage's timeout
		// can't cancel the other's in-flight request.
		const [metadataStatus, vulnerabilityStatus] = await Promise.all([
			outdatedSupported
				? this._snapshotOutdatedStage(packageManager, visiblePackages, anchorByName, token, metadataDeadline, fetchAll)
				: Promise.resolve<PackagesMetadataStatus>('unsupported'),
			// A caller that won't report advisories skips the lookup: it is the
			// slow stage, and running it only to drop the result would defeat the
			// point of the compact list. The packages then carry no advisories,
			// so 'cached' here means "not looked up", not "as of the last fetch".
			options.includeVulnerabilities === false
				? Promise.resolve<PackagesVulnerabilityStatus>(this._vulnerabilityStatus('cached'))
				: this._snapshotVulnerabilityStage(
					packageManager,
					visiblePackages,
					anchorByName,
					token,
					options.vulnerabilityTimeoutMs ?? PACKAGES_SNAPSHOT_VULNERABILITY_TIMEOUT_MS,
					fetchAll,
				),
		]);

		return this._snapshotResult(this.packages, metadataStatus, vulnerabilityStatus);
	}

	/**
	 * Assembles a snapshot, naming the advisory source only when the snapshot
	 * actually carries advisories to attribute.
	 */
	private _snapshotResult(
		packages: ILanguageRuntimePackage[],
		metadataStatus: PackagesMetadataStatus,
		vulnerabilityStatus: PackagesVulnerabilityStatus,
	): IPackagesSnapshot {
		return {
			packages,
			metadataStatus,
			vulnerabilityStatus,
			// With lookups off the packages carry no advisories, so the
			// instance that once served them would be describing data that
			// isn't in this snapshot.
			vulnerabilitySource: vulnerabilityStatus === 'disabled' ? undefined : this._vulnerabilitySource,
		};
	}

	/**
	 * The advisory status to report when `status` is what the lookup itself
	 * would say. The setting overrides it: with lookups off, nothing was asked
	 * and nothing is reported, whatever the cache still holds.
	 */
	private _vulnerabilityStatus(status: PackagesVulnerabilityStatus): PackagesVulnerabilityStatus {
		return this._vulnerabilityLookup.enabled ? status : 'disabled';
	}

	/**
	 * The snapshot's outdated/latestVersion stage: fills the cache's gaps from
	 * the runtime's package manager and says how far the result can be trusted.
	 *
	 * Fetched directly rather than through _fetchAndMergeMetadata: that helper
	 * preempts whatever fetch is in flight and swallows failures -- both wrong
	 * for a read-only foreground caller that has to label its answer.
	 * @param packageManager The session's package manager.
	 * @param visiblePackages One package per name: the copies the pane shows.
	 * @param anchorByName Installed versions as of when the stage was issued.
	 * @param callerToken The caller's cancellation token.
	 * @param deadline Epoch ms by which the stage must have answered.
	 * @param fetchAll Whether the cached entry has aged out of its freshness
	 * window, so every package is refetched rather than only the gaps.
	 */
	private async _snapshotOutdatedStage(
		packageManager: {
			getPackageMetadata?: (packageNames: string[], token?: CancellationToken, options?: IPackageMetadataOptions) => Promise<Map<string, Partial<ILanguageRuntimePackage>> | undefined>;
		},
		visiblePackages: readonly ILanguageRuntimePackage[],
		anchorByName: Map<string, PackageMetadataAnchor>,
		callerToken: CancellationToken,
		deadline: number,
		fetchAll: boolean,
	): Promise<PackagesMetadataStatus> {
		// Asks about the visible copies, as the advisory stage and the pane's
		// background fetch do. A shadowed duplicate carries the other copy's
		// version, so it never matches the cache's single entry per name: it
		// would look like a permanent gap, refetched on every call and merged
		// straight back under the visible copy's version.
		const packagesToFetch = this._outdatedToFetch(visiblePackages, fetchAll);
		if (packagesToFetch.length === 0) {
			return 'cached';
		}

		const cts = new CancellationTokenSource(callerToken);
		try {
			// Bounded because this stage leaves the machine (CRAN/P3M/PyPI).
			// The .then wrapper keeps a timeout (raceTimeout's undefined)
			// distinguishable from the manager itself answering undefined (no
			// metadata support at runtime).
			let outcome: { map: Map<string, Partial<ILanguageRuntimePackage>> | undefined } | undefined;
			try {
				outcome = await raceTimeout(
					// 'fresh' promises a repository query, so the runtime must not answer from its own cache.
					packageManager.getPackageMetadata!(packagesToFetch.map((pkg) => pkg.name), cts.token, { forceRefresh: fetchAll })
						.then((map) => ({ map })),
					deadline - Date.now(),
					() => cts.cancel(),
				);
			} catch (err) {
				// Our own timeout resolves the race with undefined before it
				// cancels, so a cancellation landing here is the caller's.
				if (isCancellationError(err) && callerToken.isCancellationRequested) {
					throw err;
				}
				this._logService.warn(`[Packages] Snapshot metadata fetch failed: ${err}`);
				return 'fetch-failed';
			}
			if (outcome === undefined) {
				// On expiry the packages getter still merges whatever cached
				// metadata is valid, which is a better answer than none --
				// the status says so.
				return 'timed-out';
			}
			if (outcome.map === undefined) {
				return 'unsupported';
			}
			if (outcome.map.size > 0) {
				this._mergeAndPersistMetadata(outcome.map, anchorByName);
			}
			return fetchAll ? 'fresh' : 'cached';
		} finally {
			cts.dispose();
		}
	}

	/**
	 * The snapshot's security advisory stage: asks Package Manager about the
	 * installed versions it has no answer for yet, and says how far the result
	 * can be trusted.
	 *
	 * Gap-filled rather than opt-in, on the same terms as the outdated stage: a
	 * caller asking what is installed shouldn't have to ask a second time to
	 * find out whether any of it is vulnerable. Because the gap is judged
	 * against `vulnerabilitiesCheckedAt` rather than the presence of
	 * advisories, "asked and told nothing" counts as answered and isn't re-asked
	 * on every call.
	 * @param packageManager The session's package manager.
	 * @param visiblePackages One package per name: the copies the pane shows.
	 * @param anchorByName Installed versions as of when the stage was issued.
	 * @param callerToken The caller's cancellation token.
	 * @param timeoutMs How long the lookup may take.
	 * @param fetchAll Whether the cached entry has aged out of its freshness
	 * window, so every package is refetched rather than only the gaps.
	 */
	private async _snapshotVulnerabilityStage(
		packageManager: {
			packageRepositoryUrl?: (token?: CancellationToken) => Promise<string | undefined>;
			repositoryRequest?: (request: IPackageRepositoryRequest, token?: CancellationToken) => Promise<IPackageRepositoryResponse>;
		},
		visiblePackages: readonly ILanguageRuntimePackage[],
		anchorByName: Map<string, PackageMetadataAnchor>,
		callerToken: CancellationToken,
		timeoutMs: number,
		fetchAll: boolean,
	): Promise<PackagesVulnerabilityStatus> {
		if (!this._vulnerabilityLookup.enabled) {
			return 'disabled';
		}

		const packagesToFetch = fetchAll
			? visiblePackages
			: visiblePackages.filter((pkg) => this._freshEntryFor(pkg)?.vulnerabilitiesCheckedAt === undefined);
		if (packagesToFetch.length === 0) {
			return 'cached';
		}

		// The lookup needs the runtime's host to make its requests (the
		// renderer can't reach a Package Manager API), so a runtime that can't
		// carry one can never serve advisories. Both hooks are invoked as
		// methods on the package manager rather than pulled out into locals
		// first: the main-thread adapter reads `this._proxy`, so an unbound
		// call throws.
		if (!packageManager.repositoryRequest) {
			return 'unavailable';
		}
		const access: IPackageRepositoryAccess = {
			resolveUrl: (lookupToken) => packageManager.packageRepositoryUrl?.(lookupToken) ?? Promise.resolve(undefined),
			request: (request, requestToken) => packageManager.repositoryRequest!(request, requestToken),
		};

		// Advisories are version-specific, so the lookup gets installed
		// versions rather than bare names.
		const specs = packagesToFetch.map((pkg): IPackageSpec => ({ name: pkg.name, version: pkg.version }));

		// Only version-pinned specs are ever asked about -- an unpinned name
		// answers for the latest release, not the installed one -- so this, not
		// `specs.length`, is what a complete answer covers.
		const askableCount = specs.filter((spec) => !!spec.version).length;

		// The lookup clamps whatever budget it is handed to its own 90s
		// ceiling, so mirror the clamp: the elapsed-time judgment below and the
		// backstop must measure against the budget the lookup actually ran
		// under, or a caller timeout above the ceiling would label a
		// budget-exhausted lookup 'unavailable'.
		const budgetMs = Math.min(timeoutMs, TOTAL_BUDGET_MS);
		const cts = new CancellationTokenSource(callerToken);
		const startedAt = Date.now();
		try {
			// The lookup's own budget is sized for the pane's background fetch
			// (90s), which is far more than a caller waiting on an answer will
			// sit through, so this caller's budget is handed to the lookup
			// instead. It asks in chunks and keeps whatever answered before the
			// budget ran out, so a partial answer is persisted and the next
			// call fills the rest; racing the promise from out here would drop
			// every chunk that had already come back. The raceTimeout is only a
			// backstop for a request that ignores its own timeout, hence the
			// grace: the lookup's budget is meant to be what expires first.
			let outcome: { result: IPackageVulnerabilityResult | undefined } | undefined;
			try {
				outcome = await raceTimeout(
					this._vulnerabilityLookup
						.getVulnerabilities(this._session.runtimeMetadata.languageId, access, specs, cts.token, budgetMs)
						.then((result) => ({ result })),
					budgetMs + Math.min(budgetMs, PACKAGES_SNAPSHOT_VULNERABILITY_GRACE_MS),
					() => cts.cancel(),
				);
			} catch (err) {
				// As in the outdated stage, a cancellation landing here is the
				// caller's: our own timeout resolves the race first.
				if (isCancellationError(err) && callerToken.isCancellationRequested) {
					throw err;
				}
				this._logService.warn(`[Packages] Snapshot vulnerability lookup failed: ${err}`);
				return 'unavailable';
			}
			if (outcome === undefined) {
				return 'timed-out';
			}
			if (outcome.result === undefined) {
				// Nothing at all came back: no Package Manager that reports
				// advisories, or a failure the lookup already logged and
				// swallowed. Those are indistinguishable from here, but a
				// lookup that spent the whole budget was answering, not
				// missing, and 'timed-out' is the honest label for a caller
				// deciding whether asking again is worth anything.
				return Date.now() - startedAt >= budgetMs ? 'timed-out' : 'unavailable';
			}
			this._mergeAndPersistMetadata(undefined, anchorByName, outcome.result);
			if (outcome.result.queried.size < askableCount) {
				// The lookup ran out of budget (or a request failed) partway
				// through its chunks. What it did answer is merged above, but
				// the packages it never reached still have no advisory data, so
				// this is not the full answer 'fresh' or 'cached' would claim.
				return 'timed-out';
			}
			// A gap-fill leaves the rest of the advisories as of the last full
			// lookup, which is what 'cached' says; only refetching everything
			// makes the whole set current.
			return fetchAll ? 'fresh' : 'cached';
		} finally {
			cts.dispose();
		}
	}

	/**
	 * Attaches to the runtime to listen for state changes and trigger initial refresh.
	 */
	attachRuntime(): void {
		// Clear any existing disposables to avoid duplicate handlers if re-attaching.
		this._runtimeDisposableStore.clear();

		// Add the onDidChangeRuntimeState event handler to refresh packages when ready
		this._runtimeDisposableStore.add(
			this._session.onDidChangeRuntimeState(async runtimeState => {
				if (runtimeState === RuntimeState.Ready) {
					// Refresh packages when the runtime becomes ready (once at startup)
					try {
						await this.refreshPackages();
					} catch (err) {
						this._logService.warn(`[Packages] Failed to refresh packages on state change: ${err}`);
					}
				} else if (runtimeState === RuntimeState.Exited) {
					this.detachRuntime();
				}
			})
		);

		// If the runtime is already ready, refresh packages immediately
		const currentState = this._session.getRuntimeState();
		if (currentState === RuntimeState.Ready ||
			currentState === RuntimeState.Idle ||
			currentState === RuntimeState.Busy) {
			this.refreshPackages().catch(err => {
				this._logService.warn(`[Packages] Failed to refresh packages on attach: ${err}`);
			});
		}
	}

	/**
	 * Detaches from the runtime and cleans up disposables.
	 */
	detachRuntime(): void {
		// Clear all disposables associated with the attached runtime.
		// We use clear() instead of dispose() to not mark the store as disposed.
		this._runtimeDisposableStore.clear();
	}

	override dispose(): void {
		this._metadataFetch?.cancel();
		super.dispose();
	}

}
