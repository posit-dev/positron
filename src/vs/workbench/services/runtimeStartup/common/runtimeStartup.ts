/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../nls.js';
import * as perf from '../../../../base/common/performance.js';
import { equals } from '../../../../base/common/arrays.js';
import { Disposable, DisposableMap, IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IEphemeralStateService } from '../../../../platform/ephemeralState/common/ephemeralState.js';
import { IExtensionService } from '../../extensions/common/extensions.js';
import { comparePickerRuntimes, IHostedLanguageContribution, ILanguageRuntimeExit, ILanguageRuntimeMetadata, ILanguageRuntimeRecommendation, ILanguageRuntimeService, IRuntimeManager, IRuntimeRootSignature, LanguageRuntimeArchitecture, LanguageRuntimeSessionLocation, LanguageRuntimeSessionMode, LanguageRuntimeStartupBehavior, RuntimeExitReason, RuntimeStartupPhase, RuntimeState, LanguageStartupBehavior, formatLanguageRuntimeMetadata, signaturesEqual } from '../../languageRuntime/common/languageRuntimeService.js';
import { IPreferredRuntime, IRuntimeAutoStartEvent, IRuntimeStartupService, ISessionRestoreFailedEvent, PreferredRuntimeReason, SerializedSessionMetadata } from './runtimeStartupService.js';
import { cachedRuntimeMetadata, IRuntimeDiscoveryCache, IRuntimeFingerprint, RUNTIME_DISCOVERY_CACHE_REFRESH_INTERVAL_DAYS_DEFAULT, RUNTIME_DISCOVERY_CACHE_REFRESH_INTERVAL_DAYS_SETTING } from './runtimeDiscoveryCacheService.js';
import { ILanguageRuntimeSession, ILanguageRuntimeSessionStateEvent, IRuntimeSessionService, reviveRuntimeSessionMetadata, RuntimeStartMode, IRuntimeSessionStartReason, SessionStartReasonId, SUSPEND_ENABLED_SETTING } from '../../runtimeSession/common/runtimeSessionService.js';
import { createInterpreterVariant, getLanguageDefinitions, getMatchingDefinitions, IInterpreterDefinition, INTERPRETER_DEFINITIONS_KEY, INTERPRETER_DISCOVERY_KEY } from '../../languageRuntime/common/interpreterDefinitions.js';
import { ExtensionsRegistry } from '../../extensions/common/extensionsRegistry.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { ILifecycleService, ShutdownReason } from '../../lifecycle/common/lifecycle.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { IPositronNewFolderService } from '../../positronNewFolder/common/positronNewFolder.js';
import { IWorkbenchEnvironmentService } from '../../environment/common/environmentService.js';
import { IPositronModalDialogsService } from '../../positronModalDialogs/common/positronModalDialogs.js';
import { ExecutionEntryType, IExecutionHistoryService } from '../../positronHistory/common/executionHistoryService.js';
import { IPositronVariablesService } from '../../positronVariables/common/interfaces/positronVariablesService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreService } from '../../runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { describeSuspendStoreSpace, formatSize, suspendBytesNeeded, suspendStoreSpace } from '../../runtimeSuspendStore/common/suspendStoreSpace.js';
import { isWeb } from '../../../../base/common/platform.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Barrier, Limiter, raceTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { arch as systemArch } from '../../../../base/common/process.js';

interface ILanguageRuntimeProviderMetadata {
	languageId: string;
}

/** A queued background revalidation for a cache entry whose fingerprint changed. */
interface ICacheRevalidationTask {
	extensionId: string;
	languageId: string;
	metadata: ILanguageRuntimeMetadata;
	freshFingerprint: IRuntimeFingerprint;
}

/**
 * Discovery plan for a single ext host: which of its hosted language
 * contributions need to actually run discovery this pass, and which the
 * cache already covers and so should be filtered out of the ext-host's
 * discoverer loop.
 */
interface IManagerDiscoveryPlan {
	manager: IRuntimeManager;
	/**
	 * `(extensionId, languageId)` pairs whose discovery the ext host should
	 * run. Carries the full contribution so signature recording at discovery
	 * start can stamp the precise buckets being enumerated.
	 */
	runContributions: IHostedLanguageContribution[];
	/** Language IDs the ext host should NOT discover this pass (cache hit). */
	skipLanguageIds: string[];
}

/**
 * The serialization format for affiliated runtime metadata.
 */
interface IAffiliatedRuntimeMetadata {
	metadata: ILanguageRuntimeMetadata;
	lastUsed: number;
	lastStarted: number;
}

/**
 * Key for storing the set of persistent workspace session list.
 *
 * The session list is stored (by default) in ephemeral storage; this persists
 * across browser reloads/reconnects, but not across Positron sessions.
 *
 * Sessions can also be persisted across Positron sessions in workspace
 * storage, if the kernel supervisor is configured to do so.
 *
 * Amended with the workspace ID to allow for multiple workspaces to store their
 * sessions separately, and with a version number to allow for future changes to
 * the storage format.
 */
const PERSISTENT_WORKSPACE_SESSIONS = 'positron.workspaceSessionList.v3';

/**
 * Storage key for the count of runtimes registered at the end of the last
 * completed discovery pass. Used to drive a determinate progress bar in the
 * console "Discovering interpreters" UI.
 */
const LAST_DISCOVERY_RUNTIME_COUNT_KEY = 'positron.runtime.lastDiscoveryRuntimeCount';

/**
 * Orders sessions to restore: the console the user focused last first, then
 * the rest by last used time, most recent first. Reconnecting brings the first
 * console to the front, and the console in front is saved as the language's
 * affiliated runtime, so the order decides which runtime starts next time.
 * Defaults to 0 so we can restore sessions that didn't persist a last used time.
 */
function compareRestoredSessions(a: SerializedSessionMetadata, b: SerializedSessionMetadata): number {
	if (!!a.isLastActiveConsole !== !!b.isLastActiveConsole) {
		return a.isLastActiveConsole ? -1 : 1;
	}
	return (b.lastUsed ?? 0) - (a.lastUsed ?? 0);
}

/** Whether a session is suspended or on its way there. */
function isSuspendedState(state: RuntimeState): boolean {
	return state === RuntimeState.Suspended || state === RuntimeState.Suspending;
}

const languageRuntimeExtPoint =
	ExtensionsRegistry.registerExtensionPoint<ILanguageRuntimeProviderMetadata[]>({
		extensionPoint: 'languageRuntimes',
		jsonSchema: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					languageId: {
						type: 'string',
						description: nls.localize('contributes.languageRuntime.languageId', 'The language ID for which this extension provides runtime services.'),
					}
				}
			}
		}
	});

/**
 * The runtimes that could be a language's preferred runtime, one per rule.
 */
export interface IPreferredRuntimeSources {
	/** The runtime backing the active console session for the language. */
	readonly activeConsole?: ILanguageRuntimeMetadata;
	/** The runtime affiliated with the workspace, unless the language's startup behavior is Recommended. */
	readonly affiliated?: ILanguageRuntimeMetadata;
	/** The most recently started runtime for the language. */
	readonly recentlyStarted?: ILanguageRuntimeMetadata;
	/** The runtime the language's extension recommended for the workspace. */
	readonly recommended?: ILanguageRuntimeMetadata;
	/** A registered runtime for the language; see `firstInPickerOrder`. */
	readonly fallback?: ILanguageRuntimeMetadata;
}

/**
 * The runtime the interpreter picker lists first (e.g. the current R), or the
 * first registered one when none has picker info. Registration order follows
 * discovery and the discovery cache, so it differs from window to window.
 *
 * @param runtimes The registered runtimes for one language.
 * @returns The runtime to fall back to, or undefined if there are none.
 */
export function firstInPickerOrder(runtimes: readonly ILanguageRuntimeMetadata[]): ILanguageRuntimeMetadata | undefined {
	const pickerRuntimes = runtimes.filter(runtime => runtime.picker);
	return pickerRuntimes.length > 0 ? [...pickerRuntimes].sort(comparePickerRuntimes)[0] : runtimes[0];
}

/**
 * Picks the preferred runtime from `sources`, and the rule that picked it.
 *
 * Preference order:
 *   1. The runtime backing the active console session for the language
 *   2. The runtime affiliated with the workspace, unless the language's
 *      startup behavior is Recommended
 *   3. The most recently started runtime for the language
 *   4. The runtime the language's extension recommended for the workspace
 *   5. The runtime the interpreter picker lists first (see `firstInPickerOrder`)
 *
 * A source can outlive the runtime it names (e.g. a session restored across a
 * window reload), so a runtime `getRegisteredRuntime` doesn't know falls
 * through to the next source rather than being returned.
 *
 * @param sources The candidate runtimes, one per rule.
 * @param getRegisteredRuntime Looks up a registered runtime by id.
 * @returns The preferred runtime and the reason, or undefined if no source names a registered runtime.
 */
export function choosePreferredRuntime(
	sources: IPreferredRuntimeSources,
	getRegisteredRuntime: (runtimeId: string) => ILanguageRuntimeMetadata | undefined
): IPreferredRuntime | undefined {
	const found = (metadata: ILanguageRuntimeMetadata | undefined, reason: PreferredRuntimeReason) => {
		const runtime = metadata && getRegisteredRuntime(metadata.runtimeId);
		return runtime ? { runtime, reason } : undefined;
	};
	const fromRecommendation = () => {
		const preferred = found(sources.recommended, PreferredRuntimeReason.Recommended);
		return preferred && { ...preferred, recommendationReason: sources.recommended?.picker?.recommendationReason };
	};
	return found(sources.activeConsole, PreferredRuntimeReason.RunningConsole)
		?? found(sources.affiliated, PreferredRuntimeReason.WorkspaceAffiliation)
		?? found(sources.recentlyStarted, PreferredRuntimeReason.RecentlyStarted)
		?? fromRecommendation()
		?? found(sources.fallback, PreferredRuntimeReason.Fallback);
}

export class RuntimeStartupService extends Disposable implements IRuntimeStartupService {

	// Needed for service branding in dependency injector.
	declare readonly _serviceBrand: undefined;

	// v3: earlier versions saved R's and Python's recommendations as the
	// affiliated runtime, never started. Those languages now choose again on
	// every open, so migrateAffiliatedRuntimes() drops those records when it
	// moves the v2 records to v3.
	private readonly storageKey = 'positron.affiliatedRuntimeMetadata.v3';
	private readonly v2StorageKey = 'positron.affiliatedRuntimeMetadata.v2';

	// The language packs; a map of language ID to a list of extensions that provide the language.
	private readonly _languagePacks: Map<string, Array<ExtensionIdentifier>> = new Map();

	private readonly _onDidChangeLanguageIds = this._register(new Emitter<readonly string[]>());
	readonly onDidChangeLanguageIds = this._onDidChangeLanguageIds.event;

	// The language IDs as of the last `onDidChangeLanguageIds` event.
	private _lastLanguageIds: readonly string[] = [];

	get languageIds(): readonly string[] {
		return [...new Set([
			...this._languagePacks.keys(),
			...this._languageRuntimeService.registeredRuntimes.map(runtime => runtime.languageId),
		])].sort();
	}

	// The set of encountered languages.
	private readonly _encounteredLanguagesByLanguageId = new Set<string>();

	// The languages whose first file opened before the language could start
	// a runtime for it. Each starts once it is asked after discovery.
	private readonly _languagesOpenedBeforeAsked = new Set<string>();

	// The languages whose affiliated runtime starts in the background and
	// has not started yet. Opening a file of one starts nothing, so it can't
	// start a second console, or the runtime the pinned check replaces.
	private readonly _affiliationStartsPending = new Set<string>();

	// A map of most recently started runtimes. This is keyed by the languageId
	// (metadata.languageId) of the runtime.
	private readonly _mostRecentlyStartedRuntimesByLanguageId = new Map<string, ILanguageRuntimeMetadata>();

	// The listener for the end of each started session, keyed by session ID.
	private readonly _sessionEndListeners = this._register(new DisposableMap<string>());

	// The runtime each language's extension recommended for this workspace,
	// from the ask at startup or the ask after discovery. Keyed by languageId.
	private readonly _recommendedRuntimesByLanguageId = new Map<string, ILanguageRuntimeMetadata>();

	// The languages whose recommendation came from a manager that opted out
	// of being the project default (`isProjectDefault === false`).
	private readonly _optedOutLanguageIds = new Set<string>();

	// Whether the post-discovery start for languages set to Always has run.
	private _alwaysStartRan = false;

	// The languages each extension host is still discovering on this
	// discovery pass, keyed by runtime manager ID.
	private readonly _languagesDiscoveringByManagerId = new Map<number, Set<string>>();

	// Whether every extension host's languages are known on this discovery
	// pass. If not, no language is asked for its recommendation until every
	// language finished discovery.
	private _discoveringLanguagesKnown = false;

	// The languages whose discovery finished on this pass before every
	// language finished, and that were asked for a recommendation then.
	private readonly _languagesDiscovered = new Set<string>();

	// The ask after discovery for each language asked on this pass. A
	// language is asked at most once per pass.
	private readonly _asksAfterDiscovery = new Map<string, Promise<ILanguageRuntimeMetadata[]>>();

	// For each language asked before every language finished discovery, the
	// ask and the start of an Implicit answer.
	private readonly _earlyRecommendationsAfterDiscovery = new Map<string, Promise<void>>();

	// Set while the recommendation code registers a runtime, so registration
	// does not auto-start it before the recommendation chooses what to start.
	private _suppressRegistrationAutoStart = false;

	// The latest ask after discovery, once one has begun. A runtime that
	// registers after it (e.g. a .venv made in the folder) can change the
	// answer, so its language is asked again.
	private _recommendAfterDiscovery: Promise<void> | undefined;

	// Languages to ask again, and the ask in flight, if any.
	private readonly _staleRecommendationLanguageIds = new Set<string>();
	private _refreshingRecommendations: Promise<void> | undefined;
	// Languages whose recommendation went away, asked again when a runtime registers.
	private readonly _droppedRecommendationLanguageIds = new Set<string>();

	// Asks again once registrations settle, so a burst of them (e.g. on
	// folder open) asks once.
	private readonly _refreshRecommendationsScheduler = this._register(
		new RunOnceScheduler(() => this.refreshStaleRecommendations(), 500));

	// A map of each extension host and its runtime discovery completion state.
	// This is keyed by the the extension host's mainThreadLanguageRuntime's id
	// This map is used to determine if runtime discovery has been completed
	// across all extension hosts.
	private readonly _discoveryCompleteByExtHostId = new Map<number, boolean>();

	// The set of extensions that have already been activated. Used to avoid
	// redundant activation calls across the many code paths that can trigger
	// extension activation.
	private readonly _activatedExtensions = new Set<string>();

	// The pinned check for each language, keyed by language ID, or its time
	// limit if that ends first. The check runs once per language per window,
	// the first time the language's extensions are activated.
	private readonly _pinnedChecks = new Map<string, Promise<void>>();

	// The default interpreter set in each language's settings, keyed by
	// language ID, with the times of the affiliated runtime it stands in for.
	// getAffiliatedRuntime() returns it in place of the saved affiliation for
	// the rest of this launch, but it is never saved itself: it is only saved
	// when it starts, like any other runtime. Saving any affiliation for the
	// language removes it. startAffiliatedRuntime() gives it the pinned start
	// reason.
	private readonly _pinnedAffiliations = new Map<string, IAffiliatedRuntimeMetadata>();

	// The session that last saved each language's affiliated runtime, by
	// language ID. Only that session's shutdown clears it.
	private readonly _affiliatedSessionByLanguage = new Map<string, string>();

	// The current startup phase
	private _startupPhase: RuntimeStartupPhase;

	// Cached count of runtimes registered at the end of the last completed
	// discovery pass. Loaded from storage at construction; written when phase
	// transitions to Complete.
	private _lastDiscoveryRuntimeCount: number = 0;

	// Whether a background full-discovery / revalidation pass is currently
	// running. Tracked separately from `_startupPhase` because a background
	// pass can coexist with `Complete`: warm starts surface "ready for input"
	// before cache revalidation I/O has settled.
	private _backgroundDiscoveryInProgress = false;

	// Whether we are shutting down
	private _shuttingDown = false;

	/// The active set of runtime managers. Each represents an extension host
	/// running one or extensions that provide runtimes.
	private _runtimeManagers: IRuntimeManager[] = [];

	/// The event emitter for the onWillAutoStartRuntime event.
	private readonly _onWillAutoStartRuntime: Emitter<IRuntimeAutoStartEvent>;

	/// The event emitter for the onSessionRestoreFailure event.
	private readonly _onSessionRestoreFailure: Emitter<ISessionRestoreFailedEvent>;

	private _restoredSessions: SerializedSessionMetadata[] = [];
	private _foundRestoredSessions: Barrier = new Barrier();

	/// The restored sessions that Posit Workbench suspended, which resume.
	private readonly _hostSuspendedSessionIds = new Set<string>();

	/// Tracks whether the first runtime has reached ready state
	private _firstRuntimeReady = false;

	/// A unique identifier for this window. This is used to identify the
	/// persisted sessions that belong to it.
	private _localWindowId: string;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IEphemeralStateService private readonly _ephemeralStateService: IEphemeralStateService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@ILanguageRuntimeService private readonly _languageRuntimeService: ILanguageRuntimeService,
		@ILanguageService private readonly _languageService: ILanguageService,
		@ILifecycleService private readonly _lifecycleService: ILifecycleService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IPositronNewFolderService private readonly _newFolderService: IPositronNewFolderService,
		@IProgressService private readonly _progressService: IProgressService,
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@IStorageService private readonly _storageService: IStorageService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IRuntimeDiscoveryCache private readonly _discoveryCache: IRuntimeDiscoveryCache,
		@IPositronModalDialogsService private readonly _positronModalDialogsService: IPositronModalDialogsService,
		@IExecutionHistoryService private readonly _executionHistoryService: IExecutionHistoryService,
		@ICommandService private readonly _commandService: ICommandService,
		@IRuntimeSuspendStoreService private readonly _suspendStoreService: IRuntimeSuspendStoreService,
		@IPositronVariablesService private readonly _positronVariablesService: IPositronVariablesService,
	) {

		super();

		perf.mark('code/positron/runtimeStartupBegin');

		this._onWillAutoStartRuntime = new Emitter<IRuntimeAutoStartEvent>();
		this._onSessionRestoreFailure = new Emitter<ISessionRestoreFailedEvent>();
		this._register(this._onSessionRestoreFailure);
		this._register(this._onWillAutoStartRuntime);
		this.onWillAutoStartRuntime = this._onWillAutoStartRuntime.event;
		this.onSessionRestoreFailure = this._onSessionRestoreFailure.event;

		// Keep the history of the sessions that are active or restored.
		this._register(this.onSessionRestoreFailure(evt => {
			this._executionHistoryService.deleteSessionHistory(evt.sessionId);
		}));
		this.getRestoredSessions().then(sessions => {
			this._executionHistoryService.pruneStorage(sessions);
		});

		// Generate a short (8 character) random hex string to use as a unique
		// identifier for this window.
		this._localWindowId = `window-${Math.random().toString(16).substring(2, 10)}`;

		this._register(
			this._runtimeSessionService.onDidChangeForegroundSession(
				this.onDidChangeActiveRuntime, this));
		this._register(
			this._runtimeSessionService.onDidChangeRuntimeState(
				this.onDidChangeSessionState, this));

		this._register(
			this._languageRuntimeService.onDidRegisterRuntime(
				this.onDidRegisterRuntime, this));

		this._startupPhase = _languageRuntimeService.startupPhase;
		perf.mark(`code/positron/runtimeStartupPhase/${this._startupPhase}`);

		this.migrateAffiliatedRuntimes();

		this._lastDiscoveryRuntimeCount = this._storageService.getNumber(
			LAST_DISCOVERY_RUNTIME_COUNT_KEY, StorageScope.APPLICATION, 0);
		this._register(
			this._languageRuntimeService.onDidChangeRuntimeStartupPhase(
				(phase) => {
					this._logService.debug(`[Runtime startup] Phase changed to '${phase}'`);
					if (this._startupPhase !== phase) {
						this._startupPhase = phase;
						perf.mark(`code/positron/runtimeStartupPhase/${phase}`);
					}
				}));


		this._register(this._runtimeSessionService.onWillStartSession(e => {
			this._register(e.session.onDidEncounterStartupFailure(_exit => {
				// Update the set of workspace sessions, removing the one that
				// failed to start.
				this.saveWorkspaceSessions(e.session.metadata.sessionId);
			}));
			perf.mark(`code/positron/runtimeSessionWillStart/${e.session.sessionId}`);
		}));

		this._register(this._runtimeSessionService.onDidDeleteRuntimeSession(sessionId => {
			this._sessionEndListeners.deleteAndDispose(sessionId);
		}));

		this._register(this._runtimeSessionService.onDidFailStartRuntime(e => {
			// Update the set of workspace sessions
			this.saveWorkspaceSessions(e.sessionId);
		}));

		// Listen for runtime start events and update the most recently started
		// runtimes for each language.
		this._register(this._runtimeSessionService.onDidStartRuntime(session => {

			this._mostRecentlyStartedRuntimesByLanguageId.set(session.runtimeMetadata.languageId,
				session.runtimeMetadata);

			// Track session start time for diagnostics
			perf.mark(`code/positron/runtimeSessionStart/${session.sessionId}`);

			// Track when the first runtime reaches ready state
			if (!this._firstRuntimeReady) {
				// Check current state immediately (important for reconnected sessions
				// that may already be in Ready state)
				if (session.getRuntimeState() === RuntimeState.Ready) {
					this._firstRuntimeReady = true;
					perf.mark('code/positron/firstRuntimeReady');
				} else {
					// Listen for future state changes; dispose the listener
					// once the first runtime is ready to avoid accumulating
					// listeners across sessions.
					const listener = session.onDidChangeRuntimeState((newState) => {
						if (!this._firstRuntimeReady && newState === RuntimeState.Ready) {
							this._firstRuntimeReady = true;
							perf.mark('code/positron/firstRuntimeReady');
						}
						if (this._firstRuntimeReady) {
							listener.dispose();
						}
					});
					this._register(listener);
				}
			}

			this.saveWorkspaceSessions();

			// Check for architecture mismatch now that the session has started.
			// runtimeInfo is available after session.start() completes.
			if (session.runtimeInfo) {
				this.checkArchitectureMismatch(session, session.runtimeInfo);
			}

			// A session starts again each time it reconnects; replace the
			// listener of the previous start.
			this._sessionEndListeners.set(session.sessionId, session.onDidEndSession(exit => {
				// Ignore if shutting down; sessions 'exit' during shutdown as
				// they disconnect from the extension host.
				if (this._shuttingDown) {
					return;
				}

				// Ignore when sessions "exited" due to being transferred or
				// restarted, or because the extension host disconnected.
				if (exit.reason === RuntimeExitReason.Transferred ||
					exit.reason === RuntimeExitReason.Restart ||
					exit.reason === RuntimeExitReason.ExtensionHost) {
					return;
				}

				// Update the set of workspace sessions
				this.saveWorkspaceSessions(session.metadata.sessionId);

				if (exit.reason === RuntimeExitReason.Error) {
					// Restart after a crash, if necessary
					this.restartAfterCrash(session, exit);
				}
			}));
		}));

		// When the discovery phase is complete, check to see if we need to
		// auto-start a runtime.
		this._register(this._languageRuntimeService.onDidChangeRuntimeStartupPhase(phase => {
			if (phase === RuntimeStartupPhase.Complete) {

				// Languages that had no recommendation at startup get a second
				// chance now that their interpreters are discovered.
				this._recommendAfterDiscovery = this.recommendAfterDiscovery().catch(err =>
					this._logService.error(`[Runtime startup] Error recommending runtimes after discovery: ${err}`));
				if (this._staleRecommendationLanguageIds.size > 0) {
					this._refreshRecommendationsScheduler.schedule();
				}

				// Persist the count of registered runtimes so the next session
				// can show a determinate progress bar during discovery.
				const count = this._languageRuntimeService.registeredRuntimes.length;
				if (count > 0 && count !== this._lastDiscoveryRuntimeCount) {
					this._lastDiscoveryRuntimeCount = count;
					this._storageService.store(LAST_DISCOVERY_RUNTIME_COUNT_KEY, count,
						StorageScope.APPLICATION, StorageTarget.MACHINE);
				}

				// If there are no affiliated runtimes, and no starting or running
				// runtimes, start the first runtime that has Immediate startup
				// behavior.
				if (!this.hasAffiliatedRuntime() &&
					!this._runtimeSessionService.hasStartingOrRunningConsole()) {
					const languageRuntimes = this._languageRuntimeService.registeredRuntimes
						.filter(metadata => {
							// Filter out runtimes that don't have immediate
							// startup behavior
							return metadata.startupBehavior === LanguageRuntimeStartupBehavior.Immediate;
						})
						.filter(metadata => {
							// Filter out runtimes that don't auto-start
							const startupBehavior = this.getStartupBehavior(metadata.languageId);
							return startupBehavior !== LanguageStartupBehavior.Disabled &&
								startupBehavior !== LanguageStartupBehavior.Manual;
						});

					// Start the first runtime that has Immediate startup behavior.
					// Languages whose startup behavior is Always are handled by
					// recommendAfterDiscovery, which starts their recommendation.
					if (languageRuntimes.length) {
						this.autoStartRuntime(languageRuntimes[0], { id: SessionStartReasonId.ExtensionRequestedImmediateStart }, true);
					}
				}
			}
		}));

		// Add the onDidEncounterLanguage event handler.
		this._register(this._languageService.onDidRequestRichLanguageFeatures(languageId => {
			// Add the language to the set of encountered languages.
			this._encounteredLanguagesByLanguageId.add(languageId);

			// A language asked once its own discovery finished needn't wait for
			// the rest. Otherwise, wait until the language is asked after
			// discovery.
			if (this._startupPhase === RuntimeStartupPhase.Complete || this._languagesDiscovered.has(languageId)) {
				this.startForOpenFile(languageId);
			} else {
				this._languagesOpenedBeforeAsked.add(languageId);
			}
		}));

		// When a runtime is registered, check to see if we need to auto-start it.
		this._register(this._languageRuntimeService.onDidRegisterRuntime(runtime => {
			// Language IDs are updated even while auto-start is suppressed.
			this.updateLanguageIds();

			if (this._suppressRegistrationAutoStart) {
				return;
			}

			if (this._recommendAfterDiscovery) {
				this.markRecommendationStale(runtime.languageId);
			}

			// Automatically start the language runtime under the following conditions:
			// - The language runtime wants to start immediately.
			// - No other runtime is currently running.
			// - We have completed the discovery phase of the language runtime
			//   registration process.
			if (runtime.startupBehavior === LanguageRuntimeStartupBehavior.Immediate &&
				this._startupPhase === RuntimeStartupPhase.Complete &&
				!this._runtimeSessionService.hasStartingOrRunningConsole()) {

				this.autoStartRuntime(runtime, { id: SessionStartReasonId.ExtensionRequestedStartAtRegistration }, true);
			}

			// Automatically start the language runtime under the following conditions:
			// - We have encountered the language that the runtime serves.
			// - We have completed the discovery phase of the language runtime
			//   registration process.
			// - The runtime is not already starting or running.
			// - The runtime has implicit startup behavior.
			// - There's no runtime affiliated with the current workspace for this
			//   language (if there is, we want that runtime to start, not this one)
			// - Implicit startup is not suppressed (e.g. during new folder init)
			else if (this._encounteredLanguagesByLanguageId.has(runtime.languageId) &&
				this._startupPhase === RuntimeStartupPhase.Complete &&
				!this._runtimeSessionService.hasStartingOrRunningConsole(runtime.languageId) &&
				runtime.startupBehavior === LanguageRuntimeStartupBehavior.Implicit &&
				!this.affiliationFor(runtime.languageId) &&
				!this._runtimeSessionService.implicitStartupSuppressed) {

				this.autoStartRuntime(runtime, { id: SessionStartReasonId.LanguageFileOpenedAtRegistration }, true);
			}
		}));

		// When the recommended runtime goes away (e.g. its .venv is deleted),
		// ask again rather than fall back to the first runtime in the picker.
		this._register(this._languageRuntimeService.onDidUnregisterRuntime(runtimeId => {
			this.updateLanguageIds();
			for (const [languageId, recommended] of this._recommendedRuntimesByLanguageId) {
				if (recommended.runtimeId === runtimeId) {
					this.markRecommendationStale(languageId);
				}
			}
		}));

		this._register(languageRuntimeExtPoint.setHandler((extensions) => {
			// This new set of extensions replaces the old set, so clear the
			// language packs.
			this._languagePacks.clear();

			// Loop over each extension that contributes language runtimes.
			for (const extension of extensions) {
				for (const value of extension.value) {
					this._logService.debug(`[Runtime startup] Extension ${extension.description.identifier.value} has been registered for language runtime for language ID '${value.languageId}'`);
					if (this._languagePacks.has(value.languageId)) {
						this._languagePacks.get(value.languageId)?.push(extension.description.identifier);
					} else {
						this._languagePacks.set(value.languageId, [extension.description.identifier]);
					}
				}
			}

			// If we were awaiting trust, and we now have language packs, the
			// workspace has been trusted and extensions have been activated.
			// Run the full startup sequence (not just discovery) so that
			// session restoration, affiliated runtimes, etc. are handled.
			if (this._startupPhase === RuntimeStartupPhase.AwaitingTrust) {
				if (this._languagePacks.size > 0) {
					this.startupSequence();
				} else {
					this._logService.debug(`[Runtime startup] No language packs were found.`);
					this.setStartupPhase(RuntimeStartupPhase.Complete);
				}
			} else if (this._startupPhase === RuntimeStartupPhase.Initializing && this._languagePacks.size > 0) {
				// If we just got language packs, and we were in the Initializing
				// phase, move on to the startup phase.
				this.startupAfterTrust();
			}

			this.updateLanguageIds();
		}));

		// This handler is required so session names persist
		// across browser reloads. Workspace session data is
		// saved before a shutdown, but this solution doesn't
		// work for web builds because async shutdown operations
		// aren't supported and trigger browser warnings.
		// As a workaround, we save the workspace sessions
		// whenever a session name is updated.
		//
		this._register(this._runtimeSessionService.onDidUpdateSessionName(() => {
			// Update the set of workspace sessions
			this.saveWorkspaceSessions();
		}));

		// Save the workspace sessions whenever a different session comes to
		// the front. The reconnect after a reload needs to know which console
		// the user focused last. Saving only before a reload isn't enough in
		// web builds, which can't finish an async save while the page unloads.
		this._register(this._runtimeSessionService.onDidChangeForegroundSession(() => {
			if (!this._shuttingDown) {
				this.saveWorkspaceSessions();
			}
		}));

		// Register a shutdown event handler so that we have a chance to save
		// state before a reload.
		this._register(this._lifecycleService.onBeforeShutdown((e) => {
			// Mark that we are shutting down
			this._shuttingDown = true;
			if (e.reason === ShutdownReason.RELOAD) {
				// Attempt to save the current state of the workspace sessions
				// before reloading the browser.
				e.veto(this.saveWorkspaceSessions(),
					'positron.runtimeStartup.saveWorkspaceSessions');
			} else {
				// Clear the workspace sessions. In most cases this is not
				// necessary since the sessions are stored in ephemeral
				// storage, but it is possible that this workspace will be
				// re-opened without an interleaving quit (e.g. if multiple
				// Positron windows are open).
				//
				// We don't do this in web mode because async shutdown
				// operations aren't supported on the web, and if used will
				// trigger a browser warning when the user attempts to navigate
				// away.
				if (!isWeb) {
					e.veto(this.closeWorkspaceSessions(e.reason),
						'positron.runtimeStartup.closeWorkspaceSessions');
				}
			}
		}));

		// If the workspace is not trusted, transition to the AwaitingTrust
		// phase so the console shows the correct message (rather than "Waiting
		// for extensions", which is misleading since extensions won't activate
		// until the workspace is trusted).
		//
		// Wait for workspace trust to finish initializing before checking. All
		// workspaces now open in an untrusted state and may transition to
		// trusted during startup (e.g. once canonical URIs are resolved), so
		// checking synchronously here would briefly show the misleading
		// "Restricted Mode" message for workspaces that are actually trusted.
		this._workspaceTrustManagementService.workspaceTrustInitialized.then(() => {
			if (this._startupPhase === RuntimeStartupPhase.Initializing &&
				!this._workspaceTrustManagementService.isWorkspaceTrusted()) {
				this.setStartupPhase(RuntimeStartupPhase.AwaitingTrust);
			}
		});

		// Find all the sessions that need to be restored.
		this.findRestoredSessions().then(() => {
			this._logService.trace(
				`[Runtime startup] Found ${this._restoredSessions.length} restored sessions.`);
		}).finally(() => {
			this._foundRestoredSessions.open();
		});
	}

	onWillAutoStartRuntime: Event<IRuntimeAutoStartEvent>;

	onSessionRestoreFailure: Event<ISessionRestoreFailedEvent>;

	public get startupPhase(): RuntimeStartupPhase {
		return this._startupPhase;
	}

	public get backgroundDiscoveryInProgress(): boolean {
		return this._backgroundDiscoveryInProgress;
	}

	public get lastDiscoveryRuntimeCount(): number {
		return this._lastDiscoveryRuntimeCount;
	}

	/**
	 * Gets all the affiliated runtimes for the workspace.
	 *
	 * @returns An array of affiliated runtime metadata. May be empty if no
	 * runtimes are affiliated.
	 */
	getAffiliatedRuntimes(): Array<ILanguageRuntimeMetadata> {
		const languageIds = this.getAffiliatedRuntimeLanguageIds();
		const runtimes: ILanguageRuntimeMetadata[] = [];
		for (const languageId of languageIds) {
			const metadata = this.getAffiliatedRuntimeMetadata(languageId);
			if (metadata) {
				// Prefer the live registered metadata so callers always see
				// fresh field values (e.g. runtimePath is always absolute).
				const live = this._languageRuntimeService.getRegisteredRuntime(metadata.runtimeId);
				runtimes.push(live ?? metadata);
			}
		}
		return runtimes;
	}

	/**
	 * Clears a specific runtime from the list of affiliated runtimes.
	 *
	 * @param languageId The language ID of the runtime to clear.
	 */
	clearAffiliatedRuntime(languageId: string): void {
		this._pinnedAffiliations.delete(languageId);
		this._storageService.remove(`${this.storageKey}.${languageId}`, this.affiliationStorageScope());
		this._logService.debug(`[Runtime startup] Cleared affiliated runtime for language ID '${languageId}'`);
	}

	/**
	 * Convenience method for setting the startup phase.
	 */
	private setStartupPhase(phase: RuntimeStartupPhase): void {
		const newPhase = this._startupPhase !== phase;
		this._startupPhase = phase;
		this._languageRuntimeService.setStartupPhase(phase);
		if (newPhase) {
			perf.mark(`code/positron/runtimeStartupPhase/${phase}`);
		}
	}

	/**
	 * Finds and populates the set of sessions that need to be restored.
	 */
	private async findRestoredSessions() {
		// Get the set of sessions that were active when the workspace was last open.
		let storedSessions: Array<SerializedSessionMetadata> = new Array();
		try {
			const sessions =
				await this._ephemeralStateService.getItem<Array<SerializedSessionMetadata>>(
					this.getEphemeralWorkspaceSessionsKey());
			if (sessions) {
				storedSessions = sessions;
			}
		} catch (err) {
			this._logService.warn(`Can't read workspace sessions from ${this.getEphemeralWorkspaceSessionsKey()}: ${err}. No sessions will be restored.`);
		}

		if (!storedSessions) {
			this._logService.debug(`[Runtime startup] No sessions to resume found in ephemeral storage.`);
		}

		// Next, check for any sessions persisted in the workspace storage.
		const sessions = this._storageService.get(PERSISTENT_WORKSPACE_SESSIONS,
			this.getPersistentSessionStorageScope());
		if (sessions) {
			try {
				const stored = JSON.parse(sessions) as Array<SerializedSessionMetadata>;
				storedSessions.push(...stored);
			} catch (err) {
				this._logService.error(`Error parsing persisted workspace sessions: ${err} (sessions: '${sessions}')`);
			}
		}

		try {
			// Revive the URIs in the session metadata. Sessions stored before
			// owners existed have none; they belong to the user.
			this._restoredSessions = storedSessions.map(session => ({
				...session,
				metadata: {
					...reviveRuntimeSessionMetadata(session.metadata),
					owner: session.metadata.owner ?? 'user',
				},
			}));
		} catch (err) {
			this._logService.error(`Could not restore workspace sessions: ${err?.stack ?? err} ` +
				`(data: ${JSON.stringify(storedSessions)})`);
		}

		// Leave out the sessions the user deleted or moved from another window.
		this._restoredSessions = this._restoredSessions.filter(session =>
			!this._suspendStoreService.wasRemovedFromWorkspace(session.metadata.sessionId));

		// Sort the console the user focused last to the top, then the rest by last
		// used time, descending, so that the most recently used sessions are next.
		this._restoredSessions.sort(compareRestoredSessions);
	}

	/**
	 * Gets sessions that should be restored in the workspace.
	 *
	 * @returns A list of sessions that should be restored.
	 */
	public async getRestoredSessions(): Promise<SerializedSessionMetadata[]> {
		await this._foundRestoredSessions.wait();
		return this._restoredSessions;
	}

	/**
	 * The main entry point for the runtime startup service.
	 */
	private async startupSequence() {

		// Guard against double entry. Multiple code paths can call
		// startupSequence() (e.g. the ext-point handler and
		// startupAfterTrust). Setting the phase synchronously before
		// the first await ensures only the first caller proceeds.
		if (this._startupPhase !== RuntimeStartupPhase.AwaitingTrust &&
			this._startupPhase !== RuntimeStartupPhase.Initializing) {
			return;
		}
		this.setStartupPhase(RuntimeStartupPhase.Starting);

		// Attempt to reconnect to any active sessions first.
		await this.restoreSessions();

		// Resume the sessions that were suspended without the user asking.
		await this.resumeSuspendedSessions();

		// Delete the suspended sessions whose notebooks are gone.
		this._runtimeSessionService.pruneSuspendedSessions();

		// If this is a new folder, wait for it to initialize the folder
		// before proceeding, and then store the new folder runtime metadata.
		// as the affiliated runtime for this workspace.
		if (!this._newFolderService.initTasksComplete.isOpen()) {
			perf.mark('code/positron/newFolderInitTasks');
			this.setStartupPhase(RuntimeStartupPhase.NewFolderTasks);
			await this._newFolderService.initTasksComplete.wait();
			const newRuntime = this._newFolderService.newFolderRuntimeMetadata;
			if (newRuntime) {
				const newAffiliation: IAffiliatedRuntimeMetadata = {
					metadata: newRuntime,
					lastUsed: Date.now(),
					lastStarted: Date.now()
				};
				this.saveAffiliatedRuntime(newAffiliation);
			}
		}

		const disabledLanguages = new Array<string>();
		const enabledLanguages = Array.from(this._languagePacks.keys()).filter(languageId => {
			if (this.getStartupBehavior(languageId) === LanguageStartupBehavior.Disabled) {
				this._logService.debug(`[Runtime startup] Skipping language runtime startup for language ID '${languageId}' because its startup behavior is disabled.`);
				disabledLanguages.push(languageId);
				return false;
			}
			return true;
		});

		this.setStartupPhase(RuntimeStartupPhase.Starting);

		// If no sessions were restored, and we have affiliated runtimes,
		// try to start them.
		try {
			if (!this._runtimeSessionService.hasStartingOrRunningConsole() &&
				this.hasAffiliatedRuntime()) {
				await this.startAffiliatedLanguageRuntimes(disabledLanguages, enabledLanguages);
			}
		} catch (err) {
			// An affiliated runtime that can't start (e.g. one its extension
			// now refuses) falls through to the recommendations below.
			this._logService.error(`[Runtime startup] Error starting affiliated runtimes: ${err}`);
		}

		try {
			// Start any runtimes recommended by the extensions.
			if (!this._runtimeSessionService.hasStartingOrRunningConsole()) {
				await this.startRecommendedLanguageRuntimes(disabledLanguages, enabledLanguages);
			}
		} catch (err) {
			this._logService.error(`[Runtime startup] Error starting recommended runtimes: ${err}`);
		}

		// Then, discover all language runtimes.
		await this.discoverAllRuntimes();
	}

	/**
	 * Saves a runtime affiliation to workspace storage.
	 *
	 * @param affiliated The runtime affiliation to save.
	 */
	private saveAffiliatedRuntime(affiliated: IAffiliatedRuntimeMetadata): void {

		if (!affiliated || !affiliated.metadata || !affiliated.metadata.languageId) {
			// Don't save invalid affiliations
			this._logService.debug(`[Runtime startup] Not saving invalid affiliation ${JSON.stringify(affiliated)}.`);
			return;
		}

		// The saved affiliation is newer than the pinned interpreter: either
		// the pinned interpreter is starting, or another runtime was used.
		this._pinnedAffiliations.delete(affiliated.metadata.languageId);

		this._storageService.store(this.storageKeyForRuntime(affiliated.metadata),
			JSON.stringify(affiliated),
			this.affiliationStorageScope(),
			StorageTarget.MACHINE);
	}

	/**
	 * Signals that an extension host finished discovering one language's
	 * runtimes. Once no extension host is still discovering the language, it
	 * is asked for its recommendation, without waiting for the other
	 * languages.
	 */
	public completeLanguageDiscovery(id: number, languageId: string): void {
		this._languagesDiscoveringByManagerId.get(id)?.delete(languageId);
		this.recommendAfterLanguageDiscovery(languageId);
	}

	/**
	 * Signals that the runtime discovery phase is completed only after all
	 * extension hosts have completed runtime discovery.
	 *
	 * If no runtimes were started or will be started, automatically start one.
	 */
	public completeDiscovery(id: number): void {
		// Update the extension host's runtime discovery state to 'Complete'
		this._discoveryCompleteByExtHostId.set(id, true);
		this._logService.debug(`[Runtime startup] Discovery completed for extension host with id: ${id}.`);

		// Determine if all extension hosts have completed discovery
		let discoveryCompletedByAllExtensionHosts = true;
		for (const disoveryCompleted of this._discoveryCompleteByExtHostId.values()) {
			if (!disoveryCompleted) {
				discoveryCompletedByAllExtensionHosts = false;
				break;
			}
		}

		// The 'Discovery' phase is considered complete only after all extension hosts
		// have signaled they have completed their own runtime discovery
		if (discoveryCompletedByAllExtensionHosts) {
			this.setStartupPhase(RuntimeStartupPhase.Complete);
			// Reset the discovery state for each ext host so we are ready
			// for possible re-discovery of runtimes
			this._discoveryCompleteByExtHostId.forEach((_, extHostId, m) => {
				m.set(extHostId, false);
			});
		}
	}

	/** Fires `onDidChangeLanguageIds` if the language IDs changed since it last fired. */
	private updateLanguageIds(): void {
		const languageIds = this.languageIds;
		if (!equals(languageIds, this._lastLanguageIds)) {
			this._lastLanguageIds = languageIds;
			this._onDidChangeLanguageIds.fire(languageIds);
		}
	}

	/**
	 * Whether any extension provides language runtimes for the given language.
	 * The `languageRuntimes` contribution is read when extensions are scanned,
	 * before any of them activate; an already-registered runtime also counts,
	 * since an extension can register a manager through the API alone.
	 *
	 * @param languageId The language identifier.
	 */
	public hasLanguageRuntimeProvider(languageId: string): boolean {
		return this.languageIds.includes(languageId);
	}

	/**
	 * {@inheritDoc}
	 */
	public registerDiscoveredRuntime(metadata: ILanguageRuntimeMetadata): void {
		this._languageRuntimeService.registerRuntime(metadata);

		// During a real discovery pass (cold-start full discovery, user-triggered
		// rediscover, or a background refresh), feed cacheable runtimes into the
		// cross-window cache. This happens even if the runtime was already
		// registered, since the pass may have wiped its cache entry.
		//
		// `lastFullDiscovery` is stamped at the start of the pass in
		// `_captureSignaturesAtDiscoveryStart` (so buckets that legitimately
		// produce zero runtimes on this open still get refreshed), not here.
		if (metadata.cacheable === true &&
			(this._startupPhase === RuntimeStartupPhase.Discovering || this._backgroundDiscoveryInProgress)) {
			// Keep the display path the language runtime service computed.
			const registered = this._languageRuntimeService.getRegisteredRuntime(metadata.runtimeId);
			this._discoveryCache.upsert({
				...metadata,
				runtimeDisplayPath: metadata.runtimeDisplayPath ?? registered?.runtimeDisplayPath,
			}).catch(err => {
				this._logService.warn(
					`[Runtime startup] Failed to cache runtime ${formatLanguageRuntimeMetadata(metadata)}: ${err}`);
			});
		}
	}

	/**
	 * Used to register an instance of a MainThreadLanguageRuntime.
	 *
	 * This is required because there can be multiple extension hosts
	 * and the startup service needs to know of all of them to track
	 * the startup phase across all extension hosts.
	 *
	 * @param id The id of the MainThreadLanguageRuntime instance being registered.
	 */
	public registerRuntimeManager(manager: IRuntimeManager): IDisposable {
		// Add the mainThreadLanguageRuntime instance id to the set of mainThreadLanguageRuntimes.
		this._discoveryCompleteByExtHostId.set(manager.id, false);
		this._runtimeManagers.push(manager);
		this._logService.debug(`[Runtime startup] Registered runtime manager (ext host) with id: ${manager.id}.`);

		return {
			dispose: () => {
				const index = this._runtimeManagers.indexOf(manager);
				if (index !== -1) {
					this._runtimeManagers.splice(index, 1);
				}
			}
		};
	}

	/**
	 * Kicks off a refresh of runtime discovery, after initial discovery.
	 *
	 * Bypasses the discovery cache: every manager runs a fresh full pass and
	 * the resulting `cacheable: true` metadata re-seeds the cache. Refuses to
	 * run if a background revalidation pass is already in flight, since
	 * `Complete` can coexist with one and we want to avoid a second concurrent
	 * pass racing against it.
	 */
	public async rediscoverAllRuntimes(quiet?: boolean): Promise<void> {

		// If we haven't completed discovery once already, don't do anything.
		if (this._startupPhase !== RuntimeStartupPhase.Complete) {
			this._logService.warn('[Runtime startup] Runtime discovery refresh called before initial discovery is complete.');
			return;
		}

		// Refuse if a background full / revalidation pass is already running.
		// Notify the user rather than silently no-op'ing so it's clear why
		// the command appeared to do nothing.
		if (this._backgroundDiscoveryInProgress) {
			this._logService.info('[Runtime startup] Runtime discovery refresh skipped: a background pass is already in progress.');
			this._notificationService.info(nls.localize('positron.runtimeStartupService.discoveryAlreadyRunning',
				"Interpreter discovery is already running in the background; please wait for it to finish."));
			return;
		}

		// Remember the old set of runtimes so we can report any new ones
		const oldRuntimes = this._languageRuntimeService.registeredRuntimes;
		this._logService.debug('[Runtime startup] Refreshing runtime discovery (bypassing cache).');
		this._discoveryCompleteByExtHostId.forEach((_, extHostId, m) => {
			m.set(extHostId, false);
		});

		// Start progress for the discovery process
		await this._progressService.withProgress({
			location: ProgressLocation.Notification,
			title: nls.localize('positron.runtimeStartupService.discoveringRuntimes', 'Discovering interpreters...'),
			cancellable: false
		}, async (progress) => {
			// Start the discovery process. bypassCache=true so every manager
			// runs a fresh full pass and the cache is re-seeded from the
			// results via registerDiscoveredRuntime.
			this.discoverAllRuntimes({ bypassCache: true });

			// Wait for discovery to complete
			await new Promise<void>((resolve) => {
				const disposable = this._languageRuntimeService.onDidChangeRuntimeStartupPhase(phase => {
					if (phase === RuntimeStartupPhase.Complete) {
						if (!quiet) {
							const newRuntimes = this._languageRuntimeService.registeredRuntimes;
							const addedRuntimes = newRuntimes.filter(newRuntime => {
								return !oldRuntimes.some(oldRuntime => {
									return oldRuntime.runtimeId === newRuntime.runtimeId;
								});
							});
							if (addedRuntimes.length > 0) {
								this._notificationService.info(nls.localize('positron.runtimeStartupService.runtimesAddedMessage',
									"Found {0} new interpreter{1}: {2}.",
									addedRuntimes.length,
									addedRuntimes.length > 1 ? 's' : '',
									addedRuntimes.map(runtime => { return runtime.runtimeName; }).join(', ')));
							} else {
								this._notificationService.info(nls.localize('positron.runtimeStartupService.noNewRuntimesMessage',
									"No new interpreters found."));
							}
						}
						resolve();
						disposable.dispose();
					}
				});
			});
		});
	}

	/**
	 * Runs as an event handler when the active runtime changes.
	 *
	 * @param runtime The newly active runtime, or undefined if no runtime is active.
	 */
	private onDidChangeActiveRuntime(session: ILanguageRuntimeSession | undefined): void {
		// Ignore if we are entering a state in which no runtime is active.
		if (!session) {
			return;
		}

		if (session.runtimeMetadata.startupBehavior === LanguageRuntimeStartupBehavior.Manual) {
			return;
		}

		// A console ended by `exit()`, or shutting down, comes back to the front
		// when another console is deleted, or its tab is clicked. That isn't using it.
		const state = session.getRuntimeState();
		if (state !== RuntimeState.Exited && state !== RuntimeState.Exiting) {
			this.saveForegroundAffiliation(session);
		}
	}

	/**
	 * Saves the session in front as the affiliated runtime for the workspace.
	 */
	private saveForegroundAffiliation(session: ILanguageRuntimeSession): void {
		this._affiliatedSessionByLanguage.set(session.runtimeMetadata.languageId, session.sessionId);

		// Get the previous affiliation, if any, to preserve the start time.
		const oldAffiliation = this.getAffiliatedRuntime(session.runtimeMetadata.languageId);
		const lastStarted =
			oldAffiliation?.metadata.runtimeId === session.runtimeMetadata.runtimeId ?
				oldAffiliation.lastStarted :
				Date.now();

		this.saveAffiliatedRuntime({
			metadata: session.runtimeMetadata,
			lastUsed: Date.now(),
			lastStarted
		});
	}

	/**
	 * Runs as an event handler when any session's state changes.
	 */
	private onDidChangeSessionState({ session_id, new_state }: ILanguageRuntimeSessionStateEvent): void {
		// A session that suspends or resumes moves between the saved lists.
		if (!this._shuttingDown &&
			(new_state === RuntimeState.Suspended || new_state === RuntimeState.Ready)) {
			this.saveWorkspaceSessions();
		}

		if (new_state !== RuntimeState.Ready && new_state !== RuntimeState.Exiting) {
			return;
		}

		const session = this._runtimeSessionService.getSession(session_id);
		if (!session) {
			return;
		}

		// A console restarted in front doesn't come to the front again, so save it here.
		if (new_state === RuntimeState.Ready &&
			session.metadata.sessionMode === LanguageRuntimeSessionMode.Console &&
			session.runtimeMetadata.startupBehavior !== LanguageRuntimeStartupBehavior.Manual &&
			this._runtimeSessionService.foregroundSession?.sessionId === session_id) {
			this.saveForegroundAffiliation(session);
		}

		// If the runtime is exiting, remove the affiliation if it enters the
		// `Exiting` state. This state only occurs when the runtime is manually
		// shut down, so may represent a user's intent to stop using the runtime
		// for this workspace.
		const languageId = session.runtimeMetadata.languageId;
		if (new_state === RuntimeState.Exiting && this._affiliatedSessionByLanguage.get(languageId) === session_id) {
			this._affiliatedSessionByLanguage.delete(languageId);

			// Just to be safe, check that the runtime is still affiliated
			// before removing the affiliation
			const serializedMetadata = this._storageService.get(
				this.storageKeyForRuntime(session.runtimeMetadata),
				this.affiliationStorageScope());
			if (!serializedMetadata) {
				return;
			}
			const affiliated = JSON.parse(serializedMetadata) as IAffiliatedRuntimeMetadata;
			const affiliatedRuntimeId = affiliated.metadata.runtimeId;
			if (session.runtimeMetadata.runtimeId === affiliatedRuntimeId) {
				// Remove the affiliation
				this._pinnedAffiliations.delete(session.runtimeMetadata.languageId);
				this._storageService.remove(this.storageKeyForRuntime(session.runtimeMetadata),
					this.affiliationStorageScope());
			}
		}
	}

	/**
	 * Activates all extensions that contribute runtimes, then runs cache-aware
	 * discovery: load survivors from the cross-window cache (LoadingCache),
	 * decide which managers still need a real enumeration (Discovering), and
	 * kick off background revalidation for entries whose fingerprint changed.
	 *
	 * @param options.bypassCache When true, skips the cache foreground pass
	 * and forces full discovery for every manager. Used by user-triggered
	 * "Discover All Interpreters" so the cache is always re-seeded from a
	 * fresh ground truth.
	 */
	private async discoverAllRuntimes(options: { bypassCache?: boolean } = {}) {

		// If we have no language packs yet, but were awaiting trust, we need to
		// wait until the language packs are reloaded with the new trust
		// settings before we can continue.
		if (this._startupPhase === RuntimeStartupPhase.AwaitingTrust &&
			this._languagePacks.size === 0) {

			// Wait up to 5 seconds for the language packs to be reloaded;
			// this should be very fast since it just requires the extension
			// host to scan the package JSON files of the extensions. If after 5
			// seconds we still don't have any language packs, there's no more
			// work to do; mark as complete so we don't hang in the
			// AwaitingTrust phase forever.
			setTimeout(() => {
				if (this._startupPhase === RuntimeStartupPhase.AwaitingTrust) {
					this.setStartupPhase(RuntimeStartupPhase.Complete);
				}
			}, 5000);
			return;
		}

		// Filter out any language packs that are disabled.
		const disabledLanguages = new Array<string>();
		const enabledLanguages = Array.from(this._languagePacks.keys()).filter(languageId => {
			if (this.getStartupBehavior(languageId) === LanguageStartupBehavior.Disabled) {
				this._logService.debug(`[Runtime startup] Skipping language runtime discovery for language ID '${languageId}' because its startup behavior is disabled.`);
				disabledLanguages.push(languageId);
				return false;
			}
			return true;
		});

		// Each discovery pass asks every language again.
		this._languagesDiscoveringByManagerId.clear();
		this._discoveringLanguagesKnown = false;
		this._languagesDiscovered.clear();
		this._asksAfterDiscovery.clear();
		this._earlyRecommendationsAfterDiscovery.clear();

		// Activate all extensions that contribute language runtimes. Where an
		// affiliated runtime can still start as it registers, wait for the
		// language's pinned check too, so the pinned interpreter starts in
		// place of the old one.
		await this.activateExtensionsForLanguages(enabledLanguages);
		const waitingLanguageIds = enabledLanguages.filter(languageId =>
			this.canStartAffiliationAtRegistration(languageId));
		await this.waitForPinnedChecks(waitingLanguageIds);

		// The pinned check registered each pin before the cache or the search
		// could, so registering it again starts nothing. Start the pins here,
		// where the affiliated runtime would have started as it registered.
		// Only the first pin to start activates its console, as in
		// startAffiliatedLanguageRuntimes().
		let activate = true;
		for (const languageId of waitingLanguageIds) {
			const affiliation = this.getAffiliatedRuntime(languageId);
			if (affiliation && this._pinnedAffiliations.has(languageId) &&
				this.canStartAffiliationAtRegistration(languageId)) {
				this.startAffiliatedRuntime(affiliation, activate).catch(err => {
					this._logService.error(`[Runtime startup] Error starting the pinned runtime for language ID '${languageId}': ${err}`);
				});
				activate = false;
			}
		}

		this._logService.debug(`[Runtime startup] All extensions contributing language runtimes have been activated: [${enabledLanguages.join(', ')}]`);

		// Decide which managers still need a real enumeration, and for those
		// that do, which of their hosted languages to actually run on this
		// pass. On warm starts where every contribution is cache-satisfied
		// (and none is `alwaysRediscover`), this is empty -- we go straight
		// to Complete.
		//
		// Planning runs *before* the foreground cache pass so that any
		// `(extensionId, languageId)` bucket that's about to be re-discovered
		// (signature changed, periodic refresh, cold start, alwaysRediscover)
		// is skipped during cache load. Pre-registering cached runtimes for
		// stale buckets would leak entries that current settings would now
		// filter out -- e.g. an interpreter that the user has just added to
		// `python.interpreters.exclude` -- since `registerRuntime` doesn't
		// re-validate against settings and the subsequent discovery pass
		// doesn't unregister stale entries either.
		const plans: IManagerDiscoveryPlan[] = options.bypassCache
			? this._runtimeManagers.map(m => ({ manager: m, runContributions: [], skipLanguageIds: [] }))
			: await this.managersNeedingFullDiscovery();

		// Collect the buckets that will be re-discovered. Cache load skips
		// these to avoid pre-registering entries that the fresh discovery is
		// about to evaluate against current settings.
		const skipCacheLoad = new Set<string>();
		for (const plan of plans) {
			for (const { extensionId, languageId } of plan.runContributions) {
				skipCacheLoad.add(`${extensionId}::${languageId}`);
			}
		}

		// Foreground cache pass. Skipped when caching is disabled, no entries
		// exist yet, or the caller forced a bypass (rediscover). On bypass we
		// also skip every bucket implicitly via the empty `runContributions`
		// path above -- bypassCache rebuilds plans without populating
		// `runContributions`, so the skip set is empty there. The cache wipe
		// below handles bypass.
		const revalidations: ICacheRevalidationTask[] = options.bypassCache
			? []
			: await this.loadFromDiscoveryCache(skipCacheLoad);

		if (plans.length === 0) {
			// Warm-start fast path. No manager has any work to do; transition
			// straight to Complete. Mark every ext host's discovery flag true
			// so the next rediscover invocation isn't fighting stale state, and
			// signal each ext host that initial discovery is over so any
			// runtime manager registered later (via the public
			// `registerLanguageRuntimeManager` API) self-triggers its own
			// discovery -- the IIFE inside the ext host is gated on a flag
			// that, without this signal, would never flip on a warm start.
			//
			// Pass the cache-satisfied (and disabled) languages as the skip set.
			// The ext host enumerates any manager whose language isn't in this
			// set, so a manager registered via the public API *before* this
			// signal arrived (its language isn't cache-backed) is still
			// discovered rather than stranded, while the cache-backed languages
			// we already served aren't needlessly re-enumerated.
			const skipLanguageIds = Array.from(new Set([
				...this._discoveryCache.getAllBuckets().map(bucket => bucket.languageId),
				...disabledLanguages,
			]));
			for (const manager of this._runtimeManagers) {
				this._discoveryCompleteByExtHostId.set(manager.id, true);
				manager.markDiscoveryComplete(skipLanguageIds);
			}
			this.setStartupPhase(RuntimeStartupPhase.Complete);
		} else {
			// Cold or mixed: enter Discovering for the managers that still
			// need a full pass; mark the rest complete so completeDiscovery()
			// can transition to Complete once the slow ones return.
			this.setStartupPhase(RuntimeStartupPhase.Discovering);
			const planByManager = new Map(plans.map(p => [p.manager.id, p]));
			for (const manager of this._runtimeManagers) {
				if (!planByManager.has(manager.id)) {
					this._discoveryCompleteByExtHostId.set(manager.id, true);
				}
			}

			// Note which languages each extension host is about to discover,
			// so each language can be asked for its recommendation as soon as
			// its own discovery finishes. A plan with no contributions runs
			// every language its extension host hosts, which isn't known here.
			this._discoveringLanguagesKnown = plans.every(plan => plan.runContributions.length > 0);
			for (const plan of plans) {
				this._languagesDiscoveringByManagerId.set(plan.manager.id, new Set(plan.runContributions
					.map(contribution => contribution.languageId)
					.filter(languageId => !disabledLanguages.includes(languageId))));
			}
			const reason = options.bypassCache
				? 'user-triggered'
				: this._lastFullDiscoveryReason;
			for (const plan of plans) {
				// Capture-then-discover. Signatures are recorded *before*
				// the manager starts walking the filesystem so a new install
				// that lands during this pass shows up as a delta on the next
				// warm start, rather than being baked into a post-discovery
				// snapshot and missed forever.
				//
				// On the `bypassCache` rediscover path we don't have a plan;
				// fall back to attribution by existing-bucket scan. Otherwise
				// we know the exact `(extensionId, languageId)` pairs being
				// run and can stamp them directly.
				const runPairs = plan.runContributions.length > 0
					? plan.runContributions
					: await this._discoverRunPairsByAttribution(plan.manager);
				await this._captureSignaturesAtDiscoveryStart(plan.manager, runPairs, reason);

				// Wipe cache entries only for the languages this pass will
				// actually re-enumerate. Skipped languages (cache-fresh
				// siblings sharing an ext host with an `alwaysRediscover`
				// contribution) keep their cache: we're not asking the ext
				// host to discover them, so wiping would lose data without
				// a refresh. The pass will repopulate the run languages'
				// cache via `registerDiscoveredRuntime`.
				for (const { extensionId, languageId } of runPairs) {
					for (const entry of this._discoveryCache.getEntries(extensionId, languageId)) {
						this._discoveryCache.invalidate(extensionId, languageId, entry.metadata.runtimePath);
					}
				}
				plan.manager.discoverAllRuntimes(disabledLanguages, plan.skipLanguageIds);
			}

			// The languages the cache covers on this pass have no discovery
			// to wait for.
			for (const languageId of new Set(plans.flatMap(plan => plan.skipLanguageIds))) {
				this.recommendAfterLanguageDiscovery(languageId);
			}
		}

		// Kick off background revalidation for entries whose fingerprint
		// changed. Independent of the Discovering/Complete decision above; if
		// nothing changed there's nothing to do.
		if (revalidations.length > 0) {
			this._backgroundDiscoveryInProgress = true;
			this.runBackgroundRevalidations(revalidations).finally(() => {
				this._backgroundDiscoveryInProgress = false;
			});
		}
	}

	/**
	 * Foreground cache pass. For each (extensionId, languageId) bucket, stat
	 * each cached entry's binary and decide:
	 *  - path gone: evict
	 *  - fingerprint matches: register the cached metadata as-is
	 *  - fingerprint changed: register and queue background revalidation so
	 *    the extension can re-hydrate / swap if needed
	 *
	 * @param skipBuckets `(extensionId, languageId)` keys (joined by `::`) for
	 * buckets that are about to be re-discovered on this pass. Their cached
	 * entries are skipped here so the fresh discovery is the sole source of
	 * truth for what gets registered (and what current settings would now
	 * filter out, like a freshly-added exclude path).
	 */
	private async loadFromDiscoveryCache(skipBuckets: ReadonlySet<string> = new Set()): Promise<ICacheRevalidationTask[]> {
		const revalidations: ICacheRevalidationTask[] = [];
		if (!this._discoveryCache.isEnabled()) {
			return revalidations;
		}
		// Skip buckets for languages whose startup behavior is `Disabled`. Without
		// this filter the foreground cache pass would re-register cached runtimes
		// for a disabled language on every warm start, surfacing them in pickers
		// and the registered-runtimes list -- the no-cache path filters disabled
		// languages out of `enabledLanguages` before activating extensions, so
		// no runtimes would have been registered without the cache.
		//
		// Also skip buckets that are about to be re-discovered; pre-registering
		// their cached entries would leak runtimes that current settings now
		// filter out (e.g. a freshly-added `python.interpreters.exclude` path).
		const buckets = this._discoveryCache.getAllBuckets()
			.filter(b => this.getStartupBehavior(b.languageId) !== LanguageStartupBehavior.Disabled)
			.filter(b => !skipBuckets.has(`${b.extensionId}::${b.languageId}`));
		if (buckets.every(b => b.entries.length === 0)) {
			return revalidations;
		}

		this.setStartupPhase(RuntimeStartupPhase.LoadingCache);

		await Promise.all(buckets.map(async bucket => {
			for (const entry of bucket.entries) {
				const probe = await this._discoveryCache.statRuntimePath(entry.metadata.runtimePath);
				if (!probe) {
					this._logService.debug(
						`[Runtime startup] Evicting cached runtime ${formatLanguageRuntimeMetadata(entry.metadata)}: ` +
						`path no longer resolves to a binary.`);
					this._discoveryCache.invalidate(bucket.extensionId, bucket.languageId, entry.metadata.runtimePath);
					continue;
				}
				this._languageRuntimeService.registerRuntime(entry.metadata);
				this._discoveryCache.sessionCounters.foregroundHits++;

				const fp = probe.fingerprint;
				const same = fp.size === entry.fingerprint.size
					&& fp.mtimeMs === entry.fingerprint.mtimeMs
					&& fp.ctimeMs === entry.fingerprint.ctimeMs;
				if (same) {
					this._discoveryCache.markValidated(bucket.extensionId, bucket.languageId, entry.metadata.runtimePath, fp);
				} else {
					revalidations.push({
						extensionId: bucket.extensionId,
						languageId: bucket.languageId,
						metadata: entry.metadata,
						freshFingerprint: fp,
					});
				}
			}
		}));
		return revalidations;
	}

	/**
	 * Plan what each ext-host needs to do on this open. Decisions are made
	 * per `(extensionId, languageId)` and then grouped by ext host so a
	 * single discovery RPC can drive the contributions that actually need it.
	 *
	 * For each contribution the ext host hosts:
	 *  - cache stale (cold-start / roots-changed / periodic) -> include in
	 *    `runLanguageIds`
	 *  - cache fresh and `alwaysRediscover` -> include in `runLanguageIds`
	 *  - cache fresh and not `alwaysRediscover` -> include in `skipLanguageIds`
	 *
	 * A manager whose `runLanguageIds` is empty is omitted from the result.
	 * The caller passes `skipLanguageIds` through to `discoverAllRuntimes`
	 * so the ext host filters its discoverers down to just the languages
	 * that have work this pass. This is what prevents a single
	 * `alwaysRediscover` contribution (e.g. positron-zed) from forcing
	 * sibling languages (positron-r, positron-python) in the same ext host
	 * to re-enumerate when their caches are fresh.
	 */
	private async managersNeedingFullDiscovery(): Promise<IManagerDiscoveryPlan[]> {
		if (!this._discoveryCache.isEnabled()) {
			return this._runtimeManagers.map(m => ({ manager: m, runContributions: [], skipLanguageIds: [] }));
		}

		// Buckets whose last full pass is older than the periodic cap (or that
		// have never had one recorded) trigger a refresh on this open.
		const refreshDays = this._configurationService.getValue<number>(RUNTIME_DISCOVERY_CACHE_REFRESH_INTERVAL_DAYS_SETTING)
			?? RUNTIME_DISCOVERY_CACHE_REFRESH_INTERVAL_DAYS_DEFAULT;
		const periodicCutoff = Date.now() - refreshDays * 24 * 60 * 60 * 1000;

		// Reason precedence: cold-start > always-rediscover > roots-changed >
		// periodic. Track the most-specific reason observed across all managers
		// needing discovery. `always-rediscover` is a permanent contribution
		// opt-out rather than a transient staleness signal, so it ranks below
		// cold-start (which describes a one-time situation) but above the
		// staleness reasons.
		const reasonRank: Record<'cold-start' | 'always-rediscover' | 'roots-changed' | 'periodic', number> = {
			'cold-start': 0,
			'always-rediscover': 1,
			'roots-changed': 2,
			'periodic': 3,
		};
		let observedReason: 'cold-start' | 'always-rediscover' | 'roots-changed' | 'periodic' | undefined;
		const promote = (r: 'cold-start' | 'always-rediscover' | 'roots-changed' | 'periodic') => {
			if (observedReason === undefined || reasonRank[r] < reasonRank[observedReason]) {
				observedReason = r;
			}
		};

		const plans: IManagerDiscoveryPlan[] = [];
		await Promise.all(this._runtimeManagers.map(async manager => {
			// Get the per-(extensionId, languageId) contribution list with
			// each contribution's `alwaysRediscover` flag.
			let contributions: IHostedLanguageContribution[];
			try {
				contributions = await manager.getHostedLanguageContributions();
			} catch (err) {
				this._logService.trace(
					`[Runtime startup] getHostedLanguageContributions threw for manager ${manager.id}: ${err}`);
				// No info: conservatively run a full pass for this ext host.
				plans.push({ manager, runContributions: [], skipLanguageIds: [] });
				promote('cold-start');
				return;
			}

			if (contributions.length === 0) {
				// Ext host hosts no language runtime contributions; nothing to
				// do. (Possible if extensions are activating slowly; the next
				// open will plan properly.)
				return;
			}

			const runContributions: IHostedLanguageContribution[] = [];
			const skipLangs = new Set<string>();
			let mostSpecificReason: 'cold-start' | 'always-rediscover' | 'roots-changed' | 'periodic' | undefined;
			const promoteLocal = (r: 'cold-start' | 'always-rediscover' | 'roots-changed' | 'periodic') => {
				if (mostSpecificReason === undefined || reasonRank[r] < reasonRank[mostSpecificReason]) {
					mostSpecificReason = r;
				}
			};

			for (const contrib of contributions) {
				// User-disabled languages get filtered out of `discoverAllRuntimes`
				// by the existing `disabledLanguageIds` path; don't double-count.
				if (this.getStartupBehavior(contrib.languageId) === LanguageStartupBehavior.Disabled) {
					continue;
				}

				const entries = this._discoveryCache.getEntries(contrib.extensionId, contrib.languageId);
				if (entries.length === 0) {
					// Cold-start for this contribution: no cached entries, so
					// we have to enumerate to find out what it owns. (This
					// also covers `alwaysRediscover` contributions whose
					// runtimes are never cached, like positron-zed.)
					runContributions.push(contrib);
					promoteLocal(contrib.alwaysRediscover ? 'always-rediscover' : 'cold-start');
					continue;
				}

				const lastFullDiscovery = this._discoveryCache.getLastFullDiscovery(contrib.extensionId, contrib.languageId) ?? 0;
				const periodicStale = lastFullDiscovery === 0 || lastFullDiscovery < periodicCutoff;

				// Root-change check: compare the persisted signature against
				// the manager's current one. Per-(extensionId, languageId), so
				// a delta in one contribution doesn't penalize others (and a
				// sibling contribution registered against the same language
				// without `getDiscoveryRootSignature`, e.g. positron-reticulate
				// for `python`, doesn't shadow the real owner's signature).
				const persistedSig = this._discoveryCache.getDiscoveryRootSignature(contrib.extensionId, contrib.languageId);
				const currentSig = await this._safeGetRootSignature(manager, contrib.extensionId, contrib.languageId);
				const rootsChanged = currentSig !== undefined && !signaturesEqual(persistedSig, currentSig);

				if (rootsChanged) {
					runContributions.push(contrib);
					promoteLocal('roots-changed');
				} else if (periodicStale) {
					runContributions.push(contrib);
					promoteLocal('periodic');
				} else if (contrib.alwaysRediscover) {
					runContributions.push(contrib);
					promoteLocal('always-rediscover');
				} else {
					skipLangs.add(contrib.languageId);
				}
			}

			if (runContributions.length > 0) {
				plans.push({
					manager,
					runContributions,
					skipLanguageIds: Array.from(skipLangs),
				});
				if (mostSpecificReason !== undefined) {
					promote(mostSpecificReason);
				}
			}
		}));

		this._lastFullDiscoveryReason = observedReason ?? 'cold-start';
		return plans;
	}

	/**
	 * Capture and persist the manager's current root signature for every
	 * (extensionId, languageId) bucket the manager will produce results for,
	 * and record a per-bucket full-discovery diagnostic stamp. Called once
	 * per manager at the moment we kick off `manager.discoverAllRuntimes()`.
	 *
	 * Why this ordering: the signature is captured *before* the manager
	 * starts walking the filesystem so that an interpreter installed during
	 * the discovery pass shows up as a delta on the next warm start, rather
	 * than being baked into a post-discovery snapshot and missed forever.
	 *
	 * Two attribution paths:
	 *   1. For each existing cache bucket the manager owns (per
	 *      `managesRuntime`), record per (extensionId, languageId) directly.
	 *   2. For every contributed language pack the manager actually responds
	 *      to (`getDiscoveryRootSignature` returns non-undefined), record per
	 *      (extensionId, languageId) for each extension in that language
	 *      pack. This covers the cold-start case where the manager has no
	 *      prior bucket to attribute against.
	 */
	private async _captureSignaturesAtDiscoveryStart(
		manager: IRuntimeManager,
		runPairs: ReadonlyArray<{ extensionId: string; languageId: string }>,
		reason: string,
	): Promise<void> {
		if (runPairs.length === 0) {
			// Diagnostic placeholder: a manager ran with no recorded
			// contributions. Falls back to periodic-refresh after this.
			this._discoveryCache.recordFullDiscoveryRun('*', '*', reason);
			return;
		}

		// Fetch one signature per (extensionId, languageId) pair we'll discover.
		// Managers return undefined for languages they don't handle (or that
		// don't implement the signature API); we just skip the signature
		// update in that case. We key by both extensionId and languageId
		// because multiple extensions can register a manager for the same
		// languageId (e.g. positron-python and positron-reticulate both
		// register for `python`), and only one of them owns the discovery
		// signature for any given bucket.
		const uniquePairs = new Map<string, { extensionId: string; languageId: string }>();
		for (const pair of runPairs) {
			uniquePairs.set(`${pair.extensionId}::${pair.languageId}`, pair);
		}
		const sigByPair = new Map<string, IRuntimeRootSignature>();
		await Promise.all(Array.from(uniquePairs.values()).map(async ({ extensionId, languageId }) => {
			const sig = await this._safeGetRootSignature(manager, extensionId, languageId);
			if (sig !== undefined) {
				sigByPair.set(`${extensionId}::${languageId}`, sig);
			}
		}));

		const stampedAt = Date.now();
		const recordedKeys = new Set<string>();
		for (const { extensionId, languageId } of runPairs) {
			const key = `${extensionId}::${languageId}`;
			if (recordedKeys.has(key)) { continue; }
			recordedKeys.add(key);
			this._discoveryCache.recordFullDiscoveryRun(extensionId, languageId, reason);
			// Stamp `lastFullDiscovery` now, at the start of the pass: the
			// periodic-refresh check reads this value on the next open and
			// what matters is that *a* pass ran, not exactly when each
			// runtime registered. Stamping per-runtime via
			// `registerDiscoveredRuntime` would miss buckets that legitimately
			// produce zero runtimes on this open.
			this._discoveryCache.setLastFullDiscovery(extensionId, languageId, stampedAt);
			const sig = sigByPair.get(key);
			if (sig !== undefined) {
				this._discoveryCache.setDiscoveryRootSignature(extensionId, languageId, sig);
			}
		}
	}

	/**
	 * Fallback attribution path used only by the rediscover/bypass-cache
	 * code path, which doesn't run through `managersNeedingFullDiscovery`.
	 * Walks existing cache buckets and asks the manager if it owns each.
	 */
	private async _discoverRunPairsByAttribution(
		manager: IRuntimeManager,
	): Promise<{ extensionId: string; languageId: string }[]> {
		const pairs: { extensionId: string; languageId: string }[] = [];
		for (const bucket of this._discoveryCache.getAllBuckets()) {
			if (bucket.entries.length === 0) { continue; }
			try {
				if (await manager.managesRuntime(bucket.entries[0].metadata)) {
					pairs.push({ extensionId: bucket.extensionId, languageId: bucket.languageId });
				}
			} catch (err) {
				this._logService.trace(
					`[Runtime startup] managesRuntime threw while attributing bypass pairs: ${err}`);
			}
		}
		return pairs;
	}

	/**
	 * Call `manager.getDiscoveryRootSignature(extensionId, languageId)`
	 * defensively: timeout-bound the call, swallow throws, and treat both as
	 * "no signature available" so the caller falls back to the periodic-
	 * refresh trigger. We disambiguate by extensionId because multiple
	 * extensions can register a runtime manager for the same languageId (e.g.
	 * `ms-python.python` and `positron.positron-reticulate` both register for
	 * `python`) and only one of them owns the discovery signature for any
	 * given (extensionId, languageId) bucket.
	 */
	private async _safeGetRootSignature(
		manager: IRuntimeManager,
		extensionId: string,
		languageId: string,
	): Promise<IRuntimeRootSignature | undefined> {
		try {
			return await raceTimeout(
				manager.getDiscoveryRootSignature(extensionId, languageId),
				RuntimeStartupService.ROOT_SIGNATURE_TIMEOUT_MS,
				() => this._logService.warn(
					`[Runtime startup] getDiscoveryRootSignature(${extensionId}, ${languageId}) timed out ` +
					`for manager ${manager.id}; falling back to periodic refresh.`),
			);
		} catch (err) {
			this._logService.warn(
				`[Runtime startup] getDiscoveryRootSignature(${extensionId}, ${languageId}) threw ` +
				`for manager ${manager.id}; falling back to periodic refresh: ${err}`);
			return undefined;
		}
	}

	/**
	 * Reason classification set as a side-effect of the most recent
	 * `managersNeedingFullDiscovery()` call. The per-manager iteration already
	 * walks the buckets we'd need to inspect for this, so caching the result
	 * here is cheaper than a sibling helper that re-walks them. `bypassCache`
	 * paths overwrite this with `'user-triggered'` at the call site.
	 *
	 * Precedence (most-specific wins): `cold-start` > `always-rediscover` >
	 * `roots-changed` > `periodic`. `cold-start` covers managers that never
	 * produced any cached runtimes; `always-rediscover` covers managers that
	 * opted out of the cache fast path entirely (non-cacheable runtimes);
	 * `roots-changed` covers warm starts where a scan-root mtime moved (a new
	 * interpreter likely showed up); `periodic` covers warm starts where the
	 * bucket simply aged past the refresh cap.
	 */
	private _lastFullDiscoveryReason: 'cold-start' | 'always-rediscover' | 'roots-changed' | 'periodic' = 'cold-start';

	/**
	 * Per-manager budget for `getDiscoveryRootSignature`. The call should be
	 * a handful of stats and complete in single-digit milliseconds; if it
	 * doesn't, log and treat as "no signature" (fall back to periodic) rather
	 * than blocking warm-start latency on a slow extension.
	 */
	private static readonly ROOT_SIGNATURE_TIMEOUT_MS = 500;

	/**
	 * Run cached-entry revalidations in batches of at most 4 concurrent
	 * `validateMetadata` calls. On thrown error, evict; otherwise refresh the
	 * cached metadata + fingerprint and re-register if the runtime ID changed.
	 */
	private async runBackgroundRevalidations(tasks: ICacheRevalidationTask[]): Promise<void> {
		const limiter = new Limiter<void>(4);
		await Promise.all(tasks.map(task => limiter.queue(() => this.revalidateOne(task))));
	}

	private async revalidateOne(task: ICacheRevalidationTask): Promise<void> {
		this._discoveryCache.sessionCounters.revalidationsAttempted++;
		// Find the manager that owns this runtime.
		let owner: IRuntimeManager | undefined;
		for (const manager of this._runtimeManagers) {
			try {
				if (await manager.managesRuntime(task.metadata)) {
					owner = manager;
					break;
				}
			} catch (err) {
				this._logService.trace(`[Runtime startup] managesRuntime threw during revalidation: ${err}`);
			}
		}
		if (!owner) {
			this._discoveryCache.sessionCounters.revalidationsFailed++;
			this._discoveryCache.invalidate(task.extensionId, task.languageId, task.metadata.runtimePath);
			return;
		}
		try {
			let validated = await owner.validateMetadata(task.metadata);
			// Validators rebuild metadata from scratch; keep a definition-only
			// runtime hidden.
			if (task.metadata.definitionOnly) {
				validated = { ...validated, definitionOnly: true };
			}
			// A cached record never starts right away, including when it is
			// registered again below.
			validated = cachedRuntimeMetadata(validated);
			this._discoveryCache.sessionCounters.revalidationsSucceeded++;
			// Registry swap: if the validator returned different metadata,
			// register it (the registry tolerates re-registration on the same
			// path with a new runtimeId, mirroring the affiliated-cache path).
			if (validated.runtimeId !== task.metadata.runtimeId) {
				this._logService.info(
					`[Runtime startup] Cached runtime drifted; ` +
					`replacing ${formatLanguageRuntimeMetadata(task.metadata)} ` +
					`with ${formatLanguageRuntimeMetadata(validated)}`);
				this._languageRuntimeService.registerRuntime(validated);
			}
			// If the validator redirected the runtime to a different binary --
			// e.g. R's validateMetadata re-resolves a `current: true` entry to
			// wherever the rig `current`/`Current` symlink points right now --
			// the cache is keyed by `runtimePath`, so an `upsert` of the new
			// path would leave the original entry behind. Evict the old key so
			// the cache can't accumulate stale or duplicate "current" entries
			// across sessions.
			if (validated.runtimePath !== task.metadata.runtimePath) {
				this._discoveryCache.invalidate(task.extensionId, task.languageId, task.metadata.runtimePath);
			}
			// Refresh the cache entry with the (possibly-updated) metadata
			// and the fresh fingerprint we already captured.
			await this._discoveryCache.upsert(validated);
		} catch (err) {
			this._discoveryCache.sessionCounters.revalidationsFailed++;
			this._logService.info(
				`[Runtime startup] Cache revalidation failed for ` +
				`${formatLanguageRuntimeMetadata(task.metadata)}; evicting: ${err}`);
			this._discoveryCache.invalidate(task.extensionId, task.languageId, task.metadata.runtimePath);
		}
	}

	/**
	 * Runs as an event handler when a new runtime is registered; checks to see
	 * if the runtime is affiliated with this workspace, and if so, starts the
	 * runtime.
	 *
	 * @param runtime The newly registered runtime.
	 */
	private onDidRegisterRuntime(metadata: ILanguageRuntimeMetadata): void {

		// Start the affiliated runtime. We act in both Discovering (cold start)
		// and LoadingCache (warm-start cache hit), since a cache-loaded runtime can match the workspace affiliation just
		// like a freshly-discovered one would.
		if (this._startupPhase !== RuntimeStartupPhase.Discovering &&
			this._startupPhase !== RuntimeStartupPhase.LoadingCache) {
			return;
		}

		// Ignore if we already have a console starting for this language.
		if (this._runtimeSessionService.hasStartingOrRunningConsole(metadata.languageId)) {
			return;
		}

		// Ignore if there's already a foreground session, regardless of
		// language; at this point either we've autostarted a different runtime
		// or the user has manually started a runtime, and we don't want to
		// interfere by starting another one.
		if (this._runtimeSessionService.foregroundSession) {
			return;
		}

		// Get the runtime metadata that is affiliated with this workspace, if
		// any. This is the pinned interpreter, if the pinned check found one.
		const affiliated = this.getAffiliatedRuntime(metadata.languageId);
		if (!affiliated) {
			return;
		}
		const affiliatedRuntimeId = affiliated.metadata.runtimeId;

		// If the runtime is affiliated with this workspace, start it.
		if (metadata.runtimeId === affiliatedRuntimeId) {
			// Heal any stale fields in the stored affiliation (e.g. a runtimePath
			// that was ~-shortened before the runtimePath/runtimeDisplayPath split)
			// by overwriting with the freshly-discovered metadata. Keep the stored
			// extraRuntimeData: the extension reads it when validating the
			// affiliation, and it records facts from when the runtime was chosen
			// (e.g. R's `current` flag, which makes the affiliation follow the
			// current R instead of this binary). The pinned interpreter came
			// from the extension on this launch, so it has nothing to heal, and
			// it is saved only if it starts.
			if (!this._pinnedAffiliations.has(metadata.languageId)) {
				this.saveAffiliatedRuntime({
					...affiliated,
					metadata: { ...metadata, extraRuntimeData: affiliated.metadata.extraRuntimeData },
				});
			}

			try {

				// Check the setting to see if we should be auto-starting.
				const startupBehavior = this.getStartupBehavior(metadata.languageId);
				if (startupBehavior === LanguageStartupBehavior.Disabled ||
					startupBehavior === LanguageStartupBehavior.Manual ||
					startupBehavior === LanguageStartupBehavior.Recommended) {
					this._logService.info(`Language runtime ` +
						`${formatLanguageRuntimeMetadata(affiliated.metadata)} ` +
						`is affiliated with this workspace, but won't be started because ` +
						`the ${metadata.languageName} startup behavior is ${startupBehavior}.`);
					return;
				}

				if (metadata.startupBehavior === LanguageRuntimeStartupBehavior.Manual) {
					this._logService.info(`Language runtime ` +
						`${formatLanguageRuntimeMetadata(affiliated.metadata)} ` +
						`is affiliated with this workspace, but won't be started because its ` +
						`startup behavior is manual.`);
					return;
				}

				this._runtimeSessionService.startNewRuntimeSession(
					metadata.runtimeId,
					metadata.runtimeName,
					LanguageRuntimeSessionMode.Console,
					undefined, // Console session
					{ id: SessionStartReasonId.AffiliatedRuntimeAtRegistration },
					RuntimeStartMode.Starting,
					true);
			} catch (e) {
				// This isn't necessarily an error; if another runtime took precedence and has
				// already started for this workspace, we don't want to start this one.
				this._logService.debug(`Did not start affiliated runtime ` +
					`${metadata.runtimeName} for this workspace: ` +
					`${e.message}`);
			}
		}
	}

	/**
	 * Get the runtime ID affiliated with the given language ID.
	 *
	 * @param languageId The ID of the language for which to get the affiliated runtime.
	 *
	 * @returns The runtime metadata.
	 */
	public getAffiliatedRuntimeMetadata(languageId: string): ILanguageRuntimeMetadata | undefined {
		const affiliated = this.getAffiliatedRuntime(languageId);
		if (!affiliated) {
			return undefined;
		}
		return affiliated.metadata;
	}

	/**
	 * Get the runtime affiliated with the given language for the purpose of
	 * choosing what to start or prefer. In Recommended mode the affiliation
	 * is ignored, so the recommendation wins.
	 */
	private affiliationFor(languageId: string): ILanguageRuntimeMetadata | undefined {
		if (this.getStartupBehavior(languageId) === LanguageStartupBehavior.Recommended) {
			return undefined;
		}
		return this.getAffiliatedRuntimeMetadata(languageId);
	}

	/**
	 * Get the variant of a recommended runtime defined by the first matching
	 * entry in `interpreters.definitions`, if that variant is registered, so
	 * that the defined variant is what starts. Otherwise, the runtime itself.
	 */
	private definitionVariantFor(runtime: ILanguageRuntimeMetadata): ILanguageRuntimeMetadata {
		// Only when discovery is limited to definitions: otherwise the plain
		// interpreter is recommended and started, and a definition for the
		// same path is a separate entry the user picks.
		if (this._configurationService.getValue<string>(INTERPRETER_DISCOVERY_KEY, { overrideIdentifier: runtime.languageId }) !== 'definitionsOnly') {
			return runtime;
		}
		const definitions = this._configurationService.getValue<IInterpreterDefinition[]>(INTERPRETER_DEFINITIONS_KEY);
		const definition = getMatchingDefinitions(definitions, runtime)[0];
		if (!definition) {
			this._logService.debug(`[Runtime startup] The recommendation ${formatLanguageRuntimeMetadata(runtime)} has no matching interpreter definition and will be hidden.`);
			return runtime;
		}
		const variant = createInterpreterVariant(runtime, definition);
		return this._languageRuntimeService.getRegisteredRuntime(variant.runtimeId) ? variant : runtime;
	}

	/**
	 * Get all the recommended runtimes for this workspace.
	 *
	 * @param disabledLanguageIds The language IDs that are disabled.
	 * @returns An array of recommended runtimes.
	 */
	private async getRecommendedRuntimes(disabledLanguageIds: string[]): Promise<ILanguageRuntimeRecommendation[]> {

		// Ask each extension to recommend runtimes for this workspace.
		const metadata = await Promise.all(
			this._runtimeManagers.map(
				manager => manager.recommendWorkspaceRuntimes(disabledLanguageIds))
		);

		// Each extension host returns an array; flatten the array of arrays.
		return metadata.flat();
	}

	/**
	 * Moves the affiliated runtimes saved under the v2 key to the v3 key,
	 * except a recommendation that was saved without being started or used.
	 * Earlier versions saved R's and Python's recommendations that way, and
	 * startAffiliatedLanguageRuntimes() starts such a record when it's the
	 * only one. The v2 records are removed, so the migration runs once and
	 * can't bring back a v3 record that was removed later.
	 */
	private migrateAffiliatedRuntimes(): void {
		const scope = this.affiliationStorageScope();
		for (const key of this._storageService.keys(scope, StorageTarget.MACHINE)) {
			if (!key.startsWith(`${this.v2StorageKey}.`)) {
				continue;
			}
			const stored = this._storageService.get(key, scope);
			this._storageService.remove(key, scope);
			if (!stored) {
				continue;
			}
			let affiliated: IAffiliatedRuntimeMetadata;
			try {
				affiliated = JSON.parse(stored) as IAffiliatedRuntimeMetadata;
			} catch (err) {
				this._logService.error(`Error parsing JSON for ${key}: ${err}`);
				continue;
			}
			if (!affiliated?.metadata) {
				continue;
			}
			if (affiliated.lastStarted === 0 && affiliated.lastUsed === 0) {
				this._logService.debug(`[Runtime startup] Dropping affiliated runtime ` +
					`${formatLanguageRuntimeMetadata(affiliated.metadata)} saved by an earlier version, ` +
					`since it was never started or used`);
				continue;
			}
			if (!this.getAffiliatedRuntime(affiliated.metadata.languageId)) {
				this.saveAffiliatedRuntime(affiliated);
			}
		}
	}

	private getAffiliatedRuntime(languageId: string): IAffiliatedRuntimeMetadata | undefined {
		const pinned = this._pinnedAffiliations.get(languageId);
		if (pinned) {
			return pinned;
		}
		const stored = this._storageService.get(`${this.storageKey}.${languageId}`,
			this.affiliationStorageScope());
		if (!stored) {
			return undefined;
		}
		try {
			const affiliated = JSON.parse(stored) as IAffiliatedRuntimeMetadata;
			return affiliated;
		} catch (err) {
			this._logService.error(`Error parsing JSON for ${this.storageKey}: ${err}`);
			return undefined;
		}
	}

	/**
	 * Ascertains what languages are affiliated with the current workspace.
	 *
	 * @returns An array of language IDs for which there is a runtime affiliated
	 */
	public getAffiliatedRuntimeLanguageIds(): string[] {
		// Get the keys from the storage service and find the language Ids.
		const languageIds = new Array<string>();
		const keys = this._storageService.keys(this.affiliationStorageScope(),
			StorageTarget.MACHINE);
		for (const key of keys) {
			if (key.startsWith(this.storageKey)) {
				languageIds.push(key.replace(`${this.storageKey}.`, ''));
			}
		}
		return languageIds;
	}

	/**
	 * Ascertains whether a runtime (of any language) is affiliated with the
	 * current workspace.
	 *
	 * @returns True if there is a runtime affiliated with this workspace.
	 */
	public hasAffiliatedRuntime(): boolean {
		// Get the keys from the storage service and see if any of them match
		// the storage key pattern for affiliated runtimes.
		const keys = this._storageService.keys(
			this.affiliationStorageScope(), StorageTarget.MACHINE);
		for (const key of keys) {
			if (key.startsWith(this.storageKey)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Gets the preferred runtime for a language
	 *
	 * @param languageId The language identifier
	 * @returns The preferred runtime metadata, or undefined if no preferred
	 *  runtime is available.
	 */
	public getPreferredRuntime(languageId: string): ILanguageRuntimeMetadata | undefined {
		return this.getPreferredRuntimeWithReason(languageId)?.runtime;
	}

	/**
	 * Gets the preferred runtime for a language and the rule that picked it
	 * (see `choosePreferredRuntime`).
	 *
	 * @param languageId The language identifier
	 * @returns The preferred runtime and the reason, or undefined if no
	 *  preferred runtime is available.
	 */
	public getPreferredRuntimeWithReason(languageId: string): IPreferredRuntime | undefined {
		// A console ended by `exit()` stays the language's console after it exits.
		const consoleSession = this._runtimeSessionService.getConsoleSessionForLanguage(languageId);
		const activeConsole = consoleSession?.getRuntimeState() === RuntimeState.Exited ? undefined : consoleSession?.runtimeMetadata;
		const preferred = choosePreferredRuntime({
			activeConsole,
			affiliated: this.affiliationFor(languageId),
			recentlyStarted: this._mostRecentlyStartedRuntimesByLanguageId.get(languageId),
			recommended: this._recommendedRuntimesByLanguageId.get(languageId),
			fallback: firstInPickerOrder(this._languageRuntimeService.registeredRuntimes.filter(info => info.languageId === languageId)),
		}, runtimeId => this._languageRuntimeService.getRegisteredRuntime(runtimeId));

		// The active console rule only sees the language's console in front or
		// last used, so a console that started behind another language's is
		// missed. The pick stands; only the reason says the console is running.
		if (preferred && preferred.reason !== PreferredRuntimeReason.RunningConsole &&
			this.hasRunningConsole(preferred.runtime.runtimeId)) {
			return { runtime: preferred.runtime, reason: PreferredRuntimeReason.RunningConsole };
		}
		return preferred;
	}

	/**
	 * Whether a console session for the runtime has started and not exited.
	 */
	private hasRunningConsole(runtimeId: string): boolean {
		return this._runtimeSessionService.activeSessions.some(session =>
			session.runtimeMetadata.runtimeId === runtimeId &&
			session.metadata.sessionMode === LanguageRuntimeSessionMode.Console &&
			session.getRuntimeState() !== RuntimeState.Uninitialized &&
			session.getRuntimeState() !== RuntimeState.Initializing &&
			session.getRuntimeState() !== RuntimeState.Exited
		);
	}

	/**
	 * Starts what running code in the language would start, as a file of the
	 * language opens: its affiliated runtime, else the one started last, else
	 * its remembered recommendation. The runtime session service starts the
	 * first registered Implicit runtime on file open, but discovered runtimes
	 * start only when picked (Explicit), and the registry keeps the first copy
	 * of a runtime it sees, so a recommendation made after discovery stays
	 * registered as Explicit. Leave it to that service when it has an Implicit
	 * runtime to start.
	 *
	 * @param options.afterOpen The file opened earlier, so that service
	 *  already ran its start for the file, and nothing is left to it.
	 */
	private startForOpenFile(languageId: string, options?: { afterOpen?: boolean }): void {
		if (this._runtimeSessionService.hasStartingOrRunningConsole(languageId) ||
			this._affiliationStartsPending.has(languageId) ||
			this._runtimeSessionService.implicitStartupSuppressed ||
			!options?.afterOpen && this._languageRuntimeService.registeredRuntimes.some(metadata =>
				metadata.languageId === languageId &&
				metadata.startupBehavior === LanguageRuntimeStartupBehavior.Implicit)) {
			return;
		}
		const runtime = this.chosenRuntime(languageId, { forOpenFile: true });
		if (runtime) {
			this.autoStartRuntime(runtime, { id: SessionStartReasonId.LanguageFileOpened }, true);
		}
	}

	/**
	 * Starts what opening a file of the language starts, if its first file
	 * opened before the language was asked after discovery. Called once the
	 * language is asked, whether or not it recommended anything: a language
	 * that already had a recommendation is not asked again, so its start
	 * would otherwise be lost.
	 */
	private startForFileOpenedBeforeAsked(languageId: string): void {
		if (this._languagesOpenedBeforeAsked.delete(languageId)) {
			this.startForOpenFile(languageId, { afterOpen: true });
		}
	}

	/**
	 * Gets the registered runtime chosen for a language, as
	 * `getPreferredRuntime` picks it but without its fallback to any
	 * registered runtime.
	 *
	 * @param languageId The language identifier
	 * @param options.forOpenFile Skip what opening a file must not start: a
	 *  Manual runtime, an affiliation saved without being started or used
	 *  that starts only when picked (as startup skips it), and a
	 *  recommendation that starts only when picked.
	 */
	private chosenRuntime(languageId: string, options?: { forOpenFile?: boolean }): ILanguageRuntimeMetadata | undefined {
		const forOpenFile = options?.forOpenFile === true;
		const affiliation = this.getAffiliatedRuntime(languageId);
		const affiliationOnlyPicked = forOpenFile &&
			affiliation?.lastStarted === 0 &&
			affiliation.lastUsed === 0 &&
			affiliation.metadata.startupBehavior === LanguageRuntimeStartupBehavior.Explicit;
		const recommended = this._recommendedRuntimesByLanguageId.get(languageId);
		return choosePreferredRuntime({
			activeConsole: this._runtimeSessionService.getConsoleSessionForLanguage(languageId)?.runtimeMetadata,
			affiliated: affiliationOnlyPicked ? undefined : this.affiliationFor(languageId),
			recentlyStarted: this._mostRecentlyStartedRuntimesByLanguageId.get(languageId),
			recommended: forOpenFile && recommended?.startupBehavior === LanguageRuntimeStartupBehavior.Explicit ?
				undefined : recommended,
		}, runtimeId => {
			const runtime = this._languageRuntimeService.getRegisteredRuntime(runtimeId);
			return forOpenFile && runtime?.startupBehavior === LanguageRuntimeStartupBehavior.Manual ?
				undefined : runtime;
		})?.runtime;
	}

	public async registerRuntimeFromPath(languageId: string, path: string): Promise<ILanguageRuntimeMetadata> {
		// Check up front, since the manager persists the path before the
		// registration reaches the language runtime service.
		if (this.getStartupBehavior(languageId) === LanguageStartupBehavior.Disabled) {
			throw new Error(`Cannot register an interpreter because the '${languageId}' language is disabled.`);
		}
		for (const manager of this._runtimeManagers) {
			const metadata = await manager.registerRuntimeFromPath(languageId, path);
			if (metadata) {
				const registered = this._languageRuntimeService.getRegisteredRuntime(metadata.runtimeId);
				if (!registered) {
					throw new Error(`The interpreter at '${path}' was found but could not be registered.`);
				}
				return registered;
			}
		}
		throw new Error(`No '${languageId}' runtime manager supports registering an interpreter by path.`);
	}

	/**
	 * Starts all recommended runtimes for the workspace.
	 */
	private async startRecommendedLanguageRuntimes(disabledLanguageIds: string[], enabledLanguageIds: string[]): Promise<void> {
		// Activate all the extensions that might recommend language runtimes
		// for the enabled languages.
		await this.activateExtensionsForLanguages(enabledLanguageIds);

		// Have the extensions recommend runtimes for this workspace.
		const runtimes = await this.getRecommendedRuntimes(disabledLanguageIds);
		if (runtimes.length === 0) {
			return;
		}

		// Start the recommended runtimes.
		const promises = runtimes.map(async ({ metadata: recommended, isProjectDefault }, idx) => {
			// Ensure that the runtime isn't disabled; we try to avoid getting these
			// in the first place by not querying for them, but technically any
			// runtime manager could return a disabled runtime.
			if (disabledLanguageIds.includes(recommended.languageId)) {
				this._logService.debug(`[Runtime startup] Skipping language runtime startup for language ID '${recommended.languageId}' because its startup behavior is disabled.`);
				return;
			}

			// Pre-registering prevents the runtime from being unnecessarily
			// validated later.
			const runtime = this.rememberRecommendation(recommended, isProjectDefault);

			if (runtime.startupBehavior === LanguageRuntimeStartupBehavior.Immediate) {
				// Start the runtime immediately if it has Immediate startup
				// behavior.
				await this.autoStartRuntime(runtime, { id: SessionStartReasonId.ExtensionRecommendedRuntime }, idx === 0);
			} else if (isProjectDefault) {
				// For other startup behaviors, we just save the runtime as the
				// default (unless the workspace already has an affiliated
				// runtime for this language). A manager that recomputes its
				// recommendation on every open opts out of this, so the
				// recommendation never starts on a later open as the "last
				// used" runtime.
				const oldAffiliation = this.getAffiliatedRuntime(recommended.languageId);
				if (!oldAffiliation) {
					const affiliated: IAffiliatedRuntimeMetadata = {
						// Save the base recommendation, not its definition variant.
						metadata: recommended,
						// Marking lastUsed = lastStarted = 0 will prevent
						// auto-startup.
						lastUsed: 0,
						lastStarted: 0
					};
					this.saveAffiliatedRuntime(affiliated);
				}
			}
		});

		await Promise.all(promises);
	}

	/**
	 * Registers a recommendation, without auto-starting it, and remembers it
	 * for `getPreferredRuntime`. Returns the runtime to start: its defined
	 * variant, if any.
	 */
	private rememberRecommendation(recommended: ILanguageRuntimeMetadata, isProjectDefault: boolean): ILanguageRuntimeMetadata {
		if (!this._languageRuntimeService.getRegisteredRuntime(recommended.runtimeId)) {
			// Register the base (its variants register with it).
			this._suppressRegistrationAutoStart = true;
			try {
				this._register(this._languageRuntimeService.registerRuntime(recommended));
			} finally {
				this._suppressRegistrationAutoStart = false;
			}
		}
		const runtime = this.definitionVariantFor(recommended);
		this._recommendedRuntimesByLanguageId.set(runtime.languageId, runtime);
		if (!isProjectDefault) {
			this._optedOutLanguageIds.add(runtime.languageId);
		}
		return runtime;
	}

	/**
	 * Asks again, after discovery, for a recommendation for each language that
	 * has none yet, e.g. because its extension could only rank its runtimes
	 * once they were discovered. The answer is remembered for
	 * `getPreferredRuntime`. An `Immediate` answer starts when no console is
	 * starting or running and the language has no affiliation that was started
	 * or used (ignored in `Recommended` mode). Otherwise, if a file of the
	 * language is already open, what opening it now would start starts (see
	 * `chosenRuntime`). It is never saved as an affiliation.
	 *
	 * A language whose own discovery finished before the others was already
	 * asked then (see `recommendAfterLanguageDiscovery`); it is not asked
	 * again, and only an `Immediate` answer is acted on now. A file of the
	 * language that opened before it was asked starts what opening it now
	 * would start, also if asking failed.
	 */
	private async recommendAfterDiscovery(): Promise<void> {
		// Languages in runtime registration order, so a runtime recommended at
		// startup (registered before discovery) goes first for Always.
		const languageIds = this.languageIdsToRecommendAfterDiscovery();

		// Each language on its own, so a language whose extension is slow to
		// recommend doesn't hold up the others or their Always start.
		const recommendLanguage = async (languageId: string) => {
			// A language asked early may have started its recommendation
			// already; let that finish first. It acted on every answer then,
			// except an Immediate one, which waited for now.
			const early = this._earlyRecommendationsAfterDiscovery.get(languageId);
			await early;
			try {
				for (const runtime of await this.askAfterDiscovery(languageId)) {
					if (early && runtime.startupBehavior !== LanguageRuntimeStartupBehavior.Immediate) {
						continue;
					}
					await this.startRecommendationAfterDiscovery(runtime, true);
				}
			} finally {
				this.startForFileOpenedBeforeAsked(languageId);
			}
		};
		const recommendations = new Map(languageIds.map(languageId => [languageId,
			recommendLanguage(languageId).catch(err =>
				this._logService.error(`[Runtime startup] Error recommending a runtime for '${languageId}' after discovery: ${err}`))]));

		// A language whose startup behavior is Always starts its affiliated
		// runtime; without one, it starts its recommendation, whatever the
		// recommended runtime's own startup behavior. This runs once per
		// window, so a later rediscovery doesn't restart a closed console.
		// A language set to Always by a language-specific value starts unless
		// a console of its own language is starting or running. Set by the
		// value for all languages, it starts only when no console is starting
		// or running, so at most one such language starts. Each waits only for
		// its own recommendation and for the Always languages before it.
		if (!this._alwaysStartRan) {
			this._alwaysStartRan = true;
			let startedForAllLanguages = false;
			for (const languageId of languageIds) {
				if (this.getStartupBehavior(languageId) !== LanguageStartupBehavior.Always) {
					continue;
				}
				// Language-specific values win over values for all languages, so
				// a language-specific value is the one that applies whenever one
				// is set.
				const languageSpecific = this._configurationService.inspect(
					'interpreters.startupBehavior', { overrideIdentifier: languageId })
					.overrideIdentifiers?.includes(languageId);
				if (!languageSpecific && startedForAllLanguages) {
					continue;
				}
				await recommendations.get(languageId);
				if (this._runtimeSessionService.hasStartingOrRunningConsole(languageSpecific ? languageId : undefined)) {
					continue;
				}
				// A saved default that was never started or used doesn't count.
				const affiliation = this.getAffiliatedRuntime(languageId);
				if (affiliation && (affiliation.lastStarted !== 0 || affiliation.lastUsed !== 0)) {
					continue;
				}
				// A language whose manager opted out never falls back to "first
				// registered"; only its own recommendation can start.
				let runtime = this._recommendedRuntimesByLanguageId.get(languageId);
				if (!runtime && !this._optedOutLanguageIds.has(languageId)) {
					runtime = this.getPreferredRuntime(languageId);
				}
				if (!runtime || !this._languageRuntimeService.getRegisteredRuntime(runtime.runtimeId)) {
					continue;
				}
				// A console that is already starting or running stays in front.
				await this.autoStartRuntime(runtime, {
					id: languageSpecific ?
						SessionStartReasonId.StartupBehaviorAlways :
						SessionStartReasonId.StartupBehaviorAlwaysAllLanguages
				}, !this._runtimeSessionService.hasStartingOrRunningConsole());
				startedForAllLanguages ||= !languageSpecific;
			}
		}
		await Promise.all(recommendations.values());
	}

	/** Asks for `languageId` again once registrations settle. */
	private markRecommendationStale(languageId: string): void {
		this._staleRecommendationLanguageIds.add(languageId);
		if (this._startupPhase === RuntimeStartupPhase.Complete) {
			this._refreshRecommendationsScheduler.schedule();
		}
	}

	/**
	 * Asks again for each language marked stale, and remembers the new answer
	 * for `getPreferredRuntime`. Unlike the ask after discovery, the answer
	 * never starts. One ask runs at a time; languages marked during it are
	 * asked once registrations settle after it.
	 */
	private refreshStaleRecommendations(): void {
		this._refreshingRecommendations ??= this.refreshStaleRecommendationsNow();
	}

	private async refreshStaleRecommendationsNow(): Promise<void> {
		try {
			await this._recommendAfterDiscovery;
			// Discovery started again; the languages are asked once it completes.
			if (this._startupPhase !== RuntimeStartupPhase.Complete) {
				return;
			}
			const languageIds = Array.from(this._staleRecommendationLanguageIds);
			this._staleRecommendationLanguageIds.clear();
			// Each language on its own, so one failing ask doesn't end the
			// others' early. A failed language waits for the next change.
			await Promise.all(languageIds.map(languageId => this.refreshRecommendation(languageId).catch(err =>
				this._logService.error(`[Runtime startup] Error recommending a runtime for '${languageId}' again: ${err}`))));
		} finally {
			this._refreshingRecommendations = undefined;
			// Languages marked while this ask ran.
			if (this._staleRecommendationLanguageIds.size > 0 &&
				this._startupPhase === RuntimeStartupPhase.Complete) {
				this._refreshRecommendationsScheduler.schedule();
			}
		}
	}

	private async refreshRecommendation(languageId: string): Promise<void> {
		// A language that never had a recommendation is asked on the next
		// discovery pass instead, which can also start its answer.
		if (this.getStartupBehavior(languageId) === LanguageStartupBehavior.Disabled ||
			(!this._recommendedRuntimesByLanguageId.has(languageId) &&
				!this._droppedRecommendationLanguageIds.has(languageId))) {
			return;
		}
		const otherLanguageIds = this.languageIdsToRecommendAfterDiscovery().filter(id => id !== languageId);
		const [answer] = await this.askForRecommendations(languageId, otherLanguageIds);
		// Discovery started again while asking; ask once it completes, since a
		// registration now can start the affiliated runtime.
		if (this._startupPhase !== RuntimeStartupPhase.Complete) {
			this._staleRecommendationLanguageIds.add(languageId);
			return;
		}
		if (!answer) {
			// Drop a recommendation that went away (e.g. its .venv was deleted).
			const recommended = this._recommendedRuntimesByLanguageId.get(languageId);
			if (recommended && !this._languageRuntimeService.getRegisteredRuntime(recommended.runtimeId)) {
				this._recommendedRuntimesByLanguageId.delete(languageId);
				this._droppedRecommendationLanguageIds.add(languageId);
			}
			return;
		}
		this._droppedRecommendationLanguageIds.delete(languageId);
		const runtime = this.rememberRecommendation(answer.metadata, answer.isProjectDefault);
		this._logService.debug(`[Runtime startup] Recommended again after the runtimes changed: ${formatLanguageRuntimeMetadata(runtime)}`);
	}

	/** Asks every runtime manager again and returns its answers for `languageId`. */
	private async askForRecommendations(languageId: string, otherLanguageIds: string[]) {
		const metadata = await Promise.all(this._runtimeManagers.map(manager =>
			manager.recommendWorkspaceRuntimes(otherLanguageIds, true)));
		return metadata.flat().filter(({ metadata: recommended }) => recommended.languageId === languageId);
	}

	/**
	 * The languages to ask for a recommendation after discovery, in runtime
	 * registration order.
	 */
	private languageIdsToRecommendAfterDiscovery(): string[] {
		return Array.from(new Set([
			...this._languageRuntimeService.registeredRuntimes.map(metadata => metadata.languageId),
			...this._recommendedRuntimesByLanguageId.keys(),
			...this._languagePacks.keys(),
		]));
	}

	/**
	 * Asks the language's extensions for a recommendation after discovery,
	 * unless the language already has one, and remembers the answers. Asks
	 * at most once per discovery pass.
	 *
	 * @returns The remembered runtimes, if the language was asked.
	 */
	private askAfterDiscovery(languageId: string): Promise<ILanguageRuntimeMetadata[]> {
		let ask = this._asksAfterDiscovery.get(languageId);
		if (!ask) {
			ask = this.doAskAfterDiscovery(languageId);
			this._asksAfterDiscovery.set(languageId, ask);
		}
		return ask;
	}

	private async doAskAfterDiscovery(languageId: string): Promise<ILanguageRuntimeMetadata[]> {
		if (this.getStartupBehavior(languageId) === LanguageStartupBehavior.Disabled ||
			this._recommendedRuntimesByLanguageId.has(languageId)) {
			return [];
		}
		const otherLanguageIds = this.languageIdsToRecommendAfterDiscovery().filter(id => id !== languageId);
		const remembered: ILanguageRuntimeMetadata[] = [];
		for (const { metadata: recommended, isProjectDefault } of await this.askForRecommendations(languageId, otherLanguageIds)) {
			const runtime = this.rememberRecommendation(recommended, isProjectDefault);
			this._logService.debug(`[Runtime startup] Recommended after discovery: ${formatLanguageRuntimeMetadata(runtime)}`);
			remembered.push(runtime);
		}
		if (remembered.length === 0) {
			const defined = await this.firstDefinedRuntime(languageId);
			if (defined) {
				this._recommendedRuntimesByLanguageId.set(languageId, defined);
				// Like a manager's answer that is not a project default: never
				// saved, and never replaced by the first registered runtime.
				this._optedOutLanguageIds.add(languageId);
				this._logService.debug(`[Runtime startup] Recommended the first defined interpreter after discovery: ${formatLanguageRuntimeMetadata(defined)}`);
				remembered.push(defined);
			}
		}
		return remembered;
	}

	/**
	 * When discovery is limited to definitions and the language's extension
	 * defers to core, the registered variant of the first valid definition
	 * for the language, to start when the language is needed. The extension
	 * opts in because answering nothing can also mean that nothing must start.
	 */
	private async firstDefinedRuntime(languageId: string): Promise<ILanguageRuntimeMetadata | undefined> {
		if (this._configurationService.getValue<string>(INTERPRETER_DISCOVERY_KEY, { overrideIdentifier: languageId }) !== 'definitionsOnly') {
			return undefined;
		}
		// An extension host that fails to answer doesn't hold back the others.
		const deferring = await Promise.all(this._runtimeManagers.map(async manager => {
			try {
				return await manager.getLanguagesDeferringToFirstDefinition?.() ?? [];
			} catch (err) {
				this._logService.warn(`[Runtime startup] Could not ask which languages defer to the first definition: ${err}`);
				return [];
			}
		}));
		if (!deferring.some(languageIds => languageIds.includes(languageId))) {
			return undefined;
		}
		const registered = this._languageRuntimeService.registeredRuntimes.filter(runtime => runtime.languageId === languageId);
		for (const definition of getLanguageDefinitions(this._configurationService.getValue<IInterpreterDefinition[]>(INTERPRETER_DEFINITIONS_KEY), languageId)) {
			const variant = registered.find(runtime => runtime.interpreterDefinition === definition.label);
			if (variant) {
				return { ...variant, startupBehavior: LanguageRuntimeStartupBehavior.Implicit };
			}
		}
		return undefined;
	}

	/**
	 * Starts a recommendation made after discovery, if it should start now.
	 *
	 * @param runtime The remembered recommendation.
	 * @param immediate Whether an `Immediate` recommendation can start. Only
	 *   once every language finished discovery, so it can't start in front of
	 *   an affiliated runtime that starts as discovery registers it.
	 */
	private async startRecommendationAfterDiscovery(runtime: ILanguageRuntimeMetadata, immediate: boolean): Promise<void> {
		if (this._runtimeSessionService.hasStartingOrRunningConsole(runtime.languageId)) {
			return;
		}
		if (runtime.startupBehavior === LanguageRuntimeStartupBehavior.Immediate) {
			if (!immediate) {
				return;
			}
			// Only this language's own affiliation holds it back, and only
			// one that was started or used. Recommended mode ignores it.
			const affiliation = this.getStartupBehavior(runtime.languageId) === LanguageStartupBehavior.Recommended ?
				undefined : this.getAffiliatedRuntime(runtime.languageId);
			const usedAffiliation = affiliation && (affiliation.lastStarted !== 0 || affiliation.lastUsed !== 0);
			if (!usedAffiliation &&
				!this._runtimeSessionService.hasStartingOrRunningConsole()) {
				await this.autoStartRuntime(runtime, { id: SessionStartReasonId.ExtensionRecommendedRuntime }, true);
			}
		} else if (this._encounteredLanguagesByLanguageId.has(runtime.languageId) &&
			!this._runtimeSessionService.implicitStartupSuppressed) {
			// A file of the language is open: start what opening it now would
			// start.
			const forFile = this.chosenRuntime(runtime.languageId, { forOpenFile: true });
			if (forFile) {
				await this.autoStartRuntime(forFile, { id: SessionStartReasonId.LanguageFileOpenedAtRegistration }, true);
			}
		}
	}

	/**
	 * Asks a language for its recommendation as soon as its own discovery
	 * finished, without waiting for the other languages. If a file of the
	 * language is already open, what opening it now would start starts; an
	 * `Immediate` answer waits for `recommendAfterDiscovery`, once every
	 * language finished.
	 *
	 * Skipped unless discovery is running, the language is not being
	 * discovered by any extension host, and every extension host's languages
	 * are known.
	 */
	private recommendAfterLanguageDiscovery(languageId: string): void {
		if (this._startupPhase !== RuntimeStartupPhase.Discovering ||
			!this._discoveringLanguagesKnown ||
			this._languagesDiscovered.has(languageId) ||
			Array.from(this._languagesDiscoveringByManagerId.values()).some(languageIds => languageIds.has(languageId))) {
			return;
		}
		this._languagesDiscovered.add(languageId);
		this._earlyRecommendationsAfterDiscovery.set(languageId, (async () => {
			try {
				for (const runtime of await this.askAfterDiscovery(languageId)) {
					await this.startRecommendationAfterDiscovery(runtime, false);
				}
			} finally {
				// Like an Immediate answer, a file opened earlier then waits for
				// every language, or it would start that answer now.
				if (this._recommendedRuntimesByLanguageId.get(languageId)?.startupBehavior !== LanguageRuntimeStartupBehavior.Immediate) {
					this.startForFileOpenedBeforeAsked(languageId);
				}
			}
		})().catch(err =>
			this._logService.error(`[Runtime startup] Error recommending a runtime for '${languageId}' after its discovery: ${err}`)));
	}

	/**
	 * Starts all affiliated runtimes for the workspace.
	 */
	private async startAffiliatedLanguageRuntimes(disabledLanguageIds: string[], _enabledLanguageIds: string[]): Promise<void> {
		let languageIds = this.getAffiliatedRuntimeLanguageIds();

		// Remove any fully disabled languages
		languageIds = languageIds.filter(languageId => {
			return !disabledLanguageIds.includes(languageId);
		});

		// Ensure the startup behavior is set to 'Always' or 'Auto' for each language.
		languageIds = languageIds.filter(languageId => {
			const startupBehavior = this.getStartupBehavior(languageId);
			return startupBehavior === LanguageStartupBehavior.Always || startupBehavior === LanguageStartupBehavior.Auto;
		});

		// No affiliated runtimes; move on to the next phase.
		if (languageIds.length === 0) {
			return;
		}

		// Build the sorted, filtered list of affiliations to start.
		const affiliations = languageIds.map(languageId => {
			// Get the affiliated runtime metadata.
			return this.getAffiliatedRuntime(languageId);
		}).filter(affiliation => {
			// Filter out any affiliations that didn't deserialize properly.
			return affiliation !== undefined;
		}).filter(affiliation => {
			// A recommendation saved as the default without being started or
			// used, whose runtime starts only when picked, is never started.
			if (affiliation.lastStarted === 0 &&
				affiliation.lastUsed === 0 &&
				affiliation.metadata.startupBehavior === LanguageRuntimeStartupBehavior.Explicit) {
				this._logService.debug(`[Runtime startup] Affiliated runtime ` +
					`${formatLanguageRuntimeMetadata(affiliation.metadata)} ` +
					`starts only when picked; not starting it`);
				return false;
			}

			// Filter out runtimes that aren't actually being used by removing those with a
			// lastUsed time that is less than the lastStarted time.

			// Only do this if there is more than one runtime affiliated with
			// the workspace. We generally want at least one runtime to start.
			if (languageIds.length === 1) {
				return true;
			}

			// Runtimes that have never been started or used are not
			// auto-started; they are just used to set defaults.
			if (affiliation.lastStarted === 0 &&
				affiliation.lastUsed === 0) {
				this._logService.debug(`[Runtime startup] Affiliated runtime ` +
					`${formatLanguageRuntimeMetadata(affiliation.metadata)} ` +
					`not marked for autostart`);

				return false;
			}

			// Compare the last used time to the last started time; log if
			// we're going to forget a runtime.
			if (affiliation.lastStarted > affiliation.lastUsed) {
				this._logService.debug(`[Runtime startup] Affiliated runtime ` +
					`${formatLanguageRuntimeMetadata(affiliation.metadata)} ` +
					`last used on ${new Date(affiliation.lastUsed).toLocaleString()}, ` +
					`last started on ${new Date(affiliation.lastStarted).toLocaleString()}. ` +
					`It will not be auto-started`);
				return false;
			}
			return true;
		}).sort((a, b) => {
			// Sort the affiliations by last used time, so that the most recently
			// used runtime is started first
			return b.lastUsed - a.lastUsed;
		});

		if (affiliations.length === 0) {
			return;
		}

		// Start the primary (first) affiliated runtime synchronously: activate
		// only its extension, then start it, before returning. This ensures
		// that the caller sees a starting/running console and avoids falling
		// through to slower paths that activate all extensions.
		const primary = affiliations[0];
		this._onWillAutoStartRuntime.fire({
			runtime: primary.metadata,
			newSession: true,
			activate: true
		});
		await this.activateExtensionsForLanguages([primary.metadata.languageId]);
		await this.startAffiliatedRuntime(await this.pinnedAffiliation(primary), true);

		// Start the remaining affiliated runtimes in the background; they
		// do not need to block the startup sequence.
		for (let i = 1; i < affiliations.length; i++) {
			const affiliation = affiliations[i];
			const languageId = affiliation.metadata.languageId;
			this._affiliationStartsPending.add(languageId);
			this.activateExtensionsForLanguages([languageId]).then(async () => {
				try {
					await this.startAffiliatedRuntime(await this.pinnedAffiliation(affiliation), false);
				} finally {
					this._affiliationStartsPending.delete(languageId);
				}
			});
		}
	}

	/**
	 * Waits for the language's pinned check, then reads its affiliated
	 * runtime again, since the check may have put the pinned interpreter in
	 * place of the copy read before the extension was activated.
	 *
	 * @param affiliation The affiliated runtime as read before activation.
	 */
	private async pinnedAffiliation(affiliation: IAffiliatedRuntimeMetadata): Promise<IAffiliatedRuntimeMetadata> {
		const languageId = affiliation.metadata.languageId;
		await this.waitForPinnedChecks([languageId]);
		return this.getAffiliatedRuntime(languageId) ?? affiliation;
	}

	/**
	 * Starts the language's pinned check, once per window, without waiting
	 * for it. The check can put the pinned interpreter in place of the
	 * language's affiliated runtime for this launch. Callers that need the
	 * result use waitForPinnedChecks().
	 *
	 * @param languageId The language ID.
	 */
	private startPinnedCheck(languageId: string): void {
		if (this._pinnedChecks.has(languageId)) {
			return;
		}
		const cts = new CancellationTokenSource();
		const check = this.checkPinnedRuntime(languageId, cts.token).catch(err => {
			this._logService.error(`[Runtime startup] Error checking the pinned runtime for language ID '${languageId}': ${err}`);
		}).finally(() => cts.dispose());
		this._pinnedChecks.set(languageId, raceTimeout(check, RuntimeStartupService.PINNED_CHECK_TIMEOUT_MS, () => {
			cts.cancel();
			this._logService.warn(`[Runtime startup] The pinned check for language ID '${languageId}' ` +
				`took more than ${RuntimeStartupService.PINNED_CHECK_TIMEOUT_MS} ms; ` +
				`starting the affiliated runtime as saved`);
		}));
	}

	/**
	 * Waits for the pinned checks of the given languages that have started,
	 * for at most PINNED_CHECK_TIMEOUT_MS after each one started.
	 *
	 * @param languageIds The language IDs whose checks to wait for.
	 */
	private async waitForPinnedChecks(languageIds: string[]): Promise<void> {
		await Promise.all(languageIds.map(languageId => this._pinnedChecks.get(languageId)));
	}

	/**
	 * How long startup waits for a language's pinned check. It's longer than
	 * the extensions' own lookup limits (Python gives up after 15 seconds), so
	 * it only stops a check that never answers. A late answer is ignored, so
	 * it can't stop the saved affiliated runtime from starting; the check runs
	 * again on the next launch.
	 */
	private static readonly PINNED_CHECK_TIMEOUT_MS = 20_000;

	/**
	 * Whether onDidRegisterRuntime() can still start the language's
	 * affiliated runtime when the cache or the search registers it: no
	 * console is in front, the language has no console, it has an affiliated
	 * runtime, and it starts automatically.
	 *
	 * @param languageId The language ID.
	 */
	private canStartAffiliationAtRegistration(languageId: string): boolean {
		const startupBehavior = this.getStartupBehavior(languageId);
		return !this._runtimeSessionService.foregroundSession &&
			!this._runtimeSessionService.hasStartingOrRunningConsole(languageId) &&
			this.getAffiliatedRuntime(languageId) !== undefined &&
			(startupBehavior === LanguageStartupBehavior.Auto || startupBehavior === LanguageStartupBehavior.Always);
	}

	/**
	 * Asks the language's extensions for the interpreter the language's pin
	 * setting names, and puts it in place of the language's affiliated
	 * runtime for the rest of this launch. The old last-started and last-used
	 * times are kept, so startAffiliatedLanguageRuntimes() starts or skips the
	 * pinned interpreter the same way it would have the old one.
	 *
	 * The pinned interpreter is saved as the affiliated runtime only if it
	 * starts. Saving it here would make it the "last used" interpreter even
	 * when it never runs, for example after a reload that reconnects to other
	 * consoles, and a later launch without the pin would start it.
	 *
	 * Skipped when there's nothing to replace (the recommendation handles
	 * the pin then), when the New Folder flow just picked the interpreter (it
	 * starts on this launch; the pin applies from the next one), and under
	 * `recommended` (the recommendation handles the pin).
	 *
	 * @param languageId The language ID to check.
	 * @param token Cancelled when startup stops waiting for the check.
	 */
	private async checkPinnedRuntime(languageId: string, token: CancellationToken): Promise<void> {
		if (!this.getAffiliatedRuntime(languageId) ||
			languageId === this._newFolderService.newFolderRuntimeMetadata?.languageId ||
			this.getStartupBehavior(languageId) === LanguageStartupBehavior.Recommended) {
			return;
		}

		const answer = await this.getPinnedRuntime(languageId);
		if (!answer || token.isCancellationRequested) {
			return;
		}

		// An affiliated runtime that already is the pinned interpreter keeps
		// the extra data saved with it, such as an environment module's
		// startup command, where the extension's answer has no value. Where
		// the answer has a value, such as whether R is the current R, the
		// answer's is newer.
		const saved = this.getAffiliatedRuntime(languageId)?.metadata;
		const pinned = saved?.runtimeId === answer.runtimeId ?
			{
				...answer,
				extraRuntimeData: {
					...saved.extraRuntimeData,
					...Object.fromEntries(Object.entries(answer.extraRuntimeData ?? {}).filter(([, value]) => value !== undefined)),
				},
			} :
			answer;

		// Register the pinned interpreter, which also registers its variants.
		// Registered runtimes skip validation when they start, and
		// registering doesn't write to the discovery cache.
		this._register(this._languageRuntimeService.registerRuntime(pinned));

		// Write the `interpreters.definitions` entry a recommendation of the
		// pinned path would start, if any.
		const runtime = this.definitionVariantFor(pinned);

		// Read the affiliation again, so the pinned interpreter keeps the
		// newest last-started and last-used times. They can change while the
		// extension looks up the pin, for example when a reconnected console
		// comes to the front.
		const affiliated = this.getAffiliatedRuntime(languageId);
		if (!affiliated) {
			return;
		}
		if (affiliated.metadata.runtimeId !== runtime.runtimeId) {
			this._logService.debug(`[Runtime startup] Pinned runtime ` +
				`${formatLanguageRuntimeMetadata(runtime)} replaces affiliated runtime ` +
				`${formatLanguageRuntimeMetadata(affiliated.metadata)}`);
		}
		this._pinnedAffiliations.set(languageId, { ...affiliated, metadata: runtime });
	}

	/**
	 * Gets the interpreter the language's pin setting names, from the first
	 * extension providing the language that reports one.
	 *
	 * Asks every extension host, since core doesn't know which one runs the
	 * extension. A host with no matching runtime manager answers right away.
	 *
	 * @param languageId The language ID.
	 */
	private async getPinnedRuntime(languageId: string): Promise<ILanguageRuntimeMetadata | undefined> {
		for (const extension of this._languagePacks.get(languageId) ?? []) {
			const answers = await Promise.all(this._runtimeManagers.map(
				manager => manager.pinnedWorkspaceRuntime(extension.value, languageId)));
			const pinned = answers.find(answer => answer !== undefined);
			if (pinned) {
				return pinned;
			}
		}
		return undefined;
	}

	/**
	 * Convenience method for creating a storage key for a given runtime.
	 *
	 * @param runtime The runtime for which to get the storage key.
	 *
	 * @returns A string used to store the affiliated runtime ID for the given runtime.
	 */
	private storageKeyForRuntime(metadata: ILanguageRuntimeMetadata): string {
		return `${this.storageKey}.${metadata.languageId}`;
	}

	/**
	 * Returns the storage scope to use for storing runtime affiliations. We use
	 * the workspace storage scope if we have a workspace, and the profile scope
	 * otherwise.
	 *
	 * @returns The storage scope to use for storing the affiliation.
	 */
	private affiliationStorageScope(): StorageScope {
		if (this._workspaceContextService.getWorkbenchState() === WorkbenchState.EMPTY) {
			return StorageScope.PROFILE;
		}
		return StorageScope.WORKSPACE;
	}

	/**
	 * Activates a single extension. Always calls through to activateById() so
	 * that in-progress activations are properly awaited. The
	 * _activatedExtensions set is used only to deduplicate logging and
	 * performance marks.
	 *
	 * @param extensionId The extension to activate.
	 * @param languageId The language ID triggering the activation.
	 */
	private async activateExtension(extensionId: ExtensionIdentifier, languageId: string): Promise<void> {
		const key = extensionId.value;
		// Add to the set immediately (before the await) to prevent
		// concurrent calls from emitting duplicate perf marks.
		const firstActivation = !this._activatedExtensions.has(key);
		if (firstActivation) {
			this._activatedExtensions.add(key);
			perf.mark(`code/positron/runtimeStartup/extensionPreActivate/${key}`);
			this._logService.debug(`[Runtime startup] Activating extension ${key} for language ID ${languageId}`);
		}
		try {
			await this._extensionService.activateById(extensionId,
				{
					extensionId: extensionId,
					activationEvent: `onLanguageRuntime:${languageId}`,
					startup: false
				});
			if (firstActivation) {
				perf.mark(`code/positron/runtimeStartup/extensionPostActivate/${key}`);
			}
		} catch (e) {
			if (firstActivation) {
				this._activatedExtensions.delete(key);
			}
			this._logService.debug(
				`[Runtime startup] Error activating extension ${key}: ${e}`);
		}
	}

	/**
	 * Activates the extensions that provide language runtimes for the given
	 * language IDs. After a language's extensions activate, this also starts
	 * the language's pinned check (see startPinnedCheck()).
	 *
	 * @param languageIds The language IDs for which to activate the extensions.
	 */
	private async activateExtensionsForLanguages(languageIds: Array<string>): Promise<void> {
		const activationPromises = languageIds.map(
			async (languageId) => {
				for (const extension of this._languagePacks.get(languageId) || []) {
					await this.activateExtension(extension, languageId);
				}

				this.startPinnedCheck(languageId);
			});
		await Promise.all(activationPromises);
	}

	/**
	 * Starts an affiliated runtime for a single language.
	 *
	 * @param affiliatedRuntimeMetadata The metadata for the affiliated runtime.
	 * @param activate Whether to activate/focus the new session
	 */
	private async startAffiliatedRuntime(
		affiliatedRuntime: IAffiliatedRuntimeMetadata,
		activate: boolean
	): Promise<void> {

		// No-op if no affiliated runtime metadata.
		if (!affiliatedRuntime.metadata) {
			return;
		}

		const affiliatedRuntimeMetadata = affiliatedRuntime.metadata;

		if (affiliatedRuntimeMetadata.startupBehavior === LanguageRuntimeStartupBehavior.Manual) {
			this._logService.info(`Language runtime ` +
				`${formatLanguageRuntimeMetadata(affiliatedRuntimeMetadata)} ` +
				`is affiliated with this workspace, but won't be started because its startup ` +
				`behavior is manual.`);
			return;
		}

		// Read the start reason before saving, since saving removes the
		// pinned interpreter from _pinnedAffiliations.
		// A pin with a recommendation reason is the interpreter the project
		// needs, not one a setting names.
		const pinned = this._pinnedAffiliations.get(affiliatedRuntimeMetadata.languageId);
		const reason = pinned?.metadata.runtimeId !== affiliatedRuntimeMetadata.runtimeId ?
			SessionStartReasonId.AffiliatedRuntime :
			pinned.metadata.picker?.recommendationReason ?
				SessionStartReasonId.ProjectPinnedRuntime :
				SessionStartReasonId.PinnedRuntime;

		// Save the start time of the affiliated runtime. For the pinned
		// interpreter, this is where it is first saved.
		affiliatedRuntime.lastStarted = Date.now();
		this.saveAffiliatedRuntime(affiliatedRuntime);

		// autoStartRuntime() announces the runtime again, so the Console pane
		// shows the pinned runtime and not the one announced before activation.
		await this.autoStartRuntime(affiliatedRuntimeMetadata, { id: reason }, activate);
	}

	/**
	 * Restores the set of active workspace sessions from ephemeral storage.
	 */
	private async restoreSessions() {

		this._logService.debug(`[Runtime startup] Session restore; workspace: ${this._workspaceContextService.getWorkspace().id}, workbench state: ${this._workspaceContextService.getWorkbenchState()}, startupKind: ${this._lifecycleService.startupKind}`);

		// Wait until we've discovered all the sessions that might need to be restored
		await this.findSuspendedSessions();
		const sessions = await this.getRestoredSessions();

		// No sessions to restore?
		if (sessions.length === 0) {
			return;
		}

		// If this workspace has sessions, attempt to reconnect to
		// them.
		try {
			await this.restoreWorkspaceSessions(sessions);
		} catch (err) {
			this._logService.error(`Could not restore workspace sessions: ${err?.stack ?? err} ` +
				`(data: ${JSON.stringify(sessions)})`);
		}
	}

	/**
	 * Restores the set of active workspace sessions from the workspace storage,
	 * reconnecting to each one.
	 *
	 * @param sessions The set of sessions to restore.
	 */
	private async restoreWorkspaceSessions(sessions: SerializedSessionMetadata[]) {

		this.setStartupPhase(RuntimeStartupPhase.Reconnecting);

		// Sort the console the user focused last first, so that it is the one
		// brought to the front again, then the most recently used sessions.
		sessions.sort(compareRestoredSessions);

		// Let the UI know we're about to try reconnecting to this session
		this._onWillAutoStartRuntime.fire({
			runtime: sessions[0].runtimeMetadata,
			newSession: false,
			activate: true
		});

		// Activate any extensions needed for the sessions we want to reconnect
		// to. We need the extension to be active so that we can ask it to
		// validate the session before connecting to it.
		// Note: we activate extensions for *all* sessions here, not just
		// machine-persistent ones, because activateById() returns before the
		// extension has fully registered its session managers. Pre-activating
		// all extensions ensures managers are ready by the time we attempt to
		// reconnect below.
		await Promise.all(sessions.map(async session => {
			await this.activateExtension(
				session.runtimeMetadata.extensionId,
				session.runtimeMetadata.languageId);
		}));

		// Before reconnecting, validate any sessions that need it.
		const validSessions = await Promise.all(sessions.map(async session => {
			if (session.runtimeMetadata.sessionLocation === LanguageRuntimeSessionLocation.Browser) {
				// Browser sessions are never valid since they cannot be
				// reconnected. It'd be surprising to find one persisted.
				this._logService.info(`[Runtime startup] Not restoring unexpected persisted ` +
					`browser session ${session.sessionName} (${session.metadata.sessionId})`);
				return false;
			} else {
				// If the session is persistent on the machine, we need to
				// check to see if it is still valid (i.e. still running)
				// before reconnecting.
				this._logService.debug(`[Runtime startup] Checking to see if persisted session ` +
					`${session.sessionName} (${session.metadata.sessionId}) is still valid.`);
				try {
					// Ask the runtime session service to validate the session.
					// This call will eventually be proxied through to the
					// extension that provides the runtime.
					const valid = await this._runtimeSessionService.validateRuntimeSession(
						session.runtimeMetadata,
						session.metadata.sessionId);
					perf.mark(`code/positron/runtimeSessionValidated/${session.metadata.sessionId}`);

					this._logService.debug(
						`[Runtime startup] Session ` +
						`${session.sessionName} (${session.metadata.sessionId}) valid = ${valid}`);

					// Fire an event to clean up provisional copies of the session
					if (!valid) {
						const error: ISessionRestoreFailedEvent = {
							sessionId: session.metadata.sessionId,
							// The supervisor suspends sessions after the window closes, so a failure shows only now.
							error: new Error(session.suspendedOnClose ?
								nls.localize('positron.restoreSession.notSaved', "This session could not be restored. Its data may not have been saved when Positron closed.") :
								isSuspendedState(session.sessionState) ?
									nls.localize('positron.restoreSession.suspendedMissing', "This suspended session could not be loaded. Its saved data may have been deleted or moved.") :
									`Session is no longer available`)
						};
						this._onSessionRestoreFailure.fire(error);
					}

					return valid;
				} catch (err) {
					// This is a non-fatal error since we can just avoid reconnecting
					// to the session.
					this._logService.error(
						`Error validating persisted session ` +
						`${session.sessionName} (${session.metadata.sessionId}): ${err}`);

					// Fire an event to clean up provisional copies of the session
					const error: ISessionRestoreFailedEvent = {
						sessionId: session.metadata.sessionId,
						error: new Error(`Could not validate session: ${err}`)
					};
					this._onSessionRestoreFailure.fire(error);
					return false;
				}
			}
		}));

		// Remove all the sessions that are no longer valid.
		sessions = sessions.filter((_, i) => validSessions[i]);

		// Reconnect to the remaining sessions.
		this._logService.debug(`Reconnecting to sessions: ` +
			sessions.map(session => session.sessionName).join(', '));

		// Activate (i.e. make foreground) the first console session in the
		// sorted list. Notebook sessions are never activated as part of
		// reconnection; the foreground session for a notebook is set by the
		// editor focus path when the user activates the corresponding editor
		// (so reconnected sessions for background tabs do not steal
		// foreground from the active editor).
		const isConsoleSession = (session: SerializedSessionMetadata) => !session.metadata.notebookUri;
		const activatedSession = sessions.find(isConsoleSession);

		// The console sessions that reconnect, in the sorted order.
		const reconnectedConsoleIds = new Set<string>();

		await Promise.all(sessions.map(async (session, idx) => {
			const marker =
				`[Reconnect ${session.metadata.sessionId} (${idx + 1}/${sessions.length})]`;

			// Activate the extension that provides the runtime if it hasn't
			// been activated already (e.g. workspace-local sessions that
			// weren't covered by the machine-session activation above).
			await this.activateExtension(
				session.runtimeMetadata.extensionId,
				session.runtimeMetadata.languageId);

			this._logService.debug(`${marker}: Restoring session for ` +
				`${session.sessionName}`);

			try {
				// Reconnect to the session. Only the activated console comes
				// to the front; another console that finishes reconnecting
				// first must not take the front while it is empty, or the
				// front would switch consoles once per reconnect.
				await this._runtimeSessionService.restoreRuntimeSession(
					session.runtimeMetadata, session.metadata, session.sessionName, session.hasConsole,
					session === activatedSession, false);
				if (isConsoleSession(session)) {
					reconnectedConsoleIds.add(session.metadata.sessionId);
				}
			} catch (err) {
				// If an error occurs, fire an event to clean up provisional copies
				const error: ISessionRestoreFailedEvent = {
					sessionId: session.metadata.sessionId,
					error: new Error(`Could not reconnect: ${err instanceof Error ? err.message : String(err)}`)
				};
				this._onSessionRestoreFailure.fire(error);
			}
		}));

		// If nothing is in front (e.g. the activated console failed to
		// reconnect), bring the first console that did reconnect to the front.
		if (!this._runtimeSessionService.foregroundSession) {
			const fallback = sessions
				.filter(session => reconnectedConsoleIds.has(session.metadata.sessionId))
				.map(session => this._runtimeSessionService.getSession(session.metadata.sessionId))
				.find(session => session !== undefined);
			if (fallback) {
				this._runtimeSessionService.foregroundSession = fallback;
			}
		}
	}

	/**
	 * Adds the suspended consoles of this workspace, and the sessions Posit
	 * Workbench suspended in this window, from the supervisor's store to the
	 * restored sessions. The window's saved list may not name them: in a
	 * browser it is kept by the browser, and a session can drop out of it
	 * while its saved state stays in the store.
	 */
	private async findSuspendedSessions() {
		let records: IRuntimeSuspendedSessionInfo[];
		try {
			// The store's provider is the supervisor.
			const supervisor = new ExtensionIdentifier('positron.positron-supervisor');
			await this._extensionService.activateById(supervisor,
				{ extensionId: supervisor, activationEvent: 'onStartupFinished', startup: false });
			records = await this._suspendStoreService.listSuspendedSessions();
		} catch (err) {
			this._logService.warn(`[Runtime startup] Could not list suspended sessions: ${err}`);
			return;
		}

		// A record another supervisor is working on is not `suspended`.
		await this._foundRestoredSessions.wait();
		const restoredIds = new Set(this._restoredSessions.map(session => session.metadata.sessionId));
		for (const record of records) {
			if (!record.inCurrentWorkspace || record.state !== 'suspended' ||
				!record.runtimeMetadata || !record.sessionMetadata) {
				continue;
			}
			// A notebook's session is restored when its notebook opens.
			const hostSuspended = isWeb && record.reason !== 'user';
			if (hostSuspended) {
				this._hostSuspendedSessionIds.add(record.sessionId);
			} else if (record.sessionMetadata.sessionMode !== LanguageRuntimeSessionMode.Console) {
				continue;
			}
			if (!restoredIds.has(record.sessionId)) {
				this._restoredSessions.push({
					sessionName: record.sessionName,
					metadata: record.sessionMetadata,
					sessionState: RuntimeState.Suspended,
					runtimeMetadata: record.runtimeMetadata,
					workingDirectory: '',
					hasConsole: record.sessionMetadata.sessionMode === LanguageRuntimeSessionMode.Console,
					lastUsed: Date.parse(record.lastUsed ?? record.suspendedAt ?? '') || 0,
					localWindowId: this._localWindowId,
				});
			}
		}
		this._restoredSessions.sort(compareRestoredSessions);
	}

	/**
	 * Resumes the restored consoles that were suspended without the user
	 * asking: by the supervisor after the window closed, when it was idle, or
	 * by Posit Workbench. A console that was already suspended when it was
	 * saved was suspended by the user, and stays suspended, unless all the
	 * restored consoles are and nothing else is running: then the one
	 * suspended last resumes in place of starting a new session. Empty windows
	 * resume only the sessions Workbench suspended. A console whose
	 * interpreter is no longer installed stays suspended.
	 */
	private async resumeSuspendedSessions() {
		const emptyWindow = this._workspaceContextService.getWorkbenchState() === WorkbenchState.EMPTY;

		// The restored sessions are sorted with the console in front first, so
		// it starts resuming first.
		const restoredConsoles = (await this.getRestoredSessions())
			.filter(restored => restored.metadata.sessionMode === LanguageRuntimeSessionMode.Console &&
				this._runtimeSessionService.getSession(restored.metadata.sessionId)?.getRuntimeState() === RuntimeState.Suspended);
		const missing = await Promise.all(restoredConsoles.map(restored =>
			this._runtimeSessionService.isInterpreterMissing(restored.runtimeMetadata)));
		const suspended = restoredConsoles.filter((_, i) => !missing[i]);
		let sessionIds = suspended
			.filter(restored => this._hostSuspendedSessionIds.has(restored.metadata.sessionId) ||
				(!emptyWindow && !isSuspendedState(restored.sessionState)))
			.map(restored => restored.metadata.sessionId);
		if (sessionIds.length === 0) {
			if (emptyWindow || this._runtimeSessionService.hasStartingOrRunningConsole()) {
				return;
			}
			const sessionId = await this.lastSuspendedSessionId(suspended.filter(restored => {
				const behavior = this.getStartupBehavior(restored.runtimeMetadata.languageId);
				return behavior !== LanguageStartupBehavior.Disabled && behavior !== LanguageStartupBehavior.Manual;
			}));
			if (!sessionId) {
				return;
			}
			sessionIds = [sessionId];
		}

		// Each resume resolves when its kernel is ready, before its data is
		// restored.
		this.setStartupPhase(RuntimeStartupPhase.Resuming);
		await Promise.all(sessionIds.map(async sessionId => {
			try {
				await this._runtimeSessionService.resumeSession(sessionId);
			} catch (err) {
				this._logService.error(`[Runtime startup] Could not resume session ${sessionId}: ${err}`);
			}
		}));
	}

	/**
	 * Finds the session suspended last, by the time the suspend store
	 * recorded; sessions it doesn't know keep their order.
	 */
	private async lastSuspendedSessionId(sessions: SerializedSessionMetadata[]): Promise<string | undefined> {
		if (sessions.length < 2) {
			return sessions[0]?.metadata.sessionId;
		}
		let records: IRuntimeSuspendedSessionInfo[] = [];
		try {
			records = await this._suspendStoreService.listSuspendedSessions();
		} catch (err) {
			this._logService.warn(`[Runtime startup] Could not list suspended sessions: ${err}`);
		}
		const suspendedAt = new Map(records.map(record => [record.sessionId, Date.parse(record.suspendedAt ?? '') || 0]));
		const time = (session: SerializedSessionMetadata) => suspendedAt.get(session.metadata.sessionId) ?? 0;
		return sessions.reduce((last, session) => time(session) > time(last) ? session : last).metadata.sessionId;
	}

	/**
	 * Saves the sessions the supervisor will suspend, then clears the
	 * ephemeral sessions, when the window closes or loads another workspace.
	 *
	 * @returns True to veto the shutdown, if the user cancelled it.
	 */
	private async closeWorkspaceSessions(reason: ShutdownReason): Promise<boolean> {
		const action = await this.askShutdownAction(reason);
		if (!action) {
			this._shuttingDown = false;
			return true;
		}

		if (this._configurationService.getValue<boolean>(SUSPEND_ENABLED_SETTING) && action === 'suspend') {
			await this.saveWorkspaceSessions(undefined, true);
		}
		return this.clearWorkspaceSessions();
	}

	/**
	 * When the window closes or loads another workspace with session data in
	 * memory and the `kernelSupervisor.shutdownAction` setting is `ask`, asks
	 * whether to save the sessions for next time. If the user asks not to be asked again, the
	 * answer is recorded in the setting. When the sessions can't be saved, asks
	 * only whether to go on anyway: the supervisor then stops the sessions.
	 *
	 * @returns The shutdown action for this close, or undefined if the user
	 *   cancelled the close.
	 */
	private async askShutdownAction(reason: ShutdownReason): Promise<string | undefined> {
		const setting = this._configurationService.getValue<string>('kernelSupervisor.shutdownAction');
		if (!this._configurationService.getValue<boolean>(SUSPEND_ENABLED_SETTING) || setting !== 'ask') {
			return setting;
		}
		// Sessions that outlive the window are suspended later, if at all.
		if (this._configurationService.getValue<string>('kernelSupervisor.shutdownTimeout') !== 'immediately') {
			return 'suspend';
		}
		const sessions = this.sessionsWithDataInMemory();
		if (!sessions.length) {
			await this.setSupervisorShutdownAction('exit');
			return 'exit';
		}

		const obstacle = await this.describeSuspendObstacle(sessions);
		if (obstacle) {
			const switching = reason === ShutdownReason.LOAD;
			const exit = await this._positronModalDialogsService.showSimpleModalDialogPrompt(
				nls.localize('positron.saveSessions.noSpaceTitle', "Your sessions can't be saved"),
				switching ?
					nls.localize('positron.saveSessions.noSpaceSwitchMessage', "{0} If you continue, the data in your sessions will be lost, and they will start fresh next time. Continue anyway?", obstacle) :
					nls.localize('positron.saveSessions.noSpaceMessage', "{0} If you exit, the data in your sessions will be lost, and they will start fresh next time. Exit anyway?", obstacle),
				switching ?
					nls.localize('positron.saveSessions.continueAnyway', "Continue Anyway") :
					nls.localize('positron.saveSessions.exitAnyway', "Exit Anyway"),
				nls.localize('positron.saveSessions.cancel', "Cancel"),
			);
			if (!exit) {
				return undefined;
			}
			await this.setSupervisorShutdownAction('exit');
			return 'exit';
		}

		const save = nls.localize('positron.saveSessions.save', "Save Sessions");
		const dontSave = nls.localize('positron.saveSessions.dontSave', "Don't Save");
		const answer = await this._positronModalDialogsService.showThreeButtonModalDialogPromptWithCheckbox({
			title: nls.localize('positron.saveSessions.title', "Save your sessions for next time?"),
			message: nls.localize('positron.saveSessions.message', "Positron can save the data in your sessions when you close, and bring it back when you reopen this workspace. You can change this later in Settings."),
			primaryButtonTitle: save,
			secondaryButtonTitle: dontSave,
			tertiaryButtonTitle: nls.localize('positron.saveSessions.cancel', "Cancel"),
			checkboxLabel: nls.localize('positron.saveSessions.dontShowAgain', "Don't show this again"),
		});
		if (answer?.choice !== save && answer?.choice !== dontSave) {
			return undefined;
		}
		const action = answer.choice === save ? 'suspend' : 'exit';
		if (answer.checked) {
			await this._configurationService.updateValue('kernelSupervisor.shutdownAction', action, ConfigurationTarget.USER);
		}

		await this.setSupervisorShutdownAction(action);
		return action;
	}

	/**
	 * Tells the supervisor what to do with the sessions after the window
	 * closes. It must know before the close goes on.
	 */
	private async setSupervisorShutdownAction(action: 'exit' | 'suspend'): Promise<void> {
		try {
			await this._commandService.executeCommand('positron.supervisor.setShutdownAction', action);
		} catch (err) {
			this._logService.error(`[Runtime startup] Could not set the supervisor's shutdown action: ${err}`);
		}
	}

	/**
	 * Describes why the sessions can't be saved: the supervisor can't suspend,
	 * or they won't fit in the space left for suspended sessions. Undefined if
	 * they can be, or that can't be found out in time.
	 */
	private async describeSuspendObstacle(sessions: ILanguageRuntimeSession[]): Promise<string | undefined> {
		try {
			const result = await raceTimeout(Promise.all([
				this._suspendStoreService.getStoreInfo(),
				Promise.all(sessions.map(session => session.checkSuspend!())),
			]), 5000);
			if (!result) {
				return undefined;
			}
			const [info, checks] = result;
			const space = info && suspendStoreSpace(info);
			if (!info || !space) {
				return undefined;
			}
			const needed = suspendBytesNeeded(checks.reduce((sum, check) => sum + (check.estimate_bytes ?? 0), 0), space);
			return needed > space.bytes ?
				nls.localize('positron.saveSessions.noSpace', "Saving your sessions needs about {0}, but there is only {1}.",
					formatSize(needed), describeSuspendStoreSpace(info, space)) :
				undefined;
		} catch (err) {
			if (err instanceof Error && (err.name === 'SuspendDisabled' || err.name === 'SuspendLocationUnusable')) {
				return err.message;
			}
			this._logService.warn(`[Runtime startup] Could not check the space to save sessions: ${err}`);
			return undefined;
		}
	}

	/**
	 * The running sessions that can be suspended, have run code, and aren't
	 * known to have no variables. Only a connected variables instance knows.
	 */
	private sessionsWithDataInMemory(): ILanguageRuntimeSession[] {
		return this._runtimeSessionService.activeSessions.filter(session => {
			const state = session.getRuntimeState();
			const variables = this._positronVariablesService.positronVariablesInstances
				.find(instance => instance.session.sessionId === session.sessionId);
			return !!session.checkSuspend &&
				state !== RuntimeState.Uninitialized &&
				state !== RuntimeState.Exited &&
				!isSuspendedState(state) &&
				this._executionHistoryService.getExecutionEntries(session.sessionId)
					.some(entry => entry.outputType === ExecutionEntryType.Execution) &&
				!(variables?.getClientInstance() && variables.variableItems.length === 0);
		});
	}

	/**
	 * Clear the set of workspace sessions in the ephemeral workspace storage.
	 */
	private async clearWorkspaceSessions(): Promise<boolean> {
		// Clear the sessions. Note that we only ever clear the sessions from
		// the ephemeral storage, since the persisted sessions are meant to be
		// restored later.
		await this._ephemeralStateService.removeItem(this.getEphemeralWorkspaceSessionsKey());

		// Always return false (don't veto shutdown)
		return false;
	}

	/**
	 * Update the set of workspace sessions in the workspace storage.
	 *
	 * @param removeSessionId Optionally, a session ID to remove from the
	 * workspace sessions.
	 * @param suspendOnClose Whether the window is closing and the supervisor
	 * will suspend the sessions that can be suspended.
	 *
	 * @returns False, always, so that it can be called during the shutdown
	 * process.
	 */
	private async saveWorkspaceSessions(removeSessionId?: string, suspendOnClose = false): Promise<boolean> {
		// The console the user focused last. When a notebook is in front, this
		// is the console that was in front before it.
		const lastActiveConsoleSessionId = this._runtimeSessionService.getLastActiveConsoleSession()?.sessionId;

		// Derive the set of sessions that are currently active
		const activeSessions = this._runtimeSessionService.activeSessions
			.filter(session =>
				session.getRuntimeState() !== RuntimeState.Uninitialized &&
				session.getRuntimeState() !== RuntimeState.Initializing &&
				(session.getRuntimeState() !== RuntimeState.Exited ||
					this._runtimeSessionService.isSessionDisconnected(session.metadata.sessionId))
			)
			.map(session => {
				const activeSession =
					this._runtimeSessionService.getActiveSession(session.metadata.sessionId);

				const metadata: SerializedSessionMetadata = {
					sessionName: session.dynState.sessionName,
					metadata: session.metadata,
					sessionState: session.getRuntimeState(),
					runtimeMetadata: session.runtimeMetadata,
					workingDirectory: activeSession?.workingDirectory || '',
					hasConsole: activeSession?.hasConsole || false,
					lastUsed: session.lastUsed,
					isLastActiveConsole: session.sessionId === lastActiveConsoleSessionId,
					localWindowId: this._localWindowId,
					suspendedOnClose: suspendOnClose && !!session.checkSuspend && !isSuspendedState(session.getRuntimeState()),
				};

				return metadata;
			});

		// Diagnostic logs: what are we saving?
		this._logService.trace(`Saving workspace sessions: ${activeSessions.map(session =>
			`${session.sessionName} (${session.metadata.sessionId}, ${session.runtimeMetadata.sessionLocation})`).join(', ')}`);

		// Suspended sessions outlive the window, so they are saved with the
		// sessions persisted on the machine, as are the console and notebook
		// sessions the supervisor suspends after the window closes. An empty
		// window's storage is not kept, so it keeps them with the ephemeral
		// sessions.
		const suspendedSessionIds = new Set<string>();
		if (this._workspaceContextService.getWorkbenchState() !== WorkbenchState.EMPTY) {
			for (const session of this._runtimeSessionService.activeSessions) {
				// An untitled notebook's session can't resume once the window
				// closes, so it isn't kept.
				if (session.metadata.notebookUri?.scheme === Schemas.untitled) {
					continue;
				}
				if (isSuspendedState(session.getRuntimeState()) || (suspendOnClose && !!session.checkSuspend)) {
					suspendedSessionIds.add(session.sessionId);
				}
			}
		}

		// Save the ephemeral sessions to the workspace storage.
		const workspaceSessions = activeSessions.filter(session =>
			session.runtimeMetadata.sessionLocation === LanguageRuntimeSessionLocation.Workspace &&
			!suspendedSessionIds.has(session.metadata.sessionId));

		// Get the existing sessions from ephemeral storage
		const existingSessions = Array.from(
			await this._ephemeralStateService.getItem<SerializedSessionMetadata[]>(
				this.getEphemeralWorkspaceSessionsKey()) || []);
		const activeSessionIds: Set<string> =
			new Set(workspaceSessions.map(session => session.metadata.sessionId));

		// We need to update the storage with the new set of sessions, but we
		// also need to avoid removing any sessions could still be active in
		// other windows. Filter the existing sessions to build a set of sesions
		// to preserve in storage.
		const preservedSessions = existingSessions.filter(session => {
			if (activeSessionIds.has(session.metadata.sessionId)) {
				// We have a copy of this session in the active sessions; we will replace
				// it with the new session
				return false;
			}
			if (session.metadata.sessionId === removeSessionId) {
				// This session exited, so it should be removed
				return false;
			}
			if (session.localWindowId !== this._localWindowId) {
				// Keep the session if it is from a different window _and_ isn't
				// going to be replaced with an incoming session
				return true;
			}
			// Remove everything else
			return false;
		});

		// Add the workspace sessions to the preserved sessions to form the new
		// set of sessions to be written to storage
		const newSessions = preservedSessions.concat(workspaceSessions);

		// Save the new sessions to ephemeral storage
		this._logService.debug(`[Runtime startup] Saving ephemeral workspace sessions ` +
			`(${workspaceSessions.length} local, ${newSessions.length} total)`);
		this._ephemeralStateService.setItem(this.getEphemeralWorkspaceSessionsKey(),
			newSessions);

		// Save the persisted sessions to the workspace storage.
		const machineSessions = activeSessions.filter(session =>
			session.runtimeMetadata.sessionLocation === LanguageRuntimeSessionLocation.Machine ||
			suspendedSessionIds.has(session.metadata.sessionId));
		this._logService.debug(`[Runtime startup] Saving machine-persisted workspace sessions (${machineSessions.length})`);
		this._storageService.store(
			PERSISTENT_WORKSPACE_SESSIONS,
			JSON.stringify(machineSessions),
			this.getPersistentSessionStorageScope(), StorageTarget.MACHINE);

		return false;
	}

	/**
	 * Gets the storage scope for persistent sessions.
	 *
	 * Currently, we always use the workspace scope for persistent sessions.
	 * This isn't ideal because it means that the empty workspace doesn't get
	 * persistent sessions in remote scenarios, but it avoids complications with
	 * multiple empty workspaces having different sets of persistent sessions.
	 *
	 * @returns The storage scope for persistent sessions.
	 */
	private getPersistentSessionStorageScope(): StorageScope {
		return StorageScope.WORKSPACE;
	}

	/**
	 * Automatically restarts the session after a crash, if necessary.
	 *
	 * @param session The session that exited.
	 * @param exit The reason the session exited.
	 * @returns True if the session should be cleaned up, or false if not.
	 */
	private async restartAfterCrash(session: ILanguageRuntimeSession, exit: ILanguageRuntimeExit): Promise<boolean> {
		// Ignore if we are still starting up; if a runtime crashes or exits
		// during startup, we'll usually try to start a better one instead of
		// booting to a broken REPL.
		if (this._startupPhase !== RuntimeStartupPhase.Complete) {
			// We don't want to clean up the session if we're still starting up.
			return false;
		}

		const restartOnCrash =
			this._configurationService.getValue<boolean>('interpreters.restartOnCrash');

		let action;
		let replaced = false;

		if (restartOnCrash) {
			// Wait a beat, then start the runtime.
			await new Promise<void>(resolve => setTimeout(resolve, 250));

			const restarted = await this._runtimeSessionService.restartSession(
				session.sessionId,
				`The runtime exited unexpectedly and is being restarted automatically.`
			);

			if (restarted) {
				action = 'and was automatically restarted';
			} else {
				// The restart did not run: either another session took over the
				// notebook during the wait, or the user declined to interrupt.
				const notebookUri = session.metadata.notebookUri;
				const owner = notebookUri && this._runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
				replaced = !!owner && owner.sessionId !== session.sessionId;
				action = 'and was not automatically restarted';
			}
		} else {
			// If we're not going to restart, clean up the Ext Host.
			action = 'and was not automatically restarted';
		}

		// Let the user know what we did.
		const msg = replaced
			? nls.localize(
				'positron.runtimeStartup.runtimeCrashedReplaced',
				"{0} exited unexpectedly and was not restarted, because another session now runs for its notebook. You may have lost unsaved work.\nExit code: {1}",
				session.runtimeMetadata.runtimeName,
				exit.exit_code
			)
			: nls.localize(
				'positronConsole.runtimeCrashed',
				'{0} exited unexpectedly {1}. You may have lost unsaved work.\nExit code: {2}',
				session.runtimeMetadata.runtimeName,
				action,
				exit.exit_code
			);

		this._notificationService.prompt(Severity.Warning, msg, [
			{
				label: nls.localize('openOutputLogs', 'Open Logs'),
				run: () => {
					session.showOutput();
				}
			},
		]);

		// If we didn't restart the session, we need to clean it up.
		return !restartOnCrash;
	}

	/**
	 * Gets the storage key used to store the set of workspace sessions in
	 * ephemeral storage.
	 */
	private getEphemeralWorkspaceSessionsKey(): string {
		// We include the workspace ID in the key since ephemeral storage can
		// be shared among workspaces in e.g. Positron Server.
		return `${PERSISTENT_WORKSPACE_SESSIONS}.${this._workspaceContextService.getWorkspace().id}`;
	}

	/**
	 * Gets the startup behavior for a language.
	 *
	 * @param languageId The language ID for which to get the startup behavior.
	 * @returns The startup behavior for the language.
	 */
	private getStartupBehavior(languageId: string): LanguageStartupBehavior {
		return this._configurationService.getValue(
			'interpreters.startupBehavior', { overrideIdentifier: languageId });
	}


	/**
	 * Fires the main startup sequence, possibly after waiting for the
	 * workspace to be trusted.
	 */
	private async startupAfterTrust(): Promise<void> {
		// Wait for workspace trust to finish initializing before deciding
		// whether we can proceed. All workspaces open untrusted and may
		// transition to trusted during startup, so checking trust before it is
		// initialized could incorrectly enter the AwaitingTrust phase.
		await this._workspaceTrustManagementService.workspaceTrustInitialized;

		if (this._workspaceTrustManagementService.isWorkspaceTrusted()) {
			// In a trusted workspace, we can start the startup sequence
			// immediately.
			await this.startupSequence();
		} else {
			// If we are not in a trusted workspace, wait for the workspace to become
			// trusted before starting the startup sequence.
			this.setStartupPhase(RuntimeStartupPhase.AwaitingTrust);
			this._register(this._workspaceTrustManagementService.onDidChangeTrust((trusted) => {
				if (!trusted) {
					return;
				}
				// If the workspace becomse trusted while we are awaiting trust,
				// move on to the startup sequence.
				if (this._startupPhase === RuntimeStartupPhase.AwaitingTrust) {
					this.startupSequence();
				}
			}));
		}
	}

	/**
	 * Starts a new runtime session from implicit state.
	 */
	private async autoStartRuntime(
		metadata: ILanguageRuntimeMetadata,
		startReason: IRuntimeSessionStartReason,
		activate: boolean
	) {
		this._onWillAutoStartRuntime.fire({
			runtime: metadata,
			newSession: true,
			activate
		});
		await this._runtimeSessionService.autoStartRuntime(metadata, startReason, activate);
	}

	// Storage key prefix for architecture mismatch dismissal
	private readonly _archMismatchStorageKeyPrefix = 'interpreter.dismissedArchMismatch';

	/**
	 * Checks if the interpreter architecture differs from the system architecture
	 * and shows a warning notification if so.
	 */
	private checkArchitectureMismatch(
		session: ILanguageRuntimeSession,
		runtimeInfo: { interpreterArch?: LanguageRuntimeArchitecture }
	): void {
		// Skip on web - the browser's architecture doesn't relate to where
		// the interpreter is running
		if (isWeb) {
			return;
		}

		// Skip on remote sessions - Linux remotes don't have architecture emulation,
		// and comparing interpreter arch against the local client arch is meaningless
		if (this._environmentService.remoteAuthority) {
			return;
		}

		const interpreterArch = runtimeInfo.interpreterArch;
		if (!interpreterArch || !systemArch) {
			return;
		}

		// Don't warn for "Other" architectures; we only care about arm64/x64 mismatches
		if (interpreterArch === LanguageRuntimeArchitecture.Other) {
			return;
		}

		// Compare the enum value (which is a string like 'arm64' or 'x64') with process.arch
		if (systemArch !== interpreterArch) {
			this.showArchitectureMismatchWarning(
				session.runtimeMetadata.languageId,
				session.runtimeMetadata.runtimeName,
				systemArch,
				interpreterArch
			);
		}
	}

	/**
	 * Shows a notification warning when an interpreter's architecture doesn't
	 * match the system architecture.
	 */
	private showArchitectureMismatchWarning(
		languageId: string,
		runtimeName: string,
		systemArchValue: string,
		interpreterArch: LanguageRuntimeArchitecture
	): void {
		// Check if user has permanently dismissed for this language
		const storageKey = `${this._archMismatchStorageKeyPrefix}.${languageId}`;
		const dismissed = this._storageService.getBoolean(storageKey, StorageScope.PROFILE, false);
		if (dismissed) {
			return;
		}

		// Capitalize language name for display
		const languageDisplayName = languageId === 'r' ? 'R' : languageId.charAt(0).toUpperCase() + languageId.slice(1);

		// Show sticky notification
		this._notificationService.prompt(
			Severity.Warning,
			nls.localize(
				'positron.runtime.archMismatch',
				'The interpreter "{0}" has a different architecture ({1}) than your system ({2}). This may cause problems with performance and package compatibility.',
				runtimeName,
				interpreterArch,
				systemArchValue
			),
			[
				{
					label: nls.localize('positron.runtime.archMismatch.dismiss', "Don't show again for {0}", languageDisplayName),
					run: () => {
						this._storageService.store(storageKey, true, StorageScope.PROFILE, StorageTarget.USER);
					}
				}
			],
			{
				sticky: true
			}
		);
	}

	/**
	 * Resets the architecture mismatch warning dismissal for a specific language
	 * or all languages.
	 */
	public resetArchitectureMismatchWarning(languageId?: string): void {
		if (languageId) {
			// Reset for specific language
			const storageKey = `${this._archMismatchStorageKeyPrefix}.${languageId}`;
			this._storageService.remove(storageKey, StorageScope.PROFILE);
		} else {
			// Reset for all languages by finding and removing all matching keys
			const keys = this._storageService.keys(StorageScope.PROFILE, StorageTarget.USER);
			for (const key of keys) {
				if (key.startsWith(this._archMismatchStorageKeyPrefix)) {
					this._storageService.remove(key, StorageScope.PROFILE);
				}
			}
		}
	}
}

registerSingleton(IRuntimeStartupService, RuntimeStartupService, InstantiationType.Eager);
