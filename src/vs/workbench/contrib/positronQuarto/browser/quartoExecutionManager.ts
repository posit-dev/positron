/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IRange, Range } from '../../../../editor/common/core/range.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { localize } from '../../../../nls.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IEphemeralStateService } from '../../../../platform/ephemeralState/common/ephemeralState.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import type { IInputBoundary } from '../../../../editor/common/languages.js';
import { IQuartoKernelManager } from './quartoKernelManager.js';
import { IQuartoDocumentModelService } from './quartoDocumentModelService.js';
import { IQuartoDocumentModel, QuartoCodeCell } from '../common/quartoTypes.js';
import {
	CellExecution,
	CellExecutionState,
	ExecutionStateChangeEvent,
	ExecutionOutputEvent,
	FragmentProgressChangeEvent,
	ICellFragmentProgress,
	ICellOutput,
	ICellOutputItem,
	ICellOutputWebviewMetadata,
	IQuartoExecutionManager,
	DEFAULT_EXECUTION_CONFIG,
	DATA_EXPLORER_MIME_TYPE,
	OBJECT_EXPLORER_MIME_TYPE,
	WillExecuteEvent,
} from '../common/quartoExecutionTypes.js';
import { usingQuartoInlineOutputStatementSplitting } from '../common/positronQuartoConfig.js';
import { RuntimeOnlineState, RuntimeState, RuntimeCodeExecutionMode, RuntimeErrorBehavior, ILanguageRuntimeMessageWebOutput, ILanguageRuntimeMessageUpdateOutput } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { IRuntimeStartupService } from '../../../services/runtimeStartup/common/runtimeStartupService.js';
import { getWebviewMessageType } from '../../../services/positronIPyWidgets/common/webviewPreloadUtils.js';
import { DeferredPromise, raceCancellationError, RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { CodeAttributionSource, IConsoleCodeAttribution, ILanguageRuntimeCodeExecutedEvent } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { createCodeLocation, fragmentCodeLocation, ICodeLocation } from '../../../services/positronConsole/common/codeLocation.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IMissingPackagesPreflightService } from '../../positronMissingPackages/browser/missingPackagesPreflightService.js';
import { IRuntimeSessionService, ILanguageRuntimeSession } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { TerminalCapability, ICommandDetectionCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { PromptInputState, IPromptInputModel } from '../../../../platform/terminal/common/capabilities/commandDetection/promptInputModel.js';
import { extractExecutableCode, parseCellExecutionOptions, QuartoCellExecutionOptions, DEFAULT_CELL_EXECUTION_OPTIONS } from '../common/quartoExecutionOptions.js';
import { isKnitrDocument, knitrParametersCode, QUARTO_AUTO_LOAD_PARAMETERS_KEY } from '../common/quartoParameters.js';
import { cellRuntimeLanguage, connectLine, getHostedCellLanguage, GGSQL_LANGUAGE, isRunnableCell, isShellLanguage, leadingConnectLine, liveConsoleSession, runtimeLanguageOf } from '../common/quartoLanguages.js';
import { ggsqlCellConnects } from '../common/quartoGgsqlConnects.js';
import { IPositronConnectionsService } from '../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { GgsqlSessionDatabases } from './ggsqlSessionDatabases.js';
import { isCodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { getWindow } from '../../../../base/browser/dom.js';
import type { EditorLayoutMetadata } from '../../runtimeNotebookKernel/browser/runtimeNotebookKernel.js';

// Re-export for convenience
export { IQuartoExecutionManager } from '../common/quartoExecutionTypes.js';

/**
 * Prefix for Quarto execution IDs.
 */
const QUARTO_EXEC_PREFIX = 'quarto-exec';

/**
 * Ephemeral state key prefix for execution queue persistence.
 */
const EXECUTION_QUEUE_KEY_PREFIX = 'positron.quarto.executionQueue';

/**
 * Internal tracking for a cell's execution.
 */
interface ExecutionTracker {
	execution: CellExecution;
	cts: CancellationTokenSource;
	deferred: DeferredPromise<void>;
	outputSize: number;
	outputCount: number;
	disposables: DisposableStore;
	/**
	 * The current output for each runtime display ID (`output_id`) shown in
	 * this run, so `update_display_data` messages can replace it.
	 */
	displayOutputs: Map<string, ICellOutput>;
	/** Whether the size limit was reached and the truncation notice added. */
	truncated: boolean;
}

/**
 * Total data length of a set of output items, used for the output size limit.
 */
function sizeOfItems(items: readonly ICellOutputItem[]): number {
	let size = 0;
	for (const item of items) {
		size += item.data.length;
	}
	return size;
}

/**
 * The result of splitting a cell's code into executable fragments.
 */
interface QuartoCodeFragments {
	/** The code fragments to execute, in order. */
	readonly fragments: string[];
	/**
	 * 0-based [start, end) line offsets, relative to the first line of the
	 * executed code range, for each fragment. Aligned with `fragments`. Present
	 * when the code was split at statement boundaries, even into a single
	 * statement (which can leave out blank lines around it); undefined when
	 * the whole range is executed as one fragment.
	 */
	readonly lineRanges?: { readonly start: number; readonly end: number }[];
}

/**
 * Serialized queue state for ephemeral storage.
 */
interface SerializedQueueState {
	queuedCells: string[];
	runningCell: string | undefined;
}

/** The code of a cell, option lines included; empty for an empty cell. */
function cellSource(textModel: ITextModel, cell: QuartoCodeCell): string {
	return cell.codeEndLine < cell.codeStartLine ? '' : textModel.getValueInRange(
		new Range(cell.codeStartLine, 1, cell.codeEndLine, textModel.getLineMaxColumn(cell.codeEndLine)));
}

/**
 * A cell that runs in ggsql: its document's text and Quarto models, and its
 * index among the Quarto model's cells.
 */
interface GgsqlCellLocation {
	readonly textModel: ITextModel;
	readonly quartoModel: IQuartoDocumentModel;
	readonly index: number;
}

/**
 * The parameters code that was last run for a document, and where.
 */
interface LoadedParameters {
	readonly code: string;
	/**
	 * The session the code ran in. Undefined while the parameters are
	 * queued to load ahead of other cells and that has not started yet.
	 */
	readonly session: ILanguageRuntimeSession | undefined;
	/** Listeners that forget the parameters when the session restarts or ends. */
	readonly listeners: IDisposable;
}

/**
 * Thrown when the session backing an inline execution ends or exits mid-run.
 * A dead kernel never sends the idle message that completes the execution, so
 * the cell is failed and the remaining run is aborted rather than continued on
 * a session that no longer holds the document's state.
 */
class QuartoSessionEndedError extends Error { }

/**
 * Returns true when runCommand is about to send Ctrl+C before the actual
 * command -- specifically when the prompt model is already in Input state with
 * non-empty value. When true, exactly one premature commandFinished event should
 * be skipped before resolving the real command's completion promise.
 *
 * Exported for unit testing; mirrors the condition in terminalInstance.ts runCommand().
 */
export function shouldSkipFirstCommandFinished(promptModel: IPromptInputModel): boolean {
	return promptModel.state === PromptInputState.Input && promptModel.value.length > 0;
}

/**
 * Get the text in a range of a model, with line endings normalized to LF.
 *
 * Normalize line endings so the boundary provider's line-by-line parse (and
 * the local split in `_getCodeFragmentsFromBoundaries`) see clean LF input.
 * On a CRLF document every split line otherwise keeps its trailing carriage
 * return, and a fragment that ends in a bare CR is a syntax error to R.
 */
function getNormalizedValueInRange(textModel: ITextModel, range: IRange): string {
	return textModel.getValueInRange(range).replace(/\r\n?/g, '\n');
}

/**
 * Implementation of the Quarto execution manager.
 * Manages code execution queue and output collection for Quarto documents.
 */
export class QuartoExecutionManager extends Disposable implements IQuartoExecutionManager {
	declare readonly _serviceBrand: undefined;

	/** Execution queue per document URI - chains promises for sequential execution */
	private readonly _executionQueue = new ResourceMap<Promise<void>>();

	/** Currently queued cell IDs per document */
	private readonly _queuedCells = new ResourceMap<string[]>();

	/** Currently running cell per document */
	private readonly _runningCells = new ResourceMap<string>();

	/** Execution trackers by cell ID */
	private readonly _executionTrackers = new Map<string, ExecutionTracker>();

	/** Cell execution states by cell ID */
	private readonly _cellStates = new Map<string, CellExecutionState>();

	/** In-memory cache of outputs by cell ID */
	private readonly _outputsByCell = new Map<string, ICellOutput[]>();

	/** Currently running range by cell ID - for partial cell execution */
	private readonly _runningRanges = new Map<string, Range>();

	/** Queued ranges by cell ID - multiple ranges can be queued within same cell */
	private readonly _queuedRanges = new Map<string, Range[]>();

	/**
	 * Fragment-level execution progress by cell ID. Only populated when a cell's
	 * code was split into individual statements via an input boundary provider.
	 */
	private readonly _fragmentProgress = new Map<string, ICellFragmentProgress>();

	/**
	 * For each document, the parameters code that was last run and the session
	 * it ran in. The parameters load again, ahead of the next cell that is
	 * run, once their code changes or that session restarts or ends.
	 */
	private readonly _loadedParameters = new ResourceMap<LoadedParameters>();

	private readonly _onDidChangeExecutionState = this._register(new Emitter<ExecutionStateChangeEvent>());
	readonly onDidChangeExecutionState: Event<ExecutionStateChangeEvent> = this._onDidChangeExecutionState.event;

	private readonly _onDidChangeFragmentProgress = this._register(new Emitter<FragmentProgressChangeEvent>());
	readonly onDidChangeFragmentProgress: Event<FragmentProgressChangeEvent> = this._onDidChangeFragmentProgress.event;

	private readonly _onDidReceiveOutput = this._register(new Emitter<ExecutionOutputEvent>());
	readonly onDidReceiveOutput: Event<ExecutionOutputEvent> = this._onDidReceiveOutput.event;

	private readonly _onDidUpdateOutput = this._register(new Emitter<ExecutionOutputEvent>());
	readonly onDidUpdateOutput: Event<ExecutionOutputEvent> = this._onDidUpdateOutput.event;

	private readonly _onDidExecuteCode = this._register(new Emitter<ILanguageRuntimeCodeExecutedEvent>());
	readonly onDidExecuteCode: Event<ILanguageRuntimeCodeExecutedEvent> = this._onDidExecuteCode.event;

	private readonly _onWillExecute = this._register(new Emitter<WillExecuteEvent>());
	readonly onWillExecute: Event<WillExecuteEvent> = this._onWillExecute.event;

	/** The database each ggsql session is on or headed for; see _connectPreambleAt. */
	private readonly _ggsqlDatabases: GgsqlSessionDatabases;

	constructor(
		@IQuartoKernelManager private readonly _kernelManager: IQuartoKernelManager,
		@IQuartoDocumentModelService private readonly _documentModelService: IQuartoDocumentModelService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@IEphemeralStateService private readonly _ephemeralStateService: IEphemeralStateService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService,
		@IPositronConsoleService private readonly _consoleService: IPositronConsoleService,
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@ITerminalService private readonly _terminalService: ITerminalService,
		@IModelService private readonly _modelService: IModelService,
		@ILanguageService private readonly _languageService: ILanguageService,
		@ILanguageFeaturesService private readonly _languageFeaturesService: ILanguageFeaturesService,
		@IMissingPackagesPreflightService private readonly _missingPackagesPreflightService: IMissingPackagesPreflightService,
		@IRuntimeStartupService private readonly _runtimeStartupService: IRuntimeStartupService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IPositronConnectionsService connectionsService: IPositronConnectionsService,
	) {
		super();

		this._ggsqlDatabases = this._register(new GgsqlSessionDatabases(_runtimeSessionService, connectionsService, _logService));

		// Restore queue state on startup
		this._restoreQueueState();

		// Register disposal
		this._register(toDisposable(() => {
			// Cancel all pending executions
			for (const tracker of this._executionTrackers.values()) {
				tracker.cts.cancel();
				tracker.cts.dispose();
				tracker.disposables.dispose();
			}
			this._executionTrackers.clear();

			for (const loaded of this._loadedParameters.values()) {
				loaded.listeners.dispose();
			}
			this._loadedParameters.clear();
		}));
	}

	async executeCell(documentUri: URI, cell: QuartoCodeCell, token?: CancellationToken): Promise<void> {
		return this.executeCells(documentUri, [cell], token);
	}

	async executeCells(documentUri: URI, cells: QuartoCodeCell[], token?: CancellationToken): Promise<void> {
		if (cells.length === 0) {
			return;
		}

		// Running code pins the document tab so its preview editor (and any
		// backing runtime session) isn't silently closed.
		this._pinEditorForDocument(documentUri);

		this._logService.debug(`[QuartoExecutionManager] Queueing ${cells.length} cells for execution`);

		// Filter cells based on eval option when running multiple cells.
		// When a single cell is executed, always execute regardless of eval option (explicit user action).
		const isMultiCellExecution = cells.length > 1;

		// On a run-all-style gesture (multiple cells), offer to install any
		// missing packages first. Single-cell runs are explicit and skip this.
		if (isMultiCellExecution &&
			!await this._missingPackagesPreflightService.confirmBeforeRun(documentUri)) {
			return;
		}
		let filteredCells = cells;
		const textModel = await this._getTextModel(documentUri);
		if (isMultiCellExecution) {
			if (textModel) {
				const quartoModel = this._documentModelService.getModel(textModel);
				filteredCells = cells.filter(cell => {
					// Skip diagram/markup cells (mermaid, dot, ...) that have no
					// way to execute, so one of them can't abort the run.
					if (!isRunnableCell(cell.language, quartoModel, this._runtimeStartupService)) {
						this._logService.debug(
							`[QuartoExecutionManager] Skipping cell ${cell.id} with non-executable language '${cell.language}'`
						);
						return false;
					}
					const codeRange = new Range(
						cell.codeStartLine,
						1,
						cell.codeEndLine,
						textModel.getLineMaxColumn(cell.codeEndLine)
					);
					const code = textModel.getValueInRange(codeRange);
					const { options } = parseCellExecutionOptions(code, cell.language);
					if (!options.eval) {
						this._logService.debug(
							`[QuartoExecutionManager] Skipping cell ${cell.id} due to eval: false`
						);
					}
					return options.eval;
				});
			}
		}

		if (filteredCells.length === 0) {
			this._logService.debug(`[QuartoExecutionManager] All cells filtered out by eval: false`);
			return;
		}

		// Load the document's parameters first when these cells need them.
		const parametersCode = textModel && this._parametersToLoad(documentUri, textModel, filteredCells);

		// Signal a fresh execution gesture so consumers (e.g. auto-scroll) re-arm.
		this._onWillExecute.fire({ documentUri });

		// Add filtered cells to queue with Queued state
		for (const cell of filteredCells) {
			this._setCellState(cell.id, CellExecutionState.Queued, documentUri);
			this._addToQueue(documentUri, cell.id);
		}

		// Persist queue state
		await this._persistQueueState(documentUri);

		// Chain execution promises
		const lastPromise = this._executionQueue.get(documentUri) ?? Promise.resolve();

		const executionPromise = lastPromise.then(async () => {
			if (parametersCode !== undefined) {
				await this._loadFrontMatterParameters(documentUri, parametersCode, token);
			}

			for (let i = 0; i < filteredCells.length; i++) {
				const cell = filteredCells[i];

				// Check cancellation before each cell
				if (token?.isCancellationRequested) {
					// Mark remaining queued cells as idle
					for (const c of filteredCells) {
						if (this.getExecutionState(c.id) === CellExecutionState.Queued) {
							this._setCellState(c.id, CellExecutionState.Idle, documentUri);
						}
					}
					break;
				}

				try {
					const result = await this._executeCell(documentUri, cell, token);

					// If error occurred and error option is true (stop on error),
					// clear remaining queued cells and stop the queue
					if (result.hadError && result.options.error) {
						this._logService.debug(
							`[QuartoExecutionManager] Stopping execution queue due to error (error: true)`
						);
						for (let j = i + 1; j < filteredCells.length; j++) {
							this._setCellState(filteredCells[j].id, CellExecutionState.Idle, documentUri);
							this._removeFromQueue(documentUri, filteredCells[j].id);
						}
						break;
					}
				} catch (error) {
					this._logService.error(`[QuartoExecutionManager] Execution error for cell ${cell.id}:`, error);
					this._setCellState(cell.id, CellExecutionState.Error, documentUri);

					// A dead kernel means later cells would run on a session that
					// no longer holds the document's state; stop the run.
					if (error instanceof QuartoSessionEndedError) {
						for (let j = i + 1; j < filteredCells.length; j++) {
							this._setCellState(filteredCells[j].id, CellExecutionState.Idle, documentUri);
							this._removeFromQueue(documentUri, filteredCells[j].id);
						}
						break;
					}
				}
			}
		}).finally(() => {
			if (parametersCode !== undefined) {
				this._forgetUnstartedParameters(documentUri);
			}
			// Clean up queue reference when chain completes
			if (this._executionQueue.get(documentUri) === executionPromise) {
				this._executionQueue.delete(documentUri);
			}
		});

		this._executionQueue.set(documentUri, executionPromise);
		return executionPromise;
	}

	/**
	 * Execute a set of cells as identified by their ranges in the document.
	 */
	async executeCellRanges(documentUri: URI, cellRanges: Range[], token?: CancellationToken) {
		// First get the text model - this works as long as the document is open in an editor
		const textModel = await this._getTextModel(documentUri);
		if (!textModel) {
			this._logService.warn(`[QuartoExecutionManager] No text model available for ${documentUri.toString()}`);
			return;
		}

		// Get or create the Quarto document model
		const documentModel = this._documentModelService.getModel(textModel);
		const cellsToExecute: QuartoCodeCell[] = [];
		const quartoCells = documentModel.cells;

		// For each range, find the Quarto cell that it corresponds to.
		for (const range of cellRanges) {
			const midpointLine = Math.ceil((range.startLineNumber + range.endLineNumber) / 2);
			let found = false;
			for (const quartoCell of quartoCells) {
				// Consider: does not currently support partial execution (we
				// just use guess from the range)
				if (midpointLine >= quartoCell.codeStartLine &&
					midpointLine <= quartoCell.codeEndLine
				) {
					cellsToExecute.push(quartoCell);
					found = true;
					break;
				}
			}

			if (!found) {
				// None of the Quarto cells in the document match the requested range.
				this._logService.warn(
					`Skipping execution request for cell at ${JSON.stringify(range)} ` +
					`in document ${documentUri.toString()} because no cell was found ` +
					`in that range.`);
			}
		}

		// Now that we have QuartoCodeCells, proceed with execution
		return this.executeCells(documentUri, cellsToExecute, token);
	}

	/**
	 * Execute inline cells for the "Execute Code" action.
	 * This executes just the code in the specified ranges, even if they are partial cells.
	 * The output replaces any previous output for the containing cell.
	 * Multiple calls to this method will queue executions properly.
	 *
	 * Respects Quarto cell execution options:
	 * - `eval: false` - When multiple cells are passed, cells with eval:false are skipped.
	 *                   When a single cell is passed, it executes anyway (explicit user action).
	 * - `error: true` (default) - Stop execution queue on error.
	 * - `error: false` - Continue execution queue even on error.
	 */
	async executeInlineCells(documentUri: URI, codeRanges: Range[], token?: CancellationToken, executionMetadata?: Record<string, unknown>[]): Promise<void> {
		if (codeRanges.length === 0) {
			return;
		}

		// Running code pins the document tab so its preview editor (and any
		// backing runtime session) isn't silently closed. See #14736.
		this._pinEditorForDocument(documentUri);

		this._logService.debug(`[QuartoExecutionManager] Queueing ${codeRanges.length} inline code ranges for execution`);

		// First get the text model - this works as long as the document is open in an editor
		const textModel = await this._getTextModel(documentUri);
		if (!textModel) {
			this._logService.warn(`[QuartoExecutionManager] No text model available for ${documentUri.toString()}`);
			return;
		}

		// Get or create the Quarto document model
		const documentModel = this._documentModelService.getModel(textModel);
		const quartoCells = documentModel.cells;

		// Compute layout metadata from the active editor for output sizing.
		const layoutMetadata = this._getEditorLayoutMetadata();

		// For each range, find the containing cell and prepare execution info
		interface InlineExecution {
			cell: QuartoCodeCell;
			codeRange: Range;
			effectiveCodeRange: Range;
			options: QuartoCellExecutionOptions;
			executionMetadata?: Record<string, unknown>;
		}
		const executions: InlineExecution[] = [];

		for (let rangeIdx = 0; rangeIdx < codeRanges.length; rangeIdx++) {
			const range = codeRanges[rangeIdx];
			// Find the cell containing this range
			let containingCell: QuartoCodeCell | undefined;
			for (const quartoCell of quartoCells) {
				const midpointLine = (range.startLineNumber + range.endLineNumber) / 2;
				if (midpointLine >= quartoCell.codeStartLine &&
					midpointLine <= quartoCell.codeEndLine
				) {
					containingCell = quartoCell;
					break;
				}
			}

			if (!containingCell) {
				this._logService.warn(
					`Skipping inline execution for range at ${JSON.stringify(range)} ` +
					`in document ${documentUri.toString()} because no cell was found ` +
					`containing that range.`);
				continue;
			}

			// Clamp the range to the cell's code boundaries to exclude
			// fence lines (```{python} / ```) that may be included by
			// callers such as the Quarto extension's runAllCells command.
			// A cell in a hosted language (e.g. Rcpp) can't run by line or
			// statement, so a line or selection in it runs the whole cell.
			const clampedRange = getHostedCellLanguage(containingCell.language)
				? new Range(
					containingCell.codeStartLine,
					1,
					containingCell.codeEndLine,
					textModel.getLineMaxColumn(containingCell.codeEndLine)
				)
				: new Range(
					Math.max(range.startLineNumber, containingCell.codeStartLine),
					range.startLineNumber < containingCell.codeStartLine ? 1 : range.startColumn,
					Math.min(range.endLineNumber, containingCell.codeEndLine),
					range.endLineNumber > containingCell.codeEndLine
						? textModel.getLineMaxColumn(containingCell.codeEndLine)
						: range.endColumn
				);

			// Get the code content and parse execution options
			const code = textModel.getValueInRange(clampedRange);
			const { options, optionLineCount, metadata } = parseCellExecutionOptions(code, containingCell.language);

			// Calculate effective code range (excluding option lines at the start)
			let effectiveCodeRange = clampedRange;
			if (optionLineCount > 0) {
				effectiveCodeRange = new Range(
					clampedRange.startLineNumber + optionLineCount,
					1,
					clampedRange.endLineNumber,
					clampedRange.endColumn
				);
			}

			// Merge metadata from layout, cell YAML options, and external sources.
			// Cell YAML options take highest precedence, then external, then layout.
			const cellMetadata = Object.keys(metadata).length > 0 ? metadata : undefined;
			const externalMetadata = executionMetadata?.[rangeIdx];
			const mergedMetadata = cellMetadata || externalMetadata || layoutMetadata
				? { ...layoutMetadata, ...externalMetadata, ...cellMetadata }
				: undefined;

			executions.push({
				cell: containingCell,
				codeRange: clampedRange,
				effectiveCodeRange,
				options,
				executionMetadata: mergedMetadata,
			});
		}

		if (executions.length === 0) {
			return;
		}

		// Filter executions based on eval option
		// When multiple cells are passed, skip cells with eval: false
		// When a single cell is passed, execute it anyway (explicit user action)
		const isMultiCellExecution = executions.length > 1;
		const filteredExecutions = isMultiCellExecution
			? executions.filter(e => {
				if (!e.options.eval) {
					this._logService.debug(
						`[QuartoExecutionManager] Skipping cell ${e.cell.id} due to eval: false`
					);
				}
				return e.options.eval;
			})
			: executions;

		if (filteredExecutions.length === 0) {
			this._logService.debug(`[QuartoExecutionManager] All cells filtered out by eval: false`);
			return;
		}

		// Load the document's parameters first when this code needs them.
		const parametersCode = this._parametersToLoad(documentUri, textModel, filteredExecutions.map(e => e.cell));

		// Signal a fresh execution gesture so consumers (e.g. auto-scroll) re-arm.
		this._onWillExecute.fire({ documentUri });

		// Add all ranges to queued state with decorations.
		// Use effectiveCodeRange (excluding option lines like #| label: ...) so
		// the queued range matches what _withExecutionTracking will remove later.
		for (const execution of filteredExecutions) {
			this._addToQueuedRanges(execution.cell.id, execution.effectiveCodeRange);
			this._addToQueue(documentUri, execution.cell.id);
			// Only set state to Queued if cell is not already running
			// (if it's running, the queued range decoration will still show)
			const currentState = this.getExecutionState(execution.cell.id);
			if (currentState !== CellExecutionState.Running) {
				this._setCellState(execution.cell.id, CellExecutionState.Queued, documentUri);
			}
		}

		// Fire state change to update decorations immediately
		this._onDidChangeExecutionState.fire({
			execution: {
				cellId: filteredExecutions[0].cell.id,
				state: CellExecutionState.Queued,
				executionId: '',
				documentUri,
			},
			previousState: CellExecutionState.Idle,
		});

		// Chain execution promises using the document-level queue
		const lastPromise = this._executionQueue.get(documentUri) ?? Promise.resolve();

		const executionPromise = lastPromise.then(async () => {
			if (parametersCode !== undefined) {
				await this._loadFrontMatterParameters(documentUri, parametersCode, token);
			}

			for (const execution of filteredExecutions) {
				// Check cancellation before each range
				if (token?.isCancellationRequested) {
					// Mark remaining queued ranges as idle
					for (const e of filteredExecutions) {
						this._removeFromQueuedRanges(e.cell.id, e.effectiveCodeRange);
					}
					break;
				}

				// Check if the cell was cancelled while queued (e.g. via
				// the cancel button on the cell toolbar)
				const currentState = this.getExecutionState(execution.cell.id);
				if (currentState !== CellExecutionState.Queued &&
					currentState !== CellExecutionState.Running) {
					this._logService.debug(
						`[QuartoExecutionManager] Inline cell ${execution.cell.id} was cancelled while queued (state: ${currentState}), skipping`
					);
					this._removeFromQueuedRanges(execution.cell.id, execution.effectiveCodeRange);
					continue;
				}

				try {
					const hadError = await this._executeRange(
						documentUri,
						execution.cell,
						execution.effectiveCodeRange,
						execution.options,
						token,
						execution.executionMetadata
					);

					// If error occurred and error option is true (stop on error),
					// clear remaining queued cells and break
					if (hadError && execution.options.error) {
						this._logService.debug(
							`[QuartoExecutionManager] Stopping execution queue due to error (error: true)`
						);
						// Remove remaining queued ranges
						const currentIndex = filteredExecutions.indexOf(execution);
						for (let i = currentIndex + 1; i < filteredExecutions.length; i++) {
							const e = filteredExecutions[i];
							this._removeFromQueuedRanges(e.cell.id, e.effectiveCodeRange);
							this._setCellState(e.cell.id, CellExecutionState.Idle, documentUri);
						}
						break;
					}
				} catch (error) {
					this._logService.error(`[QuartoExecutionManager] Inline execution error for cell ${execution.cell.id}:`, error);
					this._setCellState(execution.cell.id, CellExecutionState.Error, documentUri);

					// Stop on a configured stop-on-error, and always stop when the
					// kernel is gone: continuing would run later cells on a session
					// that no longer holds the document's state.
					if (execution.options.error || error instanceof QuartoSessionEndedError) {
						this._logService.debug(
							`[QuartoExecutionManager] Stopping execution queue due to exception (error: true)`
						);
						// Remove remaining queued ranges
						const currentIndex = filteredExecutions.indexOf(execution);
						for (let i = currentIndex + 1; i < filteredExecutions.length; i++) {
							const e = filteredExecutions[i];
							this._removeFromQueuedRanges(e.cell.id, e.effectiveCodeRange);
							this._setCellState(e.cell.id, CellExecutionState.Idle, documentUri);
						}
						break;
					}
				}
			}
		}).finally(() => {
			if (parametersCode !== undefined) {
				this._forgetUnstartedParameters(documentUri);
			}
			// Clean up queue reference when chain completes
			if (this._executionQueue.get(documentUri) === executionPromise) {
				this._executionQueue.delete(documentUri);
			}
		});

		this._executionQueue.set(documentUri, executionPromise);
		return executionPromise;
	}

	async consoleCode(documentUri: URI, lineNumber: number | undefined, code: string, sessionId: string | undefined): Promise<string> {
		const located = await this._ggsqlCellAt(documentUri, lineNumber ?? code);
		if (!located) {
			return code;
		}
		// A selection or statement taken from the top of the cell can include its
		// option lines, which a cell run strips but the console does not; ggsql
		// would stop reading the cell's directives at them, and `#|` isn't SQL.
		const stripped = extractExecutableCode(code, located.quartoModel.cells[located.index].language);
		const preamble = this._connectPreambleAt(located, stripped, sessionId);
		// Stripping also turns CRLF into LF. Code that needed nothing else is
		// returned as it came, so the caller can tell it was left alone.
		if (!preamble && stripped === code.replace(/\r\n?/g, '\n')) {
			return code;
		}
		return preamble + stripped;
	}

	/**
	 * The code that loads a document's parameters, when they are loaded ahead
	 * of its cells: R code that defines the `params` that the front matter of
	 * a knitr document declares (see `knitrParametersCode`), when the
	 * document's cells run in R.
	 */
	private _findParametersCode(textModel: ITextModel): string | undefined {
		if (this._configurationService.getValue<boolean>(QUARTO_AUTO_LOAD_PARAMETERS_KEY) === false) {
			return undefined;
		}

		const documentModel = this._documentModelService.getModel(textModel);
		const documentText = textModel.getValue();

		// Only R cells read `params`, and only those of a document whose
		// primary language is R run in the document's kernel.
		if (documentModel.primaryLanguage?.toLowerCase() !== 'r' ||
			!isKnitrDocument(documentText, documentModel.cells.map(c => c.language))) {
			return undefined;
		}
		return knitrParametersCode(documentText);
	}

	/**
	 * The parameters code to run ahead of `cells`, if any: when some of the
	 * cells are R cells, and the parameters have not already been loaded as
	 * they are now in the document's current session.
	 *
	 * The parameters are recorded as loaded right away, so that code queued
	 * meanwhile doesn't load them too. See `_forgetUnstartedParameters`.
	 */
	private _parametersToLoad(documentUri: URI, textModel: ITextModel, cells: readonly QuartoCodeCell[]): string | undefined {
		const code = this._findParametersCode(textModel);
		if (code === undefined ||
			!cells.some(cell => cell.language.toLowerCase() === 'r') ||
			this._loadedParameters.get(documentUri)?.code === code) {
			return undefined;
		}

		this._logService.debug(`[QuartoExecutionManager] Loading the params in the front matter first`);
		this._setLoadedParameters(documentUri, code, undefined);
		return code;
	}

	/**
	 * Define the `params` that a knitr document declares in its front matter,
	 * in the document's kernel, by running `code` (see `knitrParametersCode`).
	 *
	 * The code is not in the document, so it has no cell to show output in:
	 * it runs out of sight, and an error, or anything else it has to say (such
	 * as that knitr is not installed), is shown as a notification. Cells run
	 * all the same after a failure, which is not reported by throwing.
	 */
	private async _loadFrontMatterParameters(documentUri: URI, code: string, token?: CancellationToken): Promise<void> {
		const disposables = new DisposableStore();
		try {
			const session = await this._kernelManager.ensureKernelForDocument(documentUri, token);
			if (!session || token?.isCancellationRequested) {
				// Left for `_forgetUnstartedParameters` to forget
				return;
			}

			// Recorded before the code runs, and whether or not it then fails,
			// so that failing code doesn't run again ahead of every cell.
			this._setLoadedParameters(documentUri, code, session);

			const executionId = `${QUARTO_EXEC_PREFIX}-params-${generateUuid()}`;
			const done = new DeferredPromise<void>();
			let error: string | undefined;
			let stderr = '';

			disposables.add(session.onDidReceiveRuntimeMessageError(message => {
				if (message.parent_id === executionId) {
					error = message.message || message.name;
				}
			}));
			disposables.add(session.onDidReceiveRuntimeMessageStream(message => {
				if (message.parent_id === executionId && message.name === 'stderr') {
					stderr += message.text;
				}
			}));
			disposables.add(session.onDidReceiveRuntimeMessageState(message => {
				if (message.parent_id === executionId && message.state === RuntimeOnlineState.Idle) {
					done.complete();
				}
			}));

			// A session that is gone never says that it is idle.
			disposables.add(session.onDidEndSession(() => done.complete()));
			disposables.add(session.onDidChangeRuntimeState(state => {
				if (state === RuntimeState.Exited) {
					done.complete();
				}
			}));
			if (token) {
				disposables.add(token.onCancellationRequested(() => done.complete()));
			}

			// Transient rather than silent: a kernel sends back no output, and
			// so no error, for code that it runs silently.
			await session.execute(
				code,
				executionId,
				RuntimeCodeExecutionMode.Transient,
				RuntimeErrorBehavior.Continue
			);
			await done.p;

			if (error !== undefined) {
				this._logService.warn(`[QuartoExecutionManager] Failed to load params for ${documentUri.toString()}: ${error}`);
				this._notificationService.warn(localize(
					'positron.quarto.params.loadFailed',
					"Failed to load the params in this document's front matter: {0}",
					error
				));
			} else if (stderr.trim().length > 0) {
				this._logService.info(`[QuartoExecutionManager] Loading params for ${documentUri.toString()}: ${stderr.trim()}`);
				this._notificationService.info(stderr.trim());
			}
		} catch (err) {
			this._logService.error(`[QuartoExecutionManager] Failed to load params for ${documentUri.toString()}:`, err);
		} finally {
			disposables.dispose();
		}
	}

	private _setLoadedParameters(documentUri: URI, code: string, session: ILanguageRuntimeSession | undefined): void {
		this._loadedParameters.get(documentUri)?.listeners.dispose();

		// A restarted or ended session no longer holds the parameters.
		const listeners = new DisposableStore();
		if (session) {
			const forget = () => {
				if (this._loadedParameters.get(documentUri)?.session === session) {
					this._loadedParameters.delete(documentUri);
					listeners.dispose();
				}
			};
			listeners.add(session.onDidEndSession(forget));
			listeners.add(session.onDidChangeRuntimeState(state => {
				if (state === RuntimeState.Restarting || state === RuntimeState.Exited) {
					forget();
				}
			}));
		}

		this._loadedParameters.set(documentUri, { code, session, listeners });
	}

	/**
	 * Forget parameters that were queued to run but never started, e.g. because
	 * the run was cancelled or no kernel could be started.
	 */
	private _forgetUnstartedParameters(documentUri: URI): void {
		if (this._loadedParameters.get(documentUri)?.session === undefined) {
			this._loadedParameters.delete(documentUri);
		}
	}

	/**
	 * The text model and Quarto model of a document, and the index of a cell
	 * that runs in ggsql: the one at a line, or else the first whose code,
	 * without its option lines, is `code`.
	 */
	private async _ggsqlCellAt(documentUri: URI, where: number | string): Promise<GgsqlCellLocation | undefined> {
		const textModel = await this._getTextModel(documentUri);
		if (!textModel) {
			return undefined;
		}
		const quartoModel = this._documentModelService.getModel(textModel);
		// Code run straight after an edit would otherwise be matched against the
		// cells from before it, whose line ranges may no longer hold.
		quartoModel.synchronize();
		const runsInGgsql = (cell: QuartoCodeCell) => runtimeLanguageOf(cell.language, quartoModel) === GGSQL_LANGUAGE;
		const cells = quartoModel.cells;
		let index: number;
		if (typeof where === 'number') {
			index = cells.findIndex(cell => cell.codeStartLine <= where && where <= cell.codeEndLine);
		} else {
			const code = where.trim();
			index = !code ? -1 : cells.findIndex(cell => runsInGgsql(cell)
				&& extractExecutableCode(cellSource(textModel, cell), cell.language).trim() === code);
		}
		if (index < 0 || !runsInGgsql(cells[index])) {
			return undefined;
		}
		return { textModel, quartoModel, index };
	}

	/**
	 * The `-- @connect:` line to run ahead of code taken from a cell that runs
	 * in ggsql, or an empty string when none is needed.
	 *
	 * A cell's database is its own leading `@connect` line, or the nearest
	 * earlier ggsql-run cell's; ggsql applies the line only at the top of an
	 * execution, so a statement run from the middle of a cell, or a cell that
	 * inherits its connection, would otherwise run wherever the session happens
	 * to be. A cell that names no database runs against the one the session
	 * started on, as it would in a render. Not needed when the code starts with
	 * its own line, or when the session is already headed for that database:
	 * sending it again would reconnect and drop the session's temporary state.
	 *
	 * Whatever line the code will start with is noted as the session's
	 * database, so call this only for code that is about to be sent to
	 * `sessionId`.
	 *
	 * @param documentUri The Quarto document.
	 * @param lineNumber A line of the cell the code comes from (1-based).
	 * @param code The code about to run.
	 * @param sessionId The session it will run in, if known.
	 */
	async connectPreamble(documentUri: URI, lineNumber: number, code: string, sessionId: string | undefined): Promise<string> {
		const located = leadingConnectLine(code) ? undefined : await this._ggsqlCellAt(documentUri, lineNumber);
		return this._connectPreambleAt(located, code, sessionId);
	}

	/** {@link connectPreamble}, for a cell already located, if it runs in ggsql. */
	private _connectPreambleAt(located: GgsqlCellLocation | undefined, code: string, sessionId: string | undefined): string {
		const own = leadingConnectLine(code);
		if (own) {
			if (sessionId) {
				this._ggsqlDatabases.noteSent(sessionId, own);
			}
			return '';
		}
		if (!located) {
			return '';
		}
		// The cell's database, as positron-sql reads it for completions. With no
		// session yet, a cell that names none needs no reset: the session that
		// starts for it begins on its startup database.
		const { textModel, quartoModel, index } = located;
		const uri = ggsqlCellConnects(quartoModel, quartoModel.cells.map(cell => cellSource(textModel, cell)))[index];
		const line = uri ? connectLine(uri) : sessionId ? this._ggsqlDatabases.startupLine(sessionId) : undefined;
		this._logService.trace(`[QuartoExecutionManager] ggsql cell ${index} in session ${sessionId}: database ${uri || '(none)'}, line ${line}, headed for ${sessionId ? this._ggsqlDatabases.expectedLine(sessionId) : '(no session)'}`);
		if (!line) {
			return '';
		}
		if (sessionId) {
			if (this._ggsqlDatabases.expectedLine(sessionId) === line) {
				return '';
			}
			this._ggsqlDatabases.noteSent(sessionId, line);
		}
		return `${line}\n`;
	}

	/**
	 * Execute a specific range of code within a cell.
	 * This is the unified execution method used by both cell execution and inline execution.
	 *
	 * @param documentUri URI of the document
	 * @param cell Cell containing the code
	 * @param codeRange Range of code to execute
	 * @param options Execution options (eval, error behavior)
	 * @param token Optional cancellation token
	 * @returns true if an error occurred during execution, false otherwise
	 */
	private async _executeRange(
		documentUri: URI,
		cell: QuartoCodeCell,
		codeRange: Range,
		options: QuartoCellExecutionOptions = DEFAULT_CELL_EXECUTION_OPTIONS,
		token?: CancellationToken,
		executionMetadata?: Record<string, unknown>
	): Promise<boolean> {
		// A cell in a hosted language (e.g. Rcpp) runs as code in its host
		// language (R), in that language's session; see `runtimeLanguageOf`
		const hostedLanguage = getHostedCellLanguage(cell.language);
		const cellLanguage = cell.language.toLowerCase();

		// Check if this is a shell language - execute via terminal
		if (isShellLanguage(cellLanguage)) {
			return this._executeRangeViaTerminal(documentUri, cell, codeRange, token);
		}

		// Check if cell language matches the document's primary language
		// If not, execute via console service instead of kernel
		const textModel = await this._getTextModel(documentUri);
		if (textModel) {
			const quartoModel = this._documentModelService.getModel(textModel);
			const primaryLanguage = quartoModel.primaryLanguage?.toLowerCase();
			// The runtime's language rather than the cell's: a `{sql}` cell runs in ggsql.
			const runtimeLanguage = runtimeLanguageOf(cellLanguage, quartoModel);

			// A cell nothing can run, such as a diagram or a `{sql}` cell that
			// knitr renders, is left alone rather than failed: nothing went wrong.
			if (!isRunnableCell(cellLanguage, quartoModel, this._runtimeStartupService)) {
				this._logService.debug(
					`[QuartoExecutionManager] Not running cell ${cell.id}: nothing runs '${cell.language}' cells in this document`);
				this._setCellState(cell.id, CellExecutionState.Idle, documentUri);
				return false;
			}

			if (primaryLanguage && runtimeLanguage !== primaryLanguage) {
				// Non-primary language: execute via console service
				return this._executeRangeViaConsole(documentUri, cell, codeRange, options, token, runtimeLanguage);
			}
		}

		// Ensure kernel is ready
		const session = await this._kernelManager.ensureKernelForDocument(documentUri, token);
		if (!session) {
			this._logService.warn(`[QuartoExecutionManager] No session available for ${documentUri.toString()}`);
			this._setCellState(cell.id, CellExecutionState.Error, documentUri);
			return true; // Error occurred
		}

		// Check cancellation
		if (token?.isCancellationRequested) {
			return false; // No error, just cancelled
		}

		return this._withExecutionTracking(
			documentUri, cell, codeRange, '',
			async (tracker) => {
				let hadError = false;
				const { execution, deferred, disposables, cts } = tracker;
				const executionId = execution.executionId;

				// Get just the code in the specified range
				const codeAndLocation = await this._getCodeAndLocationInRange(documentUri, codeRange);
				if (!codeAndLocation?.code) {
					throw new Error('Could not get code in range');
				}
				const { code, codeLocation: wholeCodeLocation } = codeAndLocation;

				// Completion depends on an idle message from this session. If the
				// session ends or the kernel exits mid-execution, that message
				// will never arrive, so fail the execution instead of waiting
				// forever. Errored (not cancelled) so the run stops and the cell
				// is marked failed rather than silently skipped.
				const failOnSessionEnd = (reason: string) =>
					deferred.error(new QuartoSessionEndedError(reason));
				disposables.add(session.onDidEndSession(() =>
					failOnSessionEnd('Session ended during execution')));
				disposables.add(session.onDidChangeRuntimeState(state => {
					if (state === RuntimeState.Exited) {
						failOnSessionEnd('Kernel exited during execution');
					}
				}));

				const cancellationPromise = new Promise<void>((_, reject) => {
					const cancellationListener = cts.token.onCancellationRequested(() => {
						reject(new Error('Execution cancelled'));
					});
					disposables.add(cancellationListener);
				});
				cancellationPromise.catch(() => undefined);

				// A hosted language cell runs as a whole, as host language code
				const { fragments, lineRanges }: QuartoCodeFragments = hostedLanguage
					? { fragments: [hostedLanguage.toHostCode(code)] }
					: await this._getCodeFragments(cellLanguage, code, cts.token);
				// The cell's database ahead of its first fragment, if the code does not say it itself.
				const preamble = await this.connectPreamble(documentUri, codeRange.startLineNumber, code, session.sessionId);
				// A noted line may never reach the kernel if the run is cancelled.
				disposables.add(cts.token.onCancellationRequested(() => this._ggsqlDatabases.forget(session.sessionId)));
				const codeFragments = preamble && fragments.length > 0
					? [preamble + fragments[0], ...fragments.slice(1)]
					: fragments;
				const errorBehavior = options.error
					? RuntimeErrorBehavior.Stop
					: RuntimeErrorBehavior.Continue;

				// When the code was split into more than one statement, compute
				// the absolute document line range for each fragment so the gutter
				// can show per-statement progress as execution advances. A single
				// statement gets the whole-cell running treatment instead.
				const fragmentRanges = codeFragments.length > 1
					? lineRanges?.map(({ start, end }) => new Range(
						codeRange.startLineNumber + start, 1,
						codeRange.startLineNumber + end - 1, 1,
					))
					: undefined;

				for (let index = 0; index < codeFragments.length; index++) {
					// Stop dispatching fragments if execution was cancelled between
					// fragments (e.g. a cancellation that raced a fragment's idle).
					if (cts.token.isCancellationRequested) {
						break;
					}

					// Update per-fragment gutter progress: mark earlier fragments as
					// executed, this one as executing, and the rest as pending.
					if (fragmentRanges) {
						this._setFragmentProgress(cell.id, fragmentRanges, index);
					}

					const fragment = codeFragments[index];
					const fragmentExecutionId = codeFragments.length === 1
						? executionId
						: `${executionId}-${index + 1}`;
					const fragmentDeferred = new DeferredPromise<void>();
					const fragmentDisposables = new DisposableStore();
					disposables.add(fragmentDisposables);

					this._setupMessageHandlers(
						tracker,
						session,
						documentUri,
						() => {
							hadError = true;
						},
						fragmentExecutionId,
						() => fragmentDeferred.complete(),
						fragmentDisposables
					);

					this._logService.debug(
						`[QuartoExecutionManager] Executing inline code in cell ${cell.id} with execution ID ${fragmentExecutionId}`
					);

					// Attribute the fragment to its source location in the
					// document. When the code was split into statements, narrow
					// the whole range to the fragment's lines; otherwise use the
					// whole range. The location is forwarded to the kernel so that
					// outputs (e.g. plots) can link back to the source. A hosted
					// language cell's host code isn't the text at that location,
					// so it gets none (Ark rejects a location that doesn't match
					// the code it runs).
					const lineRange = lineRanges?.[index];
					const codeLocation = hostedLanguage
						? undefined
						: lineRange
							? fragmentCodeLocation(wholeCodeLocation, fragment, lineRange.start, lineRange.end)
							: wholeCodeLocation;
					const attribution: IConsoleCodeAttribution = {
						source: CodeAttributionSource.Notebook,
						metadata: {
							...(codeLocation && { codeLocation }),
							cell: {
								uri: cell.id,
								notebook: {
									uri: documentUri,
								},
							},
						},
					};

					Promise.resolve(session.execute(
						fragment,
						fragmentExecutionId,
						RuntimeCodeExecutionMode.Interactive,
						errorBehavior,
						attribution,
						executionMetadata
					)).catch((err) => this._logService.error(
						`[QuartoExecutionManager] Failed to execute fragment: ${err}`));

					// Fire the event signaling code execution.
					const event: ILanguageRuntimeCodeExecutedEvent = {
						executionId: fragmentExecutionId,
						sessionId: session.sessionId,
						attribution,
						code: fragment,
						languageId: cellRuntimeLanguage(cell.language),
						runtimeName: session.runtimeMetadata.runtimeName,
						errorBehavior,
						mode: RuntimeCodeExecutionMode.Interactive,
					};
					this._onDidExecuteCode.fire(event);

					await Promise.race([
						fragmentDeferred.p,
						deferred.p,
						cancellationPromise,
					]);
					fragmentDisposables.dispose();

					if (hadError && options.error) {
						break;
					}
				}

				deferred.complete();

				// Update state to completed or error based on whether runtime errors occurred
				if (hadError) {
					this._setCellState(cell.id, CellExecutionState.Error, documentUri);
				} else {
					this._setCellState(cell.id, CellExecutionState.Completed, documentUri);
				}

				return hadError;
			},
			{ trackRunningCell: true, persistQueueState: true },
			token
		);
	}

	/**
	 * Execute a range of code via the console service.
	 * This is used for cells whose language doesn't match the document's primary language.
	 * Also captures outputs to show as inline output in addition to console output.
	 *
	 * @returns true if an error occurred during execution, false otherwise
	 */
	private async _executeRangeViaConsole(
		documentUri: URI,
		cell: QuartoCodeCell,
		codeRange: Range,
		options: QuartoCellExecutionOptions = DEFAULT_CELL_EXECUTION_OPTIONS,
		token?: CancellationToken,
		language: string = cell.language
	): Promise<boolean> {
		this._logService.debug(
			`[QuartoExecutionManager] Executing ${cell.language} code via ${language} console (non-primary language)`
		);

		// A cell in a hosted language (e.g. Rcpp) runs as code in its host
		// language (R), which `language` already is
		const hostedLanguage = getHostedCellLanguage(cell.language);

		return this._withExecutionTracking(
			documentUri, cell, codeRange, 'console',
			async (tracker) => {
				let hadError = false;
				const { execution, deferred, disposables, cts } = tracker;
				const executionId = execution.executionId;

				// Get just the code in the specified range
				const codeAndLocation = await this._getCodeAndLocationInRange(documentUri, codeRange);
				if (!codeAndLocation?.code) {
					throw new Error('Could not get code in range');
				}
				// A hosted language cell runs as host language code, which isn't
				// the text at the cell's location, so it gets no location (Ark
				// rejects a location that doesn't match the code it runs)
				const code = hostedLanguage
					? hostedLanguage.toHostCode(codeAndLocation.code)
					: codeAndLocation.code;
				const codeLocation = hostedLanguage ? undefined : codeAndLocation.codeLocation;

				// Set up message handlers BEFORE executing to avoid race conditions.
				// If a session already exists, set up handlers on it directly.
				// If not, listen for the new session to start so we capture it immediately.
				// An exited session counts as none here, but the console service then
				// picks that exited console anyway, so no session starts, no handlers
				// are attached, and the cell stays running until it is cancelled
				// (#17507).
				const existingSession = liveConsoleSession(language, this._runtimeSessionService);
				if (existingSession) {
					this._setupMessageHandlers(tracker, existingSession, documentUri, () => {
						hadError = true;
					});
				} else {
					// Listen for the session to start so we can set up handlers
					// before any messages arrive
					disposables.add(this._runtimeSessionService.onDidStartRuntime(session => {
						if (session.runtimeMetadata.languageId === language) {
							this._setupMessageHandlers(tracker, session, documentUri, () => {
								hadError = true;
							});
						}
					}));
				}

				// Execute via console service with our execution ID
				// This will create/start the session if needed and return the session ID
				const errorBehavior = options.error
					? RuntimeErrorBehavior.Stop
					: RuntimeErrorBehavior.Continue;

				// Attribute the code to its source location in the document so
				// that outputs (e.g. plots) can link back to the source chunk.
				// Run in the session the preamble was decided for, which is also the one
				// the output handlers above are listening to.
				const sessionId = existingSession?.sessionId;
				const preamble = await this.connectPreamble(documentUri, codeRange.startLineNumber, code, sessionId);
				if (sessionId) {
					// A noted line may never reach the kernel if the run is cancelled.
					disposables.add(cts.token.onCancellationRequested(() => this._ggsqlDatabases.forget(sessionId)));
				}
				await this._consoleService.executeCode(
					language,
					sessionId,
					preamble + code,
					{
						source: CodeAttributionSource.Notebook,
						metadata: {
							...(codeLocation && { codeLocation }),
							cell: {
								uri: cell.id,
								notebook: {
									uri: documentUri,
								},
							},
						},
					},
					false, // focus
					// A cell is a whole unit, as it is to the kernel path: incomplete
					// code is sent as it is, for the runtime to report, rather than
					// held in the console waiting for more input that never comes.
					true, // allowIncomplete
					RuntimeCodeExecutionMode.Interactive,
					errorBehavior,
					executionId,
				);

				// Wait for execution to complete
				await Promise.race([
					deferred.p,
					new Promise<void>((_, reject) => {
						const cancellationListener = cts.token.onCancellationRequested(() => {
							reject(new Error('Execution cancelled'));
						});
						disposables.add(cancellationListener);
					}),
				]);

				// Mark as completed or error based on runtime errors
				if (hadError) {
					this._setCellState(cell.id, CellExecutionState.Error, documentUri);
				} else {
					this._setCellState(cell.id, CellExecutionState.Completed, documentUri);
				}

				return hadError;
			},
			undefined,
			token
		);
	}

	/**
	 * Execute a range of code via the terminal.
	 * This is used for shell/bash cells that should be executed in a terminal.
	 *
	 * @returns true if an error occurred during execution, false otherwise
	 */
	private async _executeRangeViaTerminal(
		documentUri: URI,
		cell: QuartoCodeCell,
		codeRange: Range,
		token?: CancellationToken
	): Promise<boolean> {
		this._logService.debug(
			`[QuartoExecutionManager] Executing ${cell.language} code via terminal`
		);

		return this._withExecutionTracking(
			documentUri, cell, codeRange, 'terminal',
			async (tracker) => {
				const { disposables } = tracker;

				// Get just the code in the specified range
				const code = await this._getCodeInRange(documentUri, codeRange);
				if (!code) {
					throw new Error('Could not get code in range');
				}

				// Get or create terminal
				const terminal = await this._terminalService.getActiveOrCreateInstance();

				// Ensure xterm is available
				const xterm = await terminal.xtermReadyPromise;
				if (!xterm) {
					throw new Error('Xterm is not available');
				}

				// Check for command detection capability (shell integration)
				const commandDetection = terminal.capabilities?.get(TerminalCapability.CommandDetection);

				// Register start marker before executing
				const startMarker = xterm.raw.registerMarker();
				disposables.add({ dispose: () => startMarker?.dispose() });

				let exitCode: number | undefined;
				if (commandDetection) {
					// Rich execution: use shell integration
					exitCode = await this._executeTerminalWithShellIntegration(
						terminal, commandDetection, code, tracker, documentUri, xterm, startMarker, disposables
					);
				} else {
					// Fallback: use idle detection without shell integration
					exitCode = await this._executeTerminalWithoutShellIntegration(
						terminal, code, tracker, documentUri, xterm, startMarker, disposables
					);
				}

				// Set final state based on exit code
				if (exitCode !== undefined && exitCode !== 0) {
					this._setCellState(cell.id, CellExecutionState.Error, documentUri);
					return true; // hadError
				} else {
					this._setCellState(cell.id, CellExecutionState.Completed, documentUri);
					return false;
				}
			},
			undefined,
			token
		);
	}

	/**
	 * Execute command in terminal with shell integration (rich mode).
	 * Uses command detection to know when the command finishes and get output.
	 */
	private async _executeTerminalWithShellIntegration(
		terminal: import('../../terminal/browser/terminal.js').ITerminalInstance,
		commandDetection: ICommandDetectionCapability,
		code: string,
		tracker: ExecutionTracker,
		documentUri: URI,
		xterm: import('../../terminal/browser/xterm/xtermTerminal.js').XtermTerminal,
		startMarker: import('@xterm/xterm').IMarker | undefined,
		disposables: DisposableStore
	): Promise<number | undefined> {
		const { cts } = tracker;

		// runCommand sends Ctrl+C before our command when the prompt model is in Input
		// state with non-empty value (can happen on a fresh terminal if the buffer
		// position is misread during startup). That interrupt fires commandFinished for
		// the aborted command before the real command runs. Skip exactly one event when
		// that will happen -- see shouldSkipFirstCommandFinished for the full rationale.
		let skipNextCommandFinished = shouldSkipFirstCommandFinished(commandDetection.promptInputModel);

		// Set up promise to wait for command completion
		const commandFinishedPromise = new DeferredPromise<import('../../../../platform/terminal/common/capabilities/capabilities.js').ITerminalCommand | undefined>();

		disposables.add(commandDetection.onCommandFinished(command => {
			if (skipNextCommandFinished) {
				skipNextCommandFinished = false;
				this._logService.debug(`[QuartoExecutionManager] Skipping premature Ctrl+C commandFinished`);
				return;
			}
			this._logService.debug(`[QuartoExecutionManager] Terminal command finished`);
			commandFinishedPromise.complete(command);
		}));

		// Track idle on prompt as a fallback
		const idlePromise = this._trackIdleOnPrompt(terminal, 1000, disposables);

		// Execute the command
		this._logService.debug(`[QuartoExecutionManager] Executing terminal command: ${code.substring(0, 50)}...`);
		await terminal.runCommand(code, true);

		// Wait for either command finish or idle
		const result = await Promise.race([
			commandFinishedPromise.p.then(cmd => ({ type: 'finished' as const, command: cmd })),
			idlePromise.then(() => ({ type: 'idle' as const, command: undefined })),
			new Promise<{ type: 'cancelled'; command: undefined }>((_, reject) => {
				const listener = cts.token.onCancellationRequested(() => {
					reject(new Error('Execution cancelled'));
				});
				disposables.add(listener);
			}),
			new Promise<{ type: 'disposed'; command: undefined }>((resolve) => {
				disposables.add(terminal.onDisposed(() => {
					resolve({ type: 'disposed', command: undefined });
				}));
			}),
		]);

		if (result.type === 'disposed') {
			throw new Error('Terminal was closed');
		}

		// Get output
		let output: string | undefined;
		let exitCode: number | undefined;

		// Try to get a command object. If onCommandFinished won the race, we
		// already have one; otherwise (idle won), give onCommandFinished a
		// brief grace period (shell integration may fire it shortly after
		// the prompt-idle detection), then fall back to the last finished
		// command in the commands list.
		let cmd = result.command;
		if (!cmd) {
			// Wait briefly for onCommandFinished to fire
			const grace = await Promise.race([
				commandFinishedPromise.p.then(c => c),
				timeout(500).then(() => undefined),
			]);
			if (grace) {
				cmd = grace;
				this._logService.debug(`[QuartoExecutionManager] Idle won race; got command from grace period`);
			} else if (commandDetection.commands.length > 0) {
				cmd = commandDetection.commands[commandDetection.commands.length - 1];
				this._logService.debug(`[QuartoExecutionManager] Idle won race; using last finished command from commandDetection`);
			}
		}

		if (cmd) {
			// Get output from command detection - this is the cleanest source
			output = cmd.getOutput();
			exitCode = cmd.exitCode;

			if (output !== undefined) {
				this._logService.debug(`[QuartoExecutionManager] Got output via shell integration getOutput(), exit code: ${exitCode}`);
				// On some platforms (e.g. Windows PowerShell), shell integration
				// output may still include the prompt and echoed command. Clean
				// it to ensure we only return the actual command output.
				if (output) {
					output = this._cleanTerminalOutput(output, code);
				}
			} else {
				// getOutput() returned undefined - try using the command's markers directly
				// This happens when executedMarker or endMarker is on the same line or missing
				if (cmd.executedMarker && cmd.endMarker) {
					// Use executedMarker (where output starts) to endMarker (where it ends)
					try {
						const outputStartLine = cmd.executedMarker.line;
						const outputEndLine = cmd.endMarker.line;
						this._logService.debug(`[QuartoExecutionManager] Using command markers: executed=${outputStartLine}, end=${outputEndLine}`);

						if (outputStartLine < outputEndLine) {
							// Get content from executed line (skip it, output starts on next line) to end
							const lines: string[] = [];
							for (let i = outputStartLine + 1; i < outputEndLine; i++) {
								const line = xterm.raw.buffer.active.getLine(i);
								if (line) {
									lines.push(line.translateToString(true));
								}
							}
							output = lines.join('\n');
							this._logService.debug(`[QuartoExecutionManager] Got output via command markers`);
						}
					} catch (e) {
						this._logService.warn(`[QuartoExecutionManager] Failed to get output via command markers:`, e);
					}
				}
			}
		}

		// Final fallback to our own marker-based capture
		// This is less precise as it captures everything from our start marker
		if (output === undefined && startMarker) {
			const endMarker = xterm.raw.registerMarker();
			disposables.add({ dispose: () => endMarker?.dispose() });
			try {
				output = xterm.getContentsAsText(startMarker, endMarker);
				this._logService.debug(`[QuartoExecutionManager] Got output via our own markers (fallback)`);
				// In fallback mode, we need to clean the output since it includes command + prompt
				if (output) {
					output = this._cleanTerminalOutput(output, code);
				}
			} catch (e) {
				this._logService.warn(`[QuartoExecutionManager] Failed to get output via markers:`, e);
			}
		}

		// Emit output
		if (output !== undefined && output.trim().length > 0) {
			this._emitTerminalOutput(tracker, documentUri, output, exitCode);
		}

		return exitCode;
	}

	/**
	 * Execute command in terminal without shell integration (fallback mode).
	 * Uses idle detection and markers to capture output.
	 */
	private async _executeTerminalWithoutShellIntegration(
		terminal: import('../../terminal/browser/terminal.js').ITerminalInstance,
		code: string,
		tracker: ExecutionTracker,
		documentUri: URI,
		xterm: import('../../terminal/browser/xterm/xtermTerminal.js').XtermTerminal,
		startMarker: import('@xterm/xterm').IMarker | undefined,
		disposables: DisposableStore
	): Promise<number | undefined> {
		const { cts } = tracker;

		// Wait for terminal to be idle before executing
		await this._waitForTerminalIdle(terminal.onData, 500);

		// Execute the command
		this._logService.debug(`[QuartoExecutionManager] Executing terminal command (no shell integration): ${code.substring(0, 50)}...`);
		await terminal.sendText(code, true);

		// Wait for idle with prompt heuristics
		const idleResult = await Promise.race([
			this._waitForTerminalIdleWithPromptHeuristics(terminal.onData, terminal, 1000, 10000),
			new Promise<{ detected: boolean }>((_, reject) => {
				const listener = cts.token.onCancellationRequested(() => {
					reject(new Error('Execution cancelled'));
				});
				disposables.add(listener);
			}),
		]);

		this._logService.debug(`[QuartoExecutionManager] Idle detection result: ${idleResult.detected}`);

		// Get output via markers
		let output: string | undefined;
		if (startMarker) {
			const endMarker = xterm.raw.registerMarker();
			disposables.add({ dispose: () => endMarker?.dispose() });
			try {
				output = xterm.getContentsAsText(startMarker, endMarker);
				this._logService.debug(`[QuartoExecutionManager] Got output via markers (no shell integration)`);
				// Clean the output since marker-based capture includes command + prompt
				if (output) {
					output = this._cleanTerminalOutput(output, code);
				}
			} catch (e) {
				this._logService.warn(`[QuartoExecutionManager] Failed to get output via markers:`, e);
			}
		}

		// Emit output (no exit code available without shell integration)
		if (output !== undefined && output.trim().length > 0) {
			this._emitTerminalOutput(tracker, documentUri, output, undefined);
		}

		return undefined; // No exit code without shell integration
	}

	/**
	 * Emit terminal output as inline output.
	 * Uses stdout for success, error format for non-zero exit codes.
	 * Output should already be cleaned before calling this method.
	 */
	private _emitTerminalOutput(
		tracker: ExecutionTracker,
		documentUri: URI,
		output: string,
		exitCode: number | undefined
	): void {
		// Skip if no meaningful output
		if (!output || output.trim().length === 0) {
			return;
		}

		// Determine output type based on exit code
		const isError = exitCode !== undefined && exitCode !== 0;
		const mime = isError
			? 'application/vnd.code.notebook.error'
			: 'application/vnd.code.notebook.stdout';

		if (isError) {
			// Format as error with exit code information
			this._addOutput(tracker, documentUri, [{
				mime,
				data: JSON.stringify({
					name: 'ShellError',
					message: `Command exited with code ${exitCode}`,
					stack: output,
				}),
			}]);
		} else {
			// Format as stdout (preserves ANSI codes)
			this._addOutput(tracker, documentUri, [{
				mime,
				data: output,
			}]);
		}
	}

	/**
	 * Clean terminal output by removing the echoed command and shell prompts.
	 * Terminal output typically contains:
	 * 1. The command as it was typed/sent (echoed by terminal)
	 * 2. The actual command output
	 * 3. The shell prompt after execution
	 *
	 * Terminal output may not have clean newlines - content can be separated
	 * by carriage returns, prompts may appear inline, etc.
	 */
	private _cleanTerminalOutput(output: string, commandText?: string): string {
		// First, strip ANSI codes for analysis
		let cleanOutput = this._stripAnsiCodes(output);

		// Normalize line endings
		cleanOutput = cleanOutput.replace(/\r\n?/g, '\n');

		const commandToMatch = commandText ? commandText.trim() : '';

		// Primary approach: find the echoed command in the output and take
		// everything after it. The terminal echoes the command (possibly
		// wrapped across lines), followed by the actual output, followed
		// by a new prompt. By locating the command in a whitespace-
		// normalized form we avoid issues with line wrapping splitting
		// the prompt+command across multiple lines.
		if (commandToMatch) {
			// Build a mapping from stripped (all-whitespace-removed) positions
			// back to positions in the original text, so we can find the
			// command even when terminal line wrapping splits words (e.g.
			// "Yo\nur" should still match "Your"). Use the last occurrence
			// since the command may be echoed multiple times (once when
			// sent, once in the prompt-echoed line).
			const stripped = cleanOutput.replace(/\s/g, '');
			const strippedCmd = commandToMatch.replace(/\s/g, '');
			const cmdIndex = stripped.lastIndexOf(strippedCmd);
			if (cmdIndex >= 0) {
				// Map the stripped end position back to the original text.
				// Walk through the original text, skipping whitespace
				// characters to count only non-whitespace positions.
				let strippedPos = 0;
				let origPos = 0;
				const targetStrippedPos = cmdIndex + strippedCmd.length;
				while (strippedPos < targetStrippedPos && origPos < cleanOutput.length) {
					if (/\s/.test(cleanOutput[origPos])) {
						// Skip whitespace in original text (not counted in stripped)
						origPos++;
					} else {
						origPos++;
						strippedPos++;
					}
				}
				// Take everything after the echoed command in the original text
				const afterCmd = cleanOutput.substring(origPos).trim();
				// Split into lines and remove trailing prompt lines
				const lines = afterCmd.split('\n').map(l => l.trim()).filter(l => l.length > 0);
				const outputLines: string[] = [];
				for (const line of lines) {
					if (this._looksLikePromptLine(line)) {
						continue;
					}
					outputLines.push(line);
				}
				if (outputLines.length > 0) {
					return outputLines.join('\n');
				}
			}
		}

		// Fallback: line-by-line filtering (original approach)
		const lines = cleanOutput.split('\n').map(l => l.trim()).filter(l => l.length > 0);

		if (lines.length === 0) {
			return '';
		}

		const outputLines: string[] = [];
		for (const line of lines) {
			// Skip lines that contain the command we executed
			if (commandToMatch && line.includes(commandToMatch)) {
				continue;
			}

			// Skip lines that look like prompts
			if (this._looksLikePromptLine(line)) {
				continue;
			}

			// Skip lines that are just the command without prompt
			if (commandToMatch) {
				const normalizedLine = line.toLowerCase();
				const normalizedCommand = commandToMatch.toLowerCase();
				if (normalizedLine === normalizedCommand ||
					normalizedLine.endsWith(normalizedCommand)) {
					continue;
				}
			}

			outputLines.push(line);
		}

		return outputLines.join('\n');
	}

	/**
	 * Check if a line looks like a shell prompt line.
	 * Prompt lines typically contain a path and end with a prompt character.
	 */
	private _looksLikePromptLine(line: string): boolean {
		// Lines ending with common prompt characters
		if (/[\$#%>\u276f]\s*$/.test(line)) {
			return true;
		}

		// Lines that look like paths with branch info (common in starship/powerline)
		// e.g., "/path/to/repo feature/branch*"
		if (/^[\/~].*\s+\S+\*?\s*$/.test(line) && !line.includes('=')) {
			return true;
		}

		// Lines starting with prompt characters
		if (/^[\$#%>\u276f]\s/.test(line)) {
			return true;
		}

		// user@host:path# or user@host:path$ patterns (common in Docker/CI)
		if (/\w+@[\w.-]+:.*[\$#]\s*$/.test(line)) {
			return true;
		}

		// PowerShell prompt: "PS C:\path>" or "PS /path>"
		if (/^PS\s+[A-Za-z]:?[\\/].*>\s*$/.test(line)) {
			return true;
		}

		return false;
	}

	/**
	 * Strip ANSI escape codes from a string.
	 */
	private _stripAnsiCodes(text: string): string {

		return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
			.replace(/\x1b\][^\x07]*\x07/g, '') // OSC sequences
			.replace(/\x1b[PX^_][^\x1b]*\x1b\\/g, '') // DCS/SOS/PM/APC sequences
			.replace(/[\x00-\x09\x0b-\x1f]/g, ''); // Other control characters except \n
	}

	/**
	 * Wait for terminal data stream to idle.
	 */
	private async _waitForTerminalIdle(onData: Event<unknown>, idleDurationMs: number): Promise<void> {
		const store = new DisposableStore();
		const deferred = new DeferredPromise<void>();
		const scheduler = store.add(new RunOnceScheduler(() => deferred.complete(), idleDurationMs));
		store.add(onData(() => scheduler.schedule()));
		scheduler.schedule();
		return deferred.p.finally(() => store.dispose());
	}

	/**
	 * Wait for terminal idle with prompt detection heuristics.
	 */
	private async _waitForTerminalIdleWithPromptHeuristics(
		onData: Event<unknown>,
		terminal: import('../../terminal/browser/terminal.js').ITerminalInstance,
		idlePollIntervalMs: number,
		extendedTimeoutMs: number
	): Promise<{ detected: boolean }> {
		await this._waitForTerminalIdle(onData, idlePollIntervalMs);

		const xterm = await terminal.xtermReadyPromise;
		if (!xterm) {
			return { detected: false };
		}

		const startTime = Date.now();

		while (Date.now() - startTime < extendedTimeoutMs) {
			try {
				const buffer = xterm.raw.buffer.active;
				const line = buffer.getLine(buffer.baseY + buffer.cursorY);
				if (line) {
					const content = line.translateToString(true);
					if (this._detectsCommonPromptPattern(content)) {
						return { detected: true };
					}
				}
			} catch {
				// Continue polling
			}
			await this._waitForTerminalIdle(onData, Math.min(idlePollIntervalMs, extendedTimeoutMs - (Date.now() - startTime)));
		}

		return { detected: false };
	}

	/**
	 * Detect common shell prompt patterns.
	 */
	private _detectsCommonPromptPattern(cursorLine: string): boolean {
		if (cursorLine.trim().length === 0) {
			return false;
		}

		// PowerShell prompt: PS C:\>
		if (/PS\s+[A-Z]:\\.*>\s*$/.test(cursorLine)) {
			return true;
		}

		// Command Prompt: C:\path>
		if (/^[A-Z]:\\.*>\s*$/.test(cursorLine)) {
			return true;
		}

		// Bash-style prompts ending with $
		if (/\$\s*$/.test(cursorLine)) {
			return true;
		}

		// Root prompts ending with #
		if (/#\s*$/.test(cursorLine)) {
			return true;
		}

		// Starship prompt character
		if (/\u276f\s*$/.test(cursorLine)) {
			return true;
		}

		// Generic prompts ending with > or %
		if (/[>%]\s*$/.test(cursorLine)) {
			return true;
		}

		return false;
	}

	/**
	 * Track terminal for idle on prompt using shell integration sequences.
	 */
	private async _trackIdleOnPrompt(
		terminal: import('../../terminal/browser/terminal.js').ITerminalInstance,
		idleDurationMs: number,
		store: DisposableStore
	): Promise<void> {
		const idleOnPrompt = new DeferredPromise<void>();
		const onData = terminal.onData;
		const scheduler = store.add(new RunOnceScheduler(() => {
			idleOnPrompt.complete();
		}, idleDurationMs));

		const enum TerminalState {
			Initial,
			Prompt,
			Executing,
			PromptAfterExecuting,
		}
		let state: TerminalState = TerminalState.Initial;

		store.add(onData(e => {
			// Look for shell integration sequences: 133;A (prompt), 133;C/D (executed)
			const matches = e.matchAll(/(?:\x1b\]|\x9d)[16]33;(?<type>[ACD])(?:;.*)?(?:\x1b\\|\x07|\x9c)/g);
			for (const match of matches) {
				if (match.groups?.type === 'A') {
					if (state === TerminalState.Initial) {
						state = TerminalState.Prompt;
					} else if (state === TerminalState.Executing) {
						state = TerminalState.PromptAfterExecuting;
					}
				} else if (match.groups?.type === 'C' || match.groups?.type === 'D') {
					state = TerminalState.Executing;
				}
			}
			// Schedule completion when we see prompt after executing
			if (state === TerminalState.PromptAfterExecuting) {
				scheduler.schedule();
			} else {
				scheduler.cancel();
			}
		}));

		return idleOnPrompt.p;
	}

	/**
	 * Set up execution tracking for a cell and run the provided execution function.
	 * Handles the common boilerplate of creating a tracker, updating state,
	 * managing running ranges, and cleaning up on completion.
	 *
	 * @param documentUri URI of the document
	 * @param cell Cell being executed
	 * @param codeRange Range of code being executed
	 * @param executionIdSuffix Suffix for the execution ID (e.g., '', 'console', 'terminal')
	 * @param executeFn Function that performs the actual execution. Receives the tracker
	 *                  and should return true if an error occurred.
	 * @param options Additional options for tracking behavior
	 * @returns true if an error occurred during execution, false otherwise
	 */
	private async _withExecutionTracking(
		documentUri: URI,
		cell: QuartoCodeCell,
		codeRange: Range,
		executionIdSuffix: string,
		executeFn: (tracker: ExecutionTracker) => Promise<boolean>,
		options?: { trackRunningCell?: boolean; persistQueueState?: boolean },
		parentToken?: CancellationToken
	): Promise<boolean> {
		let hadError = false;

		const idPart = executionIdSuffix ? `-${executionIdSuffix}` : '';
		const executionId = `${QUARTO_EXEC_PREFIX}${idPart}-${generateUuid()}`;
		const cts = new CancellationTokenSource(parentToken);
		const deferred = new DeferredPromise<void>();
		const disposables = new DisposableStore();

		const tracker: ExecutionTracker = {
			execution: {
				cellId: cell.id,
				state: CellExecutionState.Running,
				executionId,
				startTime: Date.now(),
				documentUri,
			},
			cts,
			deferred,
			outputSize: 0,
			outputCount: 0,
			disposables,
			displayOutputs: new Map(),
			truncated: false,
		};

		this._executionTrackers.set(cell.id, tracker);

		// Remove this range from the queued ranges (it's now running)
		this._removeFromQueuedRanges(cell.id, codeRange);

		// Track the running range for decorations BEFORE firing state change
		this._runningRanges.set(cell.id, codeRange);

		// Optionally track running cell at document level
		if (options?.trackRunningCell) {
			this._runningCells.set(documentUri, cell.id);
		}

		// Update state to running
		this._setCellState(cell.id, CellExecutionState.Running, documentUri);

		// Clear previous outputs for this cell
		this._outputsByCell.delete(cell.id);

		try {
			hadError = await executeFn(tracker);
		} catch (error) {
			hadError = true;
			if (cts.token.isCancellationRequested) {
				this._setCellState(cell.id, CellExecutionState.Idle, documentUri);
				hadError = false; // Cancellation is not an error
			} else {
				this._logService.error(`[QuartoExecutionManager] Execution failed for cell ${cell.id}:`, error);
				this._setCellState(cell.id, CellExecutionState.Error, documentUri);
				if (error instanceof QuartoSessionEndedError) {
					throw error; // Kernel is gone; let the queue abort the run.
				}
			}
		} finally {
			// Clean up
			if (options?.trackRunningCell) {
				this._runningCells.delete(documentUri);
			}
			this._runningRanges.delete(cell.id);
			this._fragmentProgress.delete(cell.id);
			this._executionTrackers.delete(cell.id);
			disposables.dispose();
			cts.dispose();
			if (options?.persistQueueState) {
				await this._persistQueueState(documentUri);
			}
		}

		return hadError;
	}

	/**
	 * Get code content for a specific range in the document.
	 */
	private async _getCodeInRange(documentUri: URI, range: Range): Promise<string | undefined> {
		try {
			const textModel = await this._getTextModel(documentUri);
			if (!textModel) {
				return undefined;
			}

			return getNormalizedValueInRange(textModel, range);
		} catch (error) {
			this._logService.warn(`[QuartoExecutionManager] Failed to get code in range:`, error);
			return undefined;
		}
	}

	/**
	 * Get code content for a specific range in the document, along with the
	 * code location to send to the kernel for it.
	 *
	 * The location's character offsets are UTF-8 bytes computed from the
	 * document's lines, which is what kernels check against the code: Ark
	 * discards a location whose end does not match the code's last line. The
	 * range can be stale (e.g. lines deleted while the cell was queued), so it
	 * is validated first, the same way `getValueInRange` clamps it, to keep the
	 * code and its location in step.
	 */
	private async _getCodeAndLocationInRange(documentUri: URI, range: Range): Promise<{ code: string; codeLocation: ICodeLocation } | undefined> {
		try {
			const textModel = await this._getTextModel(documentUri);
			if (!textModel) {
				return undefined;
			}

			const validRange = textModel.validateRange(range);
			return {
				code: getNormalizedValueInRange(textModel, validRange),
				codeLocation: createCodeLocation(textModel, documentUri, validRange),
			};
		} catch (error) {
			this._logService.warn(`[QuartoExecutionManager] Failed to get code in range:`, error);
			return undefined;
		}
	}

	/**
	 * Split code into complete language inputs when the feature is enabled and
	 * a language input boundary provider is available.
	 */
	private async _getCodeFragments(languageId: string, code: string, token: CancellationToken): Promise<QuartoCodeFragments> {
		if (!usingQuartoInlineOutputStatementSplitting(this._configurationService)) {
			return { fragments: [code] };
		}

		return await this._getCodeFragmentsFromInputBoundaryProvider(languageId, code, token)
			?? { fragments: [code] };
	}

	/**
	 * Ask a language provider for all input boundaries in one request and split
	 * the code accordingly.
	 *
	 * TODO(console-roundtrip.md Phase 4a): the provider iteration here overlaps
	 * with the shared `provideInputBoundaries` helper in
	 * editor/contrib/positronInputBoundaries. This code isn't migrated because
	 * Quarto's boundary->fragment conversion below differs (it needs per-
	 * fragment `lineRanges` and treats incomplete/invalid boundaries as
	 * fragments), and its vitest coverage only guards the conversion, not the
	 * iteration.
	 */
	private async _getCodeFragmentsFromInputBoundaryProvider(languageId: string, code: string, token: CancellationToken): Promise<QuartoCodeFragments | undefined> {
		const model = this._modelService.createModel(
			code,
			this._languageService.createById(languageId),
			URI.from({ scheme: 'inmemory', path: `/quarto-input-boundaries/${generateUuid()}` })
		);

		try {
			const providers = this._languageFeaturesService.inputBoundaryProvider.ordered(model);
			if (providers.length === 0) {
				return undefined;
			}

			const range = model.getFullModelRange();
			for (const provider of providers) {
				let boundaries: IInputBoundary[] | undefined | null;
				try {
					boundaries = await raceCancellationError(Promise.resolve(provider.provideInputBoundaries(model, range, token)), token);
				} catch (error) {
					if (isCancellationError(error)) {
						throw error;
					}
					this._logService.debug('[QuartoExecutionManager] Failed to query input boundaries; trying the next provider', error);
					continue;
				}

				const fragments = this._getCodeFragmentsFromBoundaries(code, boundaries);
				if (fragments) {
					return fragments;
				}
				this._logService.debug('[QuartoExecutionManager] Ignoring malformed input boundaries; executing the full code range');
				return undefined;
			}
		} finally {
			model.dispose();
		}

		return undefined;
	}

	private _getCodeFragmentsFromBoundaries(code: string, boundaries: unknown): QuartoCodeFragments | undefined {
		if (!Array.isArray(boundaries)) {
			return undefined;
		}

		const lines = code.split('\n');
		const fragments: string[] = [];
		const lineRanges: { start: number; end: number }[] = [];
		let sawValidBoundary = false;
		let nextStart = 0;

		for (const boundary of boundaries) {
			if (!boundary || typeof boundary !== 'object') {
				return undefined;
			}

			const kind = (boundary as IInputBoundary).kind;
			if (kind !== 'whitespace' &&
				kind !== 'complete' &&
				kind !== 'incomplete' &&
				kind !== 'invalid'
			) {
				return undefined;
			}

			const range = (boundary as IInputBoundary).range;
			if (!range ||
				!Number.isInteger(range.start) ||
				!Number.isInteger(range.end) ||
				range.start !== nextStart ||
				range.start < 0 ||
				range.end < range.start ||
				range.end > lines.length
			) {
				return undefined;
			}

			if (kind !== 'whitespace' && range.start === range.end) {
				return undefined;
			}

			sawValidBoundary = true;
			nextStart = range.end;
			if (kind === 'whitespace') {
				continue;
			}

			const fragment = lines.slice(range.start, range.end).join('\n');
			if (fragment.length > 0) {
				fragments.push(fragment);
				// Keep line ranges aligned with fragments so the gutter can map
				// each fragment back to its lines within the executed range.
				lineRanges.push({ start: range.start, end: range.end });
			}
		}

		if (!sawValidBoundary) {
			return undefined;
		}

		if (nextStart !== lines.length) {
			return undefined;
		}

		if (fragments.length === 0) {
			return { fragments: [code] };
		}

		return { fragments, lineRanges };
	}

	async cancelQueuedCell(documentUri: URI, cellId: string): Promise<void> {
		this._logService.debug(`[QuartoExecutionManager] Cancelling queued cell ${cellId} for ${documentUri.toString()}`);

		const queuedCells = this._queuedCells.get(documentUri) ?? [];
		if (!queuedCells.includes(cellId)) {
			this._logService.debug(`[QuartoExecutionManager] Cell ${cellId} is not queued, ignoring cancel request`);
			return;
		}

		// Set state to Idle (this will signal to _executeCell to skip the cell)
		this._setCellState(cellId, CellExecutionState.Idle, documentUri);

		// Remove from queue
		this._removeFromQueue(documentUri, cellId);

		await this._persistQueueState(documentUri);
	}

	async cancelExecution(documentUri: URI, cellId?: string): Promise<void> {
		this._logService.debug(`[QuartoExecutionManager] Cancelling execution for ${documentUri.toString()}${cellId ? `, cell ${cellId}` : ''}`);

		// Interrupt the kernel
		this._kernelManager.interruptKernelForDocument(documentUri);

		// Cancel specific cell or all cells for document
		const queuedCells = this._queuedCells.get(documentUri) ?? [];
		const runningCell = this._runningCells.get(documentUri);

		for (const id of queuedCells) {
			if (!cellId || id === cellId) {
				const tracker = this._executionTrackers.get(id);
				if (tracker) {
					tracker.cts.cancel();
				}
				this._setCellState(id, CellExecutionState.Idle, documentUri);
			}
		}

		// Cancel running cell if requested
		if (runningCell && (!cellId || runningCell === cellId)) {
			const tracker = this._executionTrackers.get(runningCell);
			if (tracker) {
				tracker.cts.cancel();
			}
			this._setCellState(runningCell, CellExecutionState.Idle, documentUri);
		}

		// Clear queued cells
		if (!cellId) {
			this._queuedCells.delete(documentUri);
			this._runningCells.delete(documentUri);
		} else {
			const remaining = queuedCells.filter(id => id !== cellId);
			if (remaining.length > 0) {
				this._queuedCells.set(documentUri, remaining);
			} else {
				this._queuedCells.delete(documentUri);
			}
			if (runningCell === cellId) {
				this._runningCells.delete(documentUri);
			}
		}

		await this._persistQueueState(documentUri);
	}

	getExecutionState(cellId: string): CellExecutionState {
		return this._cellStates.get(cellId) ?? CellExecutionState.Idle;
	}

	getExecutionRange(cellId: string): Range | undefined {
		return this._runningRanges.get(cellId);
	}

	getQueuedRanges(cellId: string): Range[] {
		return [...(this._queuedRanges.get(cellId) ?? [])];
	}

	getFragmentProgress(cellId: string): ICellFragmentProgress | undefined {
		return this._fragmentProgress.get(cellId);
	}

	getQueuedCells(documentUri: URI): string[] {
		return [...(this._queuedCells.get(documentUri) ?? [])];
	}

	getRunningCell(documentUri: URI): string | undefined {
		return this._runningCells.get(documentUri);
	}

	clearExecutionState(documentUri: URI): void {
		const queuedCells = this._queuedCells.get(documentUri) ?? [];
		const runningCell = this._runningCells.get(documentUri);

		// Clear all states for this document's cells
		for (const cellId of queuedCells) {
			this._cellStates.delete(cellId);
			this._outputsByCell.delete(cellId);
			const tracker = this._executionTrackers.get(cellId);
			if (tracker) {
				tracker.cts.cancel();
				tracker.cts.dispose();
				tracker.disposables.dispose();
				this._executionTrackers.delete(cellId);
			}
		}

		if (runningCell) {
			this._cellStates.delete(runningCell);
			this._outputsByCell.delete(runningCell);
			const tracker = this._executionTrackers.get(runningCell);
			if (tracker) {
				tracker.cts.cancel();
				tracker.cts.dispose();
				tracker.disposables.dispose();
				this._executionTrackers.delete(runningCell);
			}
		}

		this._queuedCells.delete(documentUri);
		this._runningCells.delete(documentUri);
	}

	/**
	 * Execute a single cell and collect output.
	 * Internally converts the cell to a range and delegates to _executeRange.
	 */
	private async _executeCell(
		documentUri: URI,
		cell: QuartoCodeCell,
		token?: CancellationToken
	): Promise<{ hadError: boolean; options: QuartoCellExecutionOptions }> {
		// Check if the cell was cancelled while queued
		// This happens when the user clicks the cancel button on a queued cell
		const currentState = this.getExecutionState(cell.id);
		if (currentState !== CellExecutionState.Queued) {
			this._logService.debug(`[QuartoExecutionManager] Cell ${cell.id} was cancelled while queued (state: ${currentState}), skipping execution`);
			return { hadError: false, options: DEFAULT_CELL_EXECUTION_OPTIONS };
		}

		// Look up the current cell position from the document model
		// (the cell may have moved if the document was edited while queued)
		const textModel = await this._getTextModel(documentUri);
		if (!textModel) {
			this._logService.warn(`[QuartoExecutionManager] No text model available for ${documentUri.toString()}`);
			this._setCellState(cell.id, CellExecutionState.Error, documentUri);
			this._removeFromQueue(documentUri, cell.id);
			return { hadError: true, options: DEFAULT_CELL_EXECUTION_OPTIONS };
		}

		const quartoModel = this._documentModelService.getModel(textModel);
		const currentCell = quartoModel.getCellById(cell.id);
		if (!currentCell) {
			this._logService.warn(`[QuartoExecutionManager] Cell ${cell.id} no longer exists in document`);
			this._setCellState(cell.id, CellExecutionState.Error, documentUri);
			this._removeFromQueue(documentUri, cell.id);
			return { hadError: true, options: DEFAULT_CELL_EXECUTION_OPTIONS };
		}

		// Convert the cell to a range covering its code content
		const codeRange = new Range(
			currentCell.codeStartLine,
			1,
			currentCell.codeEndLine,
			textModel.getLineMaxColumn(currentCell.codeEndLine)
		);

		// Parse execution options from cell code
		const code = textModel.getValueInRange(codeRange);
		const { options, optionLineCount, metadata } = parseCellExecutionOptions(code, currentCell.language);

		// Calculate effective code range (excluding option lines at the start)
		let effectiveCodeRange = codeRange;
		if (optionLineCount > 0) {
			effectiveCodeRange = new Range(
				codeRange.startLineNumber + optionLineCount,
				1,
				codeRange.endLineNumber,
				codeRange.endColumn
			);
		}

		// Remove from queue before executing
		this._removeFromQueue(documentUri, cell.id);
		await this._persistQueueState(documentUri);

		// Delegate to the unified range execution with parsed options.
		// Cell YAML options take highest precedence over layout metadata.
		const cellMetadata = Object.keys(metadata).length > 0 ? metadata : undefined;
		const layoutMetadata = this._getEditorLayoutMetadata();
		const executionMetadata = cellMetadata || layoutMetadata
			? { ...layoutMetadata, ...cellMetadata }
			: undefined;
		const hadError = await this._executeRange(documentUri, currentCell, effectiveCodeRange, options, token, executionMetadata);
		return { hadError, options };
	}

	/**
	 * Set up message handlers for runtime output.
	 * @param tracker Execution tracker
	 * @param session Runtime session
	 * @param documentUri Document URI
	 * @param onError Optional callback invoked when an error message is received
	 * @param executionId Execution ID whose messages should be handled
	 * @param onComplete Callback invoked when the execution becomes idle
	 * @param disposables Store for the message handler disposables
	 */
	private _setupMessageHandlers(
		tracker: ExecutionTracker,
		session: ILanguageRuntimeSession,
		documentUri: URI,
		onError?: () => void,
		executionId = tracker.execution.executionId,
		onComplete: () => void = () => tracker.deferred.complete(),
		disposables = tracker.disposables
	): void {
		// Handle output messages (display_data)
		disposables.add(session.onDidReceiveRuntimeMessageOutput(message => {
			if (message.parent_id !== executionId) {
				return;
			}
			// Cast to ILanguageRuntimeMessageWebOutput to get resource_roots if available
			const webMessage = message as ILanguageRuntimeMessageWebOutput;
			this._handleOutputMessage(tracker, documentUri, message.data, message.outputMetadata, message.output_id, webMessage);
		}));

		// Handle result messages (execute_result) - these are computation results like "2 + 3"
		disposables.add(session.onDidReceiveRuntimeMessageResult(message => {
			if (message.parent_id !== executionId) {
				return;
			}
			this._handleOutputMessage(tracker, documentUri, message.data, message.outputMetadata, message.output_id);
		}));

		// Handle update messages (update_display_data), e.g. more layers on an R plot
		disposables.add(session.onDidReceiveRuntimeMessageUpdateOutput(message => {
			if (message.parent_id !== executionId) {
				return;
			}
			this._handleUpdateOutputMessage(tracker, documentUri, message);
		}));

		// Handle stream messages (stdout/stderr)
		disposables.add(session.onDidReceiveRuntimeMessageStream(message => {
			if (message.parent_id !== executionId) {
				return;
			}
			const mime = message.name === 'stderr' ? 'application/vnd.code.notebook.stderr' : 'application/vnd.code.notebook.stdout';
			this._addOutput(tracker, documentUri, [{
				mime,
				data: message.text,
			}]);
		}));

		// Handle error messages
		disposables.add(session.onDidReceiveRuntimeMessageError(message => {
			if (message.parent_id !== executionId) {
				return;
			}
			// Notify caller that an error occurred
			onError?.();
			this._addOutput(tracker, documentUri, [{
				mime: 'application/vnd.code.notebook.error',
				data: JSON.stringify({
					name: message.name,
					message: message.message,
					stack: message.traceback.join('\n'),
				}),
			}]);
		}));

		// Handle state messages (completion detection)
		disposables.add(session.onDidReceiveRuntimeMessageState(message => {
			if (message.parent_id !== executionId) {
				return;
			}
			if (message.state === RuntimeOnlineState.Idle) {
				this._logService.debug(`[QuartoExecutionManager] Execution completed for ${executionId}`);
				onComplete();
			}
		}));
	}

	/**
	 * Handle output message data from runtime.
	 *
	 * @param outputId The runtime display ID, if any. When set, the stored
	 *   output is recorded so later `update_display_data` messages replace it.
	 */
	private _handleOutputMessage(
		tracker: ExecutionTracker,
		documentUri: URI,
		data: Record<string, unknown>,
		outputMetadata?: Record<string, unknown>,
		outputId?: string,
		runtimeMessage?: ILanguageRuntimeMessageWebOutput
	): void {
		const { items, webviewMetadata } = this._toCellOutputContent(data, runtimeMessage);
		if (items.length === 0) {
			return;
		}
		const output = this._addOutput(tracker, documentUri, items, webviewMetadata, outputMetadata);
		if (output && outputId) {
			tracker.displayOutputs.set(outputId, output);
		}
	}

	/**
	 * Handle an `update_display_data` message: replace the output this run
	 * shows for the same display ID. A display from an earlier chunk, or one
	 * whose `display_data` never arrived, is shown as a new output in the
	 * current chunk; other cells are never changed.
	 */
	private _handleUpdateOutputMessage(
		tracker: ExecutionTracker,
		documentUri: URI,
		message: ILanguageRuntimeMessageUpdateOutput
	): void {
		const { items, webviewMetadata } = this._toCellOutputContent(message.data);
		if (items.length === 0) {
			return;
		}

		const cellId = tracker.execution.cellId;
		const previous = tracker.displayOutputs.get(message.output_id);
		if (!previous) {
			const output = this._addOutput(tracker, documentUri, items, webviewMetadata, message.outputMetadata);
			if (output) {
				tracker.displayOutputs.set(message.output_id, output);
			}
			return;
		}

		const delta = sizeOfItems(items) - sizeOfItems(previous.items);
		if (tracker.outputSize + delta > DEFAULT_EXECUTION_CONFIG.maxOutputSize) {
			this._logService.warn(`[QuartoExecutionManager] Output size limit reached for cell ${cellId}; keeping the previous display output`);
			return;
		}

		const outputs = this._outputsByCell.get(cellId);
		const index = outputs?.indexOf(previous) ?? -1;
		if (!outputs || index === -1) {
			this._logService.debug(`[QuartoExecutionManager] Display output for ${message.output_id} is no longer shown in cell ${cellId}`);
			return;
		}

		// An update without metadata keeps the previous image size.
		const output: ICellOutput = {
			outputId: previous.outputId,
			items,
			webviewMetadata,
			outputMetadata: message.outputMetadata ?? previous.outputMetadata,
		};
		outputs[index] = output;
		tracker.displayOutputs.set(message.output_id, output);
		// After truncation the size stays pinned at the limit, so a smaller
		// replacement does not make room for outputs after the notice.
		if (!tracker.truncated) {
			tracker.outputSize += delta;
		}

		this._onDidUpdateOutput.fire({ cellId, output, documentUri });
	}

	/**
	 * Convert runtime output data into output items, in MIME preference order,
	 * and detect whether the output needs webview rendering.
	 */
	private _toCellOutputContent(
		data: Record<string, unknown>,
		runtimeMessage?: ILanguageRuntimeMessageWebOutput
	): { items: ICellOutputItem[]; webviewMetadata?: ICellOutputWebviewMetadata } {
		const outputItems: ICellOutputItem[] = [];

		// Process MIME types in order of preference
		const mimeOrder = [
			'text/html',
			'image/svg+xml',
			'image/png',
			'image/jpeg',
			'image/gif',
			'application/json',
			'text/markdown',
			'text/latex',
			'text/plain',
		];

		// Determine which rich MIME types are present to filter out redundant text/plain.
		// When a richer representation (HTML, images) is available, we should not
		// show the plain text fallback as it duplicates the content.
		// Exception: when a data or object explorer is present, always keep text/plain.
		// The explorers are live components that won't work after the document is
		// closed and reopened; text/plain serves as the cache-safe fallback for that case.
		const explorerMimeTypes = [DATA_EXPLORER_MIME_TYPE, OBJECT_EXPLORER_MIME_TYPE];
		const hasHtml = 'text/html' in data;
		const hasImage = mimeOrder.some(mime =>
			mime.startsWith('image/') && mime in data
		);
		const hasExplorer = explorerMimeTypes.some(mime => data[mime] !== undefined);
		const shouldExcludePlainText = (hasHtml || hasImage) && !hasExplorer;

		for (const mime of mimeOrder) {
			// Skip text/plain when a richer representation is available
			if (mime === 'text/plain' && shouldExcludePlainText) {
				continue;
			}

			if (mime in data) {
				const value = data[mime];
				if (typeof value === 'string') {
					outputItems.push({ mime, data: value });
				} else if (value !== undefined) {
					outputItems.push({ mime, data: JSON.stringify(value) });
				}
			}
		}

		// Handle any remaining MIME types, skipping Positron-internal types
		// that are used for comm channel metadata and should not be rendered
		// as output. The explorer MIME types are allowed through so they can
		// be rendered inline.
		for (const [mime, value] of Object.entries(data)) {
			if (!mimeOrder.includes(mime) && value !== undefined &&
				(!mime.startsWith('application/vnd.positron.') ||
					explorerMimeTypes.includes(mime))) {
				if (typeof value === 'string') {
					outputItems.push({ mime, data: value });
				} else {
					outputItems.push({ mime, data: JSON.stringify(value) });
				}
			}
		}

		let webviewMetadata: ICellOutputWebviewMetadata | undefined;
		if (outputItems.length > 0) {
			// Detect if this output needs webview rendering
			const webviewType = getWebviewMessageType(outputItems);
			if (webviewType) {
				webviewMetadata = {
					webviewType,
					rawData: data,
					resourceRoots: runtimeMessage?.resource_roots?.map(r => {
						// Convert UriComponents to string
						if (typeof r === 'string') {
							return r;
						}
						// Handle URI-like objects
						return (r as { path?: string }).path ?? JSON.stringify(r);
					}),
				};
			}
		}

		return { items: outputItems, webviewMetadata };
	}

	/**
	 * Add output to a cell, respecting size and count limits.
	 *
	 * @returns The stored output, or undefined when the output was dropped or
	 *   replaced by the truncation notice.
	 */
	private _addOutput(
		tracker: ExecutionTracker,
		documentUri: URI,
		items: ICellOutputItem[],
		webviewMetadata?: ICellOutputWebviewMetadata,
		outputMetadata?: Record<string, unknown>
	): ICellOutput | undefined {
		// Check output limits
		if (tracker.outputCount >= DEFAULT_EXECUTION_CONFIG.maxOutputItems) {
			this._logService.warn(`[QuartoExecutionManager] Output count limit reached for cell ${tracker.execution.cellId}`);
			return undefined;
		}

		const newSize = sizeOfItems(items);

		// Check size limit
		if (tracker.outputSize + newSize > DEFAULT_EXECUTION_CONFIG.maxOutputSize) {
			// One notice per run, even when a burst of plot updates keeps
			// going over the limit
			if (tracker.truncated) {
				this._logService.debug(`[QuartoExecutionManager] Dropping output for cell ${tracker.execution.cellId} after truncation`);
				return undefined;
			}
			tracker.truncated = true;

			// Truncate output
			this._logService.warn(`[QuartoExecutionManager] Output size limit reached for cell ${tracker.execution.cellId}`);

			// Add truncation notice
			const truncationOutput: ICellOutput = {
				outputId: generateUuid(),
				items: [{
					mime: 'text/plain',
					data: '[Output truncated due to size limit]',
				}],
			};

			const outputs = this._outputsByCell.get(tracker.execution.cellId) ?? [];
			outputs.push(truncationOutput);
			this._outputsByCell.set(tracker.execution.cellId, outputs);

			this._onDidReceiveOutput.fire({
				cellId: tracker.execution.cellId,
				output: truncationOutput,
				documentUri,
			});

			// Set size to max to prevent further outputs
			tracker.outputSize = DEFAULT_EXECUTION_CONFIG.maxOutputSize;
			return undefined;
		}

		// Create output with optional webview metadata
		const output: ICellOutput = {
			outputId: generateUuid(),
			items,
			webviewMetadata,
			outputMetadata,
		};

		// Store output
		const outputs = this._outputsByCell.get(tracker.execution.cellId) ?? [];
		outputs.push(output);
		this._outputsByCell.set(tracker.execution.cellId, outputs);

		// Update tracker
		tracker.outputSize += newSize;
		tracker.outputCount++;

		// Fire event
		this._onDidReceiveOutput.fire({
			cellId: tracker.execution.cellId,
			output,
			documentUri,
		});

		return output;
	}

	/**
	 * Pin any editor showing the given document.
	 *
	 * Quarto documents open as preview tabs, which are silently replaced when
	 * the user opens another file. Running code signals the user intends to
	 * work with the document, not just preview it -- and in inline output mode
	 * it creates a backing runtime session -- so we pin the tab to prevent it
	 * from being closed out from under a live session. This mirrors the
	 * notebook behavior where running a cell pins the editor.
	 */
	private _pinEditorForDocument(documentUri: URI): void {
		for (const { groupId, editor } of this._editorService.findEditors(documentUri)) {
			this._editorGroupsService.getGroup(groupId)?.pinEditor(editor);
		}
	}

	/**
	 * Get the text model for a document URI.
	 */
	private async _getTextModel(documentUri: URI): Promise<ITextModel | undefined> {
		const editors = this._editorService.findEditors(documentUri);
		if (editors.length === 0) {
			return undefined;
		}

		const editorInput = editors[0];
		const model = await editorInput.editor.resolve();
		if (!model || !('textEditorModel' in model)) {
			return undefined;
		}

		return model.textEditorModel as ITextModel;
	}

	/**
	 * Set cell execution state and fire event.
	 */
	private _setCellState(cellId: string, state: CellExecutionState, documentUri: URI): void {
		const previousState = this._cellStates.get(cellId) ?? CellExecutionState.Idle;
		if (previousState === state) {
			return;
		}

		this._cellStates.set(cellId, state);

		const tracker = this._executionTrackers.get(cellId);
		const execution: CellExecution = tracker?.execution ?? {
			cellId,
			state,
			executionId: '',
			documentUri,
		};

		// Set endTime when execution finishes (Completed or Error)
		const isFinished = state === CellExecutionState.Completed || state === CellExecutionState.Error;
		this._onDidChangeExecutionState.fire({
			execution: {
				...execution,
				state,
				...(isFinished && !execution.endTime ? { endTime: Date.now() } : {}),
			},
			previousState,
		});
	}

	/**
	 * Add a cell to the execution queue.
	 */
	private _addToQueue(documentUri: URI, cellId: string): void {
		const queued = this._queuedCells.get(documentUri) ?? [];
		if (!queued.includes(cellId)) {
			queued.push(cellId);
			this._queuedCells.set(documentUri, queued);
		}
	}

	/**
	 * Remove a cell from the execution queue.
	 */
	private _removeFromQueue(documentUri: URI, cellId: string): void {
		const queued = this._queuedCells.get(documentUri);
		if (queued) {
			const index = queued.indexOf(cellId);
			if (index >= 0) {
				queued.splice(index, 1);
				if (queued.length === 0) {
					this._queuedCells.delete(documentUri);
				}
			}
		}
	}

	/**
	 * Set the fragment-level execution progress for a cell and notify listeners.
	 * The fragment at `executingIndex` is currently executing; earlier fragments
	 * are considered executed and later ones pending.
	 */
	private _setFragmentProgress(cellId: string, fragmentRanges: Range[], executingIndex: number): void {
		this._fragmentProgress.set(cellId, {
			executed: fragmentRanges.slice(0, executingIndex),
			executing: fragmentRanges[executingIndex],
			pending: fragmentRanges.slice(executingIndex + 1),
		});
		this._onDidChangeFragmentProgress.fire({ cellId });
	}

	/**
	 * Add a range to the queued ranges for a cell.
	 */
	private _addToQueuedRanges(cellId: string, range: Range): void {
		const ranges = this._queuedRanges.get(cellId) ?? [];
		// Check if this exact range is already queued (by line numbers)
		const exists = ranges.some(r =>
			r.startLineNumber === range.startLineNumber &&
			r.endLineNumber === range.endLineNumber
		);
		if (!exists) {
			ranges.push(range);
			this._queuedRanges.set(cellId, ranges);
		}
	}

	/**
	 * Remove a range from the queued ranges for a cell.
	 */
	private _removeFromQueuedRanges(cellId: string, range: Range): void {
		const ranges = this._queuedRanges.get(cellId);
		if (ranges) {
			const index = ranges.findIndex(r =>
				r.startLineNumber === range.startLineNumber &&
				r.endLineNumber === range.endLineNumber
			);
			if (index >= 0) {
				ranges.splice(index, 1);
				if (ranges.length === 0) {
					this._queuedRanges.delete(cellId);
				}
			}
		}
	}

	/**
	 * Get the storage key for a document's queue state.
	 */
	private _getStorageKey(documentUri: URI): string {
		const workspaceId = this._workspaceContextService.getWorkspace().id;
		return `${EXECUTION_QUEUE_KEY_PREFIX}.${workspaceId}.${documentUri.toString()}`;
	}

	/**
	 * Persist queue state to ephemeral storage.
	 */
	private async _persistQueueState(documentUri: URI): Promise<void> {
		const key = this._getStorageKey(documentUri);
		const state: SerializedQueueState = {
			queuedCells: this._queuedCells.get(documentUri) ?? [],
			runningCell: this._runningCells.get(documentUri),
		};

		try {
			await this._ephemeralStateService.setItem(key, state);
		} catch (error) {
			this._logService.warn(`[QuartoExecutionManager] Failed to persist queue state:`, error);
		}
	}

	/**
	 * Compute output layout metadata from the active text editor.
	 * Returns dimensions used by the kernel to size outputs (e.g. plot
	 * rendering). Uses the same formula as QuartoOutputViewZone._getWidth().
	 */
	private _getEditorLayoutMetadata(): EditorLayoutMetadata | undefined {
		const editorControl = this._editorService.activeTextEditorControl;
		if (isCodeEditor(editorControl)) {
			const layoutInfo = editorControl.getLayoutInfo();
			return {
				output_width_px: layoutInfo.contentWidth - layoutInfo.verticalScrollbarWidth - 4,
				output_pixel_ratio: getWindow(editorControl.getContainerDomNode()).devicePixelRatio,
			};
		}
		return undefined;
	}

	/**
	 * Restore queue state from ephemeral storage.
	 * This is called on startup to restore queued cells that survived a reload.
	 */
	private async _restoreQueueState(): Promise<void> {
		// Note: We don't have a way to enumerate all keys in ephemeral state,
		// so we can't restore queue state for all documents.
		// Queue restoration would need to be triggered when a document opens.
		// For now, this is a placeholder for future enhancement.
		this._logService.debug('[QuartoExecutionManager] Queue state restoration not implemented');
	}
}
