/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../nls.js';
import { DeferredPromise, disposableTimeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IOpener, IOpenerService, OpenExternalOptions, OpenInternalOptions } from '../../../../platform/opener/common/opener.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionLocation, LanguageRuntimeSessionMode, LanguageRuntimeStartupBehavior, RuntimeExitReason, RuntimeState, LanguageStartupBehavior, formatLanguageRuntimeMetadata, formatLanguageRuntimeSession, RuntimeStartupPhase } from '../../languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeGlobalEvent, INotebookLanguageRuntimeSession, ILanguageRuntimeSession, ILanguageRuntimeSessionManager, ILanguageRuntimeSessionStateEvent, INotebookSessionUriChangedEvent, IRuntimeSessionMetadata, IRuntimeSessionService, IRuntimeSessionWillStartEvent, RuntimeStartMode, INotebookRuntimeSessionMetadata, IRuntimeSessionDisplayInfo, IStartNewRuntimeSessionOptions, IUpdateNotebookSessionUriOptions, IRuntimeSessionStartReason, SessionStartReasonId } from './runtimeSessionService.js';
import { describeSessionStartReason, describeSessionStartReasonForLog } from './sessionStartReasons.js';
import { RuntimeSessionDisplayInfo } from './runtimeSessionDisplayInfo.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IModalDialogPromptInstance, IPositronModalDialogsService } from '../../positronModalDialogs/common/positronModalDialogs.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { IExtensionService } from '../../extensions/common/extensions.js';
import { ILifecycleService } from '../../lifecycle/common/lifecycle.js';
import { ActiveRuntimeSession } from './activeRuntimeSession.js';
import { IUpdateService } from '../../../../platform/update/common/update.js';
import { toUtcDay } from '../../../../platform/update/common/positronUpdateUtils.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { localize } from '../../../../nls.js';
import { UiClientInstance } from '../../languageRuntime/common/languageRuntimeUiClient.js';
import { IInterpreterDefinition, INTERPRETER_DEFINITIONS_KEY, INTERPRETER_DISCOVERY_KEY, recreateInterpreterVariant } from '../../languageRuntime/common/interpreterDefinitions.js';
import { IConfigurationResolverService } from '../../configurationResolver/common/configurationResolver.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { FileOperation, FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IPathService } from '../../path/common/pathService.js';
import { resolveNotebookWorkingDirectory } from '../../../contrib/notebook/common/notebookWorkingDirectoryUtils.js';
import { isEqual, isEqualOrParent, joinPath, relativePath } from '../../../../base/common/resources.js';
import { Schemas } from '../../../../base/common/network.js';
import { IRestorableSuspendedSessionInfo, IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreService } from '../../runtimeSuspendStore/common/runtimeSuspendStoreService.js';

/** A notebook's suspended session in the suspend store. */
type IStoredNotebookSession = IRestorableSuspendedSessionInfo & { readonly sessionMetadata: INotebookRuntimeSessionMetadata };

/**
 * Give runtimes time for cleanup such as R's `.Last` and Python's `atexit`
 * before a shutdown times out.
 *
 * With `forceQuitOnTimeout`, the shutdown and force-quit grace periods total
 * less than the 10 seconds before `waitForShutdown()` offers a manual forced
 * quit, so a cleanup that outlasts them is killed without asking the user.
 * Only `deleteSession()` requests this behavior.
 */
export const SHUTDOWN_GRACE_MS = 6_000;


export const FORCE_QUIT_GRACE_MS = 3_000;

interface IShutdownRuntimeSessionOptions {
	/** Whether a timeout triggers `forceQuit()`. */
	readonly forceQuitOnTimeout?: boolean;
}

/**
 * Get a map key corresponding to a session.
 *
 * @returns A composite of the session mode, runtime ID, and notebook URI - assuming that there
 *  is at most one session for this combination at any given time.
 */
function getSessionMapKey(sessionMode: LanguageRuntimeSessionMode,
	runtimeId: string,
	notebookUri: URI | undefined): string {
	return JSON.stringify([sessionMode, runtimeId, notebookUri?.toString()]);
}

/**
 * The maps that track session starts in flight.
 */
interface IStartingSessionMaps {
	/** Console starts, keyed by runtime ID. */
	readonly consolesByRuntimeId: Map<string, StartingSession>;
	/** Notebook starts, keyed by notebook URI. */
	readonly notebooksByNotebookUri: ResourceMap<StartingSession>;
	/** All starts, keyed by `getSessionMapKey`. */
	readonly sessionsBySessionMapKey: Map<string, StartingSession>;
}

/**
 * One start's entries in the starting-session maps. Disposing removes only
 * entries that still point to this start.
 */
class StartingSession implements IDisposable {
	/** Resolves with the session ID when the session is ready to use. */
	readonly promise = new DeferredPromise<string>();

	private _runtimeMetadata: ILanguageRuntimeMetadata;
	private _disposed = false;

	/**
	 * Registers the start in the maps.
	 *
	 * @param _maps The maps to register the start in.
	 * @param sessionMode The mode of the session.
	 * @param runtimeMetadata The metadata of the session's runtime.
	 * @param notebookUri The notebook URI of the session, if any.
	 * @param joinable False for `requireNewSession` starts, which other
	 * requests never join.
	 * @param logService Logs start errors that nothing awaits.
	 * @throws An error, and registers nothing, if one of the start's keys
	 * points to another start. Callers check the keys first.
	 */
	constructor(
		private readonly _maps: IStartingSessionMaps,
		readonly sessionMode: LanguageRuntimeSessionMode,
		runtimeMetadata: ILanguageRuntimeMetadata,
		readonly notebookUri: URI | undefined,
		readonly joinable: boolean,
		logService: ILogService,
	) {
		this._runtimeMetadata = runtimeMetadata;
		this.assertKeysFree(runtimeMetadata);
		this.setEntries();

		// It's possible that the promise is never awaited, so we log any errors here
		// at the debug level since we still expect the error to be handled/logged elsewhere.
		this.promise.p.catch(err => logService.debug(`Error starting runtime session: ${err}`));
	}

	/** The metadata of the session's runtime. */
	get runtimeMetadata(): ILanguageRuntimeMetadata {
		return this._runtimeMetadata;
	}

	/**
	 * Moves this start's entries to the keys of `runtimeMetadata`, for when
	 * validation changes the runtime ID. Does nothing after `dispose`.
	 *
	 * @throws An error, and moves nothing, if a new key points to another
	 * start. Callers check the new keys first.
	 */
	replaceRuntimeMetadata(runtimeMetadata: ILanguageRuntimeMetadata): void {
		if (this._disposed) {
			return;
		}
		this.assertKeysFree(runtimeMetadata);
		this.deleteEntries();
		this._runtimeMetadata = runtimeMetadata;
		this.setEntries();
	}

	/** Removes this start's entries. Safe to call more than once. */
	dispose(): void {
		if (this._disposed) {
			return;
		}
		this._disposed = true;
		this.deleteEntries();
	}

	private sessionMapKey(runtimeMetadata: ILanguageRuntimeMetadata): string {
		return getSessionMapKey(this.sessionMode, runtimeMetadata.runtimeId, this.notebookUri);
	}

	private assertKeysFree(runtimeMetadata: ILanguageRuntimeMetadata): void {
		const owners = [this._maps.sessionsBySessionMapKey.get(this.sessionMapKey(runtimeMetadata))];
		if (this.sessionMode === LanguageRuntimeSessionMode.Console) {
			owners.push(this._maps.consolesByRuntimeId.get(runtimeMetadata.runtimeId));
		} else if (this.sessionMode === LanguageRuntimeSessionMode.Notebook && this.notebookUri) {
			owners.push(this._maps.notebooksByNotebookUri.get(this.notebookUri));
		}
		const other = owners.find(owner => owner && owner !== this);
		if (other) {
			throw new Error(`Cannot register the start of ` +
				`${formatLanguageRuntimeMetadata(runtimeMetadata)} because a start of ` +
				`${formatLanguageRuntimeMetadata(other.runtimeMetadata)} is already registered.`);
		}
	}

	private setEntries(): void {
		this._maps.sessionsBySessionMapKey.set(this.sessionMapKey(this._runtimeMetadata), this);
		if (this.sessionMode === LanguageRuntimeSessionMode.Console) {
			this._maps.consolesByRuntimeId.set(this._runtimeMetadata.runtimeId, this);
		} else if (this.sessionMode === LanguageRuntimeSessionMode.Notebook && this.notebookUri) {
			this._maps.notebooksByNotebookUri.set(this.notebookUri, this);
		}
	}

	private deleteEntries(): void {
		const sessionMapKey = this.sessionMapKey(this._runtimeMetadata);
		if (this._maps.sessionsBySessionMapKey.get(sessionMapKey) === this) {
			this._maps.sessionsBySessionMapKey.delete(sessionMapKey);
		}
		if (this.sessionMode === LanguageRuntimeSessionMode.Console) {
			if (this._maps.consolesByRuntimeId.get(this._runtimeMetadata.runtimeId) === this) {
				this._maps.consolesByRuntimeId.delete(this._runtimeMetadata.runtimeId);
			}
		} else if (this.sessionMode === LanguageRuntimeSessionMode.Notebook && this.notebookUri) {
			if (this._maps.notebooksByNotebookUri.get(this.notebookUri) === this) {
				this._maps.notebooksByNotebookUri.delete(this.notebookUri);
			}
		}
	}
}

/**
 * The implementation of IRuntimeSessionService.
 */
export class RuntimeSessionService extends Disposable implements IRuntimeSessionService, IOpener {

	// Needed for service branding in dependency injector.
	declare readonly _serviceBrand: undefined;

	// The session managers.
	private _sessionManagers: Array<ILanguageRuntimeSessionManager> = [];

	// The set of encountered languages. This is keyed by the languageId and is
	// used to orchestrate implicit runtime startup.
	private readonly _encounteredLanguagesByLanguageId = new Set<string>();

	/**
	 * The ID of the foreground session. This is the session that is currently
	 * active in the Console view.
	 *
	 * Stored as an ID rather than a session object, so that a deleted session
	 * is never returned.
	 */
	private _foregroundSessionId?: string;

	// A map of the currently active sessions. This is keyed by the session ID.
	private readonly _activeSessionsBySessionId = new Map<string, ActiveRuntimeSession>();

	// A map of the starting consoles. This is keyed by the runtimeId
	// (metadata.runtimeId) of the runtime owning the session.
	// This is the replacement for _startingConsolesByLanguageId for multiple console sessions
	private readonly _startingConsolesByRuntimeId = new Map<string, StartingSession>();

	// A map of the starting notebooks. This is keyed by the notebook URI
	// owning the session.
	private readonly _startingNotebooksByNotebookUri = new ResourceMap<StartingSession>();

	// A map of sessions currently starting. This is keyed by the composition of the
	// session mode, runtime ID, and notebook URI. This map limits the number of sessions
	// that can be started at once per runtime due to the nature of the session key.
	private readonly _startingSessionsBySessionMapKey = new Map<string, StartingSession>();

	// The three maps above, for the `StartingSession` records that own their entries.
	private readonly _startingSessionMaps: IStartingSessionMaps = {
		consolesByRuntimeId: this._startingConsolesByRuntimeId,
		notebooksByNotebookUri: this._startingNotebooksByNotebookUri,
		sessionsBySessionMapKey: this._startingSessionsBySessionMapKey,
	};

	// A map of sessions currently shutting down to promises that resolve when the session
	// has shut down. This is keyed by the session ID.
	private readonly _shuttingDownRuntimesBySessionId = new Map<string, Promise<void>>();

	/** A map of notebooks currently shutting down to promises that resolve when the notebook
	 * has exited, keyed by notebook URI. */
	private readonly _shuttingDownNotebooksByNotebookUri = new ResourceMap<DeferredPromise<void>>();

	// A map of the currently active console sessions.
	// We can have multiple console sessions per runtime so this map returns an array.
	// This map is keyed by the runtimeId (metadata.runtimeId) of the session.
	private readonly _consoleSessionsByRuntimeId = new Map<string, ILanguageRuntimeSession[]>();

	// A map of the last active console session ID per langauge.
	// We can have multiple console sessions per language,
	// and this map provides access to the session that was
	// last active per language.
	private readonly _lastActiveConsoleSessionIdByLanguageId = new Map<string, string>();

	// The ID of the last active console session, regardless of language.
	private _lastActiveConsoleSessionId: string | undefined;

	// A map of the currently active notebook sessions. This is keyed by the notebook URI
	// owning the session.
	private readonly _notebookSessionsByNotebookUri = new ResourceMap<INotebookLanguageRuntimeSession>();

	// An map of sessions that have been disconnected from the extension host,
	// from sessionId to session. We keep these around so we can reconnect them when
	// the extension host comes back online.
	private readonly _disconnectedSessions = new Map<string, ActiveRuntimeSession>();

	// The last active-language set pushed to the update service, keyed by UTC day
	// and sorted language ids, so repeated execution events don't re-push an
	// unchanged set (and a session spanning UTC midnight re-pushes for the new day).
	private _lastReportedLanguagesKey = '';

	// The event emitter for the onWillStartRuntime event.
	private readonly _onWillStartRuntimeEmitter =
		this._register(new Emitter<IRuntimeSessionWillStartEvent>);

	// The event emitter for the onDidStartRuntime event.
	private readonly _onDidStartRuntimeEmitter =
		this._register(new Emitter<ILanguageRuntimeSession>);

	// The event emitter for the onDidFailStartRuntime event.
	private readonly _onDidFailStartRuntimeEmitter =
		this._register(new Emitter<ILanguageRuntimeSession>);

	// The event emitter for the onDidChangeRuntimeState event.
	private readonly _onDidChangeRuntimeStateEmitter =
		this._register(new Emitter<ILanguageRuntimeSessionStateEvent>());

	// The event emitter for the onDidReceiveRuntimeEvent event.
	private readonly _onDidReceiveRuntimeEventEmitter =
		this._register(new Emitter<ILanguageRuntimeGlobalEvent>());

	// The event emitter for the onDidChangeForegroundSession event.
	private readonly _onDidChangeForegroundSessionEmitter =
		this._register(new Emitter<ILanguageRuntimeSession | undefined>);

	// The event emitter for the onDidChangeForegroundSessionDisplayInfo event.
	private readonly _onDidChangeForegroundSessionDisplayInfoEmitter =
		this._register(new Emitter<IRuntimeSessionDisplayInfo | undefined>);

	// The event emitter for the onDidChangeDisplayRuntimeState event.
	private readonly _onDidChangeDisplayRuntimeStateEmitter =
		this._register(new Emitter<{ sessionId: string; state: RuntimeState }>());

	// Restarts in flight, keyed by session ID. Each resolves to false if a
	// notebook restart was skipped because another session now owns the notebook.
	private readonly _pendingRestartsBySessionId = new Map<string, Promise<boolean>>();

	// The last known display state per session ID.
	private readonly _lastDisplayRuntimeStateBySessionId = new Map<string, RuntimeState>();

	// Resumes in flight, keyed by session ID.
	private readonly _resumingSessionsBySessionId = new Map<string, Promise<void>>();

	// Resumes of notebooks' suspended sessions in flight, keyed by notebook URI.
	private readonly _resumingNotebooksByNotebookUri = new ResourceMap<Promise<string | undefined>>();

	// The current foreground session display info.
	private _foregroundSessionDisplayInfo: IRuntimeSessionDisplayInfo | undefined;

	// The event emitter for the onDidDeleteRuntime event.
	private readonly _onDidDeleteRuntimeSessionEmitter =
		this._register(new Emitter<string>);

	// THe event emitter for the onDidUpdateSessionName event.
	private readonly _onDidUpdateSessionNameEmitter =
		this._register(new Emitter<ILanguageRuntimeSession>);

	// The event emitter for the onDidStartUiClient event.
	private readonly _onDidStartUiClientEmitter =
		this._register(new Emitter<{ sessionId: string; uiClient: UiClientInstance }>());


	// When true, suppresses implicit runtime auto-start from file-open events.
	private _implicitStartupSuppressed = false;

	// The dialog prompt instance for the modal wait prompt.
	private _modalWaitPrompt: IModalDialogPromptInstance | undefined = undefined;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILanguageService private readonly _languageService: ILanguageService,
		@ILanguageRuntimeService private readonly _languageRuntimeService: ILanguageRuntimeService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IPositronModalDialogsService private readonly _positronModalDialogsService: IPositronModalDialogsService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IUpdateService private readonly _updateService: IUpdateService,
		@IConfigurationResolverService private readonly _configurationResolverService: IConfigurationResolverService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IPathService private readonly _pathService: IPathService,
		@ILifecycleService private readonly _lifecycleService: ILifecycleService,
		@IRuntimeSuspendStoreService private readonly _suspendStoreService: IRuntimeSuspendStoreService,
	) {

		super();

		// Register as an opener in the opener service.
		this._openerService.registerOpener(this);

		// Notebooks keep their sessions when they move.
		this._register(this._fileService.onDidRunOperation(e => {
			if (e.isOperation(FileOperation.MOVE)) {
				this.moveNotebookSessions(e.resource, e.target.resource);
			}
		}));

		// Add the onDidEncounterLanguage event handler.
		this._register(this._languageService.onDidRequestRichLanguageFeatures(languageId => {
			// Add the language to the set of encountered languages.
			this._encounteredLanguagesByLanguageId.add(languageId);

			// If a runtime for the language is already starting or running,
			// there is no need to check for implicit startup below.
			if (this.hasStartingOrRunningConsole(languageId)) {
				return;
			}

			// Don't auto-start a runtime when implicit startup is suppressed.
			// This prevents starting the wrong runtime during new folder
			// initialization, before the intended environment is ready.
			if (this._implicitStartupSuppressed) {
				this._logService.debug(
					`Skipping implicit auto-start for language '${languageId}' ` +
					`because implicit startup is suppressed.`
				);
				return;
			}

			// Find the registered runtimes for the language that have implicit
			// startup behavior. If there aren't any, return.
			const languageRuntimeInfos = this._languageRuntimeService.registeredRuntimes
				.filter(
					metadata =>
						metadata.languageId === languageId &&
						metadata.startupBehavior === LanguageRuntimeStartupBehavior.Implicit);
			if (!languageRuntimeInfos.length) {
				return;
			}

			// Start the first runtime that was found. This isn't random; the
			// runtimes are sorted by priority when registered by the extension
			// so they will be in the right order so the first one is the right
			// one to start.
			this._logService.trace(`Language runtime ${formatLanguageRuntimeMetadata(languageRuntimeInfos[0])} automatically starting`);
			this.autoStartRuntime(languageRuntimeInfos[0], { id: SessionStartReasonId.LanguageFileOpened }, true);
		}));

		// When an extension activates, check to see if we have any disconnected
		// sessions owned by that extension. If we do, try to reconnect them.
		this._register(this._extensionService.onDidChangeExtensionsStatus((e) => {
			for (const extensionId of e) {
				for (const s of this._disconnectedSessions.values()) {
					const session = s.session;
					if (session.runtimeMetadata.extensionId.value !== extensionId.value) {
						continue;
					}

					// Remove the session from the disconnected sessions so we don't
					// try to reconnect it again (no matter the outcome below)
					this._disconnectedSessions.delete(session.sessionId);

					(async () => {
						try {
							// Don't reconnect to a kernel that is no longer alive; the
							// session stays as it is (exited or disconnected), keeping
							// its console and scrollback.
							const valid = await this.validateRuntimeSession(session.runtimeMetadata, session.sessionId)
								.catch(err => {
									this._logService.error(`Error validating session ${session.sessionId}: ${err}`);
									return false;
								});
							if (!valid) {
								this._logService.info(`Extension ${extensionId.value} has been reloaded, ` +
									`but session ${session.sessionId} was not reconnected because the kernel is no longer running`);
								return;
							}

							// Attempt to reconnect the session.
							this._logService.debug(`Extension ${extensionId.value} has been reloaded; ` +
								`attempting to reconnect session ${session.sessionId}`);
							await this.restoreRuntimeSession(session.runtimeMetadata,
								session.metadata,
								session.dynState.sessionName,
								s.hasConsole,
								false);
							this._logService.debug(`Completed reconnection for session ${session.sessionId}`);
						} catch (err) {
							if (err instanceof Error) {
								this._notificationService.error(
									localize('positron.runtimeSession.restoreFailed', 'Failed to restore session {0} for extension {1}: {2}', session.sessionId, extensionId.value, err.message)
								);
							} else {
								this._notificationService.error(
									localize('positron.runtimeSession.restoreFailedUnkown', 'Unknown error restoring session {0} for extension {1}: {2}', session.metadata.sessionId, extensionId.value, JSON.stringify(err))
								);
							}
						}
					})();
				}
			}
		}
		));

		this.scheduleUpdateActiveLanguages(25 * 1000);
	}

	//#region ILanguageRuntimeService Implementation

	// An event that fires when a runtime is about to start.
	readonly onWillStartSession = this._onWillStartRuntimeEmitter.event;

	// An event that fires when a runtime successfully starts.
	readonly onDidStartRuntime = this._onDidStartRuntimeEmitter.event;

	// An event that fires when a runtime fails to start.
	readonly onDidFailStartRuntime = this._onDidFailStartRuntimeEmitter.event;

	// An event that fires when a runtime changes state.
	readonly onDidChangeRuntimeState = this._onDidChangeRuntimeStateEmitter.event;

	// An event that fires when a runtime receives a global event.
	readonly onDidReceiveRuntimeEvent = this._onDidReceiveRuntimeEventEmitter.event;

	// An event that fires when the active runtime changes.
	readonly onDidChangeForegroundSession = this._onDidChangeForegroundSessionEmitter.event;

	// An event that fires when the foreground session display info changes.
	readonly onDidChangeForegroundSessionDisplayInfo = this._onDidChangeForegroundSessionDisplayInfoEmitter.event;

	// An event that fires when a session's display state changes.
	readonly onDidChangeDisplayRuntimeState = this._onDidChangeDisplayRuntimeStateEmitter.event;

	// An event that fires when a runtime is deleted.
	readonly onDidDeleteRuntimeSession = this._onDidDeleteRuntimeSessionEmitter.event;

	// An event that fires when a UI client has started in a session.
	readonly onDidStartUiClient = this._onDidStartUiClientEmitter.event;

	// The event emitter for the onDidUpdateNotebookSessionUri event.
	private readonly _onDidUpdateNotebookSessionUriEmitter =
		this._register(new Emitter<INotebookSessionUriChangedEvent>());

	// An event that fires when a notebook session's URI is updated.
	readonly onDidUpdateNotebookSessionUri = this._onDidUpdateNotebookSessionUriEmitter.event;

	// An event that fires when a session's name is updated.
	readonly onDidUpdateSessionName = this._onDidUpdateSessionNameEmitter.event;

	/**
	 * Registers a session manager with the service.
	 *
	 * @param manager The session manager to register
	 * @returns A Disposable that can be used to unregister the session manager.
	 */
	registerSessionManager(manager: ILanguageRuntimeSessionManager): IDisposable {
		this._sessionManagers.push(manager);
		return toDisposable(() => {
			const index = this._sessionManagers.indexOf(manager);
			if (index !== -1) {
				this._sessionManagers.splice(index, 1);
			}
		});
	}

	/**
	 * Gets a console session for a runtime, if one exists.
	 * If there are multiple console sessions for the runtime,
	 * the most recently created session is returned.
	 *
	 * @param runtimeId The runtime identifier of the session to retrieve.
	 * @param includeExited Whether to include exited sessions in the search. (default false, optional)
	 * @returns The console session with the given runtime identifier, or undefined if
	 * no console session with the given runtime identifier exists.
	 */
	getConsoleSessionForRuntime(runtimeId: string, includeExited: boolean = false): ILanguageRuntimeSession | undefined {
		// It's possible that there are multiple consoles for the same runtime.
		// In that case, we return the most recently created.
		return Array.from(this._activeSessionsBySessionId.values())
			.map((info, index) => ({ info, index }))
			.sort((a, b) =>
				b.info.session.metadata.createdTimestamp - a.info.session.metadata.createdTimestamp
				// If the timestamps are the same, prefer the session that was inserted last.
				|| b.index - a.index)
			.find(({ info }) =>
				info.session.runtimeMetadata.runtimeId === runtimeId &&
				info.session.metadata.sessionMode === LanguageRuntimeSessionMode.Console &&
				(includeExited || info.state !== RuntimeState.Exited)
			)
			?.info.session;
	}

	/**
	 * Gets a console session for a language, if one exists.
	 *
	 * If the foreground session is for the same language, it is returned.
	 * If there are multiple console sessions for the language,
	 * the last active session for the language is returned.
	 *
	 * @param languageId The language identifier of the session to retrieve.
	 * @returns The console session with the given language identifier, or undefined if
	 *  no console session with the given language identifier exists.
	 */
	getConsoleSessionForLanguage(languageId: string): ILanguageRuntimeSession | undefined {
		// Return the foreground session if the languageId matches and it is a
		// Console session. Notebook sessions should not be returned here even
		// if they are the foreground session, because they have restricted LSP
		// document selectors that don't cover script files.
		if (this._foregroundSession?.runtimeMetadata.languageId === languageId &&
			this._foregroundSession.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
			return this.foregroundSession;
		}
		// Otherwise, return the last active console session for the languageId if there is one
		const lastActiveSessionId = this._lastActiveConsoleSessionIdByLanguageId.get(languageId);
		return lastActiveSessionId ? this.getSession(lastActiveSessionId) : undefined;
	}

	/**
	 * Gets the last active console session, regardless of language.
	 *
	 * @returns The last active console session, or undefined if no console session has been active.
	 */
	getLastActiveConsoleSession(): ILanguageRuntimeSession | undefined {
		return this._lastActiveConsoleSession;
	}

	/**
	 * Gets the notebook session for a notebook URI, if one exists.
	 *
	 * @param notebookUri The notebook URI of the session to retrieve.
	 * @returns The notebook session with the given notebook URI, or undefined if
	 *  no notebook session with the given notebook URI exists.
	 */
	getNotebookSessionForNotebookUri(notebookUri: URI): INotebookLanguageRuntimeSession | undefined {
		const session = this._notebookSessionsByNotebookUri.get(notebookUri);
		this._logService.info(`Lookup notebook session for notebook URI ${notebookUri.toString()}: ${session ? session.metadata.sessionId : 'not found'}`);
		return session;
	}

	/**
	 * List all active runtime sessions.
	 *
	 * @returns The active sessions.
	 */
	getActiveSessions(): ActiveRuntimeSession[] {
		return Array.from(this._activeSessionsBySessionId.values());
	}



	/**
	 * Select a session for the provided runtime.
	 *
	 * For console sessions, if there is an active console session for the runtime, set it as
	 * the foreground session and return. If there is no active console session for the runtime,
	 * start a new session for the runtime. If there are multiple sessions for the runtime,
	 * the most recently created session is set as the foreground session.
	 *
	 * For notebooks, only one runtime session for a notebook URI is allowed. Starts a session for the
	 * new runtime after shutting down the session for the previous runtime. Do nothing if the runtime
	 * matches the active runtime for the notebook session.
	 *
	 * @param runtimeId The ID of the runtime to select
	 * @param startReason Why the runtime is being selected
	 * @param notebookUri The URI of the notebook selecting the runtime, if any
	 *
	 * @returns A promise that resolves to the session ID if a runtime session was started
	 */
	async selectRuntime(runtimeId: string, startReason: IRuntimeSessionStartReason, notebookUri?: URI): Promise<void> {
		const runtime = this._languageRuntimeService.getRegisteredRuntime(runtimeId);
		if (!runtime) {
			throw new Error(`No language runtime with id '${runtimeId}' was found.`);
		}

		// Determine some session metadata values based off the session type (console vs notebook)
		const sessionMode = notebookUri
			? LanguageRuntimeSessionMode.Notebook
			: LanguageRuntimeSessionMode.Console;


		const startMode = notebookUri
			? RuntimeStartMode.Switching
			: RuntimeStartMode.Starting;


		// If a start request is already in progress, wait for it to complete.
		const startingSession = this._startingSessionsBySessionMapKey.get(
			getSessionMapKey(sessionMode, runtimeId, notebookUri));
		if (startingSession && !startingSession.promise.isSettled) {
			await startingSession.promise.p;
		}

		// A console restart is not in the starting maps, so also wait for a
		// restart of the console that this would select.
		if (!notebookUri) {
			const consoleSession = this.getConsoleSessionForRuntime(runtimeId, true);
			const pendingRestart = consoleSession && this._pendingRestartsBySessionId.get(consoleSession.sessionId);
			if (pendingRestart) {
				await pendingRestart;
			}
		}

		if (notebookUri) {
			// If a session is already shutting down for this notebook, wait for it to complete.
			const shuttingDownPromise = this._shuttingDownNotebooksByNotebookUri.get(notebookUri);
			if (shuttingDownPromise && !shuttingDownPromise.isSettled) {
				try {
					await shuttingDownPromise.p;
				} catch (error) {
					// Continue anyway; we assume the error is handled elsewhere.
				}
			}

			// Shut down any other sessions for the notebook.
			const activeSession =
				this.getNotebookSessionForNotebookUri(notebookUri);
			if (activeSession) {
				// If the active session is for the same runtime, we don't need to do anything.
				if (activeSession.runtimeMetadata.runtimeId === runtime.runtimeId) {
					return;
				}

				await this.shutdownRuntimeSession(activeSession, RuntimeExitReason.SwitchRuntime);
			}
		} else {
			// Check if there is a console session for this runtime already
			const existingSession = this.getConsoleSessionForRuntime(runtimeId, true);
			if (existingSession) {
				// If startup is not yet complete, don't override the foreground
				// session, as it interrupts the session selection that happens
				// during startup
				if (this.foregroundSession &&
					this._languageRuntimeService.startupPhase !== RuntimeStartupPhase.Complete) {
					return;
				}
				// Otherwise, set it as the foreground session and return.
				if (existingSession.runtimeMetadata.runtimeId !== this.foregroundSession?.runtimeMetadata.runtimeId) {
					this.foregroundSession = existingSession;
				}
				return;
			}
		}

		// Wait for the selected runtime to start.
		await this.startNewRuntimeSession(
			runtime.runtimeId,
			runtime.runtimeName,
			sessionMode,
			notebookUri,
			startReason,
			startMode,
			// Activate this session if it's for a console (notebooks have their
			// own activation logic)
			sessionMode === LanguageRuntimeSessionMode.Console
		);
	}

	/**
	 * Focus a runtime session by setting it as the foreground session.
	 */
	focusSession(sessionId: string): void {
		const session = this.getSession(sessionId);
		if (!session) {
			throw new Error(`Could not find session with id ${sessionId}.`);
		}

		if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
			this.foregroundSession = session;
		} else {
			// TODO: we could potentially focus the notebook editor in this case.
			throw new Error(`Cannot focus a notebook session.`);
		}
	}

	/**
	 * Shutdown a runtime session.
	 *
	 * @param session The session to shutdown.
	 * @param exitReason The reason for shutting down the session.
	 * @param options How to handle a runtime that does not exit in time.
	 * @returns Promise that resolves when the session has been shutdown.
	 */
	private async shutdownRuntimeSession(
		session: ILanguageRuntimeSession,
		exitReason: RuntimeExitReason,
		options: IShutdownRuntimeSessionOptions = {}): Promise<void> {
		// See if we are already shutting down this session. If we
		// are, return the promise that resolves when the runtime is shut down.
		// This makes it possible for multiple requests to shut down the same
		// session to be coalesced.
		//
		// Coalesced requests use the first request's options. `deleteSession()` can
		// therefore unregister a session without force-quitting it when it joins a
		// non-forcing shutdown.
		const sessionId = session.metadata.sessionId;
		const shuttingDownPromise = this._shuttingDownRuntimesBySessionId.get(sessionId);
		if (shuttingDownPromise) {
			return shuttingDownPromise;
		}
		const shutdownPromise = this.doShutdownRuntimeSession(session, exitReason, options)
			.finally(() => this._shuttingDownRuntimesBySessionId.delete(sessionId));

		this._shuttingDownRuntimesBySessionId.set(sessionId, shutdownPromise);

		return shutdownPromise;
	}

	private async doShutdownRuntimeSession(
		session: ILanguageRuntimeSession,
		exitReason: RuntimeExitReason,
		options: IShutdownRuntimeSessionOptions): Promise<void> {

		const activeSession = this._activeSessionsBySessionId.get(session.sessionId);
		if (!activeSession) {
			throw new Error(`No active session '${session.sessionId}'`);
		}

		// `RuntimeState.Exited` can precede final console output. Wait for
		// `onDidEndSession()` before starting another runtime, and keep this
		// listener across both attempts so an exit between them is not missed.
		const disposables = activeSession.register(new DisposableStore());
		let hasEnded = false;
		const ended = new Promise<void>(resolve => {
			disposables.add(session.onDidEndSession(() => {
				hasEnded = true;
				resolve();
			}));
		});

		try {
			if (!options.forceQuitOnTimeout) {
				if (!await this.runAndWaitForEndSession(
					ended, () => session.shutdown(exitReason), SHUTDOWN_GRACE_MS)) {
					throw new Error(`Timed out waiting for runtime ` +
						`${formatLanguageRuntimeSession(session)} to finish exiting.`);
				}
				return;
			}

			// `deleteSession()` force-quits after a shutdown failure or timeout so it
			// can remove a session whose runtime will not exit.
			try {
				if (await this.runAndWaitForEndSession(
					ended, () => session.shutdown(exitReason), SHUTDOWN_GRACE_MS)) {
					return;
				}
				this._logService.warn(
					`${formatLanguageRuntimeSession(session)} did not exit within ` +
					`${SHUTDOWN_GRACE_MS}ms of a shutdown request, forcing it to quit.`);
			} catch (error) {
				this._logService.warn(
					`Failed to shut down ${formatLanguageRuntimeSession(session)}: ${error}, ` +
					`forcing it to quit.`);
			}

			// Do not force a session that ended while the shutdown wait settled.
			if (hasEnded) {
				return;
			}

			// `Exited` can precede `onDidEndSession()`. Wait for the end event
			// without forcing a process that has already exited.
			const force = session.getRuntimeState() === RuntimeState.Exited ?
				async () => { } :
				() => {
					// Killing the runtime can cut exit handlers such as `.Last` short,
					// so tell the user rather than only logging it.
					this._notificationService.warn(localize(
						'positron.runtimeSession.forcedQuitOnDelete',
						"{0} did not exit after a shutdown request and was forced to quit.",
						session.dynState.sessionName));
					return session.forceQuit();
				};

			if (!await this.runAndWaitForEndSession(ended, force, FORCE_QUIT_GRACE_MS)) {
				throw new Error(`Timed out waiting for runtime ` +
					`${formatLanguageRuntimeSession(session)} to finish exiting, ` +
					`even after forcing it to quit.`);
			}
		} finally {
			disposables.dispose();
		}
	}

	/**
	 * Return `true` when `ended` resolves, even if `action` is still pending.
	 * Return `false` on timeout, or reject if `action` fails first.
	 */
	private async runAndWaitForEndSession(
		ended: Promise<void>,
		action: () => Thenable<void>,
		timeoutMs: number): Promise<boolean> {

		const disposables = new DisposableStore();
		try {
			return await new Promise<boolean>((resolve, reject) => {
				ended.then(() => resolve(true));
				disposables.add(disposableTimeout(() => resolve(false), timeoutMs));

				void (async () => {
					try {
						await action();
					} catch (error) {
						reject(error);
					}
				})();
			});
		} finally {
			disposables.dispose();
		}
	}

	/**
	 * Starts a new runtime session.
	 *
	 * @param runtimeId The runtime identifier of the runtime.
	 * @param sessionName A human readable name for the session.
	 * @param sessionMode The mode of the new session.
	 * @param notebookUri The notebook URI to attach to the session, if any.
	 * @param startReason Why the runtime is being started.
	 * @param startMode The mode in which to start the runtime.
	 * @param activate Whether to activate/focus the session after it is started.
	 * @param options Additional properties for the new session, e.g. whether the user explicitly selected the runtime.
	 */
	async startNewRuntimeSession(
		runtimeId: string,
		sessionName: string,
		sessionMode: LanguageRuntimeSessionMode,
		notebookUri: URI | undefined,
		startReason: IRuntimeSessionStartReason,
		startMode = RuntimeStartMode.Starting,
		activate: boolean,
		options?: IStartNewRuntimeSessionOptions): Promise<string> {
		// See if we are already starting the requested session. If we
		// are, return the promise that resolves when the session is ready to
		// use. This makes it possible for multiple requests to start the same
		// session to be coalesced. Private starts are not joined.
		const sessionMapKey = getSessionMapKey(sessionMode, runtimeId, notebookUri);
		return this.joinOrStart(sessionMapKey, !!options?.requireNewSession, () =>
			this.doStartNewRuntimeSession(
				runtimeId, sessionName, sessionMode, notebookUri, startReason, startMode, activate, options));
	}

	/**
	 * Starts a new runtime session when `joinOrStart` finds nothing to join.
	 * Must stay synchronous until `doCreateRuntimeSession` registers the start.
	 */
	private async doStartNewRuntimeSession(
		runtimeId: string,
		sessionName: string,
		sessionMode: LanguageRuntimeSessionMode,
		notebookUri: URI | undefined,
		startReason: IRuntimeSessionStartReason,
		startMode: RuntimeStartMode,
		activate: boolean,
		options?: IStartNewRuntimeSessionOptions): Promise<string> {
		// Get the runtime. Throw an error, if it could not be found.
		const languageRuntime = this._languageRuntimeService.getRegisteredRuntime(runtimeId);
		if (!languageRuntime) {
			throw new Error(`No language runtime with id '${runtimeId}' was found.`);
		}

		const source = describeSessionStartReasonForLog(startReason, languageRuntime, notebookUri);
		const runningSessionId = this.validateRuntimeSessionStart(sessionMode, languageRuntime, notebookUri, source);
		if (runningSessionId) {
			// A notebook's suspended session resumes.
			if (this.getSession(runningSessionId)?.getRuntimeState() === RuntimeState.Suspended) {
				await this.resumeSession(runningSessionId);
			}
			return runningSessionId;
		}

		// If the workspace is not trusted, defer starting the runtime until the
		// workspace is trusted.
		if (!this._workspaceTrustManagementService.isWorkspaceTrusted()) {
			if (options?.requireNewSession) {
				// A deferred start would later open an empty console.
				throw new Error(localize(
					'positron.startNewRuntimeSession.untrusted',
					"Could not start a new {0} session because the workspace is not trusted.",
					languageRuntime.languageName));
			} else if (sessionMode === LanguageRuntimeSessionMode.Console) {
				return this.autoStartRuntime(languageRuntime, startReason, activate);
			} else {
				throw new Error(`Cannot start a ${sessionMode} session in an untrusted workspace.`);
			}
		}

		// Create a console for the session if it's a console session or the
		// user has opted in to showing notebook consoles
		const createConsole =
			sessionMode === LanguageRuntimeSessionMode.Console || (
				sessionMode === LanguageRuntimeSessionMode.Notebook &&
				this._configurationService.getValue<boolean>('console.showNotebookConsoles'));

		// Start the runtime.
		this._logService.info(
			`Starting session for language runtime ` +
			`${formatLanguageRuntimeMetadata(languageRuntime)} (Source: ${source})`);
		return this.doCreateRuntimeSession(languageRuntime,
			sessionName,
			sessionMode,
			startReason,
			startMode,
			createConsole,
			activate,
			notebookUri,
			options);
	}

	/**
	 * Validates that a runtime session can be restored.
	 *
	 * @param runtimeMetadata
	 * @param sessionId
	 */
	async validateRuntimeSession(
		runtimeMetadata: ILanguageRuntimeMetadata,
		sessionId: string): Promise<boolean> {

		// Get the runtime's manager.
		let sessionManager: ILanguageRuntimeSessionManager;
		try {
			sessionManager = await this.getManagerForRuntime(runtimeMetadata);
		} catch (err) {
			// This shouldn't happen, but could in unusual circumstances, e.g.
			// the extension that supplies the runtime was uninstalled and this
			// is a stale session that it owned the last time we were running.
			this._logService.error(`Error getting manager for runtime ${formatLanguageRuntimeMetadata(runtimeMetadata)}: ${err}`);
			// Treat the session as invalid if we can't get the manager.
			return false;
		}

		return sessionManager.validateSession(runtimeMetadata, sessionId);
	}

	/**
	 * Restores (reconnects to) a runtime session that was previously started.
	 *
	 * @param runtimeMetadata The metadata of the runtime to start.
	 * @param sessionMetadata The metadata of the session to start.
	 * @param sessionName A human readable name for the session.
	 * @param activate Whether to activate/focus the session after it is
	 * reconnected.
	 * @param takeForegroundIfEmpty Whether a console session that isn't
	 * activated still becomes the foreground session when there is none.
	 */
	async restoreRuntimeSession(
		runtimeMetadata: ILanguageRuntimeMetadata,
		sessionMetadata: IRuntimeSessionMetadata,
		sessionName: string,
		createConsole: boolean,
		activate: boolean,
		takeForegroundIfEmpty = true): Promise<void> {
		// Ensure that the runtime is registered, unless its interpreter is no
		// longer installed, which would offer it to start new sessions.
		const languageRuntime = this._languageRuntimeService.getRegisteredRuntime(
			runtimeMetadata.runtimeId);
		if (!languageRuntime && await this.isInterpreterMissing(runtimeMetadata)) {
			this._logService.info(`[Reconnect ${sessionMetadata.sessionId}]: ` +
				`Not registering runtime ${runtimeMetadata.runtimeName}; its interpreter is no longer installed`);
		} else if (!languageRuntime) {
			this._logService.debug(`[Reconnect ${sessionMetadata.sessionId}]: ` +
				`Registering runtime ${runtimeMetadata.runtimeName}`);
			try {
				this._languageRuntimeService.registerRuntime(runtimeMetadata);
			} catch (err) {
				// Registration fails when the language is disabled. The
				// session can still be reconnected without a registry entry.
				this._logService.info(`[Reconnect ${sessionMetadata.sessionId}]: ` +
					`Could not register runtime ${runtimeMetadata.runtimeName}; ` +
					`reconnecting anyway: ${err instanceof Error ? err.message : String(err)}`);
			}
		}

		// See if we are already starting the requested session. If we
		// are, return the promise that resolves when the session is ready to
		// use. This makes it possible for multiple requests to start the same
		// session to be coalesced.
		const sessionMapKey = getSessionMapKey(
			sessionMetadata.sessionMode, runtimeMetadata.runtimeId, sessionMetadata.notebookUri);
		if (sessionMetadata.sessionMode === LanguageRuntimeSessionMode.Notebook) {
			const startingSession = this._startingSessionsBySessionMapKey.get(sessionMapKey);
			if (startingSession && !startingSession.promise.isSettled) {
				return startingSession.promise.p.then(() => { });
			}
		}

		// A console restore registers no start, so a start of another console
		// of the runtime does not block it, and it does not block that start.
		// For notebook sessions, register the start so that any concurrent
		// start/restore requests return the same pending promise.
		let startingSession: StartingSession | undefined;
		if (sessionMetadata.sessionMode === LanguageRuntimeSessionMode.Notebook) {
			const runningSessionId = this.validateRuntimeSessionStart(
				sessionMetadata.sessionMode, runtimeMetadata, sessionMetadata.notebookUri);
			if (runningSessionId) {
				return;
			}
			startingSession = this.createStartingSession(
				sessionMetadata.sessionMode, runtimeMetadata, sessionMetadata.notebookUri, true);
		}

		try {
			const sessionId = await this.doRestoreRuntimeSession(
				sessionMetadata, runtimeMetadata, sessionName, createConsole, activate, takeForegroundIfEmpty,
				startingSession);
			startingSession?.promise.complete(sessionId);
		} catch (err) {
			if (!startingSession) {
				throw err;
			}
			startingSession.promise.error(err);
		} finally {
			// The session is no longer considered starting.
			startingSession?.dispose();
		}

		return startingSession?.promise.p.then(() => { });
	}

	async doRestoreRuntimeSession(
		sessionMetadata: IRuntimeSessionMetadata,
		runtimeMetadata: ILanguageRuntimeMetadata,
		sessionName: string,
		createConsole: boolean,
		activate: boolean,
		takeForegroundIfEmpty: boolean,
		startingSession: StartingSession | undefined,
	) {
		// We should already have a session manager registered, since we can't
		// get here until the extension host has been activated.
		if (this._sessionManagers.length === 0) {
			throw new Error(`No session manager has been registered.`);
		}

		// Get the runtime's manager.
		const sessionManager = await this.getManagerForRuntime(runtimeMetadata);

		// Restore the session. This can take some time; it may involve waiting
		// for the extension to finish activating and the network to attempt to
		// reconnect, etc. A session that lost its extension host keeps its
		// object, so that everything holding it keeps working. A session that
		// changes interpreters gets a new object.
		const activeSession = this.getSession(sessionMetadata.sessionId);
		const existingSession = activeSession?.runtimeMetadata.runtimeId === runtimeMetadata.runtimeId ?
			activeSession : undefined;
		let session: ILanguageRuntimeSession;
		try {
			session = await sessionManager.restoreSession(
				runtimeMetadata, sessionMetadata, sessionName, existingSession);
		} catch (err) {
			this._logService.error(
				`Reconnecting to session '${sessionMetadata.sessionId}' for language runtime ` +
				`${formatLanguageRuntimeMetadata(runtimeMetadata)} failed. Reason: ${err}`);
			throw err;
		}

		// Actually reconnect the session.
		await this.doStartRuntimeSession(session,
			sessionManager,
			RuntimeStartMode.Reconnecting,
			createConsole,
			activate,
			takeForegroundIfEmpty,
			startingSession);

		return sessionMetadata.sessionId;

	}

	/**
	 * The foreground session, resolved from its ID.
	 */
	private get _foregroundSession(): ILanguageRuntimeSession | undefined {
		return this._foregroundSessionId ?
			this.getSession(this._foregroundSessionId) : undefined;
	}

	/**
	 * The last active console session, resolved from its ID.
	 */
	private get _lastActiveConsoleSession(): ILanguageRuntimeSession | undefined {
		return this._lastActiveConsoleSessionId ?
			this.getSession(this._lastActiveConsoleSessionId) : undefined;
	}

	/**
	 * Sets the foreground session.
	 */
	set foregroundSession(session: ILanguageRuntimeSession | undefined) {
		// If there's nothing to do, return.
		if (!session && !this._foregroundSessionId) {
			return;
		}

		// Check if the session is already the foreground session
		if (session && session.sessionId === this._foregroundSessionId) {
			return; // No change, don't update or fire events
		}

		// A session that is shutting down can't serve the foreground.
		if (session?.getRuntimeState() === RuntimeState.Exiting) {
			this._logService.debug(`Not bringing ${formatLanguageRuntimeSession(session)} to the foreground; it is shutting down`);
			return;
		}

		this._foregroundSessionId = session?.sessionId;

		if (session && session.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
			// Update the map of active console sessions per language.
			// Only track Console sessions here; notebook sessions should not
			// replace the last active console session, as that would cause
			// getConsoleSessionForLanguage() to return the wrong session.
			this._lastActiveConsoleSessionIdByLanguageId.set(
				session.runtimeMetadata.languageId, session.sessionId);
			// Update the global last active console session
			this._lastActiveConsoleSessionId = session.sessionId;
		}

		// Keep the foreground session display info in sync
		this.foregroundSessionDisplayInfo = this._foregroundSession
			? this._createRuntimeSessionDisplayInfo(this._foregroundSession)
			: undefined;

		// Fire the onDidChangeForegroundSession event.
		this._onDidChangeForegroundSessionEmitter.fire(this._foregroundSession);
	}

	/**
	 * Gets a single session, given its session ID.
	 *
	 * @param sessionId The session ID to retrieve.
	 * @returns The session with the given session ID, or undefined if no
	 *  session with the given session ID exists.
	 */
	getSession(sessionId: string): ILanguageRuntimeSession | undefined {
		return this._activeSessionsBySessionId.get(sessionId)?.session;
	}

	/**
	 * Gets the display state for a session.
	 *
	 * @param sessionId The session ID to retrieve the display state for.
	 * @returns The display state, or undefined if the session is not active.
	 */
	getDisplayRuntimeState(sessionId: string): RuntimeState | undefined {
		const active = this._activeSessionsBySessionId.get(sessionId);
		if (!active) {
			return undefined;
		}
		return this._pendingRestartsBySessionId.has(sessionId)
			? RuntimeState.Restarting
			: active.state;
	}

	private _createRuntimeSessionDisplayInfo(session: ILanguageRuntimeSession): RuntimeSessionDisplayInfo {
		return new RuntimeSessionDisplayInfo(session, this.getDisplayRuntimeState(session.sessionId));
	}

	/**
	 * Recomputes the display state for a session and fires the change event if it changed.
	 *
	 * @param sessionId The session ID to update.
	 */
	private _updateDisplayRuntimeState(sessionId: string): void {
		const displayState = this.getDisplayRuntimeState(sessionId);
		if (displayState === undefined) {
			this._lastDisplayRuntimeStateBySessionId.delete(sessionId);
			return;
		}
		if (this._lastDisplayRuntimeStateBySessionId.get(sessionId) === displayState) {
			return;
		}
		this._lastDisplayRuntimeStateBySessionId.set(sessionId, displayState);
		this._onDidChangeDisplayRuntimeStateEmitter.fire({ sessionId, state: displayState });

		if (this._foregroundSession?.sessionId === sessionId) {
			this.foregroundSessionDisplayInfo =
				new RuntimeSessionDisplayInfo(this._foregroundSession, displayState);
		}
	}

	/**
	 * Gets a single active session, given its session ID.
	 *
	 * @param sessionId The session ID to retrieve.
	 * @returns The session with the given session ID, or undefined if no
	 *  session with the given session ID exists.
	 */
	getActiveSession(sessionId: string): ActiveRuntimeSession | undefined {
		return this._activeSessionsBySessionId.get(sessionId);
	}

	/**
	 * Checks whether a session lost its extension host and waits to be
	 * reconnected.
	 */
	isSessionDisconnected(sessionId: string): boolean {
		return this._disconnectedSessions.has(sessionId);
	}

	/**
	 * Gets the running runtimes.
	 */
	get activeSessions(): ILanguageRuntimeSession[] {
		return Array.from(this._activeSessionsBySessionId.values()).map(info => info.session);
	}

	/**
	 * Gets the foreground session.
	 *
	 * The foreground session is the session which is currently shown in
	 * the different UI panes and targeted by runtime actions.
	 *
	 * The ForegroundSessionContribution handles user-driven context changes (editor focus,
	 * notebook focus, console tab selection). Add new handlers to ForegroundSessionContribution
	 * instead of directly using the foregroundSession setter from this service when introducing
	 * new UI patterns that affect the foreground session.
	 *
	 * Use the foregroundSession getter/setter for the cases where you need programmatic
	 * control outside of UI-driven context changes.
	 */
	get foregroundSession(): ILanguageRuntimeSession | undefined {
		return this._foregroundSession;
	}

	get foregroundSessionDisplayInfo(): IRuntimeSessionDisplayInfo | undefined {
		return this._foregroundSessionDisplayInfo;
	}

	set foregroundSessionDisplayInfo(info: IRuntimeSessionDisplayInfo | undefined) {
		this._foregroundSessionDisplayInfo = info;
		this._onDidChangeForegroundSessionDisplayInfoEmitter.fire(info);
	}

	get implicitStartupSuppressed(): boolean {
		return this._implicitStartupSuppressed;
	}

	set implicitStartupSuppressed(value: boolean) {
		this._implicitStartupSuppressed = value;
	}

	/**
	 * Prompts the user to interrupt a session to complete another action.
	 *
	 * @param session The session to interrupt.
	 * @param action The localized action name that will occur after interrupting the session.
	 * @returns Whether the session was interrupted.
	 */
	private async promptToInterruptSession(session: ILanguageRuntimeSession, action: string): Promise<boolean> {
		enum PromptOption {
			Interrupt,
			DoNotInterrupt,
			TransitionToIdle
		}

		const activeSession = this._activeSessionsBySessionId.get(session.sessionId);
		if (!activeSession) {
			return false;
		}

		const disposables = new DisposableStore();

		// If the runtime is busy, we need to interrupt it before restarting.
		// But first, confirm with the user.
		const promptResult = await new Promise<PromptOption>(resolve => {
			let transitionedToIdle = false;

			const notificationHandle = this._notificationService.prompt(
				Severity.Warning,
				localize('positron.console.interruptPrompt.confirm', 'The runtime is busy. Do you want to interrupt it and {0}? You\'ll lose any unsaved objects.', action),
				[
					{
						label: localize('positron.console.interruptPrompt.yes', 'Yes'),
						run: () => {
							resolve(PromptOption.Interrupt);
						}
					},
					{
						label: localize('positron.console.interruptPrompt.no', 'No'),
						run: () => {
							// Do nothing; the user chose not to interrupt.
							resolve(PromptOption.DoNotInterrupt);
						}
					},
				],
				{
					sticky: true,
					onCancel() {
						if (!transitionedToIdle) {
							// The user cancelled the prompt, so we need to
							// resolve the promise with the "do not interrupt" option.
							resolve(PromptOption.DoNotInterrupt);
						}
					},
				}
			);

			disposables.add(
				session.onDidChangeRuntimeState(state => {
					if (state === RuntimeState.Idle) {
						// The runtime has transitioned to idle, so we can
						// resolve the promise with the "transition to idle" option.
						transitionedToIdle = true;
						notificationHandle.close();
						resolve(PromptOption.TransitionToIdle);
					}
				})
			);
		});

		switch (promptResult) {
			case PromptOption.TransitionToIdle:
				// The runtime is now idle, so we can continue with the action without interrupting.
				disposables.dispose();
				return true;
			case PromptOption.DoNotInterrupt:
				// The user chose not to interrupt the runtime, so we can't continue with the action.
				disposables.dispose();
				return false;
			case PromptOption.Interrupt:
				// The user chose to interrupt the runtime, so we can continue with the action after interrupting.
				{
					session.interrupt();
					const ready = await awaitStateChange(activeSession, [RuntimeState.Idle], 10)
						.then(() => true)
						.catch(err => {
							this._notificationService.warn(
								localize('positron.console.interruptPrompt.error', 'Failed to interrupt the session. Reason: {0}', err));
							return false;
						});

					disposables.dispose();
					return ready;
				}
		}
	}

	/**
	 * Restarts a runtime session.
	 *
	 * @param sessionId The session ID of the runtime to restart.
	 * @param source The source of the request to restart the runtime.
	 * @param interrupt Whether to offer to interrupt the session if it is busy.
	 * @param requestingExtensionId The ID of the extension that requested the
	 * restart, if any.
	 */
	async restartSession(sessionId: string, source: string, interrupt: boolean = true, requestingExtensionId?: string): Promise<boolean> {
		const activeSession = this._activeSessionsBySessionId.get(sessionId);
		if (!activeSession) {
			throw new Error(`No session with ID '${sessionId}' was found.`);
		}

		const session = activeSession.session;
		this._logService.info(
			`Restarting session '` +
			`${formatLanguageRuntimeSession(session)}' (Source: ${source})`);

		const state = session.getRuntimeState();
		if (interrupt && state === RuntimeState.Busy) {
			const interrupted = await this.promptToInterruptSession(
				session,
				localize('positron.console.restart', 'restart')
			);

			// The session was not interrupted, so we can't restart it.
			if (!interrupted) {
				return false;
			}
		}

		if (state === RuntimeState.Busy ||
			state === RuntimeState.Idle ||
			state === RuntimeState.Ready ||
			state === RuntimeState.Exited ||
			state === RuntimeState.Suspended) {
			// The runtime looks like it could handle a restart request, so send
			// one over. A suspended runtime restarts fresh, discarding its snapshot.
			return this.doRestartRuntime(session);
		} else if (state === RuntimeState.Uninitialized) {
			// The runtime has never been started, or is no longer running. Just
			// tell it to start.
			await this.startNewRuntimeSession(
				session.runtimeMetadata.runtimeId,
				session.dynState.sessionName,
				session.metadata.sessionMode,
				session.metadata.notebookUri,
				{ id: SessionStartReasonId.RestartUninitializedSession, requestingExtensionId },
				RuntimeStartMode.Starting,
				true,
				{ quartoNotebookUri: session.metadata.quartoNotebookUri }
			);
			return true;
		} else if (
			state === RuntimeState.Starting ||
			state === RuntimeState.Restarting
		) {
			// Already in progress. Wait for the existing start/restart to
			// finish so callers can rely on the session being ready when
			// this resolves.
			await awaitStateChange(activeSession, [RuntimeState.Ready], 10);
			return true;
		} else {
			// The runtime is not in a state where it can be restarted.
			throw new Error(`The ${session.runtimeMetadata.languageName} session is '${state}' ` +
				`and cannot be restarted.`);
		}
	}

	/**
	 * Interrupt a runtime session.
	 *
	 * @param sessionId The session ID of the runtime to interrupt.
	 */
	async interruptSession(sessionId: string): Promise<void> {
		const session = this.getSession(sessionId);
		if (!session) {
			throw new Error(`No session with ID '${sessionId}' was found.`);
		}
		this._logService.info(
			`Interrupting session ${formatLanguageRuntimeSession(session)}'`);

		return session.interrupt();
	}

	async suspendSession(sessionId: string, force: boolean, blockUnserializable?: boolean): Promise<void> {
		const session = this.getSession(sessionId);
		if (!session?.suspend) {
			throw new Error(`No session with ID '${sessionId}' that can be suspended was found.`);
		}
		this._logService.info(`Suspending session ${formatLanguageRuntimeSession(session)}`);
		return session.suspend(force, blockUnserializable);
	}

	async resumeSession(sessionId: string, runtime?: ILanguageRuntimeMetadata): Promise<void> {
		// Join a resume in progress.
		const pending = this._resumingSessionsBySessionId.get(sessionId);
		if (pending) {
			return pending;
		}
		const session = this.getSession(sessionId);
		if (!session?.resume) {
			throw new Error(`No session with ID '${sessionId}' that can be resumed was found.`);
		}
		if (session.getRuntimeState() !== RuntimeState.Suspended) {
			throw new Error(`Session ${formatLanguageRuntimeSession(session)} is not suspended.`);
		}
		const resume = (runtime && runtime.runtimeId !== session.runtimeMetadata.runtimeId ?
			this.resumeWithRuntime(session, runtime) : this.doResumeSession(session))
			.finally(() => this._resumingSessionsBySessionId.delete(sessionId));
		this._resumingSessionsBySessionId.set(sessionId, resume);
		await resume;
	}

	/**
	 * Resumes a suspended session with its own interpreter.
	 */
	private async doResumeSession(session: ILanguageRuntimeSession): Promise<void> {
		this._logService.info(`Resuming session ${formatLanguageRuntimeSession(session)}`);
		await session.resume!();
	}

	/**
	 * Resumes a suspended session with another interpreter of its language. If
	 * it can't resume, it goes back to its own interpreter, so that the user
	 * can choose again.
	 */
	private async resumeWithRuntime(session: ILanguageRuntimeSession, runtime: ILanguageRuntimeMetadata): Promise<void> {
		this._logService.info(`Resuming session ${formatLanguageRuntimeSession(session)} ` +
			`with ${formatLanguageRuntimeMetadata(runtime)}`);
		const { runtimeMetadata } = session;
		const sessionName = session.dynState.sessionName;
		const oldRuntimeName = runtimeMetadata.runtimeName;
		const name = sessionName.startsWith(oldRuntimeName) ?
			runtime.runtimeName + sessionName.slice(oldRuntimeName.length) : sessionName;

		await this.replaceSuspendedSession(session, runtime, name);
		const restored = this.getSession(session.sessionId);
		if (restored?.getRuntimeState() !== RuntimeState.Suspended) {
			return;
		}
		try {
			await restored.resume!();
		} catch (err) {
			try {
				await this.replaceSuspendedSession(restored, runtimeMetadata, sessionName);
			} catch (restoreErr) {
				this._logService.error(`Could not return session ${formatLanguageRuntimeSession(restored)} ` +
					`to ${formatLanguageRuntimeMetadata(runtimeMetadata)}: ${restoreErr}`);
			}
			throw err;
		}
	}

	/**
	 * Restores a suspended session again for another interpreter, with a new
	 * session object that keeps its ID. The session stays as it was if the
	 * restore fails.
	 */
	private async replaceSuspendedSession(session: ILanguageRuntimeSession, runtime: ILanguageRuntimeMetadata,
		sessionName: string): Promise<void> {
		const { sessionId, metadata } = session;
		const hasConsole = !!this._activeSessionsBySessionId.get(sessionId)?.hasConsole;

		// The restore must not find the session as the notebook's session.
		this.updateSessionMapsAfterExit(session);
		try {
			await this.restoreRuntimeSession(runtime, metadata, sessionName, hasConsole,
				this._foregroundSessionId === sessionId, false);
		} finally {
			if (this.getSession(sessionId) === session) {
				if (isNotebookLanguageRuntimeSession(session)) {
					this._notebookSessionsByNotebookUri.set(session.metadata.notebookUri, session);
				} else {
					this.addSessionToConsoleSessionMap(session);
				}
			} else {
				session.dispose();
			}
		}
	}

	async isInterpreterMissing(runtime: ILanguageRuntimeMetadata): Promise<boolean> {
		try {
			const uri = await this._pathService.fileURI(runtime.runtimePath);
			if (!this._fileService.hasProvider(uri)) {
				return false;
			}
			await this._fileService.stat(uri);
			return false;
		} catch (err) {
			return toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND;
		}
	}

	resumeNotebookSession(notebookUri: URI, runtimeId?: string, runtime?: ILanguageRuntimeMetadata): Promise<string | undefined> {
		let pending = this._resumingNotebooksByNotebookUri.get(notebookUri);
		if (!pending) {
			pending = this.doResumeNotebookSession(notebookUri, runtimeId, runtime)
				.finally(() => this._resumingNotebooksByNotebookUri.delete(notebookUri));
			this._resumingNotebooksByNotebookUri.set(notebookUri, pending);
		}
		return pending;
	}

	private async doResumeNotebookSession(notebookUri: URI, runtimeId: string | undefined,
		runtime: ILanguageRuntimeMetadata | undefined): Promise<string | undefined> {
		if (!this._notebookSessionsByNotebookUri.has(notebookUri)) {
			const record = await this.takeStoredNotebookSession(notebookUri, runtimeId);
			if (!record) {
				return undefined;
			}
			await this.restoreRuntimeSession(record.runtimeMetadata, record.sessionMetadata, record.sessionName,
				!!this._configurationService.getValue<boolean>('console.showNotebookConsoles'), false, false);
		}
		const session = this._notebookSessionsByNotebookUri.get(notebookUri);
		if (!session || (runtimeId && session.runtimeMetadata.runtimeId !== runtimeId)) {
			return undefined;
		}
		// The session may already be resuming, or have resumed, for a start
		// that the restore joined.
		if (session.getRuntimeState() === RuntimeState.Suspended || this._resumingSessionsBySessionId.has(session.sessionId)) {
			await this.resumeSession(session.sessionId, runtime);
		}
		return session.sessionId;
	}

	/**
	 * Restores, without resuming, a notebook's suspended session from the
	 * store, for a start of the notebook.
	 *
	 * @param startingSession The start, whose entries the restored session takes.
	 * @returns The session's ID, or undefined if the store has none to restore.
	 */
	private async restoreStoredNotebookSession(notebookUri: URI, runtimeId: string, createConsole: boolean,
		startingSession: StartingSession): Promise<string | undefined> {
		const record = await this.takeStoredNotebookSession(notebookUri, runtimeId);
		if (!record) {
			return undefined;
		}
		this._logService.info(`Restoring suspended session ${record.sessionId} for notebook ${notebookUri.toString()}`);
		try {
			return await this.doRestoreRuntimeSession(record.sessionMetadata, record.runtimeMetadata, record.sessionName,
				createConsole, false, false, startingSession);
		} catch (err) {
			// Leave the session for the user to delete; a new one starts instead.
			this._logService.warn(`Could not restore suspended session ${record.sessionId}: ${err}`);
			return undefined;
		}
	}

	/**
	 * Finds the newest suspended session the store holds for a notebook in
	 * this workspace, and deletes the others, so the notebook keeps one.
	 *
	 * @param runtimeId The runtime the session must use; any when undefined.
	 */
	private async takeStoredNotebookSession(notebookUri: URI, runtimeId: string | undefined): Promise<IStoredNotebookSession | undefined> {
		const records = (await this.listStoredNotebookSessions())
			.filter(record => record.inCurrentWorkspace && isEqual(record.sessionMetadata.notebookUri, notebookUri))
			.sort((a, b) => (Date.parse(b.suspendedAt ?? '') || 0) - (Date.parse(a.suspendedAt ?? '') || 0));
		const record = records.find(record => !runtimeId || record.runtimeMetadata.runtimeId === runtimeId);
		await Promise.all(records.filter(other => other !== record)
			.map(other => this.deleteSuspendedSession(other.sessionId)));
		return record;
	}

	async pruneSuspendedSessions(): Promise<void> {
		const records = await this.listStoredNotebookSessions();
		await Promise.all(records.map(async record => {
			const notebookUri = record.sessionMetadata.notebookUri;
			if (await this.notebookIsGone(notebookUri, record.sessionId)) {
				this._logService.info(`Deleting suspended session ${record.sessionId}: ` +
					`its notebook ${notebookUri.toString()} no longer exists`);
				await this.deleteSuspendedSession(record.sessionId);
			}
		}));
	}

	/**
	 * Whether a suspended session's notebook is gone, so it can't resume. An
	 * untitled notebook is gone once its session isn't in this window. A file
	 * counts only when its file system says it doesn't exist; one that can't
	 * be reached now may come back.
	 */
	private async notebookIsGone(notebookUri: URI, sessionId: string): Promise<boolean> {
		if (notebookUri.scheme === Schemas.untitled) {
			return !this.getSession(sessionId);
		}
		if (!this._fileService.hasProvider(notebookUri)) {
			return false;
		}
		try {
			await this._fileService.stat(notebookUri);
			return false;
		} catch (err) {
			return toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND;
		}
	}

	/**
	 * The notebook sessions in the suspend store, of every workspace, that no
	 * other window is working on.
	 */
	private async listStoredNotebookSessions(): Promise<IStoredNotebookSession[]> {
		let records: IRuntimeSuspendedSessionInfo[];
		try {
			records = await this._suspendStoreService.listSuspendedSessions();
		} catch (err) {
			this._logService.warn(`Could not list suspended sessions: ${err}`);
			return [];
		}
		return records.filter((record): record is IStoredNotebookSession =>
			record.state === 'suspended' && !!record.runtimeMetadata && !!record.sessionMetadata?.notebookUri);
	}

	/**
	 * Deletes the store's other suspended sessions of a notebook that just
	 * suspended, so that it keeps one.
	 */
	private async deleteOtherSuspendedSessions(session: INotebookLanguageRuntimeSession) {
		const others = (await this.listStoredNotebookSessions()).filter(record =>
			record.sessionId !== session.sessionId && record.inCurrentWorkspace &&
			isEqual(record.sessionMetadata.notebookUri, session.metadata.notebookUri));
		await Promise.all(others.map(record => this.deleteSuspendedSession(record.sessionId)));
	}

	/**
	 * Moves the sessions of the notebooks at or under a moved resource: those
	 * in this window, and those only in the suspend store. An open notebook's
	 * editor may have moved its session already.
	 */
	private async moveNotebookSessions(source: URI, target: URI) {
		const moved = (uri: URI) => isEqual(uri, source) ? target :
			isEqualOrParent(uri, source) ? joinPath(target, relativePath(source, uri)!) : undefined;
		// A Quarto session's hidden notebook URI extends its document's path.
		const movedQuartoUri = (quartoUri: URI | undefined, oldUri: URI, newUri: URI) =>
			quartoUri?.with({ path: newUri.path + quartoUri.path.slice(oldUri.path.length) });

		for (const [uri, session] of [...this._notebookSessionsByNotebookUri]) {
			const newUri = moved(uri);
			if (newUri) {
				await this.updateNotebookSessionUri(uri, newUri,
					{ quartoNotebookUri: movedQuartoUri(session.metadata.quartoNotebookUri, uri, newUri) });
			}
		}

		if (!this._suspendStoreService.hasProvider) {
			return;
		}
		for (const record of await this.listStoredNotebookSessions()) {
			const oldUri = record.sessionMetadata.notebookUri;
			const newUri = moved(oldUri);
			if (newUri && !this.getSession(record.sessionId)) {
				await this.saveSessionMetadata(record.sessionId, {
					...record.sessionMetadata,
					notebookUri: newUri,
					quartoNotebookUri: movedQuartoUri(record.sessionMetadata.quartoNotebookUri, oldUri, newUri),
				});
			}
		}
	}

	/**
	 * Replaces the metadata the supervisor keeps for a session. Errors are logged.
	 */
	private async saveSessionMetadata(sessionId: string, sessionMetadata: IRuntimeSessionMetadata) {
		if (!this._suspendStoreService.hasProvider) {
			return;
		}
		try {
			await this._suspendStoreService.updateSessionMetadata(sessionId, sessionMetadata);
		} catch (err) {
			this._logService.warn(`Could not update the metadata of session ${sessionId}: ${err}`);
		}
	}

	/**
	 * Deletes a suspended session and its saved state, through its session
	 * object if it has one in this window. Errors are logged.
	 */
	private async deleteSuspendedSession(sessionId: string) {
		try {
			if (this.getSession(sessionId)) {
				await this.deleteSession(sessionId);
			} else {
				await this._suspendStoreService.deleteSuspendedSession(sessionId);
			}
		} catch (err) {
			this._logService.warn(`Could not delete suspended session ${sessionId}: ${err}`);
		}
	}

	/**
	 * Update the name of an active runtime session.
	 *
	 * @param sessionId The session ID of the runtime to update.
	 * @param name The new name for the session.
	 */
	updateSessionName(sessionId: string, name: string) {
		// Find the active session to update.
		const session = this.getSession(sessionId);
		if (!session) {
			throw new Error(`No session with ID '${sessionId}' was found.`);
		}

		// Validate the new session name.
		const validatedName = name.trim();
		if (validatedName.trim().length === 0) {
			throw new Error(`Session name cannot be empty.`);
		}

		// Log the start of the session name update
		this._logService.info(
			`Updating session name to ${validatedName} for session ${formatLanguageRuntimeSession(session)}'`);

		// Update the sesion name in its dynamic state
		session.updateSessionName(validatedName);

		// Keep the foreground session display info in sync
		if (this._foregroundSession?.sessionId === session.sessionId) {
			this.foregroundSessionDisplayInfo = this._createRuntimeSessionDisplayInfo(this._foregroundSession);
		}

		// Log the end of the session name update
		this._logService.info(
			`Successfully updated session name to ${validatedName} for session ${formatLanguageRuntimeSession(session)}'`);

		/**
		 * Notify listeners that the session name has changed
		 * so other parts of the application can update their UI
		 * to reflect the new name.
		 */
		this._onDidUpdateSessionNameEmitter.fire(session);
	}

	/**
	 * Internal method to restart a runtime session. Concurrent restarts of a
	 * session share one restart.
	 *
	 * @param session The runtime to restart.
	 * @returns False if a notebook restart was skipped because another session
	 * now owns the notebook; otherwise true once the session is ready.
	 */
	private doRestartRuntime(session: ILanguageRuntimeSession): Promise<boolean> {
		const pending = this._pendingRestartsBySessionId.get(session.sessionId);
		if (pending) {
			return pending;
		}

		// Display state reads Restarting from the request until the restart settles.
		const restart = new DeferredPromise<boolean>();
		this._pendingRestartsBySessionId.set(session.sessionId, restart.p);
		this._updateDisplayRuntimeState(session.sessionId);
		restart.p.finally(() => {
			if (this._pendingRestartsBySessionId.get(session.sessionId) === restart.p) {
				this._pendingRestartsBySessionId.delete(session.sessionId);
			}
			this._updateDisplayRuntimeState(session.sessionId);
		}).catch(() => { /* handled by the callers of the restart */ });

		this.doRestartRuntimeUnshared(session).then(
			restarted => restart.complete(restarted),
			err => restart.error(err));
		return restart.p;
	}

	/**
	 * Restarts a runtime session. Use `doRestartRuntime`, which shares a
	 * restart between concurrent requests.
	 *
	 * A console restart does not wait for other starts of its runtime and
	 * registers no start, so new console starts never join it. A notebook
	 * restart waits for any start for its notebook, and is skipped if another
	 * session owns the notebook after the wait.
	 *
	 * @param session The runtime to restart.
	 * @returns False if the restart was skipped; otherwise true once the
	 * session is ready.
	 */
	private async doRestartRuntimeUnshared(session: ILanguageRuntimeSession): Promise<boolean> {
		const notebookUri = session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook
			? session.metadata.notebookUri
			: undefined;
		if (notebookUri) {
			// Wait on the notebook's starting entry, which also covers a kernel
			// switch to another runtime. Keep this synchronous from the last
			// check to the registration below.
			let inFlight = this._startingNotebooksByNotebookUri.get(notebookUri);
			while (inFlight && !inFlight.promise.isSettled) {
				await inFlight.promise.p.catch(() => { });
				inFlight = this._startingNotebooksByNotebookUri.get(notebookUri);
			}
		}

		const activeSession = this._activeSessionsBySessionId.get(session.sessionId);
		if (!activeSession) {
			throw new Error(`No active session '${session.sessionId}'`);
		}

		// For a notebook, mark the session as starting, so that no other kernel
		// starts for the notebook while its session is exited. Other starts of
		// the same runtime for the notebook join the restart.
		let startingSession: StartingSession | undefined;
		if (notebookUri) {
			const owner = this._notebookSessionsByNotebookUri.get(notebookUri);
			if (owner && owner.sessionId !== session.sessionId) {
				this._logService.info(
					`Not restarting ${formatLanguageRuntimeSession(session)}, because ` +
					`${formatLanguageRuntimeSession(owner)} now runs for the notebook ${notebookUri.toString()}.`);
				return false;
			}
			startingSession = this.createStartingSession(
				LanguageRuntimeSessionMode.Notebook, session.runtimeMetadata, notebookUri, true);
		}
		const startPromise = startingSession?.promise ?? new DeferredPromise<string>();

		const restartDisposables = activeSession.register(new DisposableStore());
		let settled = false;
		const settle = (error?: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			restartDisposables.dispose();
			startingSession?.dispose();
			if (error) {
				startPromise.error(error);
			} else {
				startPromise.complete(session.sessionId);
			}
		};

		// Exit handlers such as R's `.Last` leave a runtime reporting its
		// pre-restart state until it exits. Match `deleteSession()`: force quit
		// after `SHUTDOWN_GRACE_MS`, then give the supervisor's replacement 10
		// seconds to reach `Ready`.
		const deadline = restartDisposables.add(new MutableDisposable());
		let oldRuntimeExited = false;
		const onOldRuntimeExited = () => {
			if (oldRuntimeExited) {
				return;
			}
			oldRuntimeExited = true;
			deadline.value = disposableTimeout(() => settle(new Error(
				`Timed out waiting for runtime ${formatLanguageRuntimeSession(session)} to be 'ready'.`)),
				10_000);
		};
		const forceQuit = async () => {
			this._logService.warn(
				`${formatLanguageRuntimeSession(session)} did not exit within ` +
				`${SHUTDOWN_GRACE_MS}ms of a restart request, forcing it to quit.`);
			this._notificationService.warn(localize(
				'positron.runtimeSession.forcedQuitOnRestart',
				"{0} did not exit after a restart request and was forced to quit.",
				session.dynState.sessionName));
			deadline.value = disposableTimeout(() => settle(new Error(
				`Timed out waiting for runtime ${formatLanguageRuntimeSession(session)} ` +
				`to finish exiting, even after forcing it to quit.`)),
				FORCE_QUIT_GRACE_MS);
			try {
				await session.forceQuit();
			} catch (err) {
				settle(err);
			}
		};

		restartDisposables.add(session.onDidChangeRuntimeState(state => {
			if (state === RuntimeState.Ready) {
				settle();
			} else if (state === RuntimeState.Exited) {
				onOldRuntimeExited();
			}
		}));
		restartDisposables.add(this.onDidDeleteRuntimeSession(sessionId => {
			if (sessionId === session.sessionId) {
				settle(new Error(`Session ${formatLanguageRuntimeSession(session)} ` +
					`was deleted while restarting.`));
			}
		}));
		// The session's tracking is disposed when the session reconnects (or
		// the service shuts down). Nothing can then finish the restart, so fail
		// it instead of leaving it pending.
		restartDisposables.add(toDisposable(() => settle(new Error(
			`Session ${formatLanguageRuntimeSession(session)} reconnected while restarting.`))));

		// A suspended runtime has no process to wait for.
		const initialState = session.getRuntimeState();
		if (initialState === RuntimeState.Exited || initialState === RuntimeState.Suspended) {
			onOldRuntimeExited();
		} else {
			deadline.value = disposableTimeout(forceQuit, SHUTDOWN_GRACE_MS);
		}

		// Ask the runtime to restart. Don't await the request here: it can outlast
		// the deadlines above, or never return, and only `startPromise` reports
		// the outcome to callers. A failed request still fails the restart.
		void (async () => {
			try {
				// Restart the working directory in the same directory as the session.
				if (session.getRuntimeState() === RuntimeState.Exited) {
					// Do a start, behind the scenes
					await session.start();
				} else {
					await session.restart(activeSession.workingDirectory);
				}
			} catch (err) {
				settle(err);
			}
		})();

		await startPromise.p;
		return true;
	}

	/**
	 * Shutdown a runtime session for a notebook.
	 *
	 * @param notebookUri The notebook's URI.
	 * @param exitReason The reason for exiting.
	 * @param source The source of the request to shutdown the session, for debugging purposes.
	 * @returns A promise that resolves when the session has exited.
	 */
	async shutdownNotebookSession(notebookUri: URI, exitReason: RuntimeExitReason, source: string): Promise<void> {
		this._logService.info(`Shutting down notebook ${notebookUri.toString()}. Source: ${source}`);

		// If there is a pending shutdown request for this notebook, return the existing promise.
		const shuttingDownPromise = this._shuttingDownNotebooksByNotebookUri.get(notebookUri);
		if (shuttingDownPromise && !shuttingDownPromise.isSettled) {
			this._logService.info(`Notebook ${notebookUri.toString()} is already shutting down. Returning existing promise`);
			return shuttingDownPromise.p;
		}

		// Create a promise that resolves when the runtime has exited.
		const shutdownPromise = new DeferredPromise<void>();
		this._shuttingDownNotebooksByNotebookUri.set(notebookUri, shutdownPromise);

		// Remove the promise from the map of shutting down notebooks when it completes.
		shutdownPromise.p.finally(() => {
			if (this._shuttingDownNotebooksByNotebookUri.get(notebookUri) === shutdownPromise) {
				this._shuttingDownNotebooksByNotebookUri.delete(notebookUri);
			}
		}).catch(() => {
			// `finally` returns a *new* promise that rejects along with
			// `shutdownPromise.p`. Nothing awaited it, so every notebook shutdown
			// failure was also reported as an unhandled rejection -- logging the same
			// error a second time through onUnexpectedError, stackless and without the
			// notebook URI. The failure itself still reaches the caller through the
			// returned promise, and is logged with context in the catch below.
		});

		// Get the session to shutdown.
		const session = await this.getActiveOrStartingNotebook(notebookUri);
		if (!session) {
			this._logService.info(
				`Aborting shutdown request for notebook ${notebookUri.toString()}. ` +
				`No active session found`
			);
			shutdownPromise.complete();
			return;
		}

		// Actually shutdown the session.
		try {
			await this.shutdownRuntimeSession(session, exitReason);
			this._logService.debug(`Notebook ${notebookUri.toString()} has been shut down`);

			// Delete the session after shutdown so that the associated console
			// instance (if any) is also cleaned up.
			try {
				await this.deleteSession(session.sessionId);
			} catch (deleteErr) {
				this._logService.debug(`Could not delete notebook session ${session.sessionId}: ${deleteErr}`);
			}

			shutdownPromise.complete();
		} catch (error) {
			this._logService.error(`Failed to shutdown notebook ${notebookUri.toString()}. Reason: ${error}`);
			shutdownPromise.error(error);
		}

		return shutdownPromise.p;
	}

	/**
	 * Shutdown a runtime session if active, and delete it.
	 * Cleans up the session and removes it from the active sessions list.
	 *
	 * The user can cancel the deletion if the runtime is busy. The returned
	 * boolean indicates wether the session was deleted.
	 * @param sessionId The session ID of the runtime to delete.
	 */
	async deleteSession(sessionId: string): Promise<boolean> {
		// If the session is disconnected, we preserve the console session
		// in the case that the extension host comes back online.
		if (this._disconnectedSessions.has(sessionId)) {
			throw new Error(`Cannot delete session because it is disconnected.`);
		}

		const session = this.getSession(sessionId);
		if (!session) {
			throw new Error(`Cannot delete session because its runtime was not found.`);
		}

		let shutdownError: unknown;
		const runtimeState = session.getRuntimeState();
		if (runtimeState !== RuntimeState.Exited) {
			if (runtimeState === RuntimeState.Busy) {
				const interrupted = await this.promptToInterruptSession(
					session,
					localize('positron.console.delete', 'delete')
				);

				// The session was not interrupted, so we can't delete it.
				if (!interrupted) {
					this._logService.debug(`Attempt to delete session ${sessionId} was cancelled by user`);
					return false;
				}
			}

			if (runtimeState === RuntimeState.Busy ||
				runtimeState === RuntimeState.Idle ||
				runtimeState === RuntimeState.Ready ||
				runtimeState === RuntimeState.Suspended) {
				// If the runtime is in a state where it can be shut down, do so.
				try {
					await this.shutdownRuntimeSession(
						session, RuntimeExitReason.Shutdown, { forceQuitOnTimeout: true });
				} catch (error) {
					// Remove the session even if its runtime cannot exit. Leaving it
					// registered lets R's language server manager deactivate other
					// consoles when it tries to activate this unusable one. Rethrow
					// after removal so callers still see the shutdown failure.
					shutdownError = error;
				}
			} else if (
				runtimeState === RuntimeState.Uninitialized ||
				runtimeState === RuntimeState.Initializing ||
				runtimeState === RuntimeState.Starting ||
				runtimeState === RuntimeState.Offline ||
				runtimeState === RuntimeState.Exiting ||
				runtimeState === RuntimeState.Restarting ||
				runtimeState === RuntimeState.Interrupting) {
				// Sessions in these states can be deleted (trashed) without shutting down.
				this._logService.debug(`Deleting session ${sessionId} in state '${runtimeState}' without shutdown`);
			} else {
				// Otherwise throw error for any unexpected states.
				throw new Error(`Cannot delete session because it is in state '${runtimeState}'`);
			}
		}

		if (this._activeSessionsBySessionId.delete(sessionId)) {
			// Clean up if necessary (should already by done once the runtime is exited).
			this.updateSessionMapsAfterExit(session);

			// Clear the last active console session if it is the session being deleted.
			if (this._lastActiveConsoleSessionId === sessionId) {
				this._lastActiveConsoleSessionId = undefined;
			}

			// Remove stale display-state entries for the deleted session.
			this._pendingRestartsBySessionId.delete(sessionId);
			this._lastDisplayRuntimeStateBySessionId.delete(sessionId);

			// Dispose of the session.
			session.dispose();

			// Fire the onDidDeleteRuntime event only if the session was actually deleted.
			this._onDidDeleteRuntimeSessionEmitter.fire(sessionId);

		}

		if (shutdownError !== undefined) {
			this._logService.warn(`Session ${sessionId} has been deleted, but its runtime failed to exit: ${shutdownError}`);
			throw shutdownError;
		}

		this._logService.debug(`Session ${sessionId} has been deleted`);
		return true;
	}

	/**
	 * Helper to get an active or starting session for a notebook URI. Returns undefined if there is
	 * no active session or if an error was encountered while the session was starting.
	 */
	private async getActiveOrStartingNotebook(notebookUri: URI): Promise<ILanguageRuntimeSession | undefined> {
		// Check if there is an active session for the notebook.
		const session = this._notebookSessionsByNotebookUri.get(notebookUri);
		if (session) {
			this._logService.debug(`Found an active session for notebook ${notebookUri.toString()}`);
			return session;
		}

		// Check if there is a starting session for the notebook.
		const startingSession = this._startingNotebooksByNotebookUri.get(notebookUri);
		if (!startingSession) {
			this._logService.debug(`No starting session for notebook ${notebookUri.toString()}`);
			return undefined;
		}

		// Wait for the session to start.
		this._logService.debug(`Waiting for session to start before shutting down notebook ${notebookUri.toString()}`);
		let sessionId: string;
		try {
			sessionId = await startingSession.promise.p;
		} catch (error) {
			// We assume that the error is handled elsewhere but log for debugging purposes.
			this._logService.debug(
				`Error while waiting for session to start for notebook ${notebookUri.toString()}. Reason: ${error.toString()}`
			);
			return undefined;
		}

		// Get the session object.
		const activeSession = this._activeSessionsBySessionId.get(sessionId);
		if (!activeSession) {
			// This should not happen, log an error.
			this._logService.error(`Session '${sessionId}' was started, but no active session was found`);
			return undefined;
		}

		// Wait for the session to be ready.
		if (activeSession.session.getRuntimeState() === RuntimeState.Starting) {
			try {
				await awaitStateChange(activeSession, [RuntimeState.Ready], 10);
			} catch (err) {
				// Continue even though the session isn't yet ready.
				// We assume the underlying error is handled elsewhere.
			}
		}

		return activeSession.session;
	}

	/**
	 * Checks for a starting or running console for the given language ID.
	 * Otherwise, checks if there are any starting or running consoles.
	 *
	 * @param languageId The language ID to check for; if undefined, checks for
	 * 	any starting or running console.
	 */
	hasStartingOrRunningConsole(languageId?: string | undefined) {
		let hasRunningConsole = false;
		const hasRunningConsoleForLanguageId = Array.from(this._consoleSessionsByRuntimeId.values())
			.some((sessions) => {
				// Check if this runtime has any console sessions that are not
				// suspended
				if (sessions.some(session => session.getRuntimeState() !== RuntimeState.Suspended)) {
					hasRunningConsole = true;
					// Does this runtime belong to the language we are interested in?
					if (sessions[0].runtimeMetadata.languageId === languageId) {
						return true;
					}
				}
				return false;
			});

		const hasStartingConsoleForLanguageId = Array.from(this._startingConsolesByRuntimeId.values())
			.some(
				starting => starting.runtimeMetadata.languageId === languageId);

		// A restarting console counts as running, even while its kernel is
		// exited and it is out of the console session map.
		const restartingConsoles = Array.from(this._pendingRestartsBySessionId.keys())
			.map(sessionId => this._activeSessionsBySessionId.get(sessionId)?.session)
			.filter(session => session?.metadata.sessionMode === LanguageRuntimeSessionMode.Console);
		const hasRestartingConsoleForLanguageId = restartingConsoles
			.some(session => session?.runtimeMetadata.languageId === languageId);

		if (languageId) {
			return hasStartingConsoleForLanguageId || hasRunningConsoleForLanguageId ||
				hasRestartingConsoleForLanguageId;
		} else {
			return this._startingConsolesByRuntimeId.size > 0 || hasRunningConsole ||
				restartingConsoles.length > 0;
		}
	}

	/**
	 * Automatically starts a runtime.
	 *
	 * @param runtime The runtime to start.
	 * @param startReason Why the runtime is being started.
	 * @param activate Whether to activate/focus the new session after it
	 * starts.
	 *
	 * @returns A promise that resolves with a session ID for the new session,
	 * if one was started.
	 */
	async autoStartRuntime(
		metadata: ILanguageRuntimeMetadata,
		startReason: IRuntimeSessionStartReason,
		activate: boolean
	): Promise<string> {
		const source = describeSessionStartReasonForLog(startReason, metadata);

		// Check the setting to see if we should be auto-starting.
		const startupBehavior = this._configurationService.getValue<LanguageStartupBehavior>(
			'interpreters.startupBehavior', { overrideIdentifier: metadata.languageId });
		if (startupBehavior === LanguageStartupBehavior.Disabled || startupBehavior === LanguageStartupBehavior.Manual) {
			this._logService.info(`Language runtime ` +
				`${formatLanguageRuntimeMetadata(metadata)} ` +
				`was scheduled for automatic start, but won't be started because automatic ` +
				`startup for the ${metadata.languageName} language is set to ${startupBehavior}. Source: ${source}`);
			return '';
		}

		if (this._workspaceTrustManagementService.isWorkspaceTrusted()) {
			// If the workspace is trusted, start the runtime.
			this._logService.info(`Language runtime ` +
				`${formatLanguageRuntimeMetadata(metadata)} ` +
				`automatically starting. Source: ${source}`);

			return this.doAutoStartRuntime(metadata, startReason, activate);
		} else {
			this._logService.debug(`Deferring the start of language runtime ` +
				`${formatLanguageRuntimeMetadata(metadata)} (Source: ${source}) ` +
				`because workspace trust has not been granted. ` +
				`The runtime will be started when workspace trust is granted.`);
			const disposable = this._register(this._workspaceTrustManagementService.onDidChangeTrust((trusted) => {
				if (!trusted) {
					// If the workspace is still not trusted, do nothing.
					return;
				}
				// If the workspace is trusted, start the runtime.
				disposable.dispose();
				this._logService.info(`Language runtime ` +
					`${formatLanguageRuntimeMetadata(metadata)} ` +
					`automatically starting after workspace trust was granted. ` +
					`Source: ${source}`);
				this.doAutoStartRuntime(metadata, startReason, activate);
			}));
		}

		return '';
	}

	//#region IOpener Implementation

	/**
	 * Opens a resource.
	 * @param resource The resource to open.
	 * @param options The options.
	 * @returns A value which indicates whether the resource was opened.
	 */
	async open(resource: URI | string, options?: OpenInternalOptions | OpenExternalOptions): Promise<boolean> {
		// If the resource is a string, parse it as a URI.
		if (typeof resource === 'string') {
			resource = URI.parse(resource);
		}

		// Options cannot be handled.
		if (options) {
			return false;
		}

		// Enumerate the last known active console sessions per language and attempt to open
		// the resource.
		for (const sessionId of this._lastActiveConsoleSessionIdByLanguageId.values()) {
			const session = this.getSession(sessionId);
			if (!session) {
				continue;
			}
			try {
				if (await session.openResource(resource)) {
					return true;
				}
			} catch (reason) {
				this._logService.error(`Error opening resource "${resource.toString()}". Reason: ${reason}`);
			}
		}

		// The resource was not opened.
		return false;
	}

	//#endregion IOpener Implementation

	//#region Private Methods

	/**
	 * Joins the start in flight for a session map key, or calls `start` when
	 * there is none to join. Private (`requireNewSession`) starts are never
	 * joined; with `requireNewSession`, no start is joined. In both cases this
	 * waits for the start to settle and checks again.
	 *
	 * `start` must register its start before its first await, so that
	 * concurrent waiters are serialized rather than coalesced.
	 *
	 * @param sessionMapKey The session map key of the session to start.
	 * @param requireNewSession Whether the caller needs a session of its own.
	 * @param start Starts the session when there is no start to join.
	 * @returns A promise that resolves with the session ID.
	 */
	private async joinOrStart(
		sessionMapKey: string,
		requireNewSession: boolean,
		start: () => Promise<string>): Promise<string> {
		let inFlight = this.findStartInFlight(sessionMapKey, requireNewSession);
		while (inFlight?.mustWait) {
			await inFlight.start.promise.p.catch(() => { });
			inFlight = this.findStartInFlight(sessionMapKey, requireNewSession);
		}
		if (inFlight) {
			return inFlight.start.promise.p;
		}
		return start();
	}

	/**
	 * Finds the start in flight for a session map key, and whether a request
	 * must wait for it to settle instead of joining it. Private
	 * (`requireNewSession`) starts are never joined; with `requireNewSession`,
	 * no start is joined.
	 *
	 * Callers wait while `mustWait` is true, call this again after each wait,
	 * and act on the last result with no `await` in between.
	 *
	 * @param sessionMapKey The session map key to look up.
	 * @param requireNewSession Whether the caller needs a session of its own.
	 * @returns The unsettled start, or `undefined` when there is none.
	 */
	private findStartInFlight(
		sessionMapKey: string,
		requireNewSession: boolean): { readonly start: StartingSession; readonly mustWait: boolean } | undefined {
		const start = this._startingSessionsBySessionMapKey.get(sessionMapKey);
		if (!start || start.promise.isSettled) {
			return undefined;
		}
		return { start, mustWait: requireNewSession || !start.joinable };
	}

	/**
	 * Automatically starts a runtime. Does not perform any checks to see if
	 * auto-start is enabled or trust is granted; call autoStartRuntime()
	 * instead if you need those checks.
	 *
	 * @param metadata The metadata for the runtime to start.
	 * @param startReason Why the runtime is being started.
	 * @param activate Whether to activate/focus the new session after it is
	 * started.
	 */
	private async doAutoStartRuntime(
		metadata: ILanguageRuntimeMetadata,
		startReason: IRuntimeSessionStartReason,
		activate: boolean): Promise<string> {
		// A suspended console of the language resumes in place of a new one:
		// the runtime's own if it has one, else the one used last.
		const suspended = Array.from(this._consoleSessionsByRuntimeId.values()).flat()
			.filter(session => session.runtimeMetadata.languageId === metadata.languageId &&
				session.getRuntimeState() === RuntimeState.Suspended)
			.sort((a, b) =>
				Number(b.runtimeMetadata.runtimeId === metadata.runtimeId) -
				Number(a.runtimeMetadata.runtimeId === metadata.runtimeId) ||
				b.lastUsed - a.lastUsed)[0];
		if (suspended) {
			try {
				await this.resumeSession(suspended.sessionId);
				return suspended.sessionId;
			} catch (err) {
				this._logService.warn(`Could not resume ${formatLanguageRuntimeSession(suspended)} ` +
					`in place of starting ${formatLanguageRuntimeMetadata(metadata)}: ${err}`);
			}
		}

		// Auto-started runtimes are (currently) always console sessions.
		const sessionMode = LanguageRuntimeSessionMode.Console;
		const notebookUri = undefined;

		// See if we are already starting the requested session. If we
		// are, return the promise that resolves when the session is ready to
		// use. This makes it possible for multiple requests to start the same
		// session to be coalesced. Private starts are not joined.
		return this.joinOrStart(getSessionMapKey(sessionMode, metadata.runtimeId, notebookUri), false, () =>
			this.doAutoStartRuntimeUnjoined(metadata, startReason, activate));
	}

	/**
	 * Automatically starts a console when `joinOrStart` finds nothing to join.
	 * Must stay synchronous until the start is registered.
	 */
	private async doAutoStartRuntimeUnjoined(
		metadata: ILanguageRuntimeMetadata,
		startReason: IRuntimeSessionStartReason,
		activate: boolean): Promise<string> {
		const sessionMode = LanguageRuntimeSessionMode.Console;
		const notebookUri = undefined;

		const runningSessionId = this.validateRuntimeSessionStart(sessionMode, metadata, notebookUri,
			describeSessionStartReasonForLog(startReason, metadata, notebookUri));
		if (runningSessionId) {
			return runningSessionId;
		}

		// Before attempting to validate the runtime, register the start.
		const startingSession = this.createStartingSession(sessionMode, metadata, notebookUri, true);
		const startPromise = startingSession.promise;

		// Get the runtime's manager.
		let sessionManager: ILanguageRuntimeSessionManager;
		try {
			sessionManager = await this.getManagerForRuntime(metadata);
		} catch (err) {
			startPromise.error(err);
			startingSession.dispose();
			throw err;
		}

		// Check to see if the runtime has already been registered with the
		// language runtime service.
		const languageRuntime =
			this._languageRuntimeService.getRegisteredRuntime(metadata.runtimeId);

		// If it has not been registered, validate the metadata.
		if (!languageRuntime) {
			try {
				// Attempt to validate the metadata. Note that this can throw if the metadata
				// is invalid!
				let validated = await sessionManager.validateMetadata(metadata);

				// A stored interpreter variant validates as the runtime it derives from;
				// rebuild the variant from the current interpreters.definitions setting.
				if (metadata.interpreterDefinition) {
					const variant = recreateInterpreterVariant(
						this._configurationService.getValue<IInterpreterDefinition[]>(INTERPRETER_DEFINITIONS_KEY),
						validated,
						metadata.interpreterDefinition);
					if (!variant) {
						throw new Error(localize(
							'positron.runtime.definitions.missing',
							"The interpreter \"{0}\" is no longer defined in the interpreters.definitions setting.",
							metadata.interpreterDefinition));
					}
					validated = variant;
				}

				// When discovery is limited to definitions, only interpreters
				// from interpreters.definitions can start.
				if (!validated.interpreterDefinition && this._configurationService.getValue<string>(
					INTERPRETER_DISCOVERY_KEY, { overrideIdentifier: validated.languageId }) === 'definitionsOnly') {
					throw new Error(localize(
						'positron.runtime.discovery.notDefined',
						"The interpreter \"{0}\" cannot start because interpreters.discovery is set to definitionsOnly and it is not in the interpreters.definitions setting.",
						validated.runtimeName));
				}

				// Did the validator change the runtime ID? If so, we're starting a different
				// runtime than the one that we were asked for.
				//
				// This isn't unexpected but deserves some logging.
				if (validated.runtimeId !== metadata.runtimeId) {
					if (!metadata.runtimeId) {
						// We've leveraged validateMetadata to swap the partially hydrated metadata
						// for the fully hydrated metadata.
						this._logService.info(
							`Hydrated metadata for runtime ${formatLanguageRuntimeMetadata(validated)}`
						);
					} else {
						// The runtime ID changed.
						const existing =
							this._languageRuntimeService.getRegisteredRuntime(validated.runtimeId);
						if (existing) {
							// This should shouldn't happen, but warn if it does.
							this._logService.warn(
								`Language runtime ${formatLanguageRuntimeMetadata(validated)} ` +
								`already registered; re-registering.`);
						} else {
							this._logService.info(
								`Replacing runtime ${formatLanguageRuntimeMetadata(metadata)} => `
								+ `${formatLanguageRuntimeMetadata(validated)}`);
						}

						// If the runtime we were asked for was system-scoped (cacheable),
						// the substitution is most likely cache drift -- the on-disk binary
						// changed since the cache was populated.
						if (metadata.cacheable === true) {
							this._logService.info(
								`Cache drift: ${metadata.runtimeName} at ${metadata.runtimePath} ` +
								`is no longer available; starting ${validated.runtimeName} instead.`);
						}
					}
				}

				// Register the newly validated runtime.
				this._languageRuntimeService.registerRuntime(validated);

				// If the validated runtime is already starting, do what joining
				// would have done had its ID been known up front: wait for a
				// private start, and join any other start.
				if (validated.runtimeId !== metadata.runtimeId) {
					const validatedKey = getSessionMapKey(sessionMode, validated.runtimeId, notebookUri);
					let inFlight = this.findStartInFlight(validatedKey, false);
					while (inFlight?.mustWait) {
						await inFlight.start.promise.p.catch(() => { });
						inFlight = this.findStartInFlight(validatedKey, false);
					}
					if (inFlight) {
						// Settle requests that joined this start under the old ID too.
						const joined = inFlight.start.promise.p;
						joined.then(
							sessionId => startPromise.complete(sessionId),
							err => startPromise.error(err));
						startingSession.dispose();
						return joined;
					}
				}

				// Replace the metadata we were given with the validated metadata.
				metadata = validated;
				startingSession.replaceRuntimeMetadata(validated);
			} catch (err) {
				startPromise.error(err);
				startingSession.dispose();

				// Log the error and re-throw it.
				this._logService.error(
					`Language runtime ${formatLanguageRuntimeMetadata(metadata)} ` +
					`could not be validated. Reason: ${err}`);
				throw err;
			}
		}

		return this.doCreateRuntimeSession(metadata,
			metadata.runtimeName,
			sessionMode,
			startReason,
			RuntimeStartMode.Starting,
			true, // Create a console
			activate,
			notebookUri,
			undefined,
			startingSession);
	}

	/**
	 * Creates and starts a runtime session.
	 *
	 * @param runtimeMetadata The metadata for the runtime to start.
	 * @param sessionName A human-readable name for the session.
	 * @param sessionMode The mode for the new session.
	 * @param startReason Why the runtime is being started.
	 * @param startMode The mode in which to start the runtime.
	 * @param createConsole Whether to create a console for the runtime.
	 * @param activate Whether to activate/focus the session after it is started.
	 * @param notebookDocument The notebook document to attach to the session, if any.
	 * @param options Additional properties for the new session, e.g. whether the user explicitly selected the runtime.
	 *
	 * Returns a promise that resolves with the session ID when the runtime is
	 * ready to use.
	 */
	private async doCreateRuntimeSession(runtimeMetadata: ILanguageRuntimeMetadata,
		sessionName: string,
		sessionMode: LanguageRuntimeSessionMode,
		startReason: IRuntimeSessionStartReason,
		startMode: RuntimeStartMode,
		createConsole: boolean,
		activate: boolean,
		notebookUri?: URI,
		options?: IStartNewRuntimeSessionOptions,
		startingSession?: StartingSession): Promise<string> {
		const starting = startingSession ?? this.createStartingSession(
			sessionMode, runtimeMetadata, notebookUri, !options?.requireNewSession);
		const startPromise = starting.promise;

		try {
			// A notebook resumes its suspended session in place of a new one.
			if (notebookUri && !options?.requireNewSession && this._suspendStoreService.hasProvider) {
				const resumedSessionId = await this.restoreStoredNotebookSession(
					notebookUri, runtimeMetadata.runtimeId, createConsole, starting);
				if (resumedSessionId) {
					if (this.getSession(resumedSessionId)?.getRuntimeState() === RuntimeState.Suspended) {
						await this.resumeSession(resumedSessionId);
					}
					startPromise.complete(resumedSessionId);
					return startPromise.p;
				}
			}

			// Get the runtime's manager.
			const sessionManager = await this.getManagerForRuntime(runtimeMetadata);

			const sessionId = this.generateNewSessionId(runtimeMetadata, sessionMode === LanguageRuntimeSessionMode.Notebook);

			// Resolve the working directory configuration
			let workingDirectory: string | undefined;
			if (notebookUri) {
				workingDirectory = await resolveNotebookWorkingDirectory(
					notebookUri,
					this._fileService,
					this._configurationService,
					this._configurationResolverService,
					this._workspaceContextService,
					this._pathService,
					this._logService
				);
			}

			const sessionMetadata: IRuntimeSessionMetadata = {
				sessionId,
				sessionMode,
				notebookUri,
				workingDirectory,
				createdTimestamp: Date.now(),
				startReason: describeSessionStartReason(startReason, runtimeMetadata, notebookUri),
				startReasonId: startReason.id,
				requestingExtensionId: startReason.requestingExtensionId,
				userSelected: options?.userSelected,
				quartoNotebookUri: options?.quartoNotebookUri,
				owner: options?.owner ?? 'user',
			};

			// Provision the new session.
			let session: ILanguageRuntimeSession;
			try {
				session = await sessionManager.createSession(runtimeMetadata, sessionMetadata, sessionName);
			} catch (err) {
				this._logService.error(
					`Creating session for language runtime ` +
					`${formatLanguageRuntimeMetadata(runtimeMetadata)} failed. Reason: ${err}`);
				throw err;
			}

			// Actually start the session.
			await this.doStartRuntimeSession(session, sessionManager, startMode, createConsole, activate,
				options?.takeForegroundIfEmpty ?? true, starting);
			startPromise.complete(sessionId);
		} catch (err) {
			startPromise.error(err);
		} finally {
			// The session is no longer considered starting.
			starting.dispose();
		}

		return startPromise.p;
	}

	/**
	 * Internal method to start a runtime session.
	 *
	 * @param session The session to start.
	 * @param manager The session manager for the session.
	 * @param startMode The mode in which the session is starting.
	 * @param createConsole Whether to create a console for the new session.
	 * @param activate Whether to activate/focus the session after it is started.
	 * @param takeForegroundIfEmpty Whether a console session that isn't
	 * activated still becomes the foreground session when there is none.
	 * @param startingSession The start's entries in the starting-session
	 * maps, removed once the session starts or fails to start. Undefined for
	 * a console restore, which registers no start.
	 */
	private async doStartRuntimeSession(session: ILanguageRuntimeSession,
		manager: ILanguageRuntimeSessionManager,
		startMode: RuntimeStartMode,
		createConsole: boolean,
		activate: boolean,
		takeForegroundIfEmpty: boolean,
		startingSession: StartingSession | undefined):
		Promise<void> {
		// Fire the onWillStartRuntime event.
		const evt: IRuntimeSessionWillStartEvent = {
			session,
			startMode,
			hasConsole: createConsole,
			activate
		};
		this._onWillStartRuntimeEmitter.fire(evt);

		// Attach event handlers to the newly provisioned session.
		this.attachToSession(session, manager, startMode, createConsole, activate);

		try {
			// Attempt to start, or reconnect to, the session.
			await session.start();

			// The session has started. Move it from the starting runtimes to the
			// running runtimes.
			startingSession?.dispose();

			if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
				// Append the new session to the list of existing sessions if it hasn't been added
				this.addSessionToConsoleSessionMap(session);
			} else if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook) {
				if (isNotebookLanguageRuntimeSession(session)) {
					this._logService.info(`Notebook session for ${session.metadata.notebookUri} started: ${session.metadata.sessionId}`);
					this._notebookSessionsByNotebookUri.set(session.metadata.notebookUri, session);
				} else {
					this._logService.error(`Notebook session ${formatLanguageRuntimeSession(session)} ` +
						`does not have a notebook URI.`);
				}
			}

			// Fire the onDidStartRuntime event.
			this._onDidStartRuntimeEmitter.fire(session);

			// Make the newly-started runtime the foreground runtime if it's a console session.
			if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
				// Make this the foreground session if the caller requested to
				// activate it, or if there isn't one already (unless the caller
				// asked it not to).
				if (activate || (!this.foregroundSession && takeForegroundIfEmpty)) {
					this.foregroundSession = session;
				}
			}
		} catch (reason) {
			startingSession?.dispose();

			// Fire the onDidFailStartRuntime event.
			this._onDidFailStartRuntimeEmitter.fire(session);

			this._logService.error(`Starting language runtime failed. Reason: ${reason}`);

			// Rethrow the error.
			throw reason;
		}
	}

	/**
	 * Gets the session manager that manages the runtime with the given runtime ID.
	 *
	 * @param runtime The runtime to get the manager for.
	 * @returns The session manager that manages the runtime.
	 *
	 * Throws an error if no session manager is found for the runtime.
	 */
	private async getManagerForRuntime(runtime: ILanguageRuntimeMetadata): Promise<ILanguageRuntimeSessionManager> {
		// Look for the session manager that manages the runtime.
		for (const manager of this._sessionManagers) {
			if (await manager.managesRuntime(runtime)) {
				return manager;
			}
		}
		throw new Error(`No session manager found for runtime ` +
			`${formatLanguageRuntimeMetadata(runtime)} ` +
			`(${this._sessionManagers.length} managers registered).`);
	}

	/**
	 * Attaches event handlers and registers a freshly created language runtime
	 * session with the service.
	 *
	 * @param session The session to attach.
	 * @param manager The session's manager.
	 * @param startMode The mode in which the session is starting.
	 * @param hasConsole Whether the session has a console.
	 * @param activate Whether to activate/focus the session after it is started.
	 */
	private attachToSession(
		session: ILanguageRuntimeSession,
		manager: ILanguageRuntimeSessionManager,
		startMode: RuntimeStartMode,
		hasConsole: boolean,
		activate: boolean): void {
		// Clean up any previous active session info for this session.
		const oldSession = this._activeSessionsBySessionId.get(session.sessionId);
		if (oldSession) {
			oldSession.dispose();
		}

		// Save the new active session info.
		const activeSession = this._instantiationService.createInstance(ActiveRuntimeSession,
			session,
			manager,
			hasConsole,
		);
		activeSession.startMode = startMode;
		if (startMode === RuntimeStartMode.Reconnecting) {
			// A reconnecting session can still report the state its previous
			// connection ended in (e.g. exited). Tracking starts afresh, so
			// that state is not mistaken for a restart.
			activeSession.state = RuntimeState.Uninitialized;
		}
		this._activeSessionsBySessionId.set(session.sessionId, activeSession);
		this._register(activeSession);
		this._register(activeSession.onDidReceiveRuntimeEvent(evt => {
			this._onDidReceiveRuntimeEventEmitter.fire(evt);
		}));

		// Forward UI client to interested services once it's available
		activeSession.register(activeSession.onUiClientStarted(uiClient => {
			this._onDidStartUiClientEmitter.fire({ sessionId: session.sessionId, uiClient });
		}));

		// Add the onDidChangeRuntimeState event handler.
		activeSession.register(session.onDidChangeRuntimeState(state => {
			// Process the state change.
			switch (state) {
				case RuntimeState.Ready:
					// If the session is a console session, make it the
					// foreground session if it isn't already.
					if (session !== this._foregroundSession &&
						session.metadata.sessionMode === LanguageRuntimeSessionMode.Console &&
						activate) {
						this.foregroundSession = session;
					}

					// Restore the session in the case of a restart.
					if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
						this.addSessionToConsoleSessionMap(session);
					} else if (isNotebookLanguageRuntimeSession(session) &&
						!this._notebookSessionsByNotebookUri.has(session.metadata.notebookUri)) {
						this._notebookSessionsByNotebookUri.set(session.metadata.notebookUri, session);
					}

					// Start the UI client instance once the runtime is fully online.
					activeSession.ensureUiClient().then((clientId) => {
						this._logService.debug(`UI client ${clientId} bound to session ${session.sessionId}`);
					});
					break;

				case RuntimeState.Interrupting:
					this.waitForInterrupt(session);
					break;

				case RuntimeState.Exiting:
					this.waitForShutdown(session);
					break;

				case RuntimeState.Offline:
					this.waitForReconnect(session);
					break;

				case RuntimeState.Starting:
					// If the runtime is restarting (i.e. starting from the exited state,
					// or from a suspended state, which has no exit) or resuming, fire the
					// onWillStartRuntime event and update the start mode so the next UI
					// comm open conveys the correct session context.
					if (activeSession.state === RuntimeState.Exited ||
						activeSession.state === RuntimeState.Restarting ||
						activeSession.state === RuntimeState.Suspended) {
						const startMode = activeSession.state === RuntimeState.Suspended ?
							RuntimeStartMode.Resuming : RuntimeStartMode.Restarting;
						activeSession.startMode = startMode;
						this._onWillStartRuntimeEmitter.fire({
							session,
							startMode,
							hasConsole: !!activeSession.hasConsole,
							activate: false
						});
					}
					break;

				case RuntimeState.Exited:
					this.updateSessionMapsAfterExit(session);
					break;

				case RuntimeState.Suspended:
					if (isNotebookLanguageRuntimeSession(session)) {
						this.deleteOtherSuspendedSessions(session);
					}
					break;

				case RuntimeState.Busy:
					// The session is running code, so refresh the active language
					// usage reported on update checks. This is the earliest reliable
					// "code ran" signal; by now execute() has set the session's
					// lastUsed timestamp.
					this.updateActiveLanguages();
					break;
			}

			// Let listeners know that the runtime state has changed.
			const sessionInfo = this._activeSessionsBySessionId.get(session.sessionId);
			if (!sessionInfo) {
				this._logService.error(
					`Session ${formatLanguageRuntimeSession(session)} is not active.`);
			} else {
				const oldState = sessionInfo.state;
				sessionInfo.state = state;
				this._onDidChangeRuntimeStateEmitter.fire({
					session_id: session.sessionId,
					old_state: oldState,
					new_state: state
				});
			}

			this._updateDisplayRuntimeState(session.sessionId);
		}));

		activeSession.register(session.onDidEndSession(async exit => {
			this.updateSessionMapsAfterExit(session);

			// Note that we need to do the following on the next tick since we
			// need to ensure all the event handlers for the state change we are
			// currently processing have been called (i.e. everyone knows it has
			// exited)
			setTimeout(() => {
				const sessionInfo = this._activeSessionsBySessionId.get(session.sessionId);
				if (!sessionInfo) {
					this._logService.error(
						`Session ${formatLanguageRuntimeSession(session)} is not active.`);
					return;
				}

				// If a session ended because the extension host was
				// disconnected, remember it so we can attempt to reconnect it
				// when the extension host comes back online. Only Browser
				// sessions are skipped: they live entirely in the extension host
				// and cannot be reconnected. Both Workspace and Machine sessions
				// reconnect to a kernel that keeps running (in the supervisor)
				// while the extension host restarts, so both need to be queued
				// here. Machine sessions in particular were previously dropped,
				// leaving the main-thread adapter bound to the dead extension
				// host and a later restart throwing "session handle not found".
				//
				// Don't queue anything once the window is shutting down. The
				// extension host is torn down on quit too, and that emits the
				// same exit reason, but there is no "comes back online" to wait
				// for. Queueing there hands the session to a reconnect that can
				// only fail, and the failure path calls back into code that
				// rewrites the persisted session list from the set of live
				// sessions, which is empty by then.
				if (exit.reason === RuntimeExitReason.ExtensionHost &&
					!this._lifecycleService.willShutdown &&
					session.runtimeMetadata.sessionLocation !==
					LanguageRuntimeSessionLocation.Browser) {
					this._disconnectedSessions.set(session.sessionId, sessionInfo);
				}
			}, 0);
		}));
	}

	/**
	 * Register handler for the `onDidStartUiClient` event and run handler if already started.
	 *
	 * This ensures `handler` is run for both current and future instances of a session's UI client.
	 * The `IDisposable` returned by `handler` is automatically disposed before the next
	 * invocation, ensuring resources tied to a previous UI client are cleaned up on restart.
	 *
	 * @param sessionId The ID of the session to observe.
	 * @param handler Called with started UI clients. The returned `IDisposable` is
	 *   disposed before the next invocation and on outer disposal.
	 * @returns An `IDisposable` to clean up the event handler and the current handler disposable.
	 */
	watchUiClient(sessionId: string, handler: (uiClient: UiClientInstance) => IDisposable | void): IDisposable {
		const store = new DisposableStore();
		let handlerDisposable: IDisposable | undefined;

		// Enforces "one at a time" invariant. Disposes the previous handler before
		// running new one.
		const runHandler = (uiClient: UiClientInstance) => {
			handlerDisposable?.dispose();
			handlerDisposable = handler(uiClient) ?? undefined;
		};

		// Run handler with currently started client, if any
		const currentUiClient = this.getActiveSession(sessionId)?.uiClient;
		if (currentUiClient) {
			runHandler(currentUiClient);
		}

		// Run handler on future instances, e.g. after reconnect
		store.add(this.onDidStartUiClient((event) => {
			if (event.sessionId === sessionId) {
				runHandler(event.uiClient);
			}
		}));

		store.add(toDisposable(() => {
			handlerDisposable?.dispose();
			handlerDisposable = undefined;
		}));

		return store;
	}

	/**
	 * Validate whether a runtime session can be started.
	 *
	 * @param sessionMode The mode of the new session.
	 * @param languageRuntime The metadata of the runtime to start.
	 * @param notebookUri The notebook URI to attach to the session, if any.
	 * @param source The source of the request to start the runtime, if known.
	 * @throws An error if the session cannot be started.
	 * @returns A session ID if a session is already running that matches the request, or undefined.
	 */
	private validateRuntimeSessionStart(
		sessionMode: LanguageRuntimeSessionMode,
		languageRuntime: ILanguageRuntimeMetadata,
		notebookUri: URI | undefined,
		source?: string,
	): string | undefined {
		if (sessionMode === LanguageRuntimeSessionMode.Console) {
			// The current runtime session for the language must complete startup before another
			// session for the same runtime can be requested to start. This is required
			// because sessions that are starting get tracked using a key created from
			// the sessionMode and runtimeId. These fields are not unique enough to handle
			// starting multiple console sessions with the same runtimeId.
			const startingLanguageRuntime = this._startingConsolesByRuntimeId.get(
				languageRuntime.runtimeId);
			if (startingLanguageRuntime) {
				throw new Error(`Session for language runtime ` +
					`${formatLanguageRuntimeMetadata(languageRuntime)} ` +
					`cannot be started because language runtime ` +
					`${formatLanguageRuntimeMetadata(startingLanguageRuntime.runtimeMetadata)} ` +
					`is already starting for the language.` +
					(source ? ` Request source: ${source}` : ``));
			}
		} else if (sessionMode === LanguageRuntimeSessionMode.Notebook) {
			// If no notebook URI is provided, throw an error.
			if (!notebookUri) {
				throw new Error(`A notebook URI must be provided when starting a notebook session.`);
			}

			// If there is already a runtime starting for the notebook, throw an error.
			const startingLanguageRuntime = this._startingNotebooksByNotebookUri.get(notebookUri);
			if (startingLanguageRuntime) {
				throw new Error(`Session for language runtime ` +
					`${formatLanguageRuntimeMetadata(languageRuntime)} ` +
					`cannot be started because language runtime ` +
					`${formatLanguageRuntimeMetadata(startingLanguageRuntime.runtimeMetadata)} ` +
					`is already starting for the notebook ${notebookUri.toString()}.` +
					(source ? ` Request source: ${source}` : ``));
			}

			// If there is already a runtime running for the notebook, throw an error.
			const runningLanguageRuntime = this._notebookSessionsByNotebookUri.get(notebookUri);
			if (runningLanguageRuntime) {
				const metadata = runningLanguageRuntime.runtimeMetadata;
				if (metadata.runtimeId === languageRuntime.runtimeId) {
					// If the runtime that is running is the one we were just asked
					// to start, we're technically in good shape since the runtime
					// is already running!
					return runningLanguageRuntime.sessionId;
				} else {
					throw new Error(`A notebook for ` +
						`${formatLanguageRuntimeMetadata(languageRuntime)} ` +
						`cannot be started because a notebook for ` +
						`${formatLanguageRuntimeMetadata(metadata)} is already running ` +
						`for the URI ${notebookUri.toString()}.` +
						(source ? ` Request source: ${source}` : ``));
				}
			}
		}

		return undefined;
	}

	/**
	 * Registers a start in the starting-session maps.
	 *
	 * @param sessionMode The mode of the session.
	 * @param runtimeMetadata The metadata of the session's runtime.
	 * @param notebookUri The notebook URI attached to the session, if any.
	 * @param joinable False for `requireNewSession` starts, which other
	 * requests never join.
	 * @returns The start's record; dispose it when the start settles.
	 */
	private createStartingSession(
		sessionMode: LanguageRuntimeSessionMode,
		runtimeMetadata: ILanguageRuntimeMetadata,
		notebookUri: URI | undefined,
		joinable: boolean): StartingSession {
		return new StartingSession(
			this._startingSessionMaps, sessionMode, runtimeMetadata, notebookUri, joinable, this._logService);
	}

	/**
	 * Updates the session maps for active consoles/notebooks after a
	 * session exits.
	 *
	 * @param session The session to update.
	 */
	private updateSessionMapsAfterExit(session: ILanguageRuntimeSession) {
		if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
			const runtimeConsoleSessions = this._consoleSessionsByRuntimeId.
				get(session.runtimeMetadata.runtimeId) || [];

			// Filter out the session that is no longer running
			const newRuntimeConsoleSessions = runtimeConsoleSessions.filter(s => s.sessionId !== session.sessionId);

			if (newRuntimeConsoleSessions.length > 0) {
				this._consoleSessionsByRuntimeId.set(session.runtimeMetadata.runtimeId, newRuntimeConsoleSessions);
			} else {
				// Remove the key entirely from the map since there are no sessions for the runtime
				this._consoleSessionsByRuntimeId.delete(session.runtimeMetadata.runtimeId);
			}
		} else if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook) {
			if (session.metadata.notebookUri) {
				this._logService.info(`Notebook session for ${session.metadata.notebookUri} exited.`);
				this._notebookSessionsByNotebookUri.delete(session.metadata.notebookUri);
			} else {
				this._logService.error(`Notebook session ${formatLanguageRuntimeSession(session)} ` +
					`does not have a notebook URI.`);
			}
		}
	}

	/**
	 * Adds a session to the _consoleSessionsByRuntimeId if it hasn't been added
	 *
	 * @param session The session to add.
	 */
	private addSessionToConsoleSessionMap(session: ILanguageRuntimeSession) {
		const runtimeId = session.runtimeMetadata.runtimeId;
		const runtimeSessions = this._consoleSessionsByRuntimeId.get(runtimeId) || [];

		// Has the session already been added?
		const foundSession = runtimeSessions?.some(s => s.sessionId === session.sessionId);

		if (!foundSession) {
			this._consoleSessionsByRuntimeId.set(runtimeId, [...runtimeSessions, session]);
		}
	}

	/**
	 * Waits for the runtime to report that interrupt processing is complete (by
	 * returning to the idle state). If the runtime does not return to the idle
	 * state within 10 seconds, the user is given the option to force-quit the
	 * runtime.
	 *
	 * @param session The runtime to watch.
	 */
	private async waitForInterrupt(session: ILanguageRuntimeSession) {
		const warning = nls.localize('positron.runtimeInterruptTimeoutWarning', "{0} isn't responding to your request to interrupt the command. Do you want to forcefully quit your {1} session? You'll lose any unsaved objects.", session.dynState.sessionName, session.runtimeMetadata.languageName);
		this.awaitStateChange(session,
			[RuntimeState.Idle],
			10,
			warning);
	}

	/**
	 * Waits for the runtime to report that shutdown processing is complete (by
	 * exiting). If the runtime does not shut down within 10 seconds, the user
	 * is given the option to force-quit the runtime.
	 *
	 * @param session The runtime to watch.
	 */
	private async waitForShutdown(session: ILanguageRuntimeSession) {
		const warning = nls.localize('positron.runtimeShutdownTimeoutWarning', "{0} isn't responding to your request to shut down the session. Do you want use a forced quit to end your {1} session? You'll lose any unsaved objects.", session.dynState.sessionName, session.runtimeMetadata.languageName);
		this.awaitStateChange(session,
			[RuntimeState.Exited],
			10,
			warning);
	}

	/**
	 * Waits for the runtime to report that it has reconnected (by returning to
	 * the Ready state). If the runtime does reconnect within 30 seconds, the
	 * user is given the option to force-quit the runtime.
	 *
	 * @param session The runtime to watch.
	 */
	private async waitForReconnect(session: ILanguageRuntimeSession) {
		const warning = nls.localize('positron.runtimeReconnectTimeoutWarning', "{0} has been offline for more than 30 seconds. Do you want to force quit your {1} session? You'll lose any unsaved objects.", session.dynState.sessionName, session.runtimeMetadata.languageName);
		this.awaitStateChange(session,
			[RuntimeState.Ready, RuntimeState.Idle],
			30,
			warning);
	}

	/**
	 * Waits for the session to change one of the target states. If the runtime
	 * does not change to one of the target states within the specified number
	 * of seconds, a warning is displayed with an option to force quit the
	 * runtime.
	 *
	 * @param session The session to watch.
	 * @param targetStates The target state(s) for the runtime to enter.
	 * @param seconds The number of seconds to wait for the runtime to change to the target state.
	 * @param warning The warning to display if the runtime does not change to the target state.
	 */
	private async awaitStateChange(session: ILanguageRuntimeSession,
		targetStates: RuntimeState[],
		seconds: number,
		warning: string) {

		const disposables = new DisposableStore();

		// If we already have a modal prompt waiting for the user to respond,
		// close it since we are about to show a new one.
		if (this._modalWaitPrompt) {
			this._modalWaitPrompt.close(); // Causes onChoice to be called with `false`
			this._modalWaitPrompt = undefined;
		}

		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				// We timed out; reject the promise.
				reject();

				// Show a prompt to the user asking if they want to force quit the runtime.
				this._modalWaitPrompt = this._positronModalDialogsService.showModalDialogPrompt(
					nls.localize('positron.runtimeNotResponding', "{0} is not responding", session.runtimeMetadata.runtimeName),
					warning,
					nls.localize('positron.runtimeForceQuit', "Force Quit"),
					nls.localize('positron.runtimeKeepWaiting', "Wait")
				);

				disposables.add(this._modalWaitPrompt.onChoice((choice) => {
					// If the user chose to force quit the runtime, do so.
					if (choice) {
						session.forceQuit();
					}
					// Regardless of their choice, we are done waiting for a state change.
					this._modalWaitPrompt = undefined;
					disposables.dispose();
				}));
			}, seconds * 1000);

			// Runs when the requested state change was completed.
			const completeStateChange = () => {
				clearTimeout(timer);
				resolve();

				// If we were prompting the user to force quit the runtime,
				// close the prompt ourselves since the runtime is now
				// responding.
				if (this._modalWaitPrompt) {
					this._modalWaitPrompt.close();
					this._modalWaitPrompt = undefined;
				}
				disposables.dispose();
			};

			// Listen for state changes.
			disposables.add(session.onDidChangeRuntimeState(state => {
				if (targetStates.includes(state)) {
					completeStateChange();
				}
			}));

			// Listen for the session to end. This should be treated as an exit
			// for the purposes of waiting for the session to exit.
			disposables.add(session.onDidEndSession(() => {
				if (targetStates.includes(RuntimeState.Exited)) {
					completeStateChange();
				}
			}));

			// `deleteSession()` can remove a session whose runtime never exited.
			// Stop waiting for a state change once there is nothing left to watch.
			disposables.add(this.onDidDeleteRuntimeSession(sessionId => {
				if (sessionId === session.sessionId) {
					completeStateChange();
				}
			}));

			// Ensure the timer's cleared.
			disposables.add(toDisposable(() => clearTimeout(timer)));
		});
	}

	private generateNewSessionId(metadata: ILanguageRuntimeMetadata, isNotebook: boolean | undefined): string {
		// Generate a random session ID. We use fairly short IDs to make them more readable.
		const id = `${metadata.languageId}-${isNotebook ? 'notebook-' : ''}${Math.random().toString(16).slice(2, 10)}`;

		// Since the IDs are short, there's a chance of collision. If we have a collision, try again.
		if (this._activeSessionsBySessionId.has(id)) {
			return this.generateNewSessionId(metadata, isNotebook);
		}

		return id;
	}

	private async scheduleUpdateActiveLanguages(delay = 60 * 60 * 1000): Promise<IDisposable> {
		const updateLanguagesDisposable = disposableTimeout(() => {
			this.updateActiveLanguages();

			// Schedule the next update with default delay after the first update during service startup
			this.scheduleUpdateActiveLanguages();
		}, delay);

		this._register(updateLanguagesDisposable);
		return updateLanguagesDisposable;
	}

	public updateActiveLanguages(): void {
		const languages = new Set<string>();
		this._activeSessionsBySessionId.forEach(activeSession => {
			// get the beginning of the day in UTC so that usage is the same 24-hour period across time zones
			const startUTC = new Date(Date.now()).setUTCHours(0, 0, 0, 0);
			const lastUsed = activeSession.session.lastUsed;

			// only update the active languages if the session was used today
			if (lastUsed > startUTC && activeSession.session.getRuntimeState() !== RuntimeState.Exited) {
				languages.add(activeSession.session.runtimeMetadata.languageId);
			}
		});
		const sorted = [...languages].sort();
		// Skip the push if nothing changed since last time. The key includes the
		// UTC day so a long-running session re-reports after crossing midnight.
		const key = `${toUtcDay(Date.now())}|${sorted.join(',')}`;
		if (key === this._lastReportedLanguagesKey) {
			return;
		}
		this._lastReportedLanguagesKey = key;
		this._updateService.updateActiveLanguages(sorted);
	}

	/**
	 * Updates the URI of a notebook session to maintain session continuity when
	 * a notebook is saved under a new URI.
	 *
	 * This is a crucial operation during the Untitled → Saved file transition, as it:
	 * 1. Preserves all runtime state (variables, execution context, kernel connections)
	 * 2. Updates internal mappings to reflect the new URI
	 * 3. Notifies dependent components about the change (via the onDidUpdateNotebookSessionUri event)
	 *
	 * The implementation carefully orders operations to maintain state consistency even if
	 * an error occurs during the update process.
	 *
	 * @param oldUri The original URI of the notebook (typically an untitled:// URI)
	 * @param newUri The new URI of the notebook (typically a file:// URI after saving)
	 * @param options The session's Quarto notebook URI for the new document, if it has one.
	 * @returns The session ID of the updated session, or undefined if no update occurred
	 */
	async updateNotebookSessionUri(oldUri: URI, newUri: URI, options?: IUpdateNotebookSessionUriOptions): Promise<string | undefined> {

		// Find the session associated with the old URI
		const session = this._notebookSessionsByNotebookUri.get(oldUri);

		if (!session) {
			// No matching session found for the provided oldUri
			// Why logging as debug: This is an expected case when notebooks don't have sessions yet
			this._logService.debug(`No notebook session found for URI: ${oldUri.toString()}`);
			return undefined;
		}

		// Check if session is in a valid state for URI reassignment
		// Why: We can't reassign a terminated session as it's no longer active and would cause
		// users to think they have a working session when they don't
		if (session.getRuntimeState() === RuntimeState.Exited) {
			this._logService.warn('Cannot update URI for terminated session', {
				sessionId: session.sessionId,
				oldUri: oldUri.toString()
			});
			return undefined;
		}

		// Remember the session ID and old working directory for return value
		const sessionId = session.sessionId;
		const oldQuartoNotebookUri = session.metadata.quartoNotebookUri;
		const oldStartReason = session.metadata.startReason;
		try {
			// Operations are performed in a specific order to maintain atomic-like behavior
			// The ordering ensures that even if interrupted between steps, the system won't lose
			// track of the session completely.

			// 1. First add the new mapping to ensure we don't lose the session
			// Why: This makes the session accessible via the new URI immediately,
			// so even if the next steps fail, the session is still accessible via some URI
			this._notebookSessionsByNotebookUri.set(newUri, session);

			// 2. Then update the session's notebook URI in its dynamic state
			// Why: This ensures the session's internal references are consistent
			// with our mapping, which helps debugging and ensures session properties
			// reflect current reality
			session.dynState.currentNotebookUri = newUri;
			session.metadata.notebookUri = newUri;
			if (options?.quartoNotebookUri) {
				session.metadata.quartoNotebookUri = options.quartoNotebookUri;
			}
			// The start reason names the notebook, so describe it again with the
			// new file name. Sessions saved before start reason IDs keep their text.
			if (session.metadata.startReasonId) {
				session.metadata.startReason = describeSessionStartReason(
					{ id: session.metadata.startReasonId, requestingExtensionId: session.metadata.requestingExtensionId },
					session.runtimeMetadata,
					newUri);
			}

			// 3. Finally remove the old mapping - we do this last because it's
			// the most likely to fail if ResourceMap has internal inconsistency
			// Why last: If we deleted first and then failed to add the new mapping,
			// we'd lose the session entirely
			this._notebookSessionsByNotebookUri.delete(oldUri);

			// Log success for debugging
			this._logService.debug(`Successfully updated notebook session URI: ${oldUri.toString()} → ${newUri.toString()}`);

			// Tell the supervisor, so a suspended session is found by its new URI.
			this.saveSessionMetadata(sessionId, session.metadata);

			// Notify listeners that the URI has been updated
			// Why: Components like the variables view need to update their UI
			// to show the new filename instead of "Untitled-1", and any code that tracks
			// notebook URIs needs to update its references
			this._onDidUpdateNotebookSessionUriEmitter.fire({
				sessionId,
				oldUri,
				newUri
			});
		} catch (error) {
			// If anything went wrong, attempt to restore the old state manually
			this._logService.error('Failed to update notebook session URI', error);

			// Manual restoration in reverse order to maintain consistency

			// 1. Try to restore old mapping if it was deleted
			// Why: If we got as far as deleting the old mapping, we need to restore it
			// so the session can still be found via the original URI
			if (!this._notebookSessionsByNotebookUri.has(oldUri)) {
				this._notebookSessionsByNotebookUri.set(oldUri, session);
			}

			// 2. Clean up possibly invalid new mapping
			// Why: We only delete the new mapping if it points to our session
			// This avoids accidentally deleting a valid mapping that might have been
			// created by another operation
			if (this._notebookSessionsByNotebookUri.get(newUri) === session) {
				this._notebookSessionsByNotebookUri.delete(newUri);
			}

			// 3. Restore original URI and working directory in session state if needed
			// Why: Keep the session's internal state consistent with our mappings
			if (isEqual(session.dynState.currentNotebookUri, newUri)) {
				session.dynState.currentNotebookUri = oldUri;
			}
			if (isEqual(session.metadata.notebookUri, newUri)) {
				session.metadata.notebookUri = oldUri;
			}
			if (options?.quartoNotebookUri && isEqual(session.metadata.quartoNotebookUri, options.quartoNotebookUri)) {
				session.metadata.quartoNotebookUri = oldQuartoNotebookUri;
			}
			session.metadata.startReason = oldStartReason;

			return undefined;
		}

		// Tell the session itself, so a language client that selects cells by
		// URI follows the document. This runs after the mapping is committed,
		// so a failure here cannot roll it back, and it is not awaited: the
		// session restarts its language client, which can take seconds, and
		// callers await this method before saving the file.
		try {
			session.updateNotebookUri?.(newUri, session.metadata.quartoNotebookUri);
		} catch (error) {
			this._logService.error('Failed to tell the session about its new notebook URI', error);
		}

		return sessionId;
	}
}

registerSingleton(IRuntimeSessionService, RuntimeSessionService, InstantiationType.Eager);

/**
 * Wait for a session to change to one of the target states.
 *
 * @param activeSession The session to watch.
 * @param targetStates The target states for the session to enter.
 * @param seconds The number of seconds to wait for the session to change to the target state
 * 	before timing out.
 * @returns A promise that resolves when the session enters one of the target states, or rejects
 *  after a timeout.
 */
function awaitStateChange(
	activeSession: ActiveRuntimeSession,
	targetStates: RuntimeState[],
	seconds: number,
): Promise<void> {
	const { session } = activeSession;
	return new Promise<void>((resolve, reject) => {
		const disposables = activeSession.register(new DisposableStore());

		// Reject after a timeout.
		disposables.add(disposableTimeout(() => {
			disposables.dispose();
			const formattedTargetStates = targetStates.map(s => `'${s}'`).join(' or ');
			reject(new Error(`Timed out waiting for runtime ` +
				`${formatLanguageRuntimeSession(session)} to be ${formattedTargetStates}.`));
		}, seconds * 1000));

		// Listen for state changes.
		disposables.add(session.onDidChangeRuntimeState((state) => {
			if (targetStates.includes(state)) {
				disposables.dispose();
				resolve();
			}
		}));

		// Listen for the session to end. This should be treated as an exit
		// for the purposes of waiting for the session to exit.
		if (targetStates.includes(RuntimeState.Exited)) {
			disposables.add(session.onDidEndSession(() => {
				disposables.dispose();
				resolve();
			}));
		}
	});
}

/**
 * Checks whether a session is for a notebook.
 * @param session The session to check
 */
export function isNotebookLanguageRuntimeSession(session: ILanguageRuntimeSession): session is INotebookLanguageRuntimeSession {
	return isNotebookRuntimeSessionMetadata(session.metadata);
}

/**
 * Checks whether a session's metadata is for a notebook session.
 * @param metadata The session metadata to check
 */
export function isNotebookRuntimeSessionMetadata(metadata: IRuntimeSessionMetadata): metadata is INotebookRuntimeSessionMetadata {
	return metadata.notebookUri !== undefined &&
		metadata.sessionMode === LanguageRuntimeSessionMode.Notebook;
}
