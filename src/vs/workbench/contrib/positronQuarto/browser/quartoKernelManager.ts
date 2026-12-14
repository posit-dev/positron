/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { Action } from '../../../../base/common/actions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { localize } from '../../../../nls.js';
import {
	ILanguageRuntimeSession,
	IRuntimeSessionService,
	RuntimeStartMode,
	SessionStartReasonId,
} from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeStartupService } from '../../../services/runtimeStartup/common/runtimeStartupService.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionMode, RuntimeExitReason, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { IQuartoDocumentModelService } from './quartoDocumentModelService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IUntitledTextEditorService } from '../../../services/untitled/common/untitledTextEditorService.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { timeout } from '../../../../base/common/async.js';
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

	/** Pending cleanup timeouts, tracked so they can be cancelled on dispose */
	private readonly _pendingCleanupTimeouts = new Set<ReturnType<typeof setTimeout>>();

	/** Retry delays in milliseconds for exponential backoff */
	private readonly _retryDelays = [1000, 2000, 5000];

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
	 * @param documentUri The URI of the document whose editor closed.
	 */
	private _shutdownKernelIfClosed(documentUri: URI): void {
		const handle = setTimeout(async () => {
			this._pendingCleanupTimeouts.delete(handle);
			const stillOpen = this._editorService.findEditors(documentUri).length > 0;
			if (!stillOpen) {
				this._logService.debug(`[QuartoKernelManager] Document closed, cleaning up: ${documentUri.toString()}`);
				await this.shutdownKernelForDocument(documentUri);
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
			(info.state !== QuartoKernelState.Ready && info.state !== QuartoKernelState.Busy) ||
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

		// Check for existing session from runtime session service (e.g., after window reload)
		// This is async because it may need to search for untitled sessions by content hash
		const adoptedSession = await this._tryAdoptExistingSession(documentUri);
		if (adoptedSession) {
			const state = adoptedSession.getRuntimeState();
			if (state !== RuntimeState.Exited && state !== RuntimeState.Uninitialized) {
				return this._resumeIfSuspended(adoptedSession);
			}
		}

		// Start a new session with retry logic
		return this._startKernelWithRetry(documentUri, token, undefined, options);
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
	 * @param documentUri The URI of the document whose kernel should be shut down.
	 *
	 * @returns A promise that resolves when the kernel has been shut down, or
	 * rejects if an error occurs during shutdown.
	 */
	async tryShutdownKernelForDocument(documentUri: URI): Promise<void> {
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
		} finally {
			// For cleanup, we want to. dispose of listeners, then fire the state-change
			// event while the _documentKernels entry is still present, then delete the entry.
			// _setKernelState must run before _documentKernels.delete so that the state change
			// event fires.
			info.disposables.dispose();
			if (info.session) {
				this._documentsWithEndedSession.add(documentUri);
			}
			this._setKernelState(documentUri, QuartoKernelState.None);
			this._documentKernels.delete(documentUri);
		}
	}

	async restartKernelForDocument(
		documentUri: URI,
		token?: CancellationToken
	): Promise<ILanguageRuntimeSession | undefined> {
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
		// Find the runtime metadata for the requested runtime
		const runtime = this._languageRuntimeService.registeredRuntimes
			.find(r => r.runtimeId === runtimeId);
		if (!runtime) {
			this._logService.warn(`[QuartoKernelManager] Runtime not found: ${runtimeId}`);
			return undefined;
		}

		// Persist the selection now that we've validated the runtime exists
		this._kernelBindings.set(documentUri.toString(), runtimeId);
		this._persistKernelBindings();

		// Shut down any existing session; if this fails, warn but continue
		// so that the user can still switch to the new kernel.
		const oldRuntimeName = this._documentKernels.get(documentUri)?.session?.runtimeMetadata.runtimeName;
		try {
			await this.tryShutdownKernelForDocument(documentUri);
		} catch (error) {
			this._logService.error(`[QuartoKernelManager] Failed to shut down existing kernel for ${documentUri.toString()}:`, error);
			this._notificationService.warn(
				localize(
					'quartoKernel.shutdownFailed',
					"Failed to shut down {0} while switching to {1}: {2}",
					oldRuntimeName ?? 'the previous kernel',
					runtime.runtimeName,
					error instanceof Error ? error.message : String(error)
				)
			);
		}

		// Start a new session with the specified runtime
		return this._startKernelWithRetry(documentUri, undefined, runtime);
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
	 * Start a kernel with retry logic and exponential backoff.
	 */
	private async _startKernelWithRetry(
		documentUri: URI,
		token?: CancellationToken,
		runtimeOverride?: ILanguageRuntimeMetadata,
		options?: { silent?: boolean }
	): Promise<ILanguageRuntimeSession | undefined> {
		let lastError: Error | undefined;

		for (let attempt = 0; attempt <= this._retryDelays.length; attempt++) {
			if (token?.isCancellationRequested) {
				this._logService.debug(`[QuartoKernelManager] Kernel startup cancelled for ${documentUri.toString()}`);
				return undefined;
			}

			try {
				const session = await this._startKernel(documentUri, token, runtimeOverride, options);
				if (session) {
					return session;
				}
				// Session is undefined but no error - language not found
				return undefined;
			} catch (error) {
				lastError = error as Error;
				this._logService.warn(
					`[QuartoKernelManager] Kernel start attempt ${attempt + 1} failed for ${documentUri.toString()}:`,
					error
				);

				if (attempt < this._retryDelays.length && !token?.isCancellationRequested) {
					const delay = this._retryDelays[attempt];
					this._logService.debug(`[QuartoKernelManager] Retrying in ${delay}ms...`);
					await timeout(delay);
				}
			}
		}

		// All retries exhausted
		this._setKernelState(documentUri, QuartoKernelState.Error);
		this._showKernelStartError(documentUri, lastError);
		return undefined;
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
	 */
	private _showKernelStartError(documentUri: URI, error: Error | undefined): void {
		const fileName = documentUri.path.split('/').pop();
		const message = error?.message || 'Unknown error';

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
					new Action(
						'quartoKernel.retry',
						localize('quartoKernel.retry', "Retry"),
						undefined,
						true,
						() => {
							this.ensureKernelForDocument(documentUri);
							return Promise.resolve();
						}
					)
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
