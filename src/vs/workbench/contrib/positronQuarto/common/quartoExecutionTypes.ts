/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { Event } from '../../../../base/common/event.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { QuartoCodeCell } from './quartoTypes.js';
import { Range } from '../../../../editor/common/core/range.js';
import { ILanguageRuntimeCodeExecutedEvent } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';

/**
 * MIME type for Positron inline data explorer.
 */
export const DATA_EXPLORER_MIME_TYPE = 'application/vnd.positron.dataExplorer+json';

export { OBJECT_EXPLORER_MIME_TYPE } from '../../../services/positronObjectExplorer/common/objectExplorerBackend.js';

// Service decorators
export const IQuartoOutputCacheService = createDecorator<IQuartoOutputCacheService>('quartoOutputCacheService');

export const IQuartoExecutionManager = createDecorator<IQuartoExecutionManager>('quartoExecutionManager');

/**
 * State of a cell's execution.
 */
export enum CellExecutionState {
	/** Cell is not executing */
	Idle = 'idle',
	/** Cell is queued for execution */
	Queued = 'queued',
	/** Cell is currently running */
	Running = 'running',
	/** Cell execution completed successfully */
	Completed = 'completed',
	/** Cell execution failed */
	Error = 'error',
}

/**
 * Information about a cell execution.
 */
export interface CellExecution {
	/** ID of the cell being executed */
	readonly cellId: string;
	/** Current execution state */
	readonly state: CellExecutionState;
	/** Unique ID for this execution instance */
	readonly executionId: string;
	/** Timestamp when execution started (ms since epoch) */
	readonly startTime?: number;
	/** Timestamp when execution ended (ms since epoch) */
	readonly endTime?: number;
	/** Document URI for this execution */
	readonly documentUri: URI;
}

/**
 * Fragment-level execution progress for a cell whose code was split into
 * individual statements via an input boundary provider.
 *
 * Only populated when statement splitting is active and produced more than one
 * fragment; callers should fall back to the whole-cell running treatment when
 * this is undefined. All ranges use absolute (1-based) document line numbers.
 */
export interface ICellFragmentProgress {
	/** Line ranges of fragments that have finished executing. */
	readonly executed: Range[];
	/** Line range of the fragment currently executing, if any. */
	readonly executing: Range | undefined;
	/** Line ranges of fragments queued but not yet executed. */
	readonly pending: Range[];
}

/**
 * Output item from cell execution.
 * Simplified representation of notebook cell output.
 */
export interface ICellOutputItem {
	/** MIME type of the output */
	readonly mime: string;
	/** Output data as base64 string or text */
	readonly data: string;
}

/**
 * Type of webview rendering needed for an output.
 */
export type WebviewOutputType = 'widget' | 'display' | 'preload' | null;

/**
 * Metadata for outputs that may require webview rendering.
 * Contains the original runtime message data for complex output types.
 */
export interface ICellOutputWebviewMetadata {
	/** The type of webview rendering needed */
	readonly webviewType: WebviewOutputType;
	/** The raw data object from the runtime message (MIME type -> data mapping) */
	readonly rawData: Record<string, unknown>;
	/** Resource roots from the runtime message, if any */
	readonly resourceRoots?: string[];
}

/**
 * A cell output containing one or more output items.
 */
export interface ICellOutput {
	/** Unique ID for this output */
	readonly outputId: string;
	/** The output items */
	readonly items: ICellOutputItem[];
	/** Optional metadata for webview rendering */
	readonly webviewMetadata?: ICellOutputWebviewMetadata;
	/** Optional per-mime output metadata e.g. `{ 'image/png': { width, height } }` */
	readonly outputMetadata?: Record<string, unknown>;
}

/**
 * Event emitted when execution state changes.
 */
export interface ExecutionStateChangeEvent {
	/** The cell execution info */
	readonly execution: CellExecution;
	/** Previous state */
	readonly previousState: CellExecutionState;
}

/**
 * Event emitted when output is received.
 */
export interface ExecutionOutputEvent {
	/** ID of the cell that produced the output */
	readonly cellId: string;
	/** The output */
	readonly output: ICellOutput;
	/** Document URI */
	readonly documentUri: URI;
}

/**
 * Event emitted when a cell's fragment-level execution progress changes.
 */
export interface FragmentProgressChangeEvent {
	/** ID of the cell whose fragment progress changed */
	readonly cellId: string;
}

/**
 * Event emitted at the start of an execution gesture (Run Cell, Run All, etc.),
 * before any cells begin running. Consumers use this to re-arm behaviors that a
 * fresh gesture should reset, such as auto-scrolling to reveal inline output.
 */
export interface WillExecuteEvent {
	/** Document URI whose cells are about to execute */
	readonly documentUri: URI;
}

/**
 * Configuration for execution behavior.
 */
export interface IQuartoExecutionConfig {
	/** Maximum output size in bytes before truncation. Default: 10MB */
	readonly maxOutputSize: number;
	/** Maximum number of output items per cell. Default: 100 */
	readonly maxOutputItems: number;
}

/**
 * Default execution configuration values.
 */
export const DEFAULT_EXECUTION_CONFIG: IQuartoExecutionConfig = {
	maxOutputSize: 10 * 1024 * 1024, // 10MB
	maxOutputItems: 100,
};

/**
 * Interface for the Quarto execution manager service.
 */
export interface IQuartoExecutionManager {
	readonly _serviceBrand: undefined;

	/**
	 * Event fired when execution state changes.
	 */
	readonly onDidChangeExecutionState: Event<ExecutionStateChangeEvent>;

	/**
	 * Event fired when output is received from execution.
	 */
	readonly onDidReceiveOutput: Event<ExecutionOutputEvent>;

	/**
	 * Event fired when the runtime updates an output it displayed earlier
	 * (a Jupyter `update_display_data` message), for example when an R plot
	 * gets more layers. `event.output.outputId` equals the `outputId` of an
	 * output already fired through {@link onDidReceiveOutput} for the same
	 * `cellId` and `documentUri`; consumers replace that output with
	 * `event.output`.
	 */
	readonly onDidUpdateOutput: Event<ExecutionOutputEvent>;

	/**
	 * Event fired when a cell's fragment-level execution progress changes.
	 * Used to update the gutter as individual statements execute within a cell.
	 */
	readonly onDidChangeFragmentProgress: Event<FragmentProgressChangeEvent>;

	/**
	 * Event fired at the start of an execution gesture (Run Cell, Run All,
	 * etc.), before any cells begin running.
	 */
	readonly onWillExecute: Event<WillExecuteEvent>;

	/**
	 * Execute a single cell.
	 * @param documentUri URI of the document
	 * @param cell Cell to execute
	 * @param token Optional cancellation token
	 */
	executeCell(documentUri: URI, cell: QuartoCodeCell, token?: CancellationToken): Promise<void>;

	/**
	 * Execute multiple cells sequentially.
	 * @param documentUri URI of the document
	 * @param cells Cells to execute in order
	 * @param token Optional cancellation token
	 */
	executeCells(documentUri: URI, cells: QuartoCodeCell[], token?: CancellationToken): Promise<void>;

	/**
	 * Execute a set of cells, identified by their ranges.
	 *
	 * @param documentUri URI of the document
	 * @param cellRanges Ranges of the cells to execute
	 * @param token Optional cancellation token
	 */
	executeCellRanges(documentUri: URI, cellRanges: Range[], token?: CancellationToken): Promise<void>;

	/**
	 * Execute inline cells for the "Execute Code" action.
	 * Unlike executeCellRanges which executes whole cells, this method executes
	 * just the code in the specified ranges, even if they are partial cells.
	 * The output replaces any previous output for the containing cell.
	 *
	 * @param documentUri URI of the document
	 * @param codeRanges Ranges of code to execute (can be partial cells)
	 * @param token Optional cancellation token
	 */
	executeInlineCells(documentUri: URI, codeRanges: Range[], token?: CancellationToken, executionMetadata?: Record<string, unknown>[]): Promise<void>;

	/**
	 * Code from a Quarto cell, as the console should run it: for a cell that
	 * runs in ggsql, without the cell's option lines at its top, which a cell
	 * run strips but a selection or statement can include, and led by the
	 * cell's `-- @connect:` line when the code needs it to reach the cell's
	 * database; any other code as it is.
	 *
	 * @param documentUri The Quarto document.
	 * @param lineNumber A line of the cell the code comes from (1-based), or
	 *   undefined when the code is a whole cell's, without its option lines, as
	 *   the Quarto extension runs a cell; the cell is then the first whose code
	 *   it is.
	 * @param code The selection, statement or cell about to run.
	 * @param sessionId The session it will run in, if known.
	 */
	consoleCode(documentUri: URI, lineNumber: number | undefined, code: string, sessionId: string | undefined): Promise<string>;

	/**
	 * Cancel execution for a document.
	 * @param documentUri URI of the document
	 * @param cellId Optional specific cell ID to cancel. If not provided, cancels all.
	 */
	cancelExecution(documentUri: URI, cellId?: string): Promise<void>;

	/**
	 * Cancel a queued cell without interrupting the kernel.
	 * Use this when a cell is queued but hasn't started running yet.
	 * Unlike cancelExecution, this does NOT interrupt the kernel, so any
	 * currently running cell will continue to execute.
	 * @param documentUri URI of the document
	 * @param cellId Cell ID to cancel
	 */
	cancelQueuedCell(documentUri: URI, cellId: string): Promise<void>;

	/**
	 * Get the current execution state for a cell.
	 * @param cellId Cell ID
	 */
	getExecutionState(cellId: string): CellExecutionState;

	/**
	 * Get the current execution range for a cell (for partial cell execution).
	 * Returns undefined if the cell is not currently executing a partial range.
	 * @param cellId Cell ID
	 */
	getExecutionRange(cellId: string): Range | undefined;

	/**
	 * Get the queued ranges for a cell (for linewise execution queuing).
	 * Returns an empty array if no ranges are queued.
	 * @param cellId Cell ID
	 */
	getQueuedRanges(cellId: string): Range[];

	/**
	 * Get the fragment-level execution progress for a cell.
	 * Only populated when the cell's code was split into individual statements
	 * via an input boundary provider; returns undefined otherwise (callers
	 * should fall back to the whole-cell running treatment).
	 * @param cellId Cell ID
	 */
	getFragmentProgress(cellId: string): ICellFragmentProgress | undefined;

	/**
	 * Get IDs of cells currently queued for execution.
	 * @param documentUri URI of the document
	 */
	getQueuedCells(documentUri: URI): string[];

	/**
	 * Get the currently running cell for a document.
	 * @param documentUri URI of the document
	 */
	getRunningCell(documentUri: URI): string | undefined;

	/**
	 * Clear all execution state for a document.
	 * @param documentUri URI of the document
	 */
	clearExecutionState(documentUri: URI): void;

	/**
	 * Event that fires when the manager executes code
	 */
	onDidExecuteCode: Event<ILanguageRuntimeCodeExecutedEvent>;

}

// ============================================================================
// Output Cache Types
// ============================================================================

/**
 * Cached output for a single cell.
 */
export interface ICachedCellOutput {
	/** Cell ID from the document model */
	readonly cellId: string;
	/** Hash of cell content for validation */
	readonly contentHash: string;
	/** Cell label if present */
	readonly label?: string;
	/** Source code of the cell */
	readonly source?: string;
	/** Stored outputs */
	readonly outputs: ICellOutput[];
}

/**
 * The layout version of the output cache files, stored as `metadata.quarto_cache_version` in each file.
 * `positron.notebooks.getOutputCache()` reports it as `schema`. A file with another version is not read.
 */
export const CACHE_VERSION = 1;

/**
 * Whether a pushed cell can be applied. A cell is matched by its content hash and stored under its
 * id, so one with neither is unusable.
 */
export function isPushableCell(cell: Pick<ICachedCellOutput, 'cellId' | 'contentHash'>): boolean {
	return cell.cellId.length > 0 && cell.contentHash.length > 0;
}

/**
 * Cached document containing cell outputs.
 */
export interface ICachedDocument {
	/** Original qmd file URI */
	readonly sourceUri: string;
	/** Timestamp of last update (ms since epoch) */
	readonly lastUpdated: number;
	/** Cells with outputs */
	readonly cells: ICachedCellOutput[];
}

/**
 * Cache configuration values.
 */
export interface IQuartoCacheConfig {
	/** Maximum cache size in bytes. Default: 100MB */
	readonly maxCacheSize: number;
	/** Debounce delay for cache writes in ms. Default: 1000 */
	readonly writeDebounceMs: number;
}

/**
 * Default cache configuration.
 */
export const DEFAULT_CACHE_CONFIG: IQuartoCacheConfig = {
	maxCacheSize: 100 * 1024 * 1024, // 100 MB
	writeDebounceMs: 1000,
};

/**
 * Service for persisting and loading Quarto cell outputs.
 * Outputs are stored as ipynb files in global storage for cross-workspace persistence.
 */
export interface IQuartoOutputCacheService {
	readonly _serviceBrand: undefined;

	/** The directory the cache files are written to. */
	readonly cacheDirectory: URI;

	/**
	 * Load cached outputs for a document.
	 * Returns undefined if no cache exists or cache is invalid.
	 */
	loadCache(documentUri: URI): Promise<ICachedDocument | undefined>;

	/**
	 * Save output for a cell. Marks the document as dirty for debounced write.
	 */
	saveOutput(documentUri: URI, cellId: string, contentHash: string, label: string | undefined, output: ICellOutput, source?: string): void;

	/**
	 * Parse an ipynb string in Positron's cache format into cached cells, without touching the cache.
	 *
	 * @returns The document, or `undefined` when the JSON is not a Positron cache file.
	 * @throws When the text is not valid JSON, or the file has a `quarto_cache_version` other than {@link CACHE_VERSION}.
	 */
	parseIpynb(documentUri: URI, text: string): ICachedDocument | undefined;

	/**
	 * Merge cells into the cache of a document no editor is drawing: each cell replaces the cache
	 * entry of the same cell id, and entries for cells not mentioned stay. The file is on disk when
	 * the promise resolves. A cell with an empty cell id or content hash is not applied.
	 */
	mergeCells(documentUri: URI, cells: readonly ICachedCellOutput[]): Promise<{ merged: number; invalid: number }>;

	/**
	 * Replace the cached output that has the same `outputId` in a cell, e.g.
	 * when the runtime updates a displayed plot. Does nothing when the cell
	 * or the output is not in the cache.
	 */
	replaceOutput(documentUri: URI, cellId: string, output: ICellOutput): void;

	/**
	 * Clear outputs for a cell in the cache.
	 */
	clearCellOutputs(documentUri: URI, cellId: string): void;

	/**
	 * Mark document as needing cache update.
	 */
	markDirty(documentUri: URI): void;

	/**
	 * Force immediate cache write for a document.
	 */
	flushCache(documentUri: URI): Promise<void>;

	/**
	 * Flush all pending caches (for shutdown).
	 */
	flushAll(): Promise<void>;

	/**
	 * Clear cache for a document.
	 */
	clearCache(documentUri: URI): Promise<void>;

	/**
	 * Run cache cleanup (LRU eviction and age-based cleanup).
	 */
	runCleanup(): Promise<void>;

	/**
	 * Get all cached outputs for a document.
	 * Returns outputs from in-memory cache if available, otherwise from disk.
	 */
	getCachedOutputs(documentUri: URI): Map<string, ICellOutput[]>;

	/**
	 * Find and transfer cache from an untitled document to a file document.
	 * This is used when an untitled document is saved to a file - the cache
	 * needs to be transferred to the new file URI.
	 *
	 * @param fileUri The file URI to transfer cache to
	 * @param contentHashes Content hashes of cells in the file
	 * @returns The transferred cached document, or undefined if no match found
	 */
	findAndTransferFromUntitled(fileUri: URI, contentHashes: string[]): ICachedDocument | undefined;

	/**
	 * Find cache by content hash, searching both in-memory and on-disk caches.
	 * This is used when a document (especially untitled) can't find its cache
	 * by direct URI lookup - the document may have a different URI after window
	 * reload but the content hashes will still match.
	 *
	 * @param targetUri The URI to bind the found cache to
	 * @param contentHashes Content hashes of cells in the document
	 * @returns The matched cached document, or undefined if no match found
	 */
	findCacheByContentHash(targetUri: URI, contentHashes: string[]): Promise<ICachedDocument | undefined>;

	/**
	 * Get information about the cache for display purposes.
	 * @returns Cache info including total size, file count, and cache directory URI
	 */
	getCacheInfo(): Promise<ICacheInfo>;

	/**
	 * Clear all cached outputs (entire cache directory).
	 * Also clears in-memory cache state.
	 * @returns Result containing number of files deleted and total bytes freed, or error information
	 */
	clearAllCaches(): Promise<IClearCacheResult>;

	/**
	 * Get the cache file path for a document.
	 * @param documentUri URI of the source document
	 * @returns URI of the cache file (ipynb format)
	 */
	getCachePath(documentUri: URI): URI;
}

/**
 * Information about the output cache.
 */
export interface ICacheInfo {
	/** Total size of all cached files in bytes */
	readonly totalSizeBytes: number;
	/** Number of cache files */
	readonly fileCount: number;
	/** URI of the cache directory */
	readonly cacheDir: URI;
}

/**
 * Result of clearing the cache.
 */
export interface IClearCacheResult {
	/** Whether the operation succeeded */
	readonly success: boolean;
	/** Number of files deleted */
	readonly filesDeleted: number;
	/** Total bytes freed */
	readonly bytesFreed: number;
	/** Error messages for any files that failed to delete */
	readonly errors: string[];
}
