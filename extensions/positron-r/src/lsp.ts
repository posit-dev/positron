/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as positron from 'positron';
import * as path from 'path';
import { PromiseHandles, timeout } from './util';
import { RStatementRangeProvider } from './statement-range';
import { RInputBoundaryProvider } from './input-boundaries';
import { LOGGER } from './extension';
import { RErrorHandler } from './error-handler';

import {
	DidChangeConfigurationNotification,
	LanguageClient,
	LanguageClientOptions,
	State,
	StreamInfo,
	RevealOutputChannelOn,
	Trace
} from 'vscode-languageclient/node';

import { Socket } from 'net';
import { RHelpTopicProvider } from './help';
import { R_DOCUMENT_SELECTORS } from './provider';
import { VirtualDocumentProvider } from './virtual-documents';
import { isQuartoInlineOutputEnabled } from './quarto';
import { getRConfig, rConfigKey } from './r-config';
import { R_CONFIG_SECTION, R_LSP_SETTINGS, rLspSettingName } from './r-config-source';
import {
	QUARTO_CELLS_NOTEBOOK_TYPE,
	claimQuartoCells,
	hasQuartoCellsOwner,
	onDidChangeQuartoCellsOwnership,
	releaseQuartoCells,
} from './quarto-cells';

// Regex to match Quarto virtual document files: .vdoc.[uuid].[ext]
const VDOC_PATTERN = /^\.vdoc\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\w+$/i;

// Selector for Quarto virtual documents.
const VDOC_SELECTOR = { language: 'r', pattern: '**/.vdoc.*.{r,R}' };
const QUARTO_INPUT_BOUNDARY_SELECTOR = { language: 'r', scheme: 'inmemory', pattern: '**/quarto-input-boundaries/*' };

// Regex to match notebook console REPL URIs: /notebook-repl-<lang>-<uuid>
const NOTEBOOK_REPL_PATTERN = /^\/notebook-repl-/;

// The cells of every Quarto virtual notebook, for the console client.
//
// Ark declares `notebookDocumentSync`, so `notebookCellFilter` gates sync and
// this selector only routes requests. Matching the notebook's type keeps real
// notebooks' (.ipynb) cells out, since no other notebook carries this type. A
// Quarto session names its own document's notebook instead; see
// `ArkLsp._quartoCellsUri`.
const QUARTO_CELL_SELECTOR = {
	notebook: { notebookType: QUARTO_CELLS_NOTEBOOK_TYPE },
	language: 'r',
};

function quartoNotebookOf(uri: vscode.Uri): vscode.NotebookDocument | undefined {
	if (uri.scheme !== 'vscode-notebook-cell') {
		return undefined;
	}
	return vscode.workspace.notebookDocuments.find(
		notebook => notebook.notebookType === QUARTO_CELLS_NOTEBOOK_TYPE &&
			notebook.getCells().some(
				cell => cell.document.uri.toString() === uri.toString()));
}

/**
 * The ownership registry key for a hidden Quarto notebook.
 *
 * Drops the remote authority. Both a session's URI and the notebook document's
 * URI come from core, and the RPC transformer leaves the `quarto-cells` scheme
 * alone, so they should agree already; the key does not depend on it.
 */
export function quartoCellsKey(notebookUri: vscode.Uri): string {
	return notebookUri.with({ authority: '' }).toString();
}

/** A Quarto cell whose document has a session of its own, which the console client declines. */
function isOwnedQuartoCellUri(uri: vscode.Uri): boolean {
	const notebook = quartoNotebookOf(uri);
	return notebook !== undefined && hasQuartoCellsOwner(quartoCellsKey(notebook.uri));
}

/**
 * Selects notebook cells to sync with Ark.
 *
 * For a dedicated session client, this filter accepts only its own notebook.
 * For Quarto, that is the hidden notebook representing the document's chunks.
 *
 * Quarto documents do not always have a dedicated R session, so the console
 * client (for the main R session) syncs all hidden Quarto notebooks as a
 * fallback. It excludes real notebooks, which have their own sessions.
 *
 * Syncing sends cell contents and edits to Ark; it does not decide who answers.
 * Request and diagnostic middleware use `isOwnedQuartoCellUri` to make the
 * console client stand down when a dedicated session owns the document.
 */
export function notebookCellFilter(ownNotebookUri: vscode.Uri | undefined) {
	return (notebookDocument: vscode.NotebookDocument, cells: vscode.NotebookCell[]): vscode.NotebookCell[] => {
		if (ownNotebookUri) {
			return quartoCellsKey(ownNotebookUri) === quartoCellsKey(notebookDocument.uri) ? cells : [];
		}
		return notebookDocument.notebookType === QUARTO_CELLS_NOTEBOOK_TYPE ? cells : [];
	};
}

/**
 * Global output channel for R LSP sessions
 *
 * Since we only have one LSP session active at any time, and since the start of
 * a new session is logged with a session ID, we use a single output channel for
 * all LSP sessions. Watch out for session start log messages to find the
 * relevant section of the log.
 */
let _lspOutputChannel: vscode.LogOutputChannel | undefined;
function getLspOutputChannel(): vscode.LogOutputChannel {
	if (!_lspOutputChannel) {
		_lspOutputChannel = positron.window.createRawLogOutputChannel('R Language Server');
	}
	return _lspOutputChannel;
}

/**
 * The state of the language server.
 */
export enum ArkLspState {
	Uninitialized = 'uninitialized',
	Starting = 'starting',
	Stopped = 'stopped',
	Running = 'running',
}

export interface ArkLspStateChangeEvent {
	oldState: ArkLspState;
	newState: ArkLspState;
}

/**
 * Wraps an instance of the client side of the ARK LSP.
 */
export class ArkLsp implements vscode.Disposable {
	/** The language client instance, if it has been created */
	private client?: LanguageClient;

	private _state: ArkLspState = ArkLspState.Uninitialized;
	private _stateEmitter = new vscode.EventEmitter<ArkLspStateChangeEvent>();
	onDidChangeState = this._stateEmitter.event;

	/** Promise that resolves after initialization is complete */
	private _initializing?: Promise<void>;

	/** Disposable for per-activation items */
	private activationDisposables: vscode.Disposable[] = [];

	/**
	 * Listener on the current client's state. Not in `activationDisposables`
	 * because it must see the client's final `Stopped`, which can arrive after
	 * `deactivate()` returns. Disposed when the next activation starts, or by
	 * `dispose()`.
	 */
	private clientStateListener?: vscode.Disposable;

	private languageClientName: string;

	public constructor(
		private readonly _version: string,
		private readonly _metadata: positron.RuntimeSessionMetadata,
		private readonly _dynState: positron.LanguageRuntimeDynState,
	) {
		this.languageClientName = `Ark (R ${this._version} language client) for session ${_dynState.sessionName} - '${_metadata.sessionId}'`;
	}

	/**
	 * The hidden notebook holding the cells of this session's Quarto document, as
	 * core named it when the session started. Undefined for console sessions, for
	 * real notebook (.ipynb) sessions, and for a Quarto session restored from
	 * storage older than the field, which then leaves its cells to the console
	 * client.
	 */
	private get _quartoCellsUri(): vscode.Uri | undefined {
		return this._metadata.quartoNotebookUri;
	}

	/**
	 * Take ownership of this session's own Quarto cells, once they exist.
	 *
	 * A claim is what makes the console client stand down, so claiming a notebook
	 * core never built would leave those cells with no server at all: this client's
	 * selector names a notebook that is not there, and the console client has already
	 * declined. Waiting for the notebook to appear keeps a wrong derivation down to
	 * "the console keeps answering".
	 */
	private _claimOwnQuartoCells(): void {
		const quartoCellsUri = this._quartoCellsUri;
		if (!quartoCellsUri) {
			return;
		}
		const key = quartoCellsKey(quartoCellsUri);
		const claim = () => claimQuartoCells(key, this._metadata.sessionId);

		if (vscode.workspace.notebookDocuments.some(notebook => quartoCellsKey(notebook.uri) === key)) {
			claim();
			return;
		}

		const waiting = vscode.workspace.onDidOpenNotebookDocument(notebook => {
			if (quartoCellsKey(notebook.uri) !== key) {
				return;
			}
			waiting.dispose();
			// A client that stopped while we waited cannot serve these cells.
			if (this._state === ArkLspState.Running) {
				claim();
			}
		});
		this.activationDisposables.push(waiting);
	}

	/** Dispose of the registrations made by the current activation. */
	private disposeActivation(): void {
		this.activationDisposables.forEach(d => d.dispose());
		this.activationDisposables = [];
	}

	/**
	 * Stop answering for this activation: drop its registrations and give this
	 * session's Quarto cells back to the console client.
	 */
	private stopServing(): void {
		this.disposeActivation();
		if (this._quartoCellsUri) {
			releaseQuartoCells(quartoCellsKey(this._quartoCellsUri), this._metadata.sessionId);
		}
	}

	private setState(state: ArkLspState) {
		const old = this._state;
		this._state = state;
		this._stateEmitter.fire({ oldState: old, newState: state });
	}

	/**
	 * Activate the language server; returns a promise that resolves when the LSP is
	 * activated.
	 *
	 * @param port The port on which the language server is listening.
	 * @param host The host on which the language server is listening. Must match
	 *   the bind address passed to `startPositronLsp`, otherwise the connect can
	 *   resolve to a different address family than the server bound to (e.g.
	 *   `::1` when the server is bound to `127.0.0.1` and IPv4 is disabled).
	 */
	public async activate(port: number, host: string): Promise<void> {

		// Clean up disposables from any previous activation
		this.disposeActivation();
		this.clientStateListener?.dispose();
		this.clientStateListener = undefined;

		// Define server options for the language server. Connects to `host:port`.
		const serverOptions = async (): Promise<StreamInfo> => {
			const out = new PromiseHandles<StreamInfo>();
			const socket = new Socket();

			socket.on('ready', () => {
				const streams: StreamInfo = {
					reader: socket,
					writer: socket
				};
				out.resolve(streams);
			});
			socket.on('error', (error) => {
				out.reject(error);
			});
			socket.connect(port, host);

			return out.promise;
		};

		const { notebookUri } = this._metadata;

		// Matches the cells of this client's own notebook and no other document's:
		// a session must only sync, and answer for, what it belongs to. For a
		// Quarto session that is the hidden notebook core builds for its document,
		// where `pattern` matches the notebook's fsPath because the filter carries
		// `notebookType`.
		const ownNotebookCellSelectors = this._quartoCellsUri
			? [{
				notebook: { notebookType: QUARTO_CELLS_NOTEBOOK_TYPE, pattern: this._quartoCellsUri.fsPath },
				language: 'r',
			}]
			: notebookUri
				? [{ language: 'r', pattern: notebookUri.fsPath }]
				: [];

		// Both clients are registered on the console's `inmemory` documents, so
		// without this a notebook or Quarto session would answer for the main
		// console too, from a runtime that never ran what the console ran.
		const shouldSkipDocument = (document: vscode.TextDocument): boolean => {
			if (!notebookUri) {
				// Vdocs go to the notebook LSP, but only when inline output is on;
				// with it off there is no notebook LSP to take them.
				if (document.uri.scheme === 'file') {
					const baseName = path.basename(document.uri.fsPath);
					if (VDOC_PATTERN.test(baseName) && isQuartoInlineOutputEnabled()) {
						return true;
					}
				}
				if (document.uri.scheme === 'inmemory' &&
					NOTEBOOK_REPL_PATTERN.test(document.uri.path)) {
					return true;
				}
				if (isOwnedQuartoCellUri(document.uri)) {
					return true;
				}
			} else {
				// Regular console inputs belong to the console client.
				if (document.uri.scheme === 'inmemory' &&
					!NOTEBOOK_REPL_PATTERN.test(document.uri.path)) {
					return true;
				}
			}
			return false;
		};

		const clientOptions: LanguageClientOptions = {
			// If this client belongs to a notebook, set the document selector to only include that notebook,
			// Quarto virtual documents (vdocs), and notebook console inputs (inmemory scheme).
			// Otherwise, this is the main client for this language, so set the document selector to include
			// untitled R files, in-memory R files (e.g. the console), and R / Quarto / R Markdown files on disk.
			documentSelector: notebookUri ?
				[
					...ownNotebookCellSelectors,
					// Match Quarto virtual documents (vdocs). Vdocs are
					// temporary .r files created for LSP features in
					// embedded code blocks (e.g. completions, hover).
					// They may be in the document's directory or in a
					// system temp directory, so use a global pattern.
					VDOC_SELECTOR,
					// Match notebook console inputs. These use the
					// inmemory scheme with a notebook-repl path prefix
					// to distinguish them from regular console inputs.
					{ language: 'r', scheme: 'inmemory' },
				] :
				[
					...R_DOCUMENT_SELECTORS,
					// Quarto virtual notebook cells. This client syncs them for
					// every open Quarto document and serves the ones whose document
					// has no session of its own; see `isOwnedQuartoCellUri`.
					QUARTO_CELL_SELECTOR,
				],
			notebookDocumentOptions: {
				filterCells: notebookCellFilter(this._quartoCellsUri ?? notebookUri),
			},
			synchronize: notebookUri ?
				undefined :
				{
					fileEvents: vscode.workspace.createFileSystemWatcher('**/*.R')
				},
			errorHandler: new RErrorHandler(this._version, port),
			outputChannel: getLspOutputChannel(),
			revealOutputChannelOn: RevealOutputChannelOn.Never,
			middleware: {
				workspace: {
					// Ark asks for some R settings by their deprecated
					// `positron.r.*` names. Answer with the `r.*` key, with the
					// `positron.r.*` key as a fallback.
					async configuration(params, token, next) {
						const result = await next(params, token);
						if (!Array.isArray(result)) {
							return result;
						}
						return params.items.map((item, i) => {
							const name = rLspSettingName(item.section);
							if (name === undefined) {
								return result[i];
							}
							const scope = item.scopeUri ? vscode.Uri.parse(item.scopeUri) : undefined;
							return getRConfig(name, scope) ?? null;
						});
					},
				},
				handleDiagnostics(uri, diagnostics, next) {
					// Disable diagnostics for Assistant code confirmation widgets:
					// https://github.com/posit-dev/positron/issues/7750
					if (uri.scheme === 'assistant-code-confirmation-widget') {
						return undefined;
					}
					// Disable diagnostics for Quarto virtual documents:
					// https://github.com/quarto-dev/quarto/issues/855
					// Only check file URIs because vdocs are files on disk.
					// Publish an empty set rather than dropping the publish:
					// the Quarto extension waits for a diagnostics change on
					// the vdoc and logs a timeout warning if none arrives.
					if (uri.scheme === 'file') {
						const baseName = path.basename(uri.fsPath);
						if (VDOC_PATTERN.test(baseName)) {
							return next(uri, []);
						}
					}
					// A cell with a session of its own gets its squiggles from that
					// session only, which has run the chunks. Publishing an empty set
					// rather than dropping the publish clears what this client showed
					// while it was still answering.
					if (!notebookUri && isOwnedQuartoCellUri(uri)) {
						return next(uri, []);
					}
					return next(uri, diagnostics);
				},
				provideCompletionItem(document, position, context, token, next) {
					if (shouldSkipDocument(document)) {
						return undefined;
					}
					return next(document, position, context, token);
				},
				provideHover(document, position, token, next) {
					if (shouldSkipDocument(document)) {
						return undefined;
					}
					return next(document, position, token);
				},
				provideSignatureHelp(document, position, context, token, next) {
					if (shouldSkipDocument(document)) {
						return undefined;
					}
					return next(document, position, context, token);
				},
				provideDefinition(document, position, token, next) {
					if (shouldSkipDocument(document)) {
						return undefined;
					}
					return next(document, position, token);
				},
			}
		};

		// The client reads its trace setting from `<id>.trace.server`, so this
		// is the namespace of the R settings. See `applyLegacyTraceSetting`
		// for the deprecated key.
		const id = 'r';

		const message = `Creating language client ${this._dynState.sessionName} for session ${this._metadata.sessionId} on port ${port}`;

		LOGGER.info(message);
		getLspOutputChannel().appendLine(message);

		const client = this.client = new LanguageClient(id, this.languageClientName, serverOptions, clientOptions);

		// Ark registers for changes to its settings by their `positron.r.*`
		// names, so the client tells it about a change to an `r.*` key. Ark
		// asks for all its settings again on any change.
		this.activationDisposables.push(vscode.workspace.onDidChangeConfiguration(event => {
			if (client.state === State.Running &&
				R_LSP_SETTINGS.some(name => event.affectsConfiguration(rConfigKey(name)))) {
				client.sendNotification(DidChangeConfigurationNotification.type, { settings: null })
					.catch(err => LOGGER.warn(`Failed to notify Ark of an R settings change: ${err}`));
			}
		}));

		if (!notebookUri) {
			// When a session claims a document's cells, drop the squiggles this
			// client published for them: the server republishes only on the next
			// edit, so they would otherwise sit beside the session's. Release is
			// not handled, so the cells show nothing until that next edit. A
			// momentary gap beats a stale diagnostic from either side.
			this.activationDisposables.push(onDidChangeQuartoCellsOwnership((quartoCellsUri, owned) => {
				if (!owned) {
					return;
				}
				const notebook = vscode.workspace.notebookDocuments.find(
					candidate => quartoCellsKey(candidate.uri) === quartoCellsUri);
				for (const cell of notebook?.getCells() ?? []) {
					client.diagnostics?.delete(cell.document.uri);
				}
			}));
		}

		const out = new PromiseHandles<void>();
		this._initializing = out.promise;

		this.clientStateListener = client.onDidChangeState(event => {
			const oldState = this._state;
			// Convert the state to our own enum
			switch (event.newState) {
				case State.Starting:
					this.setState(ArkLspState.Starting);
					break;
				case State.Running:
					// `this._initializing` belongs to this client, because this
					// listener lives for exactly one activation.
					if (this._initializing) {
						LOGGER.info(`${this.languageClientName} init successful`);
						this._initializing = undefined;
						// Register Positron-specific LSP extension methods
						this.registerPositronLspExtensions(client);
						this.applyLegacyTraceSetting(client);
						out.resolve();
					}
					// Claimed at Running, not at construction, so the console keeps
					// answering while this server still has no cells.
					this._claimOwnQuartoCells();
					this.setState(ArkLspState.Running);
					break;
				case State.Stopped:
					if (this._initializing) {
						LOGGER.info(`${this.languageClientName} init failed`);
						out.reject('Ark LSP client stopped before initialization');
					}
					// A stopped client cannot serve anything: the console takes the
					// cells back, and this activation's providers stop answering,
					// until the next `activate()` creates a new client.
					this.stopServing();
					this.setState(ArkLspState.Stopped);
					break;
			}
			LOGGER.info(`${this.languageClientName} state changed ${oldState} => ${this._state}`);
		});

		client.start();
		await out.promise;
	}

	/**
	 * Stops the client instance.
	 *
	 * @returns A promise that resolves when the client has been stopped.
	 */
	public async deactivate() {
		// Stop answering for this activation now, not when the client finally
		// reaches `Stopped` (which does the same).
		this.stopServing();

		if (!this.client) {
			// No client to stop, so just resolve
			return;
		}

		// If we don't need to stop the client, just resolve
		if (!this.client.needsStop()) {
			return;
		}

		LOGGER.info(`${this.languageClientName} is stopping`);

		// First wait for initialization to complete.
		// `stop()` should not be called on a
		// partially initialized client.
		try {
			await this._initializing;
		} finally {
			// A client that reached `Running` while we waited registered a fresh
			// set of providers and claimed its cells; drop those too. This runs
			// after the state listener has finished, because the await resumes
			// in a later microtask.
			this.stopServing();
		}

		// Suppress the "Connection to server got closed" toast that
		// vscode-languageclient force-shows when the connection close races
		// with `stop()`: if the socket close handler fires while `$state ===
		// Stopping` (between `connection.dispose()` and the `finally` block
		// in `shutdown()`), our `RErrorHandler.closed()` is bypassed and the
		// notification is forced. See posit-dev/positron#7593.
		const origError = this.client.error.bind(this.client);
		this.client.error = (message, data, showNotification) => {
			if (typeof message === 'string' && /Connection to server got closed/.test(message)) {
				origError(message, data, false);
				return;
			}
			origError(message, data, showNotification);
		};

		// Ideally we'd just wait for `this._client!.stop()`. In practice, the
		// promise returned by `stop()` never resolves if the server side is
		// disconnected, so rather than awaiting it when the runtime has exited,
		// we wait for the client to change state to `stopped`, which does
		// happen reliably.
		const stopped = new Promise<void>((resolve) => {
			const disposable = this.client!.onDidChangeState((event) => {
				if (event.newState === State.Stopped) {
					LOGGER.info(`${this.languageClientName} is stopped`);
					resolve();
					disposable.dispose();
				}
			});
		});

		this.client!.stop();

		// Don't wait more than a couple of seconds for the client to stop
		await Promise.race([stopped, timeout(2000, 'waiting for client to stop')]);
	}

	/**
	 * Gets the current state of the client.
	 */
	get state(): ArkLspState {
		return this._state;
	}

	/**
	 * The number of entries held for the current activation. For tests only.
	 *
	 * Counts entries, not live registrations: a listener that disposed itself
	 * stays in the list until the activation is dropped.
	 */
	get activationDisposableCount(): number {
		return this.activationDisposables.length;
	}

	/**
	 * Stop the client directly, without going through `deactivate()`, so a test
	 * can stop it the way a server crash or kernel exit does. For tests only.
	 *
	 * Does not return the `stop()` promise, which can hang; wait on `state`.
	 */
	stopClientForTesting(): void {
		void this.client?.stop();
	}

	/**
	 * Wait for the LSP to be connected.
	 *
	 * Resolves to `true` once the LSP is connected. Resolves to `false` if the
	 * LSP has been stopped. Rejects if the LSP fails to start.
	 */
	async wait(): Promise<boolean> {
		switch (this.state) {
			case ArkLspState.Running: return true;
			case ArkLspState.Stopped: return false;

			case ArkLspState.Starting: {
				// Inherit init promise. This can reject if init fails.
				await this._initializing;
				return true;
			}

			case ArkLspState.Uninitialized: {
				const handles = new PromiseHandles<boolean>();

				const cleanup = this.onDidChangeState(_state => {
					let out: boolean;
					switch (this.state) {
						case ArkLspState.Running: out = true; break;
						case ArkLspState.Stopped: out = false; break;
						case ArkLspState.Uninitialized: return;
						case ArkLspState.Starting: {
							// Inherit init promise
							if (this._initializing) {
								cleanup.dispose();
								this._initializing.
									then(() => handles.resolve(true)).
									catch((err) => handles.reject(err));
							}
							return;
						}
					}

					cleanup.dispose();
					handles.resolve(out);
				});

				return await handles.promise;
			}
		}
	}

	/**
	 * Registers additional Positron-specific LSP methods. These programmatic
	 * language features are not part of the LSP specification, and are
	 * consequently not covered by vscode-languageserver, but are used by
	 * Positron to provide additional functionality.
	 *
	 * @param client The language client instance
	 */
	/**
	 * Applies a trace level set with the deprecated `positron.r.trace.server`
	 * key. The client reads only `r.trace.server`, and reads it again on each
	 * configuration change. Its listener can run after this one, so this one
	 * applies the level after the change event.
	 */
	private applyLegacyTraceSetting(client: LanguageClient): void {
		const apply = () => {
			if (client.state !== State.Running) {
				return;
			}
			const resolved = getRConfig<string>('trace.server') ?? 'off';
			const current = vscode.workspace.getConfiguration(R_CONFIG_SECTION).get<string>('trace.server') ?? 'off';
			if (resolved !== current) {
				client.setTrace(Trace.fromString(resolved))
					.catch(err => LOGGER.warn(`Failed to apply positron.r.trace.server: ${err}`));
			}
		};
		apply();
		this.activationDisposables.push(vscode.workspace.onDidChangeConfiguration(() => setTimeout(apply, 0)));
	}

	private registerPositronLspExtensions(client: LanguageClient) {
		// Provide virtual documents.
		const vdocDisposable = vscode.workspace.registerTextDocumentContentProvider('ark',
			new VirtualDocumentProvider(client));
		this.activationDisposables.push(vdocDisposable);

		// Which documents this client's providers answer for. A session must not
		// answer for documents it never synced: Ark rejects those with
		// "Can't find document".
		// - Console sessions: every R document. Quarto cells served by their
		//   own session are declined at request time.
		// - Quarto and notebook sessions: vdocs and their own cells only.
		const { notebookUri } = this._metadata;
		const ownCells: vscode.DocumentFilter | undefined = this._quartoCellsUri
			? { language: 'r', notebookType: QUARTO_CELLS_NOTEBOOK_TYPE, pattern: this._quartoCellsUri.fsPath }
			: notebookUri
				? { language: 'r', pattern: notebookUri.fsPath }
				: undefined;
		const selector: vscode.DocumentSelector = ownCells ? [VDOC_SELECTOR, ownCells] : 'r';
		// Input boundary requests arrive on throwaway inmemory models that carry
		// text only, so ownership cannot apply to them and any running server
		// may answer. The Quarto selector is what lets a session answer those.
		const inputBoundarySelector: vscode.DocumentSelector = ownCells
			? [VDOC_SELECTOR, ownCells, QUARTO_INPUT_BOUNDARY_SELECTOR]
			: selector;
		const shouldDecline = notebookUri
			? undefined
			: (document: vscode.TextDocument) => isOwnedQuartoCellUri(document.uri);

		const rangeDisposable = positron.languages.registerStatementRangeProvider(selector,
			new RStatementRangeProvider(client, shouldDecline));
		this.activationDisposables.push(rangeDisposable);

		const inputBoundaryDisposable = positron.languages.registerInputBoundaryProvider(inputBoundarySelector,
			new RInputBoundaryProvider(client));
		this.activationDisposables.push(inputBoundaryDisposable);

		const helpDisposable = positron.languages.registerHelpTopicProvider(selector,
			new RHelpTopicProvider(client, shouldDecline));
		this.activationDisposables.push(helpDisposable);
	}

	/**
	 * Dispose of the client instance.
	 */
	async dispose() {
		try {
			await this.deactivate();
		} finally {
			this.clientStateListener?.dispose();
			this.clientStateListener = undefined;
		}
	}

	public showOutput() {
		getLspOutputChannel().show();
	}
}
