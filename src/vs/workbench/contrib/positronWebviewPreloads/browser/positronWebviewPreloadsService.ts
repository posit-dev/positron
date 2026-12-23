/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../base/common/event.js';
import { ILanguageRuntimeMessageOutput, ILanguageRuntimeMessageWebOutput, LanguageRuntimeMessageType, LanguageRuntimeSessionMode, RuntimeOutputKind } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronWebviewPreloadService, NotebookPreloadOutputResults } from '../../../services/positronWebviewPreloads/browser/positronWebviewPreloadService.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IPositronNotebookOutputWebviewService, INotebookOutputWebview } from '../../positronOutputWebview/browser/notebookOutputWebviewService.js';
import { NotebookMultiMessagePlotClient } from '../../positronPlots/browser/notebookMultiMessagePlotClient.js';
import { UiFrontendEvent } from '../../../services/languageRuntime/common/positronUiComm.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { isWebviewDisplayMessage, getWebviewMessageType } from '../../../services/positronIPyWidgets/common/webviewPreloadUtils.js';
import { IPositronNotebookInstance } from '../../positronNotebook/browser/IPositronNotebookInstance.js';
import { NotebookCellsChangeType, NotebookTextModelChangedEvent } from '../../notebook/common/notebookCommon.js';
import { IPositronIPyWidgetsService } from '../../../services/positronIPyWidgets/common/positronIPyWidgetsService.js';
import { dirname, joinPath, toLocalResource } from '../../../../base/common/resources.js';
import { Schemas } from '../../../../base/common/network.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { escape } from '../../../../base/common/strings.js';
import { localize } from '../../../../nls.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { EditorOpenSource } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { OpenWithEditorPicker } from '../../../services/editor/browser/openWithEditorPicker.js';
import { URI } from '../../../../base/common/uri.js';

/** The built-in extension whose viewer renders PDFs in notebook outputs. */
const PDF_PREVIEW_EXTENSION_ID = 'vscode.pdf-preview';

/**
 * Format of output from a notebook cell
 */
type NotebookOutput = { outputId: string; outputs: { mime: string; data: VSBuffer }[] };

/** A tracked overlay webview together with the state needed to reconcile and dispose it. */
interface OverlayWebviewEntry {
	readonly webview: Promise<INotebookOutputWebview>;
	/** Fingerprint of the content the webview was built from. */
	readonly contentKey: string;
	/** ID of the notebook that owns this overlay. */
	readonly notebookId: string;
}
export class PositronWebviewPreloadService extends Disposable implements IPositronWebviewPreloadService {
	/** Needed for service branding in dependency injector. */
	_serviceBrand: undefined;

	/** Placeholder for service initialization. */
	initialize() { }

	/** Map of holoviz messages keyed by session ID. */
	private readonly _messagesBySessionId = new Map<string, ILanguageRuntimeMessageWebOutput[]>();
	private readonly _messagesByNotebookId = new Map<string, ILanguageRuntimeMessageWebOutput[]>();

	/** Map of created ipywidgets webviews keyed by output ID for Positron notebooks. */
	private readonly _widgetWebviewsByOutputId = new Map<string, Promise<INotebookOutputWebview>>();

	/** Map of created PDF webviews keyed by output ID for Positron notebooks. */
	private readonly _pdfWebviewsByOutputId = new Map<string, Promise<INotebookOutputWebview>>();

	/**
	 * Overlay webviews (display plots + raw HTML) keyed by output ID. Unlike
	 * comm-backed widgets, the service owns their lifecycle: it reconciles them
	 * against the model and disposes them when their output disappears.
	 */
	private readonly _overlayWebviewsByOutputId = new Map<string, OverlayWebviewEntry>();

	/** Map tracking which overlay output IDs belong to which notebook for reconciliation. */
	private readonly _overlayOutputIdsByNotebookId = new Map<string, Set<string>>();

	/** Map tracking which output IDs belong to which notebook for cache cleanup. */
	private readonly _outputIdsByNotebookId = new Map<string, Set<string>>();

	/**
	 * Map to disposeable stores for each session. Used to prevent memory leaks caused by
	 * repeatedly attaching to the same session which can happen in the case of the application
	 * closing before the session ends
	 */
	private _sessionToDisposablesMap = new Map<string, DisposableStore>();
	private _notebookToDisposablesMap = new Map<string, DisposableStore>();

	/** The emitter for the onDidCreatePlot event */
	private readonly _onDidCreatePlot = this._register(new Emitter<NotebookMultiMessagePlotClient>());

	/** Emitted when a new webview is created. */
	onDidCreatePlot = this._onDidCreatePlot.event;

	constructor(
		@IRuntimeSessionService private _runtimeSessionService: IRuntimeSessionService,
		@IPositronNotebookOutputWebviewService private _notebookOutputWebviewService: IPositronNotebookOutputWebviewService,
		@IPositronIPyWidgetsService private _positronIPyWidgetsService: IPositronIPyWidgetsService,
		@IFileService private _fileService: IFileService,
		@IExtensionService private _extensionService: IExtensionService,
		@IPathService private _pathService: IPathService,
		@IWorkbenchEnvironmentService private _environmentService: IWorkbenchEnvironmentService,
		@IEditorService private _editorService: IEditorService,
		@IInstantiationService private _instantiationService: IInstantiationService,
	) {
		super();

		// Attach to existing sessions.
		this._runtimeSessionService.activeSessions.forEach(session => {
			this._attachSession(session);
		});

		// Attach to new sessions.
		this._register(this._runtimeSessionService.onWillStartSession((event) => {
			this._attachSession(event.session);
		}));
	}

	override dispose(): void {
		super.dispose();
		// Clean up disposables linked to any connected sessions
		this._sessionToDisposablesMap.forEach(disposables => disposables.dispose());
		this._notebookToDisposablesMap.forEach(disposables => disposables.dispose());
	}

	sessionInfo(sessionId: string) {
		const messages = this._messagesBySessionId.get(sessionId);
		if (!messages) {
			return null;
		}
		return {
			numberOfMessages: messages.length
		};
	}

	/**
	 * Lets the user pick an editor for a PDF, then opens it with that editor.
	 * @param resource The PDF to open.
	 */
	private async _openPdfWith(resource: URI): Promise<void> {
		const picker = this._instantiationService.createInstance(OpenWithEditorPicker);
		const options = await picker.pick({ resource, options: { source: EditorOpenSource.USER } });
		if (options) {
			await this._editorService.openEditor({ resource, options });
		}
	}

	private _attachSession(session: ILanguageRuntimeSession) {
		if (this._sessionToDisposablesMap.has(session.sessionId)) {
			return;
		}

		const disposables = new DisposableStore();
		this._sessionToDisposablesMap.set(session.sessionId, disposables);
		this._messagesBySessionId.set(session.sessionId, []);

		// Only handle messages internally if in console mode. Notebooks handle
		// messages by sending them into the service themselves.
		if (session.metadata.sessionMode !== LanguageRuntimeSessionMode.Console) {
			return;
		}

		const handleMessage = (msg: ILanguageRuntimeMessageOutput) => {
			if (msg.kind !== RuntimeOutputKind.WebviewPreload) {
				return;
			}

			this._addMessageForSession(session, msg as ILanguageRuntimeMessageWebOutput);
		};

		disposables.add(session.onDidReceiveRuntimeClientEvent((e) => {
			if (e.name !== UiFrontendEvent.ClearWebviewPreloads) { return; }
			// Dump all the messages for the session so new extension can take precidence.
			this._messagesBySessionId.set(session.sessionId, []);
		}));

		disposables.add(session.onDidReceiveRuntimeMessageResult(handleMessage));
		disposables.add(session.onDidReceiveRuntimeMessageOutput(handleMessage));
	}

	public attachNotebookInstance(instance: IPositronNotebookInstance): void {
		const notebookId = instance.getId();
		if (this._notebookToDisposablesMap.has(notebookId)) {
			// Clear existing disposables
			this._notebookToDisposablesMap.get(notebookId)?.dispose();
		}

		const disposables = new DisposableStore();
		this._notebookToDisposablesMap.set(notebookId, disposables);

		const messagesForNotebook: ILanguageRuntimeMessageWebOutput[] = [];
		this._messagesByNotebookId.set(notebookId, messagesForNotebook);

		// Initialize output ID tracking for this notebook
		this._outputIdsByNotebookId.set(notebookId, new Set());
		this._overlayOutputIdsByNotebookId.set(notebookId, new Set());

		// Dispose overlay webviews whose outputs disappear (cleared, cell deleted,
		// re-run). The text model can be swapped, so re-attach the listener on
		// each model change.
		const modelDisposables = disposables.add(new MutableDisposable<DisposableStore>());
		const attachModel = () => {
			modelDisposables.clear();

			const textModel = instance.textModel;
			if (textModel) {
				const contentDisposables = new DisposableStore();
				contentDisposables.add(textModel.onDidChangeContent(event => {
					if (this._affectsNotebookOutputs(event)) {
						this._reconcileOverlayWebviews(instance);
					}
				}));
				modelDisposables.value = contentDisposables;
			}

			this._reconcileOverlayWebviews(instance);
		};
		attachModel();
		disposables.add(instance.onDidChangeModel(() => attachModel()));

		// Clean up webview cache entries when notebook is disposed
		disposables.add(toDisposable(() => {
			const outputIds = this._outputIdsByNotebookId.get(notebookId);
			if (outputIds) {
				outputIds.forEach(outputId => {
					this._widgetWebviewsByOutputId.delete(outputId);
					this._pdfWebviewsByOutputId.delete(outputId);
				});
				this._outputIdsByNotebookId.delete(notebookId);
			}
			const overlayOutputIds = this._overlayOutputIdsByNotebookId.get(notebookId);
			if (overlayOutputIds) {
				overlayOutputIds.forEach(outputId => this._disposeOverlayWebview(outputId));
				this._overlayOutputIdsByNotebookId.delete(notebookId);
			}
			this._messagesByNotebookId.delete(notebookId);
			this._notebookToDisposablesMap.delete(notebookId);
		}));
	}

	/** Whether a content change touched outputs (replace, item change, or add/remove cell) and so could orphan an overlay. */
	private _affectsNotebookOutputs(event: NotebookTextModelChangedEvent): boolean {
		return event.rawEvents.some(rawEvent =>
			rawEvent.kind === NotebookCellsChangeType.Output ||
			rawEvent.kind === NotebookCellsChangeType.OutputItem ||
			rawEvent.kind === NotebookCellsChangeType.ModelChange
		);
	}

	/**
	 * Dispose overlay webviews whose output ID is no longer in the model. Widgets
	 * are comm-backed and tracked separately, so they are never reconciled here.
	 */
	private _reconcileOverlayWebviews(instance: IPositronNotebookInstance): void {
		const overlayOutputIds = this._overlayOutputIdsByNotebookId.get(instance.getId());
		if (!overlayOutputIds?.size) {
			return;
		}

		const liveOutputIds = new Set(
			instance.textModel?.cells.flatMap(cell => cell.outputs.map(output => output.outputId)) ?? []
		);

		for (const outputId of Array.from(overlayOutputIds)) {
			if (!liveOutputIds.has(outputId)) {
				this._disposeOverlayWebview(outputId);
			}
		}
	}

	/**
	 * Dispose an overlay webview and drop it from both overlay maps. Disposal is
	 * chained off the Promise so an in-flight webview is torn down once it resolves.
	 */
	private _disposeOverlayWebview(outputId: string): void {
		const entry = this._overlayWebviewsByOutputId.get(outputId);
		if (!entry) {
			return;
		}
		entry.webview.then(webview => webview.dispose(), () => { /* creation failed; nothing to dispose */ });
		this._overlayWebviewsByOutputId.delete(outputId);
		this._overlayOutputIdsByNotebookId.get(entry.notebookId)?.delete(outputId);
	}

	/** Fingerprint of an output's items (mime + data) to detect in-place content changes under a stable output ID. */
	private _fingerprintOutputs(outputs: NotebookOutput['outputs']): string {
		return outputs.map(o => `${o.mime}:${o.data.toString()}`).join('\0');
	}

	/**
	 * Reuse the tracked overlay webview on an exact content match; otherwise
	 * dispose the stale one and build a fresh one via `create`. Reuse matters
	 * because parseCellOutputs() re-runs on every output change, so rebuilding
	 * unconditionally would churn and orphan webviews.
	 */
	private _getOrCreateOverlayWebview(
		instance: IPositronNotebookInstance,
		outputId: string,
		contentKey: string,
		create: () => Promise<INotebookOutputWebview>,
	): Promise<INotebookOutputWebview> {
		const existingOverlay = this._overlayWebviewsByOutputId.get(outputId);
		if (existingOverlay && existingOverlay.contentKey === contentKey) {
			return existingOverlay.webview;
		}
		if (existingOverlay) {
			this._disposeOverlayWebview(outputId);
		}

		const webviewPromise = create().catch(err => {
			// Untrack on failure, unless a newer create already replaced this entry.
			if (this._overlayWebviewsByOutputId.get(outputId)?.webview === webviewPromise) {
				this._disposeOverlayWebview(outputId);
			}
			throw err;
		});

		this._overlayWebviewsByOutputId.set(outputId, { webview: webviewPromise, contentKey, notebookId: instance.getId() });
		this._overlayOutputIdsByNotebookId.get(instance.getId())?.add(outputId);
		return webviewPromise;
	}

	static notebookMessageToRuntimeOutput(message: NotebookOutput, kind: RuntimeOutputKind): ILanguageRuntimeMessageWebOutput {
		return {
			id: message.outputId,
			type: LanguageRuntimeMessageType.Output,
			event_clock: 0,
			parent_id: '',
			when: '',
			kind,
			output_location: undefined,
			resource_roots: undefined,
			data: message.outputs.reduce((acc, output) => {
				acc[output.mime] = output.data.toString();
				return acc;
				// eslint-disable-next-line local/code-no-dangerous-type-assertions
			}, {} as Record<string, unknown>)
		};
	}


	/**
	 * Add a notebook output to service. Either for display or preload.
	 * @param instance The notebook instance the output belongs to.
	 * @param outputId The id of the output.
	 * @param outputs The outputs to add.
	 */
	public addNotebookOutput({
		instance,
		outputId,
		outputs,
		rawHtml
	}: {
		instance: IPositronNotebookInstance;
		outputId: NotebookOutput['outputId'];
		outputs: NotebookOutput['outputs'];
		rawHtml?: string;
	}): NotebookPreloadOutputResults | undefined {
		const notebookMessages = this._messagesByNotebookId.get(instance.getId());

		if (!notebookMessages) {
			throw new Error(`PositronWebviewPreloadService: Notebook ${instance.getId()} not found in messagesByNotebookId map.`);
		}

		// Raw HTML outputs bypass MIME-based type detection and are rendered
		// directly in an isolated overlay webview.
		if (rawHtml) {
			const rawHtmlBaseUri = instance.uri.scheme === Schemas.untitled
				? undefined
				: dirname(instance.uri);

			// Render HTML with an embedded PDF iframe with the PDF preview's
			// viewer. PDF webviews have their own cache, so they are not
			// reconciled here.
			const pdfIframeInfo = extractPdfIframeInfo(rawHtml);
			if (pdfIframeInfo) {
				const existingWebview = this._pdfWebviewsByOutputId.get(outputId);
				if (existingWebview) {
					return { preloadMessageType: 'display', webview: existingWebview };
				}

				// Untitled notebooks have no base URI, so only absolute PDF paths
				// render for them.
				const webviewPromise = this._createPdfNotebookWebview(instance, outputId, pdfIframeInfo, rawHtmlBaseUri)
					.catch(err => {
						this._pdfWebviewsByOutputId.delete(outputId);
						throw err;
					});
				this._pdfWebviewsByOutputId.set(outputId, webviewPromise);
				return { preloadMessageType: 'display', webview: webviewPromise };
			}

			// Track the raw HTML overlay, keyed by its HTML so it rebuilds on change.
			return {
				preloadMessageType: 'display',
				webview: this._getOrCreateOverlayWebview(instance, outputId, rawHtml, () =>
					this._notebookOutputWebviewService.createRawHtmlOutputWebview(outputId, rawHtml, rawHtmlBaseUri)),
			};
		}

		// Check if this output contains any mime types that require webview handling
		// Returns undefined for outputs that don't need webview processing (e.g., plain text, images)
		const messageType = getWebviewMessageType(outputs);
		if (!messageType) {
			return undefined;
		}

		const runtimeOutput = PositronWebviewPreloadService.notebookMessageToRuntimeOutput(
			{ outputId, outputs },
			RuntimeOutputKind.WebviewPreload
		);

		// Widget messages (e.g., ipywidgets) need to create a widget webview
		if (messageType === 'widget') {
			// Check if we already have a webview for this output (from previous creation)
			const existingWebview = this._widgetWebviewsByOutputId.get(runtimeOutput.id);
			if (existingWebview) {
				// Double-check that the widget instance was also successfully created
				if (!this._positronIPyWidgetsService.hasPositronNotebookWidgetInstance(runtimeOutput.id)) {
					this._widgetWebviewsByOutputId.delete(runtimeOutput.id);
				} else {
					return {
						preloadMessageType: messageType,
						webview: existingWebview
					};
				}
			}

			// Check if session is available before attempting widget creation
			const session = this._runtimeSessionService.getNotebookSessionForNotebookUri(instance.uri);
			if (!session) {
				// Session doesn't exist yet - skip widget creation, will retry when session attaches
				return undefined;
			}

			// Create webview and handle failures by removing from cache
			const webviewPromise = this._createNotebookWidgetWebview(instance, session, runtimeOutput)
				.catch(err => {
					// Remove from cache on failure to allow retry
					this._widgetWebviewsByOutputId.delete(runtimeOutput.id);
					throw err;
				});

			// Cache the webview Promise for subsequent calls
			this._widgetWebviewsByOutputId.set(runtimeOutput.id, webviewPromise);
			return {
				preloadMessageType: messageType,
				webview: webviewPromise
			};
		}

		// Display messages (e.g. interactive plots) get a tracked overlay webview,
		// keyed by output content so it rebuilds on change.
		if (messageType === 'display') {
			return {
				preloadMessageType: messageType,
				webview: this._getOrCreateOverlayWebview(instance, runtimeOutput.id, this._fingerprintOutputs(outputs), () =>
					this._createNotebookPlotWebview(instance, runtimeOutput)),
			};
		}

		// Preload messages contain setup code or dependencies that need to be stored
		// for future webviews but don't need to be displayed themselves
		notebookMessages.push(runtimeOutput);
		return { preloadMessageType: messageType };
	}
	/**
	 * Create a webview that renders a PDF inline in a notebook cell with the
	 * viewer of the built-in PDF preview extension.
	 */
	private async _createPdfNotebookWebview(
		instance: IPositronNotebookInstance,
		outputId: string,
		pdfInfo: { src: string; width?: string; height?: string },
		notebookDirUri: URI | undefined,
	): Promise<INotebookOutputWebview> {
		// Track this output ID for cache cleanup when notebook is disposed.
		const outputIds = this._outputIdsByNotebookId.get(instance.getId());
		if (outputIds) {
			outputIds.add(outputId);
		}

		// Resolve relative paths against the notebook's directory. Absolute
		// paths are on the machine the kernel runs on, which may be remote.
		const pdfUri = (await this._pathService.path).isAbsolute(pdfInfo.src)
			? toLocalResource(await this._pathService.fileURI(pdfInfo.src), this._environmentService.remoteAuthority, this._pathService.defaultUriScheme)
			: notebookDirUri && joinPath(notebookDirUri, pdfInfo.src);
		const pdfPreview = await this._extensionService.getExtension(PDF_PREVIEW_EXTENSION_ID);
		if (!pdfUri || !pdfPreview) {
			return this._notebookOutputWebviewService.createRawHtmlOutputWebview(
				outputId,
				`<p>${escape(localize('positron.notebook.pdfUnavailable', "Unable to render PDF: {0}", pdfInfo.src))}</p>`,
				notebookDirUri
			);
		}

		const height = pdfInfo.height || '600';
		const width = pdfInfo.width ? `${pdfInfo.width}px` : '100%';

		// The page and its script come from the PDF preview extension, which
		// shows the document it is sent in a 'load' message once it is 'ready'.
		const html = `<!DOCTYPE html>
<html>
<head>
<link rel="stylesheet" href="index.css">
<style>
	/* The viewer styles follow the OS color scheme, which gives the page an opaque background when it differs from the theme */
	:root { color-scheme: normal; }
	body { margin: 0; padding: 0; position: relative; width: ${width}; max-width: 100%; height: ${height}px; }
	#open-with { position: absolute; top: 8px; right: 16px; z-index: 1; border: 1px solid var(--vscode-button-secondaryBorder); border-radius: 2px; padding: 4px 8px; cursor: pointer; color: var(--vscode-button-secondaryForeground); --background: var(--vscode-button-secondaryBackground); /* Button colors can be transparent, so put them on an opaque one */ background: linear-gradient(var(--background), var(--background)) var(--vscode-editor-background); }
	#open-with:hover { --background: var(--vscode-button-secondaryHoverBackground); }
	/* An outline on the container would be behind the pages */
	body:has(#viewerContainer:focus-visible)::after { content: ''; position: absolute; inset: 0; border: 1px solid var(--vscode-focusBorder); pointer-events: none; }
</style>
</head>
<body>
<div id="viewerContainer" tabindex="0"><div class="pdfViewer"></div></div>
<div id="message" role="alert"></div>
<button id="open-with">${escape(localize('positron.notebook.pdfOpenWith', "Open With..."))}</button>
<script>
	const vscode = acquireVsCodeApi();
	document.getElementById('open-with').addEventListener('click', () => vscode.postMessage({ type: 'positron-open-pdf-with' }));
</script>
<script type="module" src="index.js"></script>
</body>
</html>`;

		const webview = await this._notebookOutputWebviewService.createRawHtmlOutputWebview(
			outputId, html, joinPath(pdfPreview.extensionLocation, 'preview-out'));

		// Tie disposables to the notebook's lifecycle, not the service singleton.
		// The store is created in attachNotebookInstance, so its absence here is a
		// programming error rather than an expected state.
		const disposables = this._notebookToDisposablesMap.get(instance.getId());
		if (!disposables) {
			throw new Error(`[PositronWebviewPreloadService]: Could not find disposables for notebook ${instance.getId()}`);
		}

		const showMessage = (text: string) => webview.webview.postMessage({ type: 'message', text });
		disposables.add(webview.webview.onMessage(async ({ message }) => {
			switch (message?.type) {
				case 'ready':
					try {
						const { value } = await this._fileService.readFile(pdfUri);
						webview.webview.postMessage({ type: 'load', data: value.buffer });
					} catch {
						showMessage(localize('positron.notebook.pdfUnreadable', "Unable to read {0}.", pdfInfo.src));
					}
					break;
				case 'error':
					showMessage(localize('positron.notebook.pdfInvalid', "The file is not a valid PDF document."));
					break;
				case 'password':
					showMessage(localize('positron.notebook.pdfPassword', "The PDF is protected with a password."));
					break;
				case 'positron-open-pdf-with':
					void this._openPdfWith(pdfUri);
					break;
			}
		}));

		return webview;
	}

	/**
	 * Create a webview for an IPyWidget output from a Positron Notebook.
	 * Creates a per-output messaging channel to enable proper communication
	 * between the output's webview and the kernel.
	 *
	 * @param instance The notebook instance the output belongs to.
	 * @param session The notebook session (already validated to exist)
	 * @param displayMessage The output message to display.
	 * @returns The created webview
	 */
	private async _createNotebookWidgetWebview(
		instance: IPositronNotebookInstance,
		session: ILanguageRuntimeSession,
		displayMessage: ILanguageRuntimeMessageWebOutput
	): Promise<INotebookOutputWebview> {
		// Grab disposables for this notebook
		const disposables = this._notebookToDisposablesMap.get(instance.getId());
		if (!disposables) {
			throw new Error(`[PositronWebviewPreloadService]: Could not find disposables for notebook ${instance.getId()}`);
		}

		// Track this output ID for cache cleanup when notebook is disposed
		const outputIds = this._outputIdsByNotebookId.get(instance.getId());
		if (outputIds) {
			outputIds.add(displayMessage.id);
		}

		// Create the per-output messaging and IPyWidgets instance first.
		// This must happen before the webview is created so the messaging channel
		// is ready when the webview starts communicating with the kernel
		const widgetDisposable = this._positronIPyWidgetsService.createPositronNotebookWidgetInstance(
			session,
			displayMessage.id
		);

		// Store the ipywidgets instance disposable so it is cleaned up with the notebook
		disposables.add(widgetDisposable);

		// Now create the webview for the output
		const webview = await this._notebookOutputWebviewService.createNotebookOutputWebview({
			id: displayMessage.id,
			runtime: session,
			output: displayMessage,
			viewType: 'jupyter-notebook'
		});

		if (!webview) {
			// Clean up the ipywidgets instance if webview creation fails
			widgetDisposable.dispose();
			throw new Error(`[PositronWebviewPreloadService]: Failed to create webview for output ${displayMessage.id} in notebook ${instance.uri.toString()}`);
		}

		// Track the webview for disposal when the notebook closes
		disposables.add(webview);

		// Also clean up cache entry when webview is disposed
		disposables.add(toDisposable(() => {
			this._widgetWebviewsByOutputId.delete(displayMessage.id);
		}));

		return webview;
	}

	/**
	 * Create a plot client for a display message by replaying all the associated previous messages.
	 * Alerts the plots pane that a new plot is ready.
	 * @param runtime Runtime session associated with the message.
	 * @param displayMessage The message to display.
	 */
	private async _createNotebookPlotWebview(
		instance: IPositronNotebookInstance,
		displayMessage: ILanguageRuntimeMessageWebOutput,
	): Promise<INotebookOutputWebview> {
		// Grab disposables for this session
		const disposables = this._notebookToDisposablesMap.get(instance.getId());
		if (!disposables) {
			throw new Error(`PositronWebviewPreloadService: Could not find disposables for notebook ${instance.getId()}`);
		}

		// Create a plot client and fire event letting plots pane know it's good to go.
		const storedMessages = this._messagesByNotebookId.get(instance.getId()) ?? [];
		const webview = await this._notebookOutputWebviewService.createMultiMessageWebview({
			runtimeId: instance.getId(),
			preReqMessages: storedMessages,
			displayMessage: displayMessage,
			viewType: 'jupyter-notebook'
		});

		// Assert that we have a webview
		if (!webview) {
			throw new Error(`PositronWebviewPreloadService: Failed to create webview for notebook ${instance.getId()}`);
		}

		return webview;
	}

	/**
	 * Record a message to the store keyed by session.
	 * @param session The session that the message is associated with.
	 * @param msg The message to process
	 */
	private _addMessageForSession(session: ILanguageRuntimeSession, msg: ILanguageRuntimeMessageWebOutput) {
		const sessionId = session.sessionId;

		// Check if a message is a message that should be displayed rather than simply stored as
		// dependencies for future display messages.
		if (isWebviewDisplayMessage(msg)) {
			// Create a new plot client.
			this._createPlotClient(session, msg);
			return;
		}

		// Save the message for later playback. One thing we should be aware of is that the messages
		// for setup don't seem to be replayed if they are called again. This causes an issue for
		// this technique as if we reload positron the service starts up again and the messages are
		// lost which will cause very confusing failures of plots not showing up.
		const messagesForSession = this._messagesBySessionId.get(sessionId);

		if (!messagesForSession) {
			throw new Error(`PositronWebviewPreloadService: Session ${sessionId} not found in messagesBySessionId map.`);
		}
		messagesForSession.push(msg);
	}

	/**
	 * Create a plot client for a display message by replaying all the associated previous messages.
	 * Alerts the plots pane that a new plot is ready.
	 * @param runtime Runtime session associated with the message.
	 * @param displayMessage The message to display.
	 */
	private async _createPlotClient(
		runtime: ILanguageRuntimeSession,
		displayMessage: ILanguageRuntimeMessageWebOutput,
	) {
		// Grab disposables for this session
		const disposables = this._sessionToDisposablesMap.get(runtime.sessionId);
		if (!disposables) {
			throw new Error(`PositronWebviewPreloadService: Could not find disposables for session ${runtime.sessionId}`);
		}

		// Create a plot client and fire event letting plots pane know it's good to go.
		const storedMessages = this._messagesBySessionId.get(runtime.sessionId) ?? [];
		const client = disposables.add(new NotebookMultiMessagePlotClient(
			this._notebookOutputWebviewService, runtime, storedMessages, displayMessage,
		));
		this._onDidCreatePlot.fire(client);
	}



}

/**
 * Extract PDF iframe info from HTML content.
 * Detects patterns like `<iframe src="file.pdf" width="800" height="600">`.
 */
export function extractPdfIframeInfo(html: string): { src: string; width?: string; height?: string } | undefined {
	const iframeMatch = html.match(/<iframe[^>]*\ssrc=["']([^"']*\.pdf)["'][^>]*>/i);
	if (!iframeMatch) {
		return undefined;
	}
	const src = iframeMatch[1];
	// Scan width/height against the matched iframe tag only, so attributes from a
	// different (non-PDF) iframe elsewhere in the HTML are not mixed in.
	const iframeTag = iframeMatch[0];
	const widthMatch = iframeTag.match(/\swidth=["'](\d+)["']/i);
	const heightMatch = iframeTag.match(/\sheight=["'](\d+)["']/i);
	return {
		src,
		width: widthMatch?.[1],
		height: heightMatch?.[1],
	};
}

// Register service.
registerSingleton(IPositronWebviewPreloadService, PositronWebviewPreloadService, InstantiationType.Delayed);
