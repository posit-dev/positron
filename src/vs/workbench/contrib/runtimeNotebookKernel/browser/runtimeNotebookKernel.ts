/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { AsyncIterableProducer } from '../../../../base/common/async.js';
import { getWindow } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { PendingTaskMap } from '../../../../base/common/positron/async.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, RuntimeCodeExecutionMode, RuntimeErrorBehavior, RuntimeStartupPhase, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { CodeAttributionSource, ILanguageRuntimeCodeExecutedEvent } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { isNotebookLanguageRuntimeSession, isNotebookRuntimeSessionMetadata } from '../../../services/runtimeSession/common/runtimeSession.js';
import { ILanguageRuntimeSession, INotebookLanguageRuntimeSession, IRuntimeSessionService, IRuntimeSessionStartReason, SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeStartupService } from '../../../services/runtimeStartup/common/runtimeStartupService.js';
import { NotebookCellTextModel } from '../../notebook/common/model/notebookCellTextModel.js';
import { NotebookTextModel } from '../../notebook/common/model/notebookTextModel.js';
import { NotebookCellExecutionState } from '../../notebook/common/notebookCommon.js';
import { INotebookExecutionStateService } from '../../notebook/common/notebookExecutionStateService.js';
import { INotebookKernel, INotebookKernelChangeEvent, VariablesResult } from '../../notebook/common/notebookKernelService.js';
import { IPYNB_VIEW_TYPE } from '../../notebook/browser/notebookBrowser.js';
import { INotebookEditorService } from '../../notebook/browser/services/notebookEditorService.js';
import { INotebookService } from '../../notebook/common/notebookService.js';
import { IPositronNotebookService } from '../../positronNotebook/browser/positronNotebookService.js';
import { usingPositronNotebooks } from '../../positronNotebook/common/positronNotebookCommon.js';
import { NotebookExecutionQueue } from '../common/notebookExecutionQueue.js';
import { POSITRON_RUNTIME_NOTEBOOK_KERNELS_EXTENSION_ID } from '../common/runtimeNotebookKernelConfig.js';
import { RuntimeNotebookCellExecution } from './runtimeNotebookCellExecution.js';

import type { EditorLayoutMetadata } from '../../positronNotebook/browser/IPositronNotebookInstance.js';
// Re-export for consumers that import from this module.
export type { EditorLayoutMetadata };

const isSuspended = (session: ILanguageRuntimeSession) =>
	session.getRuntimeState() === RuntimeState.Suspended;

/** A notebook kernel for Positron's language runtimes. */
export class RuntimeNotebookKernel extends Disposable implements INotebookKernel {
	/**
	 * The kernel's supported view type.
	 */
	public readonly viewType = IPYNB_VIEW_TYPE;

	/**
	 * The kernel's extension. Although this kernel lives in the main thread, some notebook services
	 * still expect it to have an extension ID.
	 */
	public readonly extension = new ExtensionIdentifier(POSITRON_RUNTIME_NOTEBOOK_KERNELS_EXTENSION_ID);

	/**
	 * Preload scripts provided by the kernel. See the vscode.proposed.notebookMessaging.d.ts
	 * proposed API for more.
	 */
	public readonly preloadUris: URI[] = [];

	/**
	 * APIs provided by the kernel's preload scripts. See the vscode.proposed.notebookMessaging.d.ts
	 * proposed API for more.
	 */
	public readonly preloadProvides: string[] = [];

	/**
	 * Whether this kernel implements an interrupt handler.
	 */
	public readonly implementsInterrupt = true;

	/**
	 * Whether this kernel supports execution order so that the UI can render placeholders for them.
	 */
	public readonly implementsExecutionOrder = true;

	/**
	 * Whether this kernel has a variable provider. See the vscode.proposed.notebookVariableProvider.d.ts
	 * proposed API for more. */
	public readonly hasVariableProvider = false;

	/**
	 * Resource roots provided by the kernel. These are added as resource roots of the notebook's
	 * back layer webview. MainThreadKernel uses the extensionLocation, but our kernels live in the
	 * main thread so we leave it blank for now.
	 */
	public readonly localResourceRoot = URI.parse('');

	private readonly _onDidChange = this._register(new Emitter<INotebookKernelChangeEvent>());

	/**
	 * An event that fires when any of the kernel's properties change.
	 */
	public readonly onDidChange = this._onDidChange.event;

	/**
	 * A map of the last queued cell execution promise, keyed by notebook URI.
	 * Each queued cell execution promise is chained to the previous one for the notebook
	 * so that cells are executed sequentially.
	 */
	private readonly _notebookExecutionSequencer = new NotebookExecutionQueue();

	/**
	 * The current pending execution, keyed by notebook URI.
	 */
	private _pendingExecutionsByNotebookUri = new ResourceMap<RuntimeNotebookCellExecution>();

	/**
	 * An event that fires when the kernel executes code.
	 */
	private readonly _didExecuteCodeEmitter = this._register(new Emitter<ILanguageRuntimeCodeExecutedEvent>());
	public onDidExecuteCode: Event<ILanguageRuntimeCodeExecutedEvent> = this._didExecuteCodeEmitter.event;

	/** Map of starting session promises keyed by notebook URI. */
	private readonly _startingSessionByNotebookUri = new PendingTaskMap(new ResourceMap<Promise<INotebookLanguageRuntimeSession>>());

	constructor(
		public readonly runtime: ILanguageRuntimeMetadata,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@INotebookEditorService private readonly _notebookEditorService: INotebookEditorService,
		@INotebookService private readonly _notebookService: INotebookService,
		@IPositronNotebookService private readonly _positronNotebookService: IPositronNotebookService,
		@INotebookExecutionStateService private readonly _notebookExecutionStateService: INotebookExecutionStateService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IProgressService private readonly _progressService: IProgressService,
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@ILanguageRuntimeService private readonly _languageRuntimeService: ILanguageRuntimeService,
		@IRuntimeStartupService private readonly _runtimeStartupService: IRuntimeStartupService,
	) {
		super();
	}

	/** The kernel's ID. */
	get id(): string {
		// This kernel ID format is assumed by a few services and should be changed carefully.
		return `${this.extension.value}/${this.runtime.runtimeId}`;
	}

	/** The kernel's label, displayed in the UI. */
	get label(): string {
		return this.runtime.runtimeName;
	}

	/** The kernel's description, displayed in the UI. */
	get description(): string {
		return this.runtime.runtimePath;
	}

	/** The kernel's detail, displayed in the UI. */
	get detail(): string | undefined {
		return undefined;
	}

	/** Languages supported by the kernel. */
	get supportedLanguages(): string[] {
		return [this.runtime.languageId, 'raw'];
	}

	/**
	 * Execute cells for a notebook.
	 *
	 * @param notebookUri The URI of the notebook.
	 * @param cellHandles The handles of the notebook cells to execute.
	 * @returns A promise that resolves when the cells have been executed.
	 */
	async executeNotebookCellsRequest(notebookUri: URI, cellHandles: number[]): Promise<void> {
		// NOTE: This method should not throw to avoid undefined behavior in the notebook UI.
		try {
			this._logService.debug(
				`[RuntimeNotebookKernel] Executing cells: ${cellHandles.join(', ')} ` +
				`for notebook ${notebookUri.fsPath}`
			);

			// Get the notebook text model.
			const notebook = this._notebookService.getNotebookTextModel(notebookUri);
			if (!notebook) {
				// Not sure when this happens, so we're copying ExtHostNotebookKernels.$executeCells
				// and throwing.
				throw new Error(`No notebook document for '${notebookUri.fsPath}'`);
			}

			// Get the notebook's session.
			let session = this._runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
			if (!session || isSuspended(session)) {
				// There's no running session for the notebook, start or resume one.
				const resuming = !!session;
				const ensureSessionStartedForNotebook = () => this.ensureSessionStarted(
					notebookUri, { id: SessionStartReasonId.NotebookCellsExecuted },
				);
				// Don't show a progress bar if using Positron notebooks
				if (usingPositronNotebooks(this._configurationService)) {
					session = await ensureSessionStartedForNotebook();
				} else {
					session = await this._progressService.withProgress({
						location: ProgressLocation.Notification,
						title: resuming ?
							localize(
								"positron.notebook.kernel.resuming",
								"Resuming {0} interpreter for '{1}'",
								this.label,
								notebookUri.fsPath,
							) :
							localize(
								"positron.notebook.kernel.starting",
								"Starting {0} interpreter for '{1}'",
								this.label,
								notebookUri.fsPath,
							),
					}, ensureSessionStartedForNotebook);
				}
				if (!session) {
					// We shouldn't get here since ensureSessionStarted should
					// notify and throw if it fails, but just in case...
					this._logService.error(`Failed to start runtime session for notebook '${notebookUri.toString()}'`);
					return;
				}
			}

			// Queue the cell executions.
			const executionPromises: Promise<void>[] = [];
			for (const cellHandle of cellHandles) {
				const cell = notebook.cells.find(cell => cell.handle === cellHandle);
				if (!cell) {
					// Not sure when this happens, so we're copying ExtHostNotebookKernels.$executeCells
					// and skipping the cell.
					this._logService.warn(
						`[RuntimeNotebookKernel] Cell handle ${cellHandle} not found in notebook ` +
						`${notebookUri.fsPath}; skipping cell execution`
					);
					continue;
				}

				this._logService.trace(
					`[RuntimeNotebookKernel] Queuing cell execution ${cell.handle} ` +
					`for notebook ${notebookUri.fsPath}`
				);
				const executionPromise = this._notebookExecutionSequencer.queue(
					notebookUri,
					() => this.executeCell(cell, notebook, session!),
				);
				executionPromises.push(executionPromise);
			}

			// Wait for all cell executions to end.
			await Promise.all(executionPromises);
		} catch (err) {
			this._logService.error(`Error executing cells: ${err.stack ?? err.toString()}`);
		}
	}

	/**
	 * Execute a code fragment in the context of an existing notebook cell.
	 *
	 * Used by the "run selection in cell" feature: the fragment (e.g. the
	 * user's selection or current line) executes in the notebook's session and
	 * its output lands on the originating cell, like a regular execution of
	 * that cell.
	 *
	 * @param notebookUri The URI of the notebook.
	 * @param cellHandle The handle of the cell the code belongs to.
	 * @param code The code fragment to execute.
	 */
	async executeCodeInCell(notebookUri: URI, cellHandle: number, code: string): Promise<void> {
		// NOTE: Like executeNotebookCellsRequest, this method should not throw;
		// errors are logged and surfaced through the cell execution itself.
		try {
			const notebook = this._notebookService.getNotebookTextModel(notebookUri);
			if (!notebook) {
				throw new Error(`No notebook document for '${notebookUri.fsPath}'`);
			}

			const cell = notebook.cells.find(cell => cell.handle === cellHandle);
			if (!cell) {
				this._logService.warn(
					`[RuntimeNotebookKernel] Cell handle ${cellHandle} not found in notebook ` +
					`${notebookUri.fsPath}; skipping code fragment execution`
				);
				return;
			}

			// Check raw/empty up front, before creating any execution state, so
			// a fragment that would be skipped never flashes the cell into a
			// pending state. executeCellCode re-checks at dequeue time; that
			// copy of the guards is load-bearing for the whole-cell path, which
			// has no pre-check.
			if (cell.language === 'raw' || !code.trim()) {
				return;
			}

			// If the cell is already executing (or queued), don't interleave
			// another execution on the same cell.
			if (this._notebookExecutionStateService.getCellExecution(cell.uri)) {
				this._logService.debug(
					`[RuntimeNotebookKernel] Cell ${cell.handle} already has an active execution; ` +
					`skipping code fragment execution`
				);
				return;
			}

			// Create the cell execution up front so the cell immediately shows
			// as pending, mirroring NotebookExecutionService.executeNotebookCells.
			const cellExecution = this._notebookExecutionStateService.createCellExecution(notebookUri, cell.handle);
			try {
				const existing = this._runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
				const session = existing && !isSuspended(existing) ? existing :
					await this.ensureSessionStarted(
						notebookUri, { id: SessionStartReasonId.NotebookCodeFragmentExecuted },
					);
				// No `cellId` for fragments: the fragment's line numbers don't
				// correspond to the cell's content, so the kernel's breakpoint
				// mapping for the cell document would be wrong (see executeCell).
				await this._notebookExecutionSequencer.queue(
					notebookUri,
					() => this.executeCellCode(cell, notebook, session, { code }),
				);
			} finally {
				// If the queued execution never started (e.g. the session failed
				// to start, or an earlier queued cell errored), complete the
				// pending execution so the cell doesn't show as pending forever.
				// Mirrors the unconfirmed-execution sweep in
				// NotebookExecutionService.executeNotebookCells.
				if (cellExecution.state === NotebookCellExecutionState.Unconfirmed) {
					cellExecution.complete({});
				}
			}
		} catch (err) {
			this._logService.error(`Error executing code fragment in cell: ${err.stack ?? err.toString()}`);
		}
	}

	/**
	 * Execute a notebook cell.
	 *
	 * @param cell The notebook cell text model.
	 * @param notebook The notebook text model.
	 * @param session The session to execute in.
	 * @returns
	 */
	private async executeCell(
		cell: NotebookCellTextModel,
		notebook: NotebookTextModel,
		session: ILanguageRuntimeSession,
	): Promise<void> {
		return this.executeCellCode(cell, notebook, session, {
			code: cell.getValue(),
			// Include `cellId` so the kernel can identify this as a notebook
			// cell execution and look up breakpoints via the Jupyter Debug
			// Protocol's mapping of cell documents to kernel temp files. Only
			// whole-cell executions get one; a fragment's line numbers don't
			// match the cell document (see executeCodeInCell).
			cellId: cell.uri.toString(),
		});
	}

	/**
	 * Execute code in a notebook cell, with replies (outputs, errors, etc.)
	 * applied to that cell.
	 *
	 * Shared by {@link executeCell} (the cell's own content) and
	 * {@link executeCodeInCell} (a fragment of the cell, e.g. the user's
	 * selection); the two differ only in the options they pass.
	 *
	 * @param cell The notebook cell text model.
	 * @param notebook The notebook text model.
	 * @param session The session to execute in.
	 * @param options The code to execute and, for whole-cell executions, the
	 *   cell ID to attach to the execution for breakpoint mapping.
	 */
	private async executeCellCode(
		cell: NotebookCellTextModel,
		notebook: NotebookTextModel,
		session: ILanguageRuntimeSession,
		options: { code: string; cellId?: string },
	): Promise<void> {
		this._logService.trace(`[RuntimeNotebookKernel] Executing cell: ${cell.handle}`);

		// Don't try to execute raw cells; they're often used to define metadata e.g in Quarto notebooks.
		if (cell.language === 'raw') {
			return;
		}

		const code = options.code;

		// If the code is empty, skip it.
		if (!code.trim()) {
			return;
		}

		// Get the cell execution.
		const cellExecution = this._notebookExecutionStateService.getCellExecution(cell.uri);
		if (!cellExecution) {
			throw new Error(`No execution for cell '${cell.uri.toString()}'`);
		}

		// Ensure we have a session.
		if (!session) {
			throw new Error(`No active interpreter session for notebook '${notebook.uri.toString()}'`);
		}

		// Determine error behavior based on cell metadata tags
		const errorBehavior = this.getCellErrorBehavior(cell);

		// Create the runtime notebook cell execution.
		const execution = this._register(this._instantiationService.createInstance(
			RuntimeNotebookCellExecution, session, cellExecution, cell, notebook, errorBehavior
		));

		// Set the pending execution for the notebook.
		if (this._pendingExecutionsByNotebookUri.has(notebook.uri)) {
			this._logService.warn(`Overwriting pending execution for notebook ${notebook.uri.fsPath}`);
		}
		this._pendingExecutionsByNotebookUri.set(notebook.uri, execution);

		// Fire the event signaling code execution.
		const event: ILanguageRuntimeCodeExecutedEvent = {
			executionId: execution.id,
			sessionId: session.sessionId,
			attribution: {
				source: CodeAttributionSource.Notebook,
				metadata: {
					cell: {
						uri: cell.uri,
						notebook: {
							uri: notebook.uri,
						},
					},
				},
			},
			code,
			languageId: cell.language,
			runtimeName: this.runtime.runtimeName,
			errorBehavior,
			mode: RuntimeCodeExecutionMode.Interactive,
		};
		this._didExecuteCodeEmitter.fire(event);

		// Compute execution metadata with output layout dimensions from the
		// notebook editor widget, so that the kernel can size outputs
		// appropriately (e.g. for plot rendering).
		const executionMetadata = this._getExecutionMetadata(notebook.uri);

		// Execute the code.
		const metadata: Record<string, unknown> = { ...executionMetadata };
		if (options.cellId !== undefined) {
			metadata.cellId = options.cellId;
		}
		try {
			// execute() now returns a promise that signals acceptance; a
			// rejection (e.g. RPC failure) is surfaced on the execution.
			Promise.resolve(session.execute(
				code,
				execution.id,
				RuntimeCodeExecutionMode.Interactive,
				errorBehavior,
				undefined,
				metadata,
			)).catch((err) => execution.error(err));
		} catch (err) {
			execution.error(err);
		}

		return execution.promise.finally(() => {
			// When the execution ends, remove it from the pending executions map.
			if (this._pendingExecutionsByNotebookUri.get(notebook.uri) === execution) {
				this._pendingExecutionsByNotebookUri.delete(notebook.uri);
			}
		});
	}

	/**
	 * Ensure a session is running for the given notebook
	 *
	 * @param notebookUri The notebook URI
	 * @param startReason Why the session is being started
	 */
	public async ensureSessionStarted(notebookUri: URI, startReason: IRuntimeSessionStartReason): Promise<INotebookLanguageRuntimeSession> {
		return this._startingSessionByNotebookUri.getOrRun(notebookUri, () => this.doEnsureSessionStarted(notebookUri, startReason));
	}

	private async doEnsureSessionStarted(notebookUri: URI, startReason: IRuntimeSessionStartReason): Promise<INotebookLanguageRuntimeSession> {
		// If we've already got a session going, no need to do anything,
		// except resume it if it is suspended
		const session = this._runtimeSessionService
			.getNotebookSessionForNotebookUri(notebookUri);
		if (session && session.runtimeMetadata.runtimeId === this.runtime.runtimeId) {
			return this.resumeIfSuspended(session);
		}

		// If the runtime startup phase isn't complete, it is possible that the
		// runtime we need for this notebook is in the process of being
		// restored. If that's the case, wait to see if it will start before
		// starting a new instance.
		const phase = this._languageRuntimeService.startupPhase;
		if (phase !== RuntimeStartupPhase.Complete) {
			// Get the set of sessions that will be restored and find a session
			// for the notebook we're interested in
			const restoredSessions = await this._runtimeStartupService.getRestoredSessions();
			let hasSession = false;
			for (const session of restoredSessions) {
				if (session.runtimeMetadata.runtimeId === this.runtime.runtimeId &&
					isNotebookRuntimeSessionMetadata(session.metadata) &&
					isEqual(session.metadata.notebookUri, notebookUri)
				) {
					this._logService.debug(
						`[RuntimeNotebookKernel] Waiting for session to be restored ` +
						`for notebook ${notebookUri.fsPath}`
					);
					hasSession = true;
					break;
				}
			}

			// If we have a session that might be restored, wait for it to start or for runtime startup to complete
			if (hasSession) {
				return new Promise(resolve => {
					const disposables = new DisposableStore();

					// Wait for the restored session to start
					disposables.add(this._runtimeSessionService.onWillStartSession(async ({ session }) => {
						if (isNotebookLanguageRuntimeSession(session) &&
							isEqual(session.metadata.notebookUri, notebookUri) &&
							session.runtimeMetadata.runtimeId === this.runtime.runtimeId) {
							disposables.dispose();
							this._logService.debug(
								`[RuntimeNotebookKernel] Session restored for notebook ${notebookUri.fsPath}`
							);
							await this.whenReadyToExecute(session);
							resolve(this.resumeIfSuspended(session));
						}
					}));

					// It's possible that no session will start e.g. if the runtime was found to be invalid
					// Stop listening and try one more time when runtime startup completes
					disposables.add(this._languageRuntimeService.onDidChangeRuntimeStartupPhase(async (e) => {
						if (e === RuntimeStartupPhase.Discovering) {
							disposables.dispose();
							this._logService.debug(
								`[RuntimeNotebookKernel] No session restored and startup is complete, trying one more time for notebook ${notebookUri.fsPath}`
							);
							const session = await this.ensureSessionStarted(notebookUri, startReason);
							resolve(session);
						}
					}));
				});
			}
		}

		try {
			// Select the runtime for the notebook.
			await this._runtimeSessionService.selectRuntime(
				this.runtime.runtimeId,
				startReason,
				notebookUri,
			);

			// Get the new session.
			const session = this._runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
			if (!session) {
				throw new Error(`Unexpected error, session not found after starting for notebook '${notebookUri}'`);
			}

			// Wait for it to be ready.
			await this.whenReadyToExecute(session);

			return session;
		} catch (err) {
			// Display any errors to the user.
			this._notificationService.error(localize(
				"positron.notebook.kernel.starting.failed",
				"Starting {0} interpreter for '{1}' failed. Reason: {2}",
				this.label,
				notebookUri.fsPath,
				err.toString(),
			));
			throw err;
		}
	}

	/**
	 * Resumes a suspended session and waits until it can execute. Other
	 * sessions are returned as they are.
	 */
	private async resumeIfSuspended(session: INotebookLanguageRuntimeSession): Promise<INotebookLanguageRuntimeSession> {
		if (!isSuspended(session)) {
			return session;
		}
		try {
			await this._runtimeSessionService.resumeSession(session.sessionId);
			await this.whenReadyToExecute(session);
			return session;
		} catch (err) {
			this._notificationService.error(localize(
				"positron.notebook.kernel.resuming.failed",
				"Resuming {0} interpreter for '{1}' failed. Reason: {2}",
				this.label,
				session.metadata.notebookUri.fsPath,
				err.toString(),
			));
			throw err;
		}
	}

	/**
	 * Promise that resolves when a session has started and is ready to receive execution requests.
	 * This is to avoid sending requests when the runtime is not ready, which may lead to
	 * inconsistent state or behavior. A restored session that turns out to be suspended
	 * also resolves it, so the caller can resume it.
	 */
	private async whenReadyToExecute(session: INotebookLanguageRuntimeSession) {
		// Only need to wait if the runtime is in one of these states
		const state = session.getRuntimeState();
		if (state === RuntimeState.Uninitialized ||
			state === RuntimeState.Initializing ||
			state === RuntimeState.Starting ||
			state === RuntimeState.Restarting) {
			this._logService.debug(
				`[RuntimeNotebookKernel] Waiting for session to be ready ` +
				`for notebook ${session.metadata.notebookUri.fsPath}`
			);
			await new Promise<void>(resolve => {
				const disposable = this._register(session.onDidChangeRuntimeState(state => {
					if (state === RuntimeState.Ready || state === RuntimeState.Suspended) {
						disposable.dispose();
						resolve();
					}
				}));
			});
		}
	}

	/**
	 * Interrupt a notebook execution.
	 *
	 * @param notebookUri The URI of the notebook.
	 * @param cellHandles The handles of the notebook cells to interrupt.
	 */
	async cancelNotebookCellExecution(notebookUri: URI, cellHandles: number[]): Promise<void> {
		this._logService.debug(`[RuntimeNotebookKernel] Interrupting notebook ${notebookUri.fsPath}`);

		// If there is a session for the notebook, interrupt it.
		const session = this._runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
		if (session) {
			session.interrupt();
			return;
		}

		// It's possible that the session exited after the execution started.
		// We should still end the execution.
		const execution = this._pendingExecutionsByNotebookUri.get(notebookUri);
		if (!execution) {
			// It shouldn't be possible to interrupt an execution without a pending execution,
			// but there's nothing more we can do so just log a warning.
			this._logService.warn(
				`Tried to interrupt notebook ${notebookUri.fsPath} with no pending execution`
			);
			return;
		}

		// Log a warning and error the execution.
		this._logService.warn(
			`Tried to interrupt notebook ${notebookUri.fsPath} with no running session. ` +
			`Cancelling execution`
		);
		execution.error({
			name: 'No Active Session',
			message: 'There is no active session for this notebook',
		});
	}

	/**
	 * Determines the error behavior for a cell based on its metadata tags.
	 *
	 * Currently supports:
	 * - 'raises-exception': Allows execution to continue after errors
	 *
	 * To add new tags in the future:
	 * 1. Add the tag name to the switch statement below
	 * 2. Return the appropriate RuntimeErrorBehavior
	 * 3. Update the JSDoc comment above
	 *
	 * @param cell The notebook cell to check
	 * @returns The error behavior to use for this cell
	 */
	private getCellErrorBehavior(cell: NotebookCellTextModel): RuntimeErrorBehavior {
		// VS Code wraps Jupyter metadata in its own structure, hence the nested metadata.metadata
		// The inner metadata contains the actual Jupyter cell metadata including tags
		const innerMetadata = cell.metadata?.metadata;

		// Since metadata is { [key: string]: unknown }, we need to safely access and validate
		const tags = innerMetadata && typeof innerMetadata === 'object' && 'tags' in innerMetadata
			? innerMetadata.tags
			: undefined;

		// Ensure we have a valid tags array
		if (!Array.isArray(tags)) {
			return RuntimeErrorBehavior.Stop;
		}

		// Check for error-handling tags
		for (const tag of tags) {
			switch (tag) {
				case 'raises-exception':
					return RuntimeErrorBehavior.Continue;
				// Future tags can be added here. E.g.:
				// case 'some-other-tag':
				//     return RuntimeErrorBehavior.SomeOtherBehavior;
			}
		}

		// Default behavior
		return RuntimeErrorBehavior.Stop;
	}

	/**
	 * Computes execution metadata containing the notebook output area dimensions.
	 * Returns undefined if the notebook editor widget is not available.
	 */
	private _getExecutionMetadata(notebookUri: URI): EditorLayoutMetadata | undefined {
		// Try the standard VS Code notebook editor widget first.
		const borrowed = this._notebookEditorService.retrieveExistingWidgetFromURI(notebookUri);
		const widget = borrowed?.value;
		if (widget) {
			const layoutInfo = widget.getLayoutInfo();
			const { cellRightMargin } = widget.notebookOptions.getLayoutConfiguration();
			const leftMargin = widget.notebookOptions.getCellEditorContainerLeftMargin();
			const outputWidthPx = layoutInfo.width - leftMargin - cellRightMargin;
			const outputPixelRatio = getWindow(widget.getDomNode()).devicePixelRatio;

			return {
				output_width_px: outputWidthPx,
				output_pixel_ratio: outputPixelRatio,
			};
		}

		// Fall back to Positron notebook instances.
		const instances = this._positronNotebookService.listInstances(notebookUri);
		const instance = instances[0];
		return instance?.getOutputLayoutInfo();
	}

	provideVariables(notebookUri: URI, parentId: number | undefined, kind: 'named' | 'indexed', start: number, token: CancellationToken): AsyncIterableProducer<VariablesResult> {
		throw new Error('provideVariables not implemented.');
	}
}
