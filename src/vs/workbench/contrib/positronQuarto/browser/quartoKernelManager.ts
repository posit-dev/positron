/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { DeferredPromise, raceCancellation, raceTimeout } from '../../../../base/common/async.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { toAction } from '../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationHandle, INotificationService, NotificationPriority, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { localize } from '../../../../nls.js';
import {
	ILanguageRuntimeSession,
	IRuntimeSessionService,
	RuntimeStartMode,
	SessionStartReasonId,
} from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { FORCE_QUIT_GRACE_MS } from '../../../services/runtimeSession/common/runtimeSession.js';
import { IRuntimeStartupService } from '../../../services/runtimeStartup/common/runtimeStartupService.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionMode, RuntimeExitReason, RuntimeStartupPhase, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { IQuartoDocumentModelService } from './quartoDocumentModelService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IUntitledTextEditorService } from '../../../services/untitled/common/untitledTextEditorService.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { POSITRON_QUARTO_INLINE_OUTPUT_KEY, QUARTO_INLINE_OUTPUT_ENABLED_KEY, affectsQuartoConfig, isQuartoOrRmdFile, usingQuartoInlineOutput } from '../common/positronQuartoConfig.js';
import { IQuartoOutputCacheService } from '../common/quartoExecutionTypes.js';
import { quartoNotebookUri } from '../common/quartoVirtualNotebookTypes.js';

export const IQuartoKernelManager = createDecorator<IQuartoKernelManager>('quartoKernelManager');

/**
 * Kernel state for a Quarto document.
 */
export enum QuartoKernelState {
	/** No kernel started */
	None = 'none',
	/** Kernel is starting */
	Starting = 'starting',
	/** Kernel is ready */
	Ready = 'ready',
	/** Kernel is busy executing code */
	Busy = 'busy',
	/** Kernel failed to start or crashed */
	Error = 'error',
	/** Kernel is shutting down */
	ShuttingDown = 'shuttingDown',
	/** Kernel is saving its state so that it can be suspended */
	Suspending = 'suspending',
	/** Kernel's state is saved and its process has exited; it can be resumed */
	Suspended = 'suspended',
}

/**
 * Event emitted when kernel state changes.
 */
export interface QuartoKernelStateChangeEvent {
	readonly documentUri: URI;
	readonly oldState: QuartoKernelState;
	readonly newState: QuartoKernelState;
	readonly session?: ILanguageRuntimeSession;
}

/**
 * Interface for managing kernel sessions for Quarto documents.
 */
export interface IQuartoKernelManager {
	readonly _serviceBrand: undefined;

	/**
	 * Event fired when kernel state changes for a document.
	 */
	readonly onDidChangeKernelState: Event<QuartoKernelStateChangeEvent>;

	/**
	 * Get or start a kernel session for a qmd document.
	 * @param documentUri The URI of the Quarto document.
	 * @param token Optional cancellation token.
	 * @returns The session, or undefined if startup failed or was cancelled.
	 */
	ensureKernelForDocument(documentUri: URI, token?: CancellationToken, options?: { silent?: boolean }): Promise<ILanguageRuntimeSession | undefined>;

	/**
	 * Get existing session without starting.
	 */
	getSessionForDocument(documentUri: URI): ILanguageRuntimeSession | undefined;

	/**
	 * Get the current kernel state for a document.
	 */
	getKernelState(documentUri: URI): QuartoKernelState;

	/**
	 * Whether a session ran for the document and has since ended, by shutdown
	 * or on its own, while the document stayed open. Cleared when a new kernel
	 * starts for the document or the document is closed.
	 */
	hasEndedSession(documentUri: URI): boolean;

	/**
	 * Shutdown kernel for a document.
	 */
	shutdownKernelForDocument(documentUri: URI): Promise<void>;

	/**
	 * Restart kernel for a document.
	 */
	restartKernelForDocument(documentUri: URI, token?: CancellationToken): Promise<ILanguageRuntimeSession | undefined>;

	/**
	 * Interrupt the kernel for a document.
	 */
	interruptKernelForDocument(documentUri: URI): void;

	/**
	 * Change the kernel for a document. Shuts down any existing session
	 * and starts a new one with the specified runtime.
	 * The choice is persisted so it will be used on subsequent opens.
	 * Does nothing when the document's running kernel already uses the
	 * runtime, unless a kernel change is in progress.
	 */
	changeKernelForDocument(documentUri: URI, runtimeId: string): Promise<ILanguageRuntimeSession | undefined>;

	/**
	 * Get the runtime that would be used to start a kernel for the document,
	 * without starting one. Returns the persisted per-document binding when it
	 * still matches the document's language, otherwise the preferred runtime
	 * for that language. Synchronous and best-effort: relies on the document's
	 * text model being loaded in a visible editor, and returns undefined when
	 * the language or a matching runtime can't yet be determined.
	 */
	getPreferredRuntimeForDocument(documentUri: URI): ILanguageRuntimeMetadata | undefined;

	/**
	 * Get the primary language for a document.
	 */
	getDocumentLanguage(documentUri: URI): Promise<string | undefined>;
}

/**
 * Internal tracking info for a document's kernel session.
 */
interface DocumentKernelInfo {
	session: ILanguageRuntimeSession | undefined;
	state: QuartoKernelState;
	language: string | undefined;
	disposables: DisposableStore;
	startupCancellation: CancellationTokenSource | undefined;
}

/**
 * A session that did not end within the shutdown grace period while the
 * document's kernel was being changed. The session stays tracked for the
 * document until it ends.
 */
interface PendingSessionEnd {
	/** Resolves true when the session ends, false when it cannot be stopped. */
	readonly ended: Promise<boolean>;

	/**
	 * Shows the wait notification, again if it was shown before: the user
	 * can hide it without closing it.
	 */
	reveal(): void;

	/** Sets the runtime that starts once the session ends, if any. */
	setTarget(runtime: ILanguageRuntimeMetadata | undefined): void;

	/** Stops waiting, as if the session could not be stopped. */
	cancel(): void;
}

/**
 * A kernel change that is waiting for the document's old session to end.
 */
interface PendingKernelChange {
	readonly cancellation: CancellationTokenSource;
	readonly result: Promise<ILanguageRuntimeSession | undefined>;
}

/** Storage key for persisted kernel selections. */
const STORAGE_KEY_KERNEL_BINDINGS = 'positronQuarto.kernelBindings';

/**
 * Implementation of the Quarto kernel manager.
 * Manages kernel sessions for Quarto documents, one session per document.
 */
export class QuartoKernelManager extends Disposable implements IQuartoKernelManager {
	declare readonly _serviceBrand: undefined;

	private readonly _documentKernels = new ResourceMap<DocumentKernelInfo>();

	/** Open documents whose session ran and has ended. See hasEndedSession. */
	private readonly _documentsWithEndedSession = new ResourceSet();

	/** Persisted runtime selections keyed by document URI string. */
	private readonly _kernelBindings = new Map<string, string>();

	/**
	 * Untitled documents whose kernel followed a Save As, mapped to the saved
	 * URI, until the untitled editor closes.
	 */
	private readonly _savedAsTargets = new ResourceMap<URI>();

	/** Old sessions still shutting down after a kernel change, by document. */
	private readonly _pendingSessionEnds = new ResourceMap<PendingSessionEnd>();

	/** Kernel changes waiting for the old session to end, by document. */
	private readonly _pendingKernelChanges = new ResourceMap<PendingKernelChange>();

	/**
	 * Calls to ensureKernelForDocument in progress, by document, so that
	 * calls made close together start one kernel.
	 */
	private readonly _ensuresInFlight = new ResourceMap<{
		readonly result: Promise<ILanguageRuntimeSession | undefined>;
		readonly token: CancellationToken | undefined;
	}>();

	/** Whether runtime startup has reached Complete in this window. */
	private _runtimeStartupCompleted = false;

	/** Pending cleanup timeouts, tracked so they can be cancelled on dispose */
	private readonly _pendingCleanupTimeouts = new Set<ReturnType<typeof setTimeout>>();

	private readonly _onDidChangeKernelState = this._register(new Emitter<QuartoKernelStateChangeEvent>());
	readonly onDidChangeKernelState = this._onDidChangeKernelState.event;

	constructor(
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@IRuntimeStartupService private readonly _runtimeStartupService: IRuntimeStartupService,
		@ILanguageRuntimeService private readonly _languageRuntimeService: ILanguageRuntimeService,
		@IQuartoDocumentModelService private readonly _quartoDocumentModelService: IQuartoDocumentModelService,
		@IEditorService private readonly _editorService: IEditorService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IQuartoOutputCacheService private readonly _cacheService: IQuartoOutputCacheService,
		@IUntitledTextEditorService private readonly _untitledTextEditorService: IUntitledTextEditorService,
	) {
		super();

		// Restore persisted kernel bindings
		try {
			const data = JSON.parse(this._storageService.get(STORAGE_KEY_KERNEL_BINDINGS, StorageScope.WORKSPACE, '{}'));
			for (const [key, value] of Object.entries(data)) {
				if (typeof value === 'string') {
					this._kernelBindings.set(key, value);
				}
			}
		} catch (e) {
			this._logService.warn('[QuartoKernelManager] Failed to parse persisted kernel bindings: ', e);
		}

		// Clean up sessions when documents are closed
		this._register(this._editorService.onDidCloseEditor(e => {
			const uri = e.editor.resource;
			if (!uri) {
				return;
			}
			// Check by extension OR if we're tracking it; an untitled document
			// ("Untitled-1") has no extension to check.
			if (isQuartoOrRmdFile(uri.path) || this._documentKernels.has(uri)) {
				this._shutdownKernelIfClosed(uri);
			}
			// The kernel of an untitled document that was saved now belongs to
			// the saved file. A normal Save As opens that file in place of the
			// untitled editor, but closing a dirty untitled tab with "Save" does
			// not, so the kernel must go if no editor shows the saved file.
			const target = this._savedAsTargets.get(uri);
			if (target) {
				this._savedAsTargets.delete(uri);
				this._shutdownKernelIfClosed(target);
			}
		}));

		// Follow an untitled document to the file it is saved as.
		this._register(this._untitledTextEditorService.onDidSave(e => this._followSaveAs(e.source, e.target)));

		// Shutdown all kernels when feature is disabled
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (affectsQuartoConfig(e, QUARTO_INLINE_OUTPUT_ENABLED_KEY, POSITRON_QUARTO_INLINE_OUTPUT_KEY)) {
				const enabled = usingQuartoInlineOutput(this._configurationService);
				if (!enabled) {
					this._shutdownAllKernels();
				}
			}
		}));

		// Listen for runtime sessions starting (e.g., after window reload/restore)
		// This allows us to adopt sessions that were restored by the runtime session service
		this._register(this._runtimeSessionService.onDidStartRuntime(session => {
			const notebookUri = session.metadata.notebookUri;
			// A Quarto session carries its hidden notebook URI; that covers
			// untitled documents, whose URI has no extension to test.
			if (notebookUri && (session.metadata.quartoNotebookUri !== undefined || this._documentKernels.has(notebookUri))) {
				if (notebookUri.scheme === 'untitled' && this._editorService.findEditors(notebookUri).length === 0) {
					return;
				}
				// Check if we're already tracking this session
				const existing = this._documentKernels.get(notebookUri);
				if (!existing || (!existing.session && !existing.startupCancellation)) {
					this._logService.debug(`[QuartoKernelManager] Session started for Quarto document, adopting: ${notebookUri.toString()}`);
					// Fire and forget - we don't need to wait for adoption to complete
					this._tryAdoptExistingSession(notebookUri).catch(e => {
						this._logService.warn(`[QuartoKernelManager] Failed to adopt session: ${e}`);
					});
				}
			}
		}));
	}

	/**
	 * Shutdown all kernel sessions.
	 * Called when the feature flag is disabled.
	 */
	private async _shutdownAllKernels(): Promise<void> {
		this._logService.debug('[QuartoKernelManager] Shutting down all kernels (feature disabled)');

		const shutdownPromises: Promise<void>[] = [];
		for (const [uri] of this._documentKernels) {
			shutdownPromises.push(this.shutdownKernelForDocument(uri));
		}

		await Promise.allSettled(shutdownPromises);
	}

	/**
	 * Shut down a document's kernel after a short delay, unless an editor
	 * shows the document by then. The delay lets an editor tab move between
	 * groups without losing its kernel.
	 *
	 * A suspended session keeps its saved state, to resume when the document
	 * opens again; shutting it down would delete it. An untitled document can't
	 * open again, so its session is shut down in any state.
	 *
	 * @param documentUri The URI of the document whose editor closed.
	 */
	private _shutdownKernelIfClosed(documentUri: URI): void {
		const handle = setTimeout(async () => {
			this._pendingCleanupTimeouts.delete(handle);
			const stillOpen = this._editorService.findEditors(documentUri).length > 0;
			if (!stillOpen) {
				this._logService.debug(`[QuartoKernelManager] Document closed, cleaning up: ${documentUri.toString()}`);
				const info = this._documentKernels.get(documentUri);
				const state = info?.session?.getRuntimeState();
				if (info && documentUri.scheme !== Schemas.untitled &&
					(state === RuntimeState.Suspended || state === RuntimeState.Suspending)) {
					this._releaseDocumentKernel(documentUri, info);
				} else {
					await this.shutdownKernelForDocument(documentUri);
				}
				this._documentsWithEndedSession.delete(documentUri);
			}
		}, 100);
		this._pendingCleanupTimeouts.add(handle);
	}

	/**
	 * Adopt a session and set up tracking for it.
	 * This is the common logic shared by sync and async adoption paths.
	 */
	private _adoptSession(documentUri: URI, session: ILanguageRuntimeSession): ILanguageRuntimeSession | undefined {
		// Callers may ask about any active editor. A plain notebook's session
		// belongs to the notebook kernel service, which decides when it ends.
		if (!session.metadata.quartoNotebookUri) {
			return undefined;
		}

		// Check if the session is in a usable state
		const state = session.getRuntimeState();
		if (state === RuntimeState.Exited || state === RuntimeState.Uninitialized) {
			return undefined;
		}

		this._logService.debug(`[QuartoKernelManager] Adopting existing session for ${documentUri.toString()}`);

		// Stop listening to a tracked session that this one replaces, such as
		// an exited session.
		const previous = this._documentKernels.get(documentUri);
		if (previous && previous.session !== session) {
			previous.disposables.dispose();
		}

		// Create tracking info for this session
		const info: DocumentKernelInfo = {
			session: session,
			state: this._runtimeStateToKernelState(state),
			language: session.runtimeMetadata.languageId,
			disposables: new DisposableStore(),
			startupCancellation: undefined,
		};

		this._documentKernels.set(documentUri, info);

		// Set up session event listeners
		this._setupSessionListeners(documentUri, session, info);

		// Fire state change event so UI components update
		this._onDidChangeKernelState.fire({
			documentUri,
			oldState: QuartoKernelState.None,
			newState: info.state,
			session: session,
		});

		return session;
	}

	/**
	 * Try to adopt an existing session using direct URI lookup only (sync).
	 * This is a fast path for getSessionForDocument and getKernelState.
	 */
	private _tryAdoptExistingSessionSync(documentUri: URI): ILanguageRuntimeSession | undefined {
		const existingSession = this._runtimeSessionService.getNotebookSessionForNotebookUri(documentUri);
		if (!existingSession) {
			return undefined;
		}
		return this._adoptSession(documentUri, existingSession);
	}

	/**
	 * Try to adopt an existing session from the runtime session service (async).
	 * This handles the case where a session was started before a window reload
	 * and we need to reconnect to it.
	 *
	 * For untitled documents, the URI may change after a window reload
	 * (e.g., "untitled:Untitled-1" -> "untitled:Untitled-2"). In this case,
	 * we search for any untitled Quarto session using content hash matching.
	 *
	 * @param documentUri The URI of the Quarto document.
	 * @returns The adopted session, or undefined if no existing session was found.
	 */
	private async _tryAdoptExistingSession(documentUri: URI): Promise<ILanguageRuntimeSession | undefined> {
		// First try direct URI lookup (fast path)
		let existingSession: ILanguageRuntimeSession | undefined =
			this._runtimeSessionService.getNotebookSessionForNotebookUri(documentUri);

		// If not found and this is an untitled document, search using content hash matching
		// This handles the case where the untitled URI changed after window reload
		if (!existingSession && documentUri.scheme === 'untitled') {
			const untitledQuartoSession = await this._findUntitledQuartoSession(documentUri);
			if (untitledQuartoSession) {
				existingSession = untitledQuartoSession;
			}
		}

		if (!existingSession) {
			return undefined;
		}

		return this._adoptSession(documentUri, existingSession);
	}

	/**
	 * Convert a RuntimeState to a QuartoKernelState.
	 */
	private _runtimeStateToKernelState(runtimeState: RuntimeState): QuartoKernelState {
		switch (runtimeState) {
			case RuntimeState.Uninitialized:
			case RuntimeState.Initializing:
			case RuntimeState.Starting:
				return QuartoKernelState.Starting;
			case RuntimeState.Ready:
			case RuntimeState.Idle:
				return QuartoKernelState.Ready;
			case RuntimeState.Busy:
				return QuartoKernelState.Busy;
			case RuntimeState.Exiting:
			case RuntimeState.Offline:
			case RuntimeState.Interrupting:
			case RuntimeState.Restarting:
				return QuartoKernelState.ShuttingDown;
			case RuntimeState.Exited:
				return QuartoKernelState.None;
			case RuntimeState.Suspending:
				return QuartoKernelState.Suspending;
			case RuntimeState.Suspended:
				return QuartoKernelState.Suspended;
			default:
				return QuartoKernelState.None;
		}
	}

	/**
	 * Find an existing untitled Quarto session that may belong to a document
	 * whose URI changed after window reload.
	 *
	 * After a window reload, an untitled document may get a different URI
	 * (e.g., "untitled:Untitled-1" -> "untitled:Untitled-2").
	 * This method searches all active sessions for an untitled Quarto session
	 * and updates its URI mapping if found.
	 *
	 * When multiple untitled Quarto sessions exist, we use content hash matching
	 * to determine which session belongs to this document by comparing the
	 * document's cell content hashes against cached outputs.
	 *
	 * @param newDocumentUri The new URI of the untitled document
	 * @returns The session if found and updated, undefined otherwise
	 */
	private async _findUntitledQuartoSession(newDocumentUri: URI): Promise<ILanguageRuntimeSession | undefined> {
		// Get all active sessions
		const activeSessions = this._runtimeSessionService.getActiveSessions();

		// A session another document uses is NOT orphaned
		const trackedSessionIds = new Set<string>();
		for (const [, info] of this._documentKernels) {
			if (info.session) {
				trackedSessionIds.add(info.session.sessionId);
			}
		}

		// Filter for orphaned untitled Quarto notebook sessions
		const untitledQuartoSessions = activeSessions.filter(activeSession => {
			const session = activeSession.session;
			const notebookUri = session.metadata.notebookUri;

			// Must be a Quarto session for an untitled document
			return (
				session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook &&
				notebookUri &&
				notebookUri.scheme === 'untitled' &&
				session.metadata.quartoNotebookUri !== undefined &&
				!trackedSessionIds.has(session.sessionId) &&
				this._editorService.findEditors(notebookUri).length === 0
			);
		});

		if (untitledQuartoSessions.length === 0) {
			return undefined;
		}

		// Get the document's primary language for initial filtering
		const documentLanguage = this._getDocumentLanguageSync(newDocumentUri);
		if (!documentLanguage) {
			this._logService.warn('[QuartoKernelManager] Could not determine document language for matching');
			return undefined;
		}

		// Filter by language first (quick filter)
		const matchingSessions = untitledQuartoSessions.filter(
			activeSession => activeSession.session.runtimeMetadata.languageId === documentLanguage
		);

		if (matchingSessions.length === 0) {
			this._logService.warn(
				`[QuartoKernelManager] No sessions match language ${documentLanguage}`
			);
			return undefined;
		}

		if (matchingSessions.length === 1) {
			this._logService.debug(
				`[QuartoKernelManager] Matched session by language (${documentLanguage}) ` +
				`for ${newDocumentUri.toString()}`
			);
			return this._adoptUntitledSession(matchingSessions[0].session, newDocumentUri);
		}

		// Multiple sessions with the same language - use content hash matching
		this._logService.debug(
			`[QuartoKernelManager] Found ${matchingSessions.length} ${documentLanguage} sessions, ` +
			`using content hash matching`
		);

		// Get the current document's content hashes
		const documentContentHashes = this._getDocumentContentHashes(newDocumentUri);
		if (documentContentHashes.length === 0) {
			this._logService.warn('[QuartoKernelManager] No content hashes available for document');
			return undefined;
		}

		// Try to match each session's cached outputs to this document's content
		for (const activeSession of matchingSessions) {
			const session = activeSession.session;
			const oldUri = session.metadata.notebookUri!;

			// Load the cache for the session's old URI
			const cachedDoc = await this._cacheService.loadCache(oldUri);
			if (!cachedDoc || cachedDoc.cells.length === 0) {
				continue;
			}

			// Check if the cached content hashes match the current document
			const cachedHashes = cachedDoc.cells.map(cell => cell.contentHash);
			const matchCount = documentContentHashes.filter(hash => cachedHashes.includes(hash)).length;

			if (matchCount > 0) {
				this._logService.debug(
					`[QuartoKernelManager] Matched session by content hash (${matchCount} matching cells) ` +
					`for ${newDocumentUri.toString()}`
				);
				return this._adoptUntitledSession(session, newDocumentUri);
			}
		}

		this._logService.warn(
			`[QuartoKernelManager] Could not match any of ${matchingSessions.length} sessions ` +
			`to document ${newDocumentUri.toString()} by content hash`
		);
		return undefined;
	}

	/**
	 * Get content hashes for all cells in a document.
	 */
	private _getDocumentContentHashes(documentUri: URI): string[] {
		const textModel = this._getTextModelSync(documentUri);
		if (!textModel) {
			return [];
		}

		const quartoModel = this._quartoDocumentModelService.getModel(textModel);
		return quartoModel.cells.map(cell => cell.contentHash);
	}

	/**
	 * Adopt an untitled session by updating its URI mapping.
	 */
	private _adoptUntitledSession(session: ILanguageRuntimeSession, newDocumentUri: URI): ILanguageRuntimeSession {
		const oldUri = session.metadata.notebookUri!;

		this._logService.debug(
			`[QuartoKernelManager] Adopting untitled Quarto session, updating URI ` +
			`${oldUri.toString()} -> ${newDocumentUri.toString()}`
		);

		// Point the session, and its hidden notebook URI, at the new document so
		// future lookups work correctly
		this._runtimeSessionService.updateNotebookSessionUri(oldUri, newDocumentUri, {
			quartoNotebookUri: quartoNotebookUri(newDocumentUri),
		});

		return session;
	}

	/**
	 * Move a document's kernel from its untitled URI to the URI it was saved as,
	 * the way a notebook's session follows a Save As.
	 */
	private _followSaveAs(source: URI, target: URI): void {
		const info = this._documentKernels.get(source);
		const session = info?.session;
		if (!info || !session ||
			(info.state !== QuartoKernelState.Ready && info.state !== QuartoKernelState.Busy && info.state !== QuartoKernelState.Suspended) ||
			!isQuartoOrRmdFile(target.path) ||
			this._documentKernels.has(target) ||
			this._runtimeSessionService.getNotebookSessionForNotebookUri(target)) {
			return;
		}

		this._logService.debug(`[QuartoKernelManager] Following Save As: ${source.toString()} -> ${target.toString()}`);

		// Report the untitled document as having no kernel before it goes away
		const state = info.state;
		this._onDidChangeKernelState.fire({ documentUri: source, oldState: state, newState: QuartoKernelState.None, session: undefined });
		this._documentKernels.delete(source);
		this._documentKernels.set(target, info);

		// The session listeners close over the document URI, so bind them again
		info.disposables.clear();
		this._setupSessionListeners(target, session, info);

		const binding = this._kernelBindings.get(source.toString());
		if (binding) {
			this._kernelBindings.delete(source.toString());
			this._kernelBindings.set(target.toString(), binding);
			this._persistKernelBindings();
		}

		this._adoptUntitledSession(session, target);
		this._savedAsTargets.set(source, target);

		this._onDidChangeKernelState.fire({
			documentUri: target,
			oldState: QuartoKernelState.None,
			newState: state,
			session,
		});
	}

	/**
	 * Get the primary language for a document (synchronous).
	 */
	private _getDocumentLanguageSync(documentUri: URI): string | undefined {
		const textModel = this._getTextModelSync(documentUri);
		if (!textModel) {
			return undefined;
		}

		const quartoModel = this._quartoDocumentModelService.getModel(textModel);
		return quartoModel.primaryLanguage;
	}

	/**
	 * Try to get a text model synchronously.
	 */
	private _getTextModelSync(documentUri: URI): ITextModel | undefined {
		// Check if any editor has this model
		for (const editor of this._editorService.visibleTextEditorControls) {
			const model = editor.getModel();
			if (model && 'uri' in model && (model as ITextModel).uri.toString() === documentUri.toString()) {
				return model as ITextModel;
			}
		}
		return undefined;
	}

	async ensureKernelForDocument(
		documentUri: URI,
		token?: CancellationToken,
		options?: { silent?: boolean }
	): Promise<ILanguageRuntimeSession | undefined> {
		// Show why the call waits, if an old session is still shutting down.
		this._pendingSessionEnds.get(documentUri)?.reveal();

		// Join a call already in progress, so that two calls made close
		// together (for example, while runtime startup completes) do not both
		// start a kernel.
		const inFlight = this._ensuresInFlight.get(documentUri);
		if (inFlight) {
			const session = await raceCancellation(inFlight.result, token ?? CancellationToken.None);
			if (session || token?.isCancellationRequested || !inFlight.token?.isCancellationRequested) {
				return session;
			}
			// The joined call was cancelled, but this one was not.
			return this.ensureKernelForDocument(documentUri, token, options);
		}

		const entry = { result: this._ensureKernel(documentUri, token, options), token };
		this._ensuresInFlight.set(documentUri, entry);
		try {
			return await entry.result;
		} finally {
			if (this._ensuresInFlight.get(documentUri) === entry) {
				this._ensuresInFlight.delete(documentUri);
			}
		}
	}

	/**
	 * The work of ensureKernelForDocument, for one call at a time per
	 * document.
	 */
	private async _ensureKernel(
		documentUri: URI,
		token: CancellationToken | undefined,
		options: { silent?: boolean } | undefined
	): Promise<ILanguageRuntimeSession | undefined> {
		// An old session that is still shutting down holds the document's
		// notebook URI, so nothing can start until it ends. Use the kernel the
		// pending change starts, if any.
		let pendingChange = this._pendingKernelChanges.get(documentUri);
		while (pendingChange) {
			const changeToken = pendingChange.cancellation.token;
			const changed = await raceCancellation(pendingChange.result, token ?? CancellationToken.None);
			if (changed || token?.isCancellationRequested) {
				return changed;
			}
			// A change that did not start its kernel has told the user why;
			// starting the kernel again would fail the same way.
			if (!changeToken.isCancellationRequested) {
				return undefined;
			}
			// A newer change, or a shutdown, cancelled this change.
			const next = this._pendingKernelChanges.get(documentUri);
			pendingChange = next !== pendingChange ? next : undefined;
		}
		const pendingEnd = this._pendingSessionEnds.get(documentUri);
		if (pendingEnd) {
			await raceCancellation(pendingEnd.ended, token ?? CancellationToken.None);
		}
		if (token?.isCancellationRequested) {
			return undefined;
		}

		// Check for existing session in our tracking
		const existing = this._documentKernels.get(documentUri);
		if (existing?.session) {
			const state = existing.session.getRuntimeState();
			// Return existing session if it's usable
			if (state !== RuntimeState.Exited && state !== RuntimeState.Uninitialized) {
				return this._resumeIfSuspended(existing.session);
			}
		}

		// Check if we're already starting
		if (existing?.state === QuartoKernelState.Starting) {
			this._logService.debug(`[QuartoKernelManager] Already starting kernel for ${documentUri.toString()}`);
			// Wait for the existing startup to complete
			return this._waitForKernelReady(documentUri, token);
		}

		if (!await this._waitForRuntimeStartup(token)) {
			return undefined;
		}

		// Check for existing session from runtime session service (e.g., after window reload)
		// This is async because it may need to search for untitled sessions by content hash
		const adoptedSession = await this._tryAdoptExistingSession(documentUri);
		if (adoptedSession) {
			const state = adoptedSession.getRuntimeState();
			if (state !== RuntimeState.Exited && state !== RuntimeState.Uninitialized) {
				return this._resumeIfSuspended(adoptedSession);
			}
		}

		return this._startKernelOrShowError(documentUri, token, undefined, options);
	}

	/**
	 * Resumes a suspended session; other sessions are returned as they are.
	 */
	private async _resumeIfSuspended(session: ILanguageRuntimeSession): Promise<ILanguageRuntimeSession> {
		if (session.getRuntimeState() === RuntimeState.Suspended) {
			await this._runtimeSessionService.resumeSession(session.sessionId);
		}
		return session;
	}

	getSessionForDocument(documentUri: URI): ILanguageRuntimeSession | undefined {
		// First check our tracked sessions
		const tracked = this._documentKernels.get(documentUri)?.session;
		if (tracked) {
			return tracked;
		}

		// Try fast sync lookup (direct URI match)
		const existingSession = this._tryAdoptExistingSessionSync(documentUri);
		return existingSession;
	}

	hasEndedSession(documentUri: URI): boolean {
		return this._documentsWithEndedSession.has(documentUri);
	}

	getKernelState(documentUri: URI): QuartoKernelState {
		// First check our tracked sessions
		const tracked = this._documentKernels.get(documentUri);
		if (tracked) {
			return tracked.state;
		}

		// Try fast sync lookup (direct URI match)
		const existingSession = this._tryAdoptExistingSessionSync(documentUri);
		if (existingSession) {
			// We just adopted the session, get the state from our tracking
			return this._documentKernels.get(documentUri)?.state ?? QuartoKernelState.None;
		}

		return QuartoKernelState.None;
	}

	/**
	 * Shut down the kernel for a document, logging any errors.
	 *
	 * @param documentUri The URI of the document whose kernel should be shut down.
	 */
	async shutdownKernelForDocument(documentUri: URI): Promise<void> {
		try {
			await this.tryShutdownKernelForDocument(documentUri);
		} catch (error) {
			this._logService.error(`[QuartoKernelManager] Failed to shut down kernel for ${documentUri.toString()}:`, error);
		}
	}

	/**
	 * Try to shut down the kernel for a document, throwing any errors to the caller.
	 *
	 * If a kernel change is waiting for the document's old session to end,
	 * this cancels the change and waits for that session instead.
	 *
	 * @param documentUri The URI of the document whose kernel should be shut down.
	 *
	 * @returns A promise that resolves when the kernel has been shut down, or
	 * rejects if an error occurs during shutdown.
	 */
	async tryShutdownKernelForDocument(documentUri: URI): Promise<void> {
		const pendingEnd = this._pendingSessionEnds.get(documentUri);
		if (pendingEnd) {
			this._pendingKernelChanges.get(documentUri)?.cancellation.cancel();
			pendingEnd.setTarget(undefined);
			if (!await pendingEnd.ended) {
				throw new Error(`The kernel for ${documentUri.toString()} did not shut down.`);
			}
			return;
		}
		await this._shutdownKernel(documentUri, false);
	}

	/**
	 * Shut down the kernel for a document.
	 *
	 * @param documentUri The URI of the document whose kernel should be shut down.
	 * @param keepLiveSession Whether to keep tracking a session that is still
	 * running when the shutdown fails, so the caller can wait for it to end.
	 */
	private async _shutdownKernel(documentUri: URI, keepLiveSession: boolean): Promise<void> {
		const info = this._documentKernels.get(documentUri);
		if (!info) {
			return;
		}

		// Cancel any pending startup
		if (info.startupCancellation) {
			info.startupCancellation.cancel();
			info.startupCancellation.dispose();
			info.startupCancellation = undefined;
		}

		// Update state
		this._setKernelState(documentUri, QuartoKernelState.ShuttingDown);

		try {
			// Use the runtime session service to shut down the notebook session
			// so the associated console instance (if any) is also cleaned up.
			await this._runtimeSessionService.shutdownNotebookSession(
				documentUri,
				RuntimeExitReason.Shutdown,
				'Quarto kernel shutdown',
			);
		} catch (error) {
			// The session listener clears `info.session` when the session
			// ends, so a session that is still set has not ended.
			if (!keepLiveSession || !info.session) {
				this._releaseDocumentKernel(documentUri, info);
			}
			throw error;
		}
		this._releaseDocumentKernel(documentUri, info);
	}

	/**
	 * Stop tracking a document's kernel, without shutting down its session.
	 */
	private _releaseDocumentKernel(documentUri: URI, info: DocumentKernelInfo): void {
		// Dispose of listeners, then fire the state-change event while the
		// _documentKernels entry is still present, then delete the entry.
		// _setKernelState must run before _documentKernels.delete so that the
		// state change event fires.
		info.disposables.dispose();
		if (this._documentKernels.get(documentUri) !== info) {
			return;
		}
		if (info.session) {
			this._documentsWithEndedSession.add(documentUri);
		}
		this._setKernelState(documentUri, QuartoKernelState.None);
		this._documentKernels.delete(documentUri);
	}

	async restartKernelForDocument(
		documentUri: URI,
		token?: CancellationToken
	): Promise<ILanguageRuntimeSession | undefined> {
		// The old session of a kernel change is shutting down; use the new one.
		if (this._pendingSessionEnds.has(documentUri)) {
			return this.ensureKernelForDocument(documentUri, token);
		}

		const info = this._documentKernels.get(documentUri);
		if (info?.session) {
			const sessionId = info.session.sessionId;
			this._logService.debug(`[QuartoKernelManager] Restarting kernel for ${documentUri.toString()}`);
			const restarted = await this._runtimeSessionService.restartSession(sessionId, 'Quarto kernel restart');
			if (!restarted) {
				// The session did not restart: either the user declined to
				// interrupt it, or another session took over the document's
				// notebook while it was exited. Use whichever session is usable.
				return this.ensureKernelForDocument(documentUri, token);
			}
			return info.session;
		}

		// No existing session, start a new one
		return this.ensureKernelForDocument(documentUri, token);
	}

	interruptKernelForDocument(documentUri: URI): void {
		const info = this._documentKernels.get(documentUri);
		if (info?.session) {
			info.session.interrupt();
		}
	}

	async changeKernelForDocument(
		documentUri: URI,
		runtimeId: string
	): Promise<ILanguageRuntimeSession | undefined> {
		await this._waitForRuntimeStartup();

		// Find the runtime metadata for the requested runtime
		const runtime = this._languageRuntimeService.registeredRuntimes
			.find(r => r.runtimeId === runtimeId);
		if (!runtime) {
			this._logService.warn(`[QuartoKernelManager] Runtime not found: ${runtimeId}`);
			return undefined;
		}

		// During a kernel change, the old session is still the document's
		// session, but picking its runtime asks for a new kernel of it.
		const current = this._documentKernels.get(documentUri)?.session;
		const currentState = current?.getRuntimeState();
		if (current?.runtimeMetadata.runtimeId === runtimeId &&
			currentState !== RuntimeState.Exited && currentState !== RuntimeState.Uninitialized &&
			!this._pendingKernelChanges.has(documentUri) &&
			!this._pendingSessionEnds.has(documentUri)) {
			return current;
		}

		// Persist the selection now that we've validated the runtime exists
		this._kernelBindings.set(documentUri.toString(), runtimeId);
		this._persistKernelBindings();

		// A newer change replaces one that is still waiting for the old session.
		this._pendingKernelChanges.get(documentUri)?.cancellation.cancel();
		const cancellation = new CancellationTokenSource();
		const result = this._changeKernel(documentUri, runtime, cancellation.token);
		const change: PendingKernelChange = { cancellation, result };
		this._pendingKernelChanges.set(documentUri, change);
		try {
			return await result;
		} finally {
			if (this._pendingKernelChanges.get(documentUri) === change) {
				this._pendingKernelChanges.delete(documentUri);
			}
			cancellation.dispose();
		}
	}

	/**
	 * Stop the document's kernel, then start the given runtime.
	 *
	 * An old session that does not end within the shutdown grace period is
	 * waited for, because it holds the document's notebook URI until it ends
	 * and a new kernel cannot start before then. How long a kernel takes to
	 * exit depends on its cleanup and the hardware, so the wait offers a
	 * forced quit instead of a longer timeout.
	 */
	private async _changeKernel(
		documentUri: URI,
		runtime: ILanguageRuntimeMetadata,
		token: CancellationToken
	): Promise<ILanguageRuntimeSession | undefined> {
		if (!await this._stopKernelForChange(documentUri, runtime)) {
			return undefined;
		}
		if (token.isCancellationRequested) {
			this._logService.debug(`[QuartoKernelManager] Kernel change cancelled for ${documentUri.toString()}`);
			return undefined;
		}
		return this._startKernelOrShowError(documentUri, token, runtime);
	}

	/**
	 * Stop the document's kernel before a kernel change.
	 *
	 * @returns Whether the new kernel can start: false when the old session
	 * could not be stopped.
	 */
	private async _stopKernelForChange(documentUri: URI, runtime: ILanguageRuntimeMetadata): Promise<boolean> {
		// An earlier change is already waiting for the old session.
		const pendingEnd = this._pendingSessionEnds.get(documentUri);
		if (pendingEnd) {
			pendingEnd.setTarget(runtime);
			pendingEnd.reveal();
			return pendingEnd.ended;
		}

		const info = this._documentKernels.get(documentUri);
		const oldSession = info?.session;
		try {
			await this._shutdownKernel(documentUri, true);
			return true;
		} catch (error) {
			// Wait only for a session that is exiting: one that did not
			// finish within the shutdown grace period. After other errors,
			// such as a lost connection to the kernel, the session may never
			// end.
			const isTracked = info && oldSession && info.session === oldSession &&
				this._documentKernels.get(documentUri) === info;
			const oldState = oldSession?.getRuntimeState();
			if (info && oldSession && isTracked &&
				(oldState === RuntimeState.Exiting || oldState === RuntimeState.Exited)) {
				this._logService.info(
					`[QuartoKernelManager] ${oldSession.runtimeMetadata.runtimeName} did not shut down in time ` +
					`for ${documentUri.toString()}; waiting for it to exit: ${toErrorMessage(error)}`);
				return this._waitForSessionEnd(documentUri, info, oldSession, runtime).ended;
			}

			// The old session ended as the shutdown gave up waiting for it.
			if (oldSession && !info?.session) {
				this._logService.debug(`[QuartoKernelManager] ${oldSession.runtimeMetadata.runtimeName} ended as its shutdown timed out for ${documentUri.toString()}`);
				return true;
			}

			// Warn but continue so that the user can still switch to the new
			// kernel.
			if (info && isTracked) {
				this._releaseDocumentKernel(documentUri, info);
			}
			this._logService.error(`[QuartoKernelManager] Failed to shut down existing kernel for ${documentUri.toString()}:`, error);
			this._showShutdownFailed(oldSession, runtime, error);
			return true;
		}
	}

	/**
	 * Wait for an old session that did not shut down in time to end.
	 *
	 * The wait shows a notification with a Force Quit action only when the
	 * user runs a cell or changes the kernel again. Until then, the session
	 * service's own prompt to force quit a session that does not exit covers
	 * the wait. That prompt shows once, so the notification is still needed
	 * after the user picks Wait there.
	 *
	 * @param documentUri The document the session belongs to.
	 * @param info The document's kernel info, which stays tracked until the
	 * session ends.
	 * @param session The session to wait for.
	 * @param initialTarget The runtime that starts once the session ends.
	 */
	private _waitForSessionEnd(
		documentUri: URI,
		info: DocumentKernelInfo,
		session: ILanguageRuntimeSession,
		initialTarget: ILanguageRuntimeMetadata
	): PendingSessionEnd {
		const disposables = new DisposableStore();
		const ended = new DeferredPromise<boolean>();
		let notification: INotificationHandle | undefined;
		let forceQuitting = false;
		let target: ILanguageRuntimeMetadata | undefined = initialTarget;

		const message = () => target
			? localize(
				'positron.quartoKernel.waitingForShutdown',
				"Waiting for {0} to shut down before starting {1}.",
				session.runtimeMetadata.runtimeName,
				target.runtimeName
			)
			: localize(
				'positron.quartoKernel.waitingForShutdownOnly',
				"Waiting for {0} to shut down.",
				session.runtimeMetadata.runtimeName
			);

		// Wait for the end event, not the Exited state: the session keeps the
		// notebook URI until the end event.
		disposables.add(session.onDidEndSession(() => ended.complete(true)));

		const forceQuit = async () => {
			if (forceQuitting || ended.isSettled) {
				return;
			}
			forceQuitting = true;
			try {
				// An exited session is ending already; do not force it.
				if (session.getRuntimeState() !== RuntimeState.Exited) {
					await session.forceQuit();
				}
				const didEnd = await raceTimeout(ended.p, FORCE_QUIT_GRACE_MS);
				if (!didEnd && !ended.isSettled) {
					throw new Error(`${session.runtimeMetadata.runtimeName} did not exit after a forced quit.`);
				}
			} catch (error) {
				this._logService.error(`[QuartoKernelManager] Failed to force quit ${session.sessionId}:`, error);
				this._showShutdownFailed(session, target, error);
				ended.complete(false);
			}
		};

		const reveal = () => {
			if (ended.isSettled) {
				return;
			}
			// Hiding a notification with progress, as opening the
			// notification center does, does not close it. Close it and show
			// it again so that it is on screen.
			const shown = notification;
			notification = undefined;
			shown?.close();
			// The user just asked for something that waits, so show the
			// notification even in Do Not Disturb mode.
			const handle = this._notificationService.notify({
				severity: Severity.Info,
				message: message(),
				priority: NotificationPriority.URGENT,
				progress: { infinite: true },
				actions: {
					primary: [
						toAction({
							id: 'quartoKernel.forceQuit',
							label: localize('positron.quartoKernel.forceQuit', "Force Quit"),
							run: () => forceQuit(),
						})
					]
				}
			});
			notification = handle;
			disposables.add(Event.once(handle.onDidClose)(() => {
				if (notification === handle) {
					notification = undefined;
				}
			}));
		};

		// Clean up before anything waiting on the session goes on.
		// deleteSession removes the session service's entry for the
		// document's notebook URI whichever session holds it, so a delete
		// after the new kernel registers would remove the new kernel's entry.
		const cleanedUp = ended.p.then(async didEnd => {
			notification?.close();
			disposables.dispose();
			if (didEnd) {
				this._releaseDocumentKernel(documentUri, info);

				// Remove the exited session, as a completed shutdown does, so
				// that its console instance (if any) is cleaned up too.
				try {
					await this._runtimeSessionService.deleteSession(session.sessionId);
				} catch (error) {
					this._logService.debug(`[QuartoKernelManager] Could not delete session ${session.sessionId}: ${toErrorMessage(error)}`);
				}
			}
			if (this._pendingSessionEnds.get(documentUri) === pending) {
				this._pendingSessionEnds.delete(documentUri);
			}
			return didEnd;
		});

		const pending: PendingSessionEnd = {
			ended: cleanedUp,
			reveal,
			setTarget: runtime => {
				target = runtime;
				notification?.updateMessage(message());
			},
			cancel: () => {
				notification?.close();
				disposables.dispose();
				ended.complete(false);
			},
		};
		this._pendingSessionEnds.set(documentUri, pending);

		return pending;
	}

	/**
	 * Warn that the old kernel did not shut down.
	 *
	 * @param runtime The runtime the kernel change was switching to, if a
	 * change is still in progress.
	 */
	private _showShutdownFailed(
		oldSession: ILanguageRuntimeSession | undefined,
		runtime: ILanguageRuntimeMetadata | undefined,
		error: unknown
	): void {
		const oldName = oldSession?.runtimeMetadata.runtimeName ??
			localize('positron.quartoKernel.previousKernel', "the previous kernel");
		this._notificationService.warn(runtime
			? localize(
				'quartoKernel.shutdownFailed',
				"Failed to shut down {0} while switching to {1}: {2}",
				oldName,
				runtime.runtimeName,
				toErrorMessage(error)
			)
			: localize(
				'positron.quartoKernel.shutdownFailedNoChange',
				"Failed to shut down {0}: {1}",
				oldName,
				toErrorMessage(error)
			)
		);
	}

	getPreferredRuntimeForDocument(documentUri: URI): ILanguageRuntimeMetadata | undefined {
		// If a kernel is already running for the document, that runtime is what
		// would be used, so report it directly.
		const runningRuntime = this._documentKernels.get(documentUri)?.session?.runtimeMetadata;
		if (runningRuntime) {
			return runningRuntime;
		}

		const language = this._getDocumentLanguageSync(documentUri);
		if (!language) {
			return undefined;
		}

		return this._resolveRuntimeForLanguage(documentUri, language);
	}

	async getDocumentLanguage(documentUri: URI): Promise<string | undefined> {
		return this._getDocumentLanguage(documentUri);
	}

	/**
	 * Resolve which runtime should be used for a document with the given primary
	 * language: the persisted per-document binding when it still matches the
	 * language, otherwise the preferred runtime for that language. Does not
	 * mutate any state.
	 */
	private _resolveRuntimeForLanguage(documentUri: URI, language: string): ILanguageRuntimeMetadata | undefined {
		const persistedRuntimeId = this._kernelBindings.get(documentUri.toString());
		if (persistedRuntimeId) {
			const persisted = this._languageRuntimeService.registeredRuntimes
				.find(r => r.runtimeId === persistedRuntimeId && r.languageId === language);
			if (persisted) {
				return persisted;
			}
		}
		return this._runtimeStartupService.getPreferredRuntime(language);
	}

	/**
	 * Persist kernel bindings to workspace storage.
	 */
	private _persistKernelBindings(): void {
		this._storageService.store(
			STORAGE_KEY_KERNEL_BINDINGS,
			JSON.stringify(Object.fromEntries(this._kernelBindings)),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE
		);
	}

	/**
	 * Wait for runtime startup to complete. Until then, a start can fail
	 * because the extension host has not registered its session manager for
	 * a runtime loaded from the discovery cache, and a session for the
	 * document may still be restoring.
	 *
	 * In an untrusted workspace, startup stays at `AwaitingTrust` until the
	 * user trusts the workspace. Do not wait there: the start fails with an
	 * error that tells the user the workspace is not trusted.
	 *
	 * Only the first startup is waited for. Rediscovering runtimes later
	 * moves the phase back to `Discovering` for a full scan, but the session
	 * managers are registered by then.
	 * @returns false if the token was cancelled while waiting.
	 */
	private async _waitForRuntimeStartup(token?: CancellationToken): Promise<boolean> {
		const isSettled = (phase: RuntimeStartupPhase) => {
			if (phase === RuntimeStartupPhase.Complete) {
				this._runtimeStartupCompleted = true;
			}
			return this._runtimeStartupCompleted ||
				phase === RuntimeStartupPhase.Complete || phase === RuntimeStartupPhase.AwaitingTrust;
		};
		if (isSettled(this._languageRuntimeService.startupPhase)) {
			return true;
		}
		this._logService.debug('[QuartoKernelManager] Waiting for runtime startup to complete');
		const disposables = new DisposableStore();
		try {
			await new Promise<void>(resolve => {
				disposables.add(this._languageRuntimeService.onDidChangeRuntimeStartupPhase(phase => {
					if (isSettled(phase)) {
						resolve();
					}
				}));
				if (token) {
					disposables.add(token.onCancellationRequested(() => resolve()));
				}
			});
		} finally {
			disposables.dispose();
		}
		return !token?.isCancellationRequested;
	}

	/**
	 * Start a kernel, and show an error notification if it fails to start.
	 * A failed start is not retried: a kernel that fails once, such as one
	 * that times out during its handshake, usually fails again. The
	 * notification offers a Retry action instead.
	 */
	private async _startKernelOrShowError(
		documentUri: URI,
		token?: CancellationToken,
		runtimeOverride?: ILanguageRuntimeMetadata,
		options?: { silent?: boolean }
	): Promise<ILanguageRuntimeSession | undefined> {
		if (token?.isCancellationRequested) {
			this._logService.debug(`[QuartoKernelManager] Kernel startup cancelled for ${documentUri.toString()}`);
			return undefined;
		}

		try {
			return await this._startKernel(documentUri, token, runtimeOverride, options);
		} catch (error) {
			this._logService.warn(
				`[QuartoKernelManager] Kernel start failed for ${documentUri.toString()}:`,
				error
			);
			this._setKernelState(documentUri, QuartoKernelState.Error);
			this._showKernelStartError(documentUri, error);
			return undefined;
		}
	}

	/**
	 * Start a kernel session for a document.
	 * @param runtimeOverride If provided, use this runtime instead of the preferred one.
	 */
	private async _startKernel(
		documentUri: URI,
		token?: CancellationToken,
		runtimeOverride?: ILanguageRuntimeMetadata,
		options?: { silent?: boolean }
	): Promise<ILanguageRuntimeSession | undefined> {
		// Initialize or get document info
		let info = this._documentKernels.get(documentUri);
		if (!info) {
			info = {
				session: undefined,
				state: QuartoKernelState.None,
				language: undefined,
				disposables: new DisposableStore(),
				startupCancellation: undefined,
			};
			this._documentKernels.set(documentUri, info);
		}

		// Create a cancellation token source that combines the provided token with our own
		const cts = new CancellationTokenSource(token);
		info.startupCancellation = cts;

		// Update state to starting
		this._setKernelState(documentUri, QuartoKernelState.Starting);

		try {
			// Get the document's language from the Quarto document model
			const language = await this._getDocumentLanguage(documentUri);
			if (!language) {
				if (options?.silent) {
					// Auto-start: silently reset to None so blank documents
					// don't show an error badge or a warning toast.
					this._logService.debug(`[QuartoKernelManager] Could not determine language for ${documentUri.toString()}, skipping silent auto-start`);
					this._setKernelState(documentUri, QuartoKernelState.None);
				} else {
					this._logService.warn(`[QuartoKernelManager] Could not determine language for ${documentUri.toString()}`);
					this._setKernelState(documentUri, QuartoKernelState.Error);
					this._notificationService.warn(
						localize('quartoKernel.noLanguage', "Could not determine language for Quarto document. Ensure the document has code cells with a language specified.")
					);
				}
				return undefined;
			}

			if (cts.token.isCancellationRequested) {
				return undefined;
			}

			info.language = language;
			this._logService.debug(`[QuartoKernelManager] Starting ${language} kernel for ${documentUri.toString()}`);

			// Determine which runtime to use:
			// 1. Explicit override (from changeKernelForDocument)
			// 2. Persisted binding for this document
			// 3. Preferred runtime for the language
			let runtime: ILanguageRuntimeMetadata | undefined = runtimeOverride;
			if (!runtime) {
				// Clear a stale persisted binding that no longer matches the
				// current language so we don't keep it around; resolution then
				// falls back to the preferred runtime.
				const persistedRuntimeId = this._kernelBindings.get(documentUri.toString());
				if (persistedRuntimeId && !this._languageRuntimeService.registeredRuntimes
					.some(r => r.runtimeId === persistedRuntimeId && r.languageId === language)) {
					this._kernelBindings.delete(documentUri.toString());
					this._persistKernelBindings();
				}
				runtime = this._resolveRuntimeForLanguage(documentUri, language);
			}
			if (!runtime) {
				this._logService.warn(`[QuartoKernelManager] No runtime found for language: ${language}`);
				this._setKernelState(documentUri, QuartoKernelState.Error);
				this._notificationService.warn(
					localize('quartoKernel.noRuntime', "No {0} runtime is available. Please install an interpreter for {0}.", language)
				);
				return undefined;
			}

			if (cts.token.isCancellationRequested) {
				return undefined;
			}

			// Use the filename (with extension) as the session name. Untitled
			// Quarto URIs don't include the .qmd extension, so append it here.
			let fileName = documentUri.path.split('/').pop() ?? '';
			if (!isQuartoOrRmdFile(fileName)) {
				fileName = `${fileName}.qmd`;
			}
			const sessionName = fileName;
			const sessionId = await this._runtimeSessionService.startNewRuntimeSession(
				runtime.runtimeId,
				sessionName,
				LanguageRuntimeSessionMode.Notebook, // Use Notebook mode for Quarto documents
				documentUri,
				{ id: SessionStartReasonId.QuartoInlineOutput },
				RuntimeStartMode.Starting,
				false, // don't activate in console
				// The extensions select and claim this notebook's cells, so they
				// are told its URI rather than deriving it from `documentUri`.
				{ quartoNotebookUri: quartoNotebookUri(documentUri) }
			);

			if (cts.token.isCancellationRequested) {
				// Cancel the session that was just started
				const session = this._runtimeSessionService.getSession(sessionId);
				if (session) {
					await session.shutdown();
				}
				return undefined;
			}

			const session = this._runtimeSessionService.getSession(sessionId);
			if (!session) {
				throw new Error('Session was created but could not be retrieved');
			}

			info.session = session;

			// Drop the listeners of a session this one replaces, such as an
			// exited session.
			info.disposables.clear();
			this._setupSessionListeners(documentUri, session, info);

			// Wait for session to be ready
			await this._waitForSessionReady(session, cts.token);

			if (cts.token.isCancellationRequested) {
				await session.shutdown();
				return undefined;
			}

			this._setKernelState(documentUri, QuartoKernelState.Ready);
			this._logService.debug(`[QuartoKernelManager] Kernel ready for ${documentUri.toString()}`);

			return session;
		} catch (error) {
			if (cts.token.isCancellationRequested) {
				return undefined;
			}
			throw error;
		} finally {
			// Only clear the cancellation source if it's still the current one
			if (info.startupCancellation === cts) {
				info.startupCancellation = undefined;
			}
			cts.dispose();
		}
	}

	/**
	 * Set up listeners for session events.
	 */
	private _setupSessionListeners(
		documentUri: URI,
		session: ILanguageRuntimeSession,
		info: DocumentKernelInfo
	): void {
		// Listen for state changes
		info.disposables.add(session.onDidChangeRuntimeState(state => {
			this._handleSessionStateChange(documentUri, state, info);
		}));

		// Listen for session end
		info.disposables.add(session.onDidEndSession(() => {
			this._logService.debug(`[QuartoKernelManager] Session ended for ${documentUri.toString()}`);
			info.session = undefined;
			this._documentsWithEndedSession.add(documentUri);
			this._setKernelState(documentUri, QuartoKernelState.None);
		}));
	}

	/**
	 * Handle runtime state changes from the session.
	 */
	private _handleSessionStateChange(
		documentUri: URI,
		runtimeState: RuntimeState,
		info: DocumentKernelInfo
	): void {
		let kernelState: QuartoKernelState;

		switch (runtimeState) {
			case RuntimeState.Uninitialized:
			case RuntimeState.Initializing:
			case RuntimeState.Starting:
				kernelState = QuartoKernelState.Starting;
				break;
			case RuntimeState.Ready:
			case RuntimeState.Idle:
				kernelState = QuartoKernelState.Ready;
				break;
			case RuntimeState.Busy:
				kernelState = QuartoKernelState.Busy;
				break;
			case RuntimeState.Exiting:
			case RuntimeState.Offline:
			case RuntimeState.Interrupting:
			case RuntimeState.Restarting:
				kernelState = QuartoKernelState.ShuttingDown;
				break;
			case RuntimeState.Exited:
				kernelState = QuartoKernelState.None;
				break;
			case RuntimeState.Suspending:
				kernelState = QuartoKernelState.Suspending;
				break;
			case RuntimeState.Suspended:
				kernelState = QuartoKernelState.Suspended;
				break;
			default:
				kernelState = info.state;
		}

		if (kernelState !== info.state) {
			this._setKernelState(documentUri, kernelState);
		}
	}

	/**
	 * Wait for a session to become ready.
	 */
	private _waitForSessionReady(
		session: ILanguageRuntimeSession,
		token: CancellationToken
	): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const state = session.getRuntimeState();

			// Already ready
			if (state === RuntimeState.Ready || state === RuntimeState.Idle) {
				resolve();
				return;
			}

			// Already failed
			if (state === RuntimeState.Exited || state === RuntimeState.Offline) {
				reject(new Error('Session exited before becoming ready'));
				return;
			}

			const disposables = new DisposableStore();

			// Listen for state changes
			disposables.add(session.onDidChangeRuntimeState(newState => {
				if (newState === RuntimeState.Ready || newState === RuntimeState.Idle) {
					disposables.dispose();
					resolve();
				} else if (newState === RuntimeState.Exited || newState === RuntimeState.Offline) {
					disposables.dispose();
					reject(new Error('Session exited before becoming ready'));
				}
			}));

			// Listen for startup completion
			disposables.add(session.onDidCompleteStartup(() => {
				disposables.dispose();
				resolve();
			}));

			// Listen for startup failure
			disposables.add(session.onDidEncounterStartupFailure(failure => {
				disposables.dispose();
				reject(new Error(failure.message));
			}));

			// Handle cancellation
			disposables.add(token.onCancellationRequested(() => {
				disposables.dispose();
				reject(new Error('Kernel startup cancelled'));
			}));
		});
	}

	/**
	 * Wait for an existing kernel startup to complete.
	 */
	private async _waitForKernelReady(
		documentUri: URI,
		token?: CancellationToken
	): Promise<ILanguageRuntimeSession | undefined> {
		return new Promise<ILanguageRuntimeSession | undefined>((resolve) => {
			const checkState = () => {
				const info = this._documentKernels.get(documentUri);
				if (!info || info.state === QuartoKernelState.None || info.state === QuartoKernelState.Error) {
					resolve(undefined);
					return true;
				}
				if (info.state === QuartoKernelState.Ready || info.state === QuartoKernelState.Busy) {
					resolve(info.session);
					return true;
				}
				return false;
			};

			// Check immediately
			if (checkState()) {
				return;
			}

			// Listen for state changes
			const disposable = this.onDidChangeKernelState(e => {
				if (e.documentUri.toString() === documentUri.toString()) {
					if (checkState()) {
						disposable.dispose();
					}
				}
			});

			// Handle cancellation
			if (token) {
				token.onCancellationRequested(() => {
					disposable.dispose();
					resolve(undefined);
				});
			}
		});
	}

	/**
	 * Get the primary language for a Quarto document.
	 */
	private async _getDocumentLanguage(documentUri: URI): Promise<string | undefined> {
		// Find the text model for the document
		const editors = this._editorService.findEditors(documentUri);
		if (editors.length === 0) {
			return undefined;
		}

		// Try to get the text model from the editor input
		const editorInput = editors[0];
		const model = await editorInput.editor.resolve();
		if (!model || !('textEditorModel' in model)) {
			return undefined;
		}

		const textModel = model.textEditorModel as ITextModel;
		if (!textModel) {
			return undefined;
		}

		// Get the Quarto document model which parses the document
		const quartoModel = this._quartoDocumentModelService.getModel(textModel);
		return quartoModel.primaryLanguage;
	}

	/**
	 * Update kernel state and fire change event.
	 */
	private _setKernelState(documentUri: URI, newState: QuartoKernelState): void {
		const info = this._documentKernels.get(documentUri);
		const oldState = info?.state ?? QuartoKernelState.None;

		if (oldState === newState) {
			return;
		}

		if (info) {
			info.state = newState;
		}
		if (newState === QuartoKernelState.Starting) {
			this._documentsWithEndedSession.delete(documentUri);
		}

		this._logService.trace(`[QuartoKernelManager] State change for ${documentUri.toString()}: ${oldState} -> ${newState}`);

		this._onDidChangeKernelState.fire({
			documentUri,
			oldState,
			newState,
			session: info?.session,
		});
	}

	/**
	 * Show an error notification for kernel startup failure.
	 * @param error The value the start rejected with. This is not always an
	 * `Error`: a failed start from the extension host rejects with the bare
	 * message string.
	 */
	private _showKernelStartError(documentUri: URI, error: unknown): void {
		const fileName = documentUri.path.split('/').pop();
		const message = toErrorMessage(error);

		this._notificationService.notify({
			severity: Severity.Error,
			message: localize(
				'quartoKernel.startFailed',
				"Failed to start kernel for '{0}': {1}",
				fileName,
				message
			),
			actions: {
				primary: [
					toAction({
						id: 'quartoKernel.retry',
						label: localize('quartoKernel.retry', "Retry"),
						run: () => this.ensureKernelForDocument(documentUri),
					})
				]
			}
		});
	}

	override dispose(): void {
		// Cancel all pending cleanup timeouts
		for (const handle of this._pendingCleanupTimeouts) {
			clearTimeout(handle);
		}
		this._pendingCleanupTimeouts.clear();

		// Stop waiting for old sessions and cancel the changes waiting on them
		for (const [, change] of this._pendingKernelChanges) {
			change.cancellation.cancel();
		}
		for (const [, pendingEnd] of this._pendingSessionEnds) {
			pendingEnd.cancel();
		}

		// Shutdown all sessions
		for (const [, info] of this._documentKernels) {
			info.startupCancellation?.cancel();
			info.startupCancellation?.dispose();
			info.disposables.dispose();
			if (info.session) {
				Promise.resolve(info.session.shutdown()).catch((e: unknown) => {
					this._logService.warn(`[QuartoKernelManager] Error during disposal: ${e}`);
				});
			}
		}
		this._documentKernels.clear();
		super.dispose();
	}
}
