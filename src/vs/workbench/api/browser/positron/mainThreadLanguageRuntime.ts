/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	ExtHostLanguageRuntimeShape,
	MainThreadLanguageRuntimeShape,
	MainPositronContext,
	ExtHostPositronContext,
	RuntimeInitialState,
	IActiveRuntimeSessionMetadataDto,
	ISerializedConsoleHistoryEntry
} from '../../common/positron/extHost.positron.protocol.js';
import { extHostNamedCustomer, IExtHostContext } from '../../../services/extensions/common/extHostCustomers.js';
import { IHostedLanguageContribution, ILanguageRuntimeClientCreatedEvent, ILanguageRuntimeInfo, ILanguageRuntimeMessage, ILanguageRuntimeMessageCommClosed, ILanguageRuntimeMessageCommData, ILanguageRuntimeMessageCommOpen, ILanguageRuntimeMessageError, ILanguageRuntimeMessageExecutionRequested, ILanguageRuntimeMessageInput, ILanguageRuntimeMessageOutput, ILanguageRuntimeMessagePrompt, ILanguageRuntimeMessageState, ILanguageRuntimeMessageStream, ILanguageRuntimeMetadata, ILanguageRuntimeRecommendation, ILanguageRuntimeSessionState as ILanguageRuntimeSessionState, ILanguageRuntimeService, ILanguageRuntimeStartupFailure, LanguageRuntimeMessageType, RuntimeBusyBehavior, RuntimeCodeExecutionMode, RuntimeCodeFragmentStatus, RuntimeErrorBehavior, RuntimeState, ILanguageRuntimeExit, RuntimeOutputKind, RuntimeExitReason, ILanguageRuntimeMessageWebOutput, PositronOutputLocation, LanguageRuntimeSessionMode, ILanguageRuntimeMessageResult, ILanguageRuntimeMessageClearOutput, ILanguageRuntimeMessageIPyWidget, IRuntimeManager, IRuntimeRootSignature, ILanguageRuntimeMessageUpdateOutput, ILanguageRuntimeResourceUsage, ILanguageRuntimeLaunchInfo, IRuntimeSuspendCheck, IRuntimeSuspendProgress, IRuntimeRestoreProgress, RuntimeRestoreAction } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimePackage, ILanguageRuntimePackageManager, ILanguageRuntimeSession, ILanguageRuntimeSessionManager, IPackageMetadataOptions, IPackageRepositoryRequest, IPackageRepositoryResponse, IPackageSpec, IRuntimeConsoleError, IRuntimeExecutionStatistics, IRuntimeMissingPackage, IRuntimeMissingPackagesTarget, IRuntimeSessionMetadata, IRuntimeSessionService, reviveRuntimeSessionMetadata, RuntimeStartMode, SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, combinedDisposable } from '../../../../base/common/lifecycle.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronVariablesService } from '../../../services/positronVariables/common/interfaces/positronVariablesService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IRuntimeClientInstance, IRuntimeClientOutput, RuntimeClientState, RuntimeClientStatus, RuntimeClientType } from '../../../services/languageRuntime/common/languageRuntimeClientInstance.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { IPositronPlotsService } from '../../../services/positronPlots/common/positronPlots.js';
import { IPositronIPyWidgetsService, MIME_TYPE_WIDGET_STATE, MIME_TYPE_WIDGET_VIEW } from '../../../services/positronIPyWidgets/common/positronIPyWidgetsService.js';
import { IPositronHelpService } from '../../../contrib/positronHelp/browser/positronHelpService.js';
import { INotebookService } from '../../../contrib/notebook/common/notebookService.js';
import { IRuntimeClientEvent } from '../../../services/languageRuntime/common/languageRuntimeUiClient.js';
import { URI } from '../../../../base/common/uri.js';
import { toLocalResource } from '../../../../base/common/resources.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { BusyEvent, UiFrontendEvent, OpenEditorEvent, OpenWorkspaceEvent, PromptStateEvent, WorkingDirectoryEvent, ShowMessageEvent, SetEditorSelectionsEvent, OpenWithSystemEvent, EvalResult } from '../../../services/languageRuntime/common/positronUiComm.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IEditor } from '../../../../editor/common/editorCommon.js';
import { Selection } from '../../../../editor/common/core/selection.js';
import { ITextResourceEditorInput } from '../../../../platform/editor/common/editor.js';
import { IPositronDataExplorerService } from '../../../services/positronDataExplorer/browser/interfaces/positronDataExplorerService.js';
import { ISettableObservable, observableValue } from '../../../../base/common/observable.js';
import { IRuntimeStartupService } from '../../../services/runtimeStartup/common/runtimeStartupService.js';
import { Dto, SerializableObjectWithBuffers } from '../../../services/extensions/common/proxyIdentifier.js';
import { IPositronWebviewPreloadService } from '../../../services/positronWebviewPreloads/browser/positronWebviewPreloadService.js';
import { IPositronConnectionsService } from '../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { IRuntimeNotebookKernelService } from '../../../contrib/runtimeNotebookKernel/common/interfaces/runtimeNotebookKernelService.js';
import { LanguageRuntimeSessionChannel } from '../../common/positron/extHostTypes.positron.js';
import { RuntimeOnlineState } from '../../common/extHostTypes.js';
import { Range, IRange } from '../../../../editor/common/core/range.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CodeAttributionSource, COMPLETENESS_VERIFIED_METADATA_KEY, IConsoleCodeAttribution } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { QueryTableSummaryResult, Variable } from '../../../services/languageRuntime/common/positronVariablesComm.js';
import { getSessionVariables, querySessionTables } from '../../../services/positronVariables/common/helpers/sessionVariableQueries.js';
import { IExecutionHistoryService } from '../../../services/positronHistory/common/executionHistoryService.js';
import { getConsoleHistory } from '../../../services/positronHistory/common/helpers/sessionConsoleHistory.js';
import { isWebviewPreloadMessage, isWebviewReplayMessage } from '../../../services/positronIPyWidgets/common/webviewPreloadUtils.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { isWeb } from '../../../../base/common/platform.js';
import { LanguageRuntimeDynState, RuntimeSessionStartOptions } from 'positron';
import { localize } from '../../../../nls.js';
import { ICodeLocation } from '../../../services/positronConsole/common/codeLocation.js';
import { IQuartoExecutionManager } from '../../../contrib/positronQuarto/common/quartoExecutionTypes.js';
import { isQuartoDocument } from '../../../contrib/positronQuarto/common/positronQuartoConfig.js';
import { GGSQL_LANGUAGE } from '../../../contrib/positronQuarto/common/quartoLanguages.js';
import { prepareQuartoConsoleCode } from '../../../contrib/positronQuarto/common/quartoConsoleCode.js';
import * as perf from '../../../../base/common/performance.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreService } from '../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';

/**
 * Represents a pending code evaluation in the evaluation queue.
 */
interface EvaluationEntry {
	/** Unique ID for this evaluation */
	evaluationId: string;

	/** The code to evaluate */
	code: string;

	/** The session ID to evaluate in */
	sessionId: string;

	/** The deferred promise that resolves with the result */
	deferred: DeferredPromise<EvalResult>;

	/** Whether this entry is currently executing */
	executing: boolean;
}

/**
 * Represents a language runtime event (for example a message or state change)
 * that is queued for delivery.
 */
abstract class QueuedRuntimeEvent {
	/**
	 * Create a new queued runtime event.
	 *
	 * @param clock The Lamport clock value for the event
	 */
	constructor(readonly clock: number) { }
	abstract summary(): string;
}

/**
 * Represents a language runtime message event.
 */
class QueuedRuntimeMessageEvent extends QueuedRuntimeEvent {
	override summary(): string {
		return `${this.message.type}`;
	}

	constructor(clock: number, readonly handled: boolean, readonly message: ILanguageRuntimeMessage) {
		super(clock);
	}
}

/**
 * Represents a language runtime state change event.
 */
class QueuedRuntimeStateEvent extends QueuedRuntimeEvent {
	override summary(): string {
		return `=> ${this.state}`;
	}
	constructor(clock: number, readonly state: RuntimeState) {
		super(clock);
	}
}

/**
 * A session's connection to the extension host that runs it.
 */
interface IExtHostSessionConnection {
	readonly proxy: ExtHostLanguageRuntimeShape;
	/** The handle of the session in that extension host. */
	readonly handle: number;
}

/**
 * Adapter class that implements ILanguageRuntimePackageManager by proxying
 * calls to the extension host.
 */
class ExtHostLanguageRuntimePackageManagerAdapter implements ILanguageRuntimePackageManager {
	/**
	 * @param _connection Returns the session's current connection, so the
	 * package manager follows the session to a new extension host.
	 */
	constructor(
		private readonly _connection: () => IExtHostSessionConnection,
	) { }

	private get _proxy(): ExtHostLanguageRuntimeShape {
		return this._connection().proxy;
	}

	private get _handle(): number {
		return this._connection().handle;
	}

	getPackages(token: CancellationToken): Promise<ILanguageRuntimePackage[]> {
		return this._proxy.$getPackages(this._handle, token);
	}

	installPackages(packages: IPackageSpec[], token: CancellationToken): Promise<void> {
		return this._proxy.$installPackages(this._handle, packages, token);
	}

	uninstallPackages(packageNames: string[], token: CancellationToken): Promise<void> {
		return this._proxy.$uninstallPackages(this._handle, packageNames, token);
	}

	updatePackages(packages: IPackageSpec[], token: CancellationToken): Promise<void> {
		return this._proxy.$updatePackages(this._handle, packages, token);
	}

	updateAllPackages(token: CancellationToken): Promise<void> {
		return this._proxy.$updateAllPackages(this._handle, token);
	}

	searchPackages(query: string, token: CancellationToken): Promise<ILanguageRuntimePackage[]> {
		return this._proxy.$searchPackages(this._handle, query, token);
	}

	searchPackageVersions(name: string, token: CancellationToken): Promise<string[]> {
		return this._proxy.$searchPackageVersions(this._handle, name, token);
	}

	async getPackageMetadata(
		packageNames: string[],
		token: CancellationToken,
		options?: IPackageMetadataOptions,
	): Promise<Map<string, Partial<ILanguageRuntimePackage>> | undefined> {
		const result = await this._proxy.$getPackageMetadata(this._handle, packageNames, options, token);
		if (!result) {
			return undefined;
		}
		// Convert plain object back to Map from IPC
		return new Map(Object.entries(result));
	}

	packageRepositoryUrl(token: CancellationToken): Promise<string | undefined> {
		return this._proxy.$packageRepositoryUrl(this._handle, token);
	}

	repositoryRequest(request: IPackageRepositoryRequest, token: CancellationToken): Promise<IPackageRepositoryResponse> {
		return this._proxy.$packageRepositoryRequest(this._handle, request, token);
	}

	getPackageDetail(
		name: string,
		token: CancellationToken,
	): Promise<Partial<ILanguageRuntimePackage> | undefined> {
		return this._proxy.$getPackageDetail(this._handle, name, token);
	}
}

/**
 * Builds a URI for a path arriving from a runtime open event. Centralizes
 * path normalization and environment-correct scheme/authority so all three
 * handlers (OpenEditor / OpenWorkspace / OpenWithSystem) stay in sync.
 */
export async function buildRuntimeOpenEventResource(
	path: string,
	pathService: IPathService,
	environmentService: IWorkbenchEnvironmentService,
): Promise<URI> {
	return toLocalResource(
		await pathService.fileURI(path),
		environmentService.remoteAuthority,
		pathService.defaultUriScheme,
	);
}

/**
 * Opens a path from a runtime OpenWithSystem event with the "system" opener.
 * On the desktop that is the OS default application. In the browser there is
 * no such thing, and a vscode-remote:// URI handed to window.open() goes
 * nowhere (#10893), so the file is served through the HTML proxy server and
 * the resulting URL is opened in a new tab.
 */
export async function openRuntimeResourceWithSystem(
	path: string,
	commandService: ICommandService,
	openerService: IOpenerService,
	pathService: IPathService,
	environmentService: IWorkbenchEnvironmentService,
	web: boolean = isWeb,
): Promise<void> {
	if (web) {
		const url = await commandService.executeCommand<string>('positronProxy.startHtmlProxyServer', path);
		if (!url) {
			throw new Error(`Failed to start HTML proxy server for ${path}`);
		}
		await openerService.open(URI.parse(url), { openExternal: true });
		return;
	}
	const uri = await buildRuntimeOpenEventResource(path, pathService, environmentService);
	await openerService.open(uri, { openExternal: true });
}

// The maximum number of recent execution code locations to retain per session.
// Bounded so a long-running session doesn't accumulate them without limit.
const MAX_EXECUTION_CODE_LOCATIONS = 32;

// Adapter class; presents an ILanguageRuntime interface that connects to the
// extension host proxy to supply language features.
export class ExtHostLanguageRuntimeSessionAdapter extends Disposable implements ILanguageRuntimeSession {

	private readonly _stateEmitter = new Emitter<RuntimeState>();
	private readonly _startupEmitter = new Emitter<ILanguageRuntimeInfo>();
	private readonly _startupFailureEmitter = new Emitter<ILanguageRuntimeStartupFailure>();
	private readonly _exitEmitter = new Emitter<ILanguageRuntimeExit>();

	private readonly _onDidReceiveRuntimeMessageClearOutputEmitter = new Emitter<ILanguageRuntimeMessageClearOutput>();
	private readonly _onDidReceiveRuntimeMessageOutputEmitter = new Emitter<ILanguageRuntimeMessageOutput>();
	private readonly _onDidReceiveRuntimeMessageResultEmitter = new Emitter<ILanguageRuntimeMessageResult>();
	private readonly _onDidReceiveRuntimeMessageStreamEmitter = new Emitter<ILanguageRuntimeMessageStream>();
	private readonly _onDidReceiveRuntimeMessageInputEmitter = new Emitter<ILanguageRuntimeMessageInput>();
	private readonly _onDidReceiveRuntimeMessageExecutionRequestedEmitter = new Emitter<ILanguageRuntimeMessageExecutionRequested>();
	private readonly _onDidReceiveRuntimeMessageErrorEmitter = new Emitter<ILanguageRuntimeMessageError>();
	private readonly _onDidReceiveRuntimeMessagePromptEmitter = new Emitter<ILanguageRuntimeMessagePrompt>();
	private readonly _onDidReceiveRuntimeMessageStateEmitter = new Emitter<ILanguageRuntimeMessageState>();
	private readonly _onDidReceiveRuntimeMessageUpdateOutputEmitter = new Emitter<ILanguageRuntimeMessageUpdateOutput>();
	private readonly _onDidReceiveRuntimeMessageClientEventEmitter = new Emitter<IRuntimeClientEvent>();
	private readonly _onDidReceiveRuntimeMessagePromptConfigEmitter = new Emitter<void>();
	private readonly _onDidReceiveRuntimeMessageIPyWidgetEmitter = new Emitter<ILanguageRuntimeMessageIPyWidget>();
	private readonly _onDidCreateClientInstanceEmitter = new Emitter<ILanguageRuntimeClientCreatedEvent>();
	private readonly _onDidUpdateResourceUsageEmitter = new Emitter<ILanguageRuntimeResourceUsage>();
	private readonly _onDidChangeSuspendProgressEmitter = new Emitter<IRuntimeSuspendProgress>();
	private readonly _onDidChangeRestoreProgressEmitter = new Emitter<IRuntimeRestoreProgress | undefined>();
	private readonly _onDidDisconnectEmitter = new Emitter<void>();
	private readonly _onDidReconnectEmitter = new Emitter<void>();

	private _runtimeInfo: ILanguageRuntimeInfo | undefined;
	private _currentState: RuntimeState = RuntimeState.Uninitialized;
	private _lastUsed: number = 0;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private _clients: Map<string, ExtHostRuntimeClientInstance<any, any>> =
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		new Map<string, ExtHostRuntimeClientInstance<any, any>>();

	/**
	 * A bounded map of execution id to the source code location that was
	 * attributed to that execution, so outputs (e.g. plots) can be linked back
	 * to their source. Insertion order is used to evict the oldest entries.
	 */
	private readonly _executionCodeLocations = new Map<string, ICodeLocation>();

	/**
	 * A bounded map of execution id to the timestamp (ms since epoch) at which
	 * the execution was submitted to the runtime. Used to measure the latency
	 * between submitting an execution and receiving its input echo back on
	 * iopub. Entries are removed once the echo arrives; the map is bounded so a
	 * missing echo can't cause unbounded growth.
	 */
	private readonly _pendingExecutionTimes = new Map<string, number>();

	/** The number of executions submitted to the runtime. */
	private _executionCount = 0;

	/** The running total of measured input-echo latencies, in milliseconds. */
	private _totalInputLatencyMs = 0;

	/** The number of input-echo latency samples collected. */
	private _inputLatencySamples = 0;

	/** Lamport clock, used for event ordering */
	private _eventClock = 0;

	/** Queue of language runtime events that need to be delivered */
	private _eventQueue: QueuedRuntimeEvent[] = [];

	/** Timer used to ensure event queue processing occurs within a set interval */
	private _eventQueueTimer: Timeout | undefined;

	/**
	 * The connection to the extension host that runs this session. Replaced
	 * when the session reconnects to a new extension host, and undefined while
	 * the session has no extension host.
	 */
	private _connection: IExtHostSessionConnection | undefined;

	/** The dynamic state of the runtime session */
	dynState: ILanguageRuntimeSessionState;

	constructor(
		initialState: RuntimeInitialState,
		readonly runtimeMetadata: ILanguageRuntimeMetadata,
		readonly metadata: IRuntimeSessionMetadata,
		private readonly _runtimeSessionService: IRuntimeSessionService,
		private readonly _notificationService: INotificationService,
		private readonly _logService: ILogService,
		private readonly _commandService: ICommandService,
		private readonly _notebookService: INotebookService,
		private readonly _editorService: IEditorService,
		private readonly _pathService: IPathService,
		private readonly _environmentService: IWorkbenchEnvironmentService,
		proxy: ExtHostLanguageRuntimeShape,
		private readonly _openerService: IOpenerService
	) {

		super();

		// Register the connection-state emitters for disposal.
		this._register(this._onDidDisconnectEmitter);
		this._register(this._onDidChangeSuspendProgressEmitter);
		this._register(this._onDidChangeRestoreProgressEmitter);
		this._register(this._onDidReconnectEmitter);

		this._connection = { proxy, handle: initialState.handle };
		this.setCapabilities(initialState.capabilities);

		this.dynState = {
			busy: false,
			// If the session is a notebook session, set the current notebook URI
			// to dynamic data so that it can be displayed in the UI.
			currentNotebookUri: metadata.notebookUri,
			currentWorkingDirectory: '',
			...initialState.dynState,
		};

		// Bind events to emitters
		this.onDidChangeRuntimeState = this._stateEmitter.event;
		this.onDidCompleteStartup = this._startupEmitter.event;
		this.onDidEncounterStartupFailure = this._startupFailureEmitter.event;
		this.onDidEndSession = this._exitEmitter.event;
		this.onDidUpdateResourceUsage = this._onDidUpdateResourceUsageEmitter.event;

		// Listen to state changes and track the current state
		this._register(this.onDidChangeRuntimeState((state) => {
			this._currentState = state;
			if (state !== RuntimeState.Suspending) {
				this._suspendProgress = undefined;
			}
			// A restart or exit ends any restore.
			if (this._restoreProgress && (state === RuntimeState.Restarting || state === RuntimeState.Exited)) {
				this.emitRestoreProgress(undefined);
			}

			if (state === RuntimeState.Exited || state === RuntimeState.Suspended) {

				// When the runtime exits, check for any clients that still
				// think they're connected, and notify them that they are now
				// closed.
				for (const client of this._clients.values()) {
					if (client.clientState.get() === RuntimeClientState.Connected) {
						client.setClientState(RuntimeClientState.Closing);
						client.setClientState(RuntimeClientState.Closed);
						client.dispose();
					}
				}

				// Remove all clients; none can send or receive data any more
				this._clients.clear();
			}
		}));

		// Listen for changes to the foreground session and notify the extension host
		this._register(this._runtimeSessionService.onDidChangeForegroundSession((session) => {
			this._connection?.proxy.$notifyForegroundSessionChanged(session?.sessionId);
		}));

		this._register(this._runtimeSessionService.onDidReceiveRuntimeEvent(async globalEvent => {
			// Ignore events for other sessions.
			if (globalEvent.session_id !== this.sessionId) {
				return;
			}

			const ev = globalEvent.event;
			if (ev.name === UiFrontendEvent.PromptState) {
				// Update config before propagating event
				const state = ev.data as PromptStateEvent;

				// Runtimes might supply prompts with trailing whitespace (e.g. R,
				// Python) that we trim here because we add our own whitespace later on
				const inputPrompt = state.input_prompt?.trimEnd();
				const continuationPrompt = state.continuation_prompt?.trimEnd();

				if (inputPrompt) {
					this.dynState.inputPrompt = inputPrompt;
				}
				if (continuationPrompt) {
					this.dynState.continuationPrompt = continuationPrompt;
				}

				// Don't include new state in event, clients should
				// inspect the runtime's dyn state instead
				this.emitDidReceiveRuntimeMessagePromptConfig();
			} else if (ev.name === UiFrontendEvent.Busy) {
				// Update busy state
				const busy = ev.data as BusyEvent;
				this.dynState.busy = busy.busy;
			} else if (ev.name === UiFrontendEvent.SetEditorSelections) {
				// Set the editor selections
				const sel = ev.data as SetEditorSelectionsEvent;
				const selections = sel.selections.map(s =>
					new Selection(s.start.line, s.start.character, s.end.line, s.end.character));
				const editor = this._editorService.activeTextEditorControl as IEditor;
				editor.setSelections(selections);
			} else if (ev.name === UiFrontendEvent.OpenEditor) {
				// Open an editor
				const ed = ev.data as OpenEditorEvent;

				let file;
				if (ed.kind === 'uri') {
					file = URI.parse(ed.file);
				} else {
					file = await buildRuntimeOpenEventResource(ed.file, this._pathService, this._environmentService);
				}

				const editor: ITextResourceEditorInput = {
					resource: file,
					options: {
						selection: { startLineNumber: ed.line, startColumn: ed.column },
						pinned: ed.pinned ?? true
					}
				};
				this._editorService.openEditor(editor);
			} else if (ev.name === UiFrontendEvent.OpenWorkspace) {
				// Open a workspace
				const ws = ev.data as OpenWorkspaceEvent;
				const uri = await buildRuntimeOpenEventResource(ws.path, this._pathService, this._environmentService);
				this._commandService.executeCommand('vscode.openFolder', uri, ws.new_window);
			} else if (ev.name === UiFrontendEvent.OpenWithSystem) {
				// Open a file or folder with system default application
				const openWith = ev.data as OpenWithSystemEvent;
				try {
					await openRuntimeResourceWithSystem(openWith.path, this._commandService, this._openerService, this._pathService, this._environmentService);
				} catch (err) {
					this._logService.error(`Failed to open ${openWith.path} with the system opener: ${err}`);
				}
			} else if (ev.name === UiFrontendEvent.WorkingDirectory) {
				// Update current working directory
				const dir = ev.data as WorkingDirectoryEvent;
				this.dynState.currentWorkingDirectory = dir.directory;
			} else if (ev.name === UiFrontendEvent.ShowMessage) {
				// Show a message
				const msg = ev.data as ShowMessageEvent;
				this._notificationService.info(msg.message);
			}

			// Propagate event
			this._onDidReceiveRuntimeMessageClientEventEmitter.fire(ev);
		}));
	}

	/**
	 * The proxy of the extension host that runs this session.
	 *
	 * @throws An error if the session has no extension host.
	 */
	private get _proxy(): ExtHostLanguageRuntimeShape {
		return this.connection.proxy;
	}

	/**
	 * The handle of this session in the extension host that runs it.
	 *
	 * @throws An error if the session has no extension host.
	 */
	private get handle(): number {
		return this.connection.handle;
	}

	private get connection(): IExtHostSessionConnection {
		if (!this._connection) {
			throw new Error(`Session ${this.sessionId} is not connected to an extension host.`);
		}
		return this._connection;
	}

	/**
	 * Connects the session to the extension host that now runs it. The
	 * session keeps its identity, listeners, and history; only the state that
	 * belongs to the connection is reset.
	 *
	 * @param proxy The proxy of the extension host.
	 * @param initialState The session's handle and state in that extension host.
	 */
	reconnect(proxy: ExtHostLanguageRuntimeShape, initialState: RuntimeInitialState): void {
		this.disconnect();
		this._connection = { proxy, handle: initialState.handle };
		this.setCapabilities(initialState.capabilities);
		Object.assign(this.dynState, { busy: false }, initialState.dynState);
		this._currentState = RuntimeState.Uninitialized;
	}

	/**
	 * Drops the session's connection when its extension host goes away. Until
	 * the session reconnects, calls that need the extension host throw.
	 */
	disconnect(): void {
		this._connection = undefined;

		// Events still queued came from the old connection, and the new one
		// numbers its events from zero.
		clearTimeout(this._eventQueueTimer);
		this._eventQueueTimer = undefined;
		this._eventQueue = [];
		this._eventClock = 0;
	}

	/**
	 * Wires the optional missing-package and suspend members only when the extension's
	 * session implements them; see the field declarations.
	 */
	private setCapabilities(capabilities: RuntimeInitialState['capabilities']): void {
		this.listMissingPackages = capabilities.listMissingPackages ?
			async (target, token) =>
				this._proxy.$listMissingPackages(this.handle, target, token ?? CancellationToken.None) :
			undefined;
		// Project to the declared IRuntimeConsoleError shape so extensions
		// never receive extra frontend fields (e.g. sessionId, languageId).
		this.getMissingPackageProbe = capabilities.getMissingPackageProbe ?
			async (error, token) =>
				this._proxy.$getMissingPackageProbe(
					this.handle,
					{ name: error.name, message: error.message, traceback: error.traceback },
					token ?? CancellationToken.None) :
			undefined;

		const suspend = !!capabilities.suspend;
		this.checkSuspend = suspend ? async () => this._proxy.$checkSuspend(this.handle) : undefined;
		this.suspend = suspend ? async (force, blockUnserializable) => this._proxy.$suspendSession(this.handle, force, blockUnserializable) : undefined;
		this.cancelSuspend = suspend ? async () => this._proxy.$cancelSuspend(this.handle) : undefined;
		this.resume = suspend ? async () => {
			this._runtimeInfo = await this._proxy.$resumeSession(this.handle);
			return this._runtimeInfo;
		} : undefined;
		this.restore = suspend ? async (action, names) => this._proxy.$restoreSession(this.handle, action, names) : undefined;
		this.onDidChangeSuspendProgress = suspend ? this._onDidChangeSuspendProgressEmitter.event : undefined;
		this.onDidChangeRestoreProgress = suspend ? this._onDidChangeRestoreProgressEmitter.event : undefined;
	}

	onDidChangeRuntimeState: Event<RuntimeState>;

	onDidCompleteStartup: Event<ILanguageRuntimeInfo>;

	onDidEncounterStartupFailure: Event<ILanguageRuntimeStartupFailure>;

	onDidEndSession: Event<ILanguageRuntimeExit>;

	onDidReceiveRuntimeMessageClearOutput = this._onDidReceiveRuntimeMessageClearOutputEmitter.event;
	onDidReceiveRuntimeMessageOutput = this._onDidReceiveRuntimeMessageOutputEmitter.event;
	onDidReceiveRuntimeMessageResult = this._onDidReceiveRuntimeMessageResultEmitter.event;
	onDidReceiveRuntimeMessageStream = this._onDidReceiveRuntimeMessageStreamEmitter.event;
	onDidReceiveRuntimeMessageInput = this._onDidReceiveRuntimeMessageInputEmitter.event;
	onDidReceiveRuntimeMessageExecutionRequested = this._onDidReceiveRuntimeMessageExecutionRequestedEmitter.event;
	onDidReceiveRuntimeMessageError = this._onDidReceiveRuntimeMessageErrorEmitter.event;
	onDidReceiveRuntimeMessagePrompt = this._onDidReceiveRuntimeMessagePromptEmitter.event;
	onDidReceiveRuntimeMessageState = this._onDidReceiveRuntimeMessageStateEmitter.event;
	onDidReceiveRuntimeMessageUpdateOutput = this._onDidReceiveRuntimeMessageUpdateOutputEmitter.event;
	onDidReceiveRuntimeClientEvent = this._onDidReceiveRuntimeMessageClientEventEmitter.event;
	onDidReceiveRuntimeMessagePromptConfig = this._onDidReceiveRuntimeMessagePromptConfigEmitter.event;
	onDidReceiveRuntimeMessageIPyWidget = this._onDidReceiveRuntimeMessageIPyWidgetEmitter.event;
	onDidCreateClientInstance = this._onDidCreateClientInstanceEmitter.event;
	onDidUpdateResourceUsage = this._onDidUpdateResourceUsageEmitter.event;

	handleRuntimeMessage(message: ILanguageRuntimeMessage, handled: boolean): void {
		// Add the message to the event queue
		const event = new QueuedRuntimeMessageEvent(message.event_clock, handled, message);
		this.addToEventQueue(event);
	}

	emitDidReceiveRuntimeMessageClearOutput(languageRuntimeMessageClearOutput: ILanguageRuntimeMessageClearOutput) {
		this._onDidReceiveRuntimeMessageClearOutputEmitter.fire(languageRuntimeMessageClearOutput);
	}

	emitDidReceiveRuntimeMessageOutput(languageRuntimeMessageOutput: ILanguageRuntimeMessageOutput) {
		this._onDidReceiveRuntimeMessageOutputEmitter.fire(languageRuntimeMessageOutput);
	}

	emitDidReceiveRuntimeMessageResult(languageRuntimeMessageResult: ILanguageRuntimeMessageResult) {
		this._onDidReceiveRuntimeMessageResultEmitter.fire(languageRuntimeMessageResult);
	}

	emitDidReceiveRuntimeMessageStream(languageRuntimeMessageStream: ILanguageRuntimeMessageStream) {
		this._onDidReceiveRuntimeMessageStreamEmitter.fire(languageRuntimeMessageStream);
	}

	emitDidReceiveRuntimeMessageInput(languageRuntimeMessageInput: ILanguageRuntimeMessageInput) {
		// If this input echoes an execution we submitted, record the round-trip
		// latency between submission and echo for diagnostics.
		const submittedAt = this._pendingExecutionTimes.get(languageRuntimeMessageInput.parent_id);
		if (submittedAt !== undefined) {
			this._pendingExecutionTimes.delete(languageRuntimeMessageInput.parent_id);
			this._totalInputLatencyMs += Date.now() - submittedAt;
			this._inputLatencySamples++;
		}
		this._onDidReceiveRuntimeMessageInputEmitter.fire(languageRuntimeMessageInput);
	}

	emitDidReceiveRuntimeMessageExecutionRequested(message: ILanguageRuntimeMessageExecutionRequested) {
		this._onDidReceiveRuntimeMessageExecutionRequestedEmitter.fire(message);
	}

	emitDidReceiveRuntimeMessageError(languageRuntimeMessageError: ILanguageRuntimeMessageError) {
		this._onDidReceiveRuntimeMessageErrorEmitter.fire(languageRuntimeMessageError);
	}

	emitDidReceiveRuntimeMessagePrompt(languageRuntimeMessagePrompt: ILanguageRuntimeMessagePrompt) {
		this._onDidReceiveRuntimeMessagePromptEmitter.fire(languageRuntimeMessagePrompt);
	}

	emitDidReceiveRuntimeMessageState(languageRuntimeMessageState: ILanguageRuntimeMessageState) {
		for (const client of this.clientInstances) {
			client.updatePendingRpcState(languageRuntimeMessageState);
		}
		this._onDidReceiveRuntimeMessageStateEmitter.fire(languageRuntimeMessageState);
	}

	emitDidReceiveRuntimeMessageUpdateOutput(languageRuntimeMessageUpdateOutput: ILanguageRuntimeMessageUpdateOutput) {
		this._onDidReceiveRuntimeMessageUpdateOutputEmitter.fire(languageRuntimeMessageUpdateOutput);
	}

	emitRuntimeMessageIPyWidget(languageRuntimeMessageIPyWidget: ILanguageRuntimeMessageIPyWidget) {
		this._onDidReceiveRuntimeMessageIPyWidgetEmitter.fire(languageRuntimeMessageIPyWidget);
	}

	emitDidReceiveRuntimeMessagePromptConfig() {
		this._onDidReceiveRuntimeMessagePromptConfigEmitter.fire();
	}

	emitState(clock: number, state: RuntimeState): void {
		// Add the state change to the event queue
		const event = new QueuedRuntimeStateEvent(clock, state);
		this.addToEventQueue(event);
	}

	markExited(): void {
		this._stateEmitter.fire(RuntimeState.Exited);
	}

	emitExit(exit: ILanguageRuntimeExit): void {
		this._exitEmitter.fire(exit);
	}

	emitResourceUsage(usage: ILanguageRuntimeResourceUsage): void {
		this._onDidUpdateResourceUsageEmitter.fire(usage);
	}

	emitSuspendProgress(progress: IRuntimeSuspendProgress): void {
		this._suspendProgress = progress;
		this._onDidChangeSuspendProgressEmitter.fire(progress);
	}

	emitRestoreProgress(progress: IRuntimeRestoreProgress | undefined): void {
		this._restoreProgress = progress;
		this._onDidChangeRestoreProgressEmitter.fire(progress);
	}

	private _suspendProgress: IRuntimeSuspendProgress | undefined;
	private _restoreProgress: IRuntimeRestoreProgress | undefined;

	get suspendProgress(): IRuntimeSuspendProgress | undefined {
		return this._suspendProgress;
	}

	get restoreProgress(): IRuntimeRestoreProgress | undefined {
		return this._restoreProgress;
	}

	/**
	 * Returns the information about the runtime that is only available after starting
	 */
	get runtimeInfo(): ILanguageRuntimeInfo | undefined {
		return this._runtimeInfo;
	}

	/**
	 * Returns the current set of client instances
	 */
	get clientInstances(): IRuntimeClientInstance<unknown, unknown>[] {
		return Array.from(this._clients.values());
	}

	/**
	 * Returns the last time this session was used (currently, "used" means "executed code")
	 */
	get lastUsed(): number {
		return this._lastUsed;
	}

	/**
	 * Convenience method to get the session's ID without having to access the
	 * the metadata directly.
	 */
	get sessionId(): string {
		return this.metadata.sessionId;
	}

	/**
	 * Relays a message from the server side of a comm to the client side.
	 */
	emitDidReceiveClientMessage(message: ILanguageRuntimeMessageCommData): void {
		const client = this._clients.get(message.comm_id);
		if (client) {
			client.emitData(message);
		} else {
			this._logService.warn(`Client instance '${message.comm_id}' not found; dropping message: ${JSON.stringify(message)}`);
		}
	}

	/**
	 * Opens a client instance (comm) on the frontend. This is called when a new
	 * comm is created on the backend.
	 */
	openClientInstance(message: ILanguageRuntimeMessageCommOpen): void {
		// If the target name is not a valid client type, remove the client on
		// the back end instead of creating an instance wrapper on the front
		// end.
		if (!Object.values(RuntimeClientType).includes(message.target_name as RuntimeClientType)) {
			this._proxy.$removeClient(this.handle, message.comm_id);
			return;
		}

		// Create a new client instance wrapper on the front end. This will be
		// used to relay messages to the server side of the comm.
		const client = new ExtHostRuntimeClientInstance<unknown, unknown>(
			message.comm_id,
			message.target_name as RuntimeClientType,
			this.handle, this._proxy);

		// Save the client instance so we can relay messages to it
		this._clients.set(message.comm_id, client);

		// The client instance is now connected, since it already exists on the back end
		client.setClientState(RuntimeClientState.Connected);

		// Fire an event to notify listeners that a new client instance has been created
		this._onDidCreateClientInstanceEmitter.fire({ client, message });
	}

	/**
	 * Updates the state of a client from the server side of a comm.
	 */
	emitClientState(id: string, state: RuntimeClientState): void {
		const client = this._clients.get(id);
		if (client) {
			client.setClientState(state);
		} else {
			this._logService.warn(`Client instance '${id}' not found; dropping state change: ${state}`);
		}
	}

	/** Fires when this session's connection to the underlying runtime is lost. */
	readonly onDidDisconnect = this._onDidDisconnectEmitter.event;

	/** Fires when this session's connection to the underlying runtime is re-established. */
	readonly onDidReconnect = this._onDidReconnectEmitter.event;

	/** Emits a disconnect event; called when the owning extension host reports a disconnect. */
	emitDisconnect(): void {
		this._onDidDisconnectEmitter.fire();
	}

	/** Emits a reconnect event; called when the owning extension host reports a reconnect. */
	emitReconnect(): void {
		this._onDidReconnectEmitter.fire();
	}

	/** Gets the current state of the notebook runtime */
	getRuntimeState(): RuntimeState {
		return this._currentState;
	}

	async openResource(resource: URI | string): Promise<boolean> {
		return this._proxy.$openResource(this.handle, resource);
	}

	async execute(
		code: string,
		id: string,
		mode: RuntimeCodeExecutionMode,
		errorBehavior: RuntimeErrorBehavior,
		attribution?: IConsoleCodeAttribution,
		executionMetadata?: Record<string, unknown>,
	): Promise<void> {
		this._lastUsed = Date.now();

		// Track this execution for diagnostics: count it, and remember when it
		// was submitted so we can measure the latency until its input echo
		// arrives on iopub (see emitDidReceiveRuntimeMessageInput).
		this._executionCount++;
		this._pendingExecutionTimes.set(id, this._lastUsed);
		if (this._pendingExecutionTimes.size > MAX_EXECUTION_CODE_LOCATIONS) {
			const oldest = this._pendingExecutionTimes.keys().next().value;
			if (oldest !== undefined) {
				this._pendingExecutionTimes.delete(oldest);
			}
		}

		let codeLocation: ICodeLocation | undefined = undefined;

		if (attribution?.source === CodeAttributionSource.Script ||
			attribution?.source === CodeAttributionSource.Notebook) {
			codeLocation = attribution.metadata?.codeLocation;
		}

		// Remember the code location for this execution so outputs (e.g. plots)
		// can be linked back to their source (see getExecutionCodeLocation).
		if (codeLocation) {
			this._executionCodeLocations.set(id, codeLocation);
			if (this._executionCodeLocations.size > MAX_EXECUTION_CODE_LOCATIONS) {
				const oldest = this._executionCodeLocations.keys().next().value;
				if (oldest !== undefined) {
					this._executionCodeLocations.delete(oldest);
				}
			}
		}

		// The supervisor records where code came from in the session's history.
		const metadata = attribution ?
			{ ...executionMetadata, attributionSource: attribution.source } :
			executionMetadata;

		return this._proxy.$executeCode(this.handle, code, id, mode, errorBehavior, codeLocation, undefined, metadata);
	}

	getExecutionCodeLocation(executionId: string): ICodeLocation | undefined {
		return this._executionCodeLocations.get(executionId);
	}

	getExecutionStatistics(): IRuntimeExecutionStatistics {
		return {
			executionCount: this._executionCount,
			averageInputLatencyMs: this._inputLatencySamples > 0
				? this._totalInputLatencyMs / this._inputLatencySamples
				: undefined,
		};
	}

	async isCodeFragmentComplete(code: string): Promise<RuntimeCodeFragmentStatus> {
		return this._proxy.$isCodeFragmentComplete(this.handle, code);
	}

	async callMethod(method: string, ...args: unknown[]): Promise<unknown> {
		return this._proxy.$callMethod(this.handle, method, args);
	}

	/** Create a new client inside the runtime */
	async createClient<Input, Output>(type: RuntimeClientType, params: unknown, metadata?: unknown, id?: string):
		Promise<IRuntimeClientInstance<Input, Output>> {
		// Create an ID for the client if not provided.
		id = id ?? this.generateClientId(this.runtimeMetadata.languageId, type);

		// Create the new instance and add it to the map.
		const client = new ExtHostRuntimeClientInstance<Input, Output>(id, type, this.handle, this._proxy);
		this._clients.set(id, client);
		this._logService.info(`Creating ${type} client '${id}'...`);
		client.setClientState(RuntimeClientState.Opening);

		// Kick off the creation of the client on the server side. There's no
		// reply defined to this call in the protocol, so this is almost
		// fire-and-forget; we need to return the instance right away so that
		// the client can start listening to events.
		//
		// If the creation fails on the server, we'll either get an error here
		// or see the server end get closed immediately via a CommClose message.
		// In either case we'll let the client know.
		this._proxy.$createClient(this.handle, id, type, params, metadata).then(() => {
			// There is no protocol message indicating that the client has been
			// successfully created, so presume it's connected once the message
			// has been safely delivered, and handle the close event if it
			// happens.
			if (client.clientState.get() === RuntimeClientState.Opening) {
				client.setClientState(RuntimeClientState.Connected);
			} else {
				this._logService.trace(`Client '${id}' in runtime '${this.runtimeMetadata.runtimeName}' ` +
					`was closed instead of being created; it is unsupported by this runtime.`);
				client.setClientState(RuntimeClientState.Closed);
			}
		}).catch((err) => {
			this._logService.error(`Failed to create client '${id}' ` +
				`in runtime '${this.runtimeMetadata.runtimeName}': ${err}`);
			client.setClientState(RuntimeClientState.Closed);
			this._clients.delete(id);
		});

		return client;
	}

	/** List active clients */
	listClients(type?: RuntimeClientType): Thenable<IRuntimeClientInstance<unknown, unknown>[]> {
		return new Promise((resolve, reject) => {
			this._proxy.$listClients(this.handle, type).then(clients => {
				// Array to hold resolved set of clients. This will be a combination of clients
				// already known to the extension host and new clients that need to be created.
				const instances = new Array<IRuntimeClientInstance<unknown, unknown>>();

				// Loop over each client ID and check if we already have an instance for it;
				// if not, create a new instance and add it to the list.
				Object.keys(clients).forEach((key) => {
					// Check for it in the list of active clients; if it's there, add it to the
					// list of instances and move on.
					const instance = this._clients.get(key);
					if (instance) {
						instances.push(instance);
						return;
					}
					// We don't know about this client yet. Create a new
					// instance and add it to the list, if it's a valid client
					// type.
					const clientType = clients[key];
					if (Object.values(RuntimeClientType).includes(clientType as RuntimeClientType)) {
						// We know what type of client this is, so create a new
						// instance and add it to the list.
						const client = new ExtHostRuntimeClientInstance<unknown, unknown>(
							key,
							clientType as RuntimeClientType,
							this.handle,
							this._proxy);

						// The client instance is now connected, since it
						// already exists on the back end
						client.setClientState(RuntimeClientState.Connected);
						this._clients.set(key, client);
						instances.push(client);
					} else {
						// We don't know what type of client this is, so
						// just log a warning and ignore it.
						this._logService.warn(`Ignoring unknown client type '${clientType}' for client '${key}'`);
					}
				});

				resolve(instances);
			}).catch((err) => {
				reject(err);
			});
		});
	}

	replyToPrompt(id: string, value: string): void {
		this._proxy.$replyToPrompt(this.handle, id, value);
	}

	async setWorkingDirectory(dir: string): Promise<void> {
		return this._proxy.$setWorkingDirectory(this.handle, dir);
	}

	async interrupt(): Promise<void> {
		this._stateEmitter.fire(RuntimeState.Interrupting);
		return this._proxy.$interruptLanguageRuntime(this.handle);
	}

	async restart(workingDirectory?: string): Promise<void> {
		// Restarting a suspended session discards its snapshot.
		if (!this.canShutdown() && this._currentState !== RuntimeState.Suspended) {
			throw new Error(`Cannot restart runtime '${this.runtimeMetadata.runtimeName}': ` +
				`runtime is in state '${this._currentState}'`);
		}
		this._stateEmitter.fire(RuntimeState.Restarting);
		return this._proxy.$restartSession(this.handle, workingDirectory);
	}

	async shutdown(exitReason = RuntimeExitReason.Shutdown): Promise<void> {
		// Shutting down a suspended session deletes its snapshot.
		if (!this.canShutdown() && this._currentState !== RuntimeState.Suspended) {
			throw new Error(`Cannot shut down runtime '${this.runtimeMetadata.runtimeName}': ` +
				`runtime is in state '${this._currentState}'`);
		}
		this._stateEmitter.fire(RuntimeState.Exiting);
		return this._proxy.$shutdownLanguageRuntime(this.handle, exitReason);
	}

	async forceQuit(): Promise<void> {
		// No check for state here; we can force quit the runtime at any time.
		return this._proxy.$forceQuitLanguageRuntime(this.handle);
	}

	private _packageManager: ILanguageRuntimePackageManager | undefined;

	getPackageManager(): ILanguageRuntimePackageManager {
		if (!this._packageManager) {
			this._packageManager = new ExtHostLanguageRuntimePackageManagerAdapter(() => this.connection);
		}
		return this._packageManager;
	}

	/**
	 * Optional missing-package methods, assigned by `setCapabilities` only when
	 * the extension's session implements them. Presence-as-capability: the
	 * workbench gates features on `!!session.listMissingPackages`, and a
	 * prototype method would read as "supported" for every session.
	 */
	listMissingPackages?: (target: IRuntimeMissingPackagesTarget, token?: CancellationToken) => Promise<IRuntimeMissingPackage[]>;
	getMissingPackageProbe?: (error: IRuntimeConsoleError, token?: CancellationToken) => Promise<string | undefined>;

	/** Suspend members, assigned by `setCapabilities` only when the session supports suspend. */
	checkSuspend?: () => Promise<IRuntimeSuspendCheck>;
	suspend?: (force: boolean, blockUnserializable?: boolean) => Promise<void>;
	cancelSuspend?: () => Promise<void>;
	resume?: () => Promise<ILanguageRuntimeInfo>;
	restore?: (action: RuntimeRestoreAction, names?: string[]) => Promise<void>;
	onDidChangeSuspendProgress?: Event<IRuntimeSuspendProgress>;
	onDidChangeRestoreProgress?: Event<IRuntimeRestoreProgress | undefined>;

	async showOutput(channel?: LanguageRuntimeSessionChannel): Promise<void> {
		return this._proxy.$showOutputLanguageRuntime(this.handle, channel);
	}

	async listOutputChannels(): Promise<LanguageRuntimeSessionChannel[]> {
		return await this._proxy.$listOutputChannelsLanguageRuntime(this.handle);
	}

	async updateSessionName(sessionName: string): Promise<void> {
		this.dynState.sessionName = sessionName;
		this._proxy.$updateSessionNameLanguageRuntime(this.handle, sessionName);
	}

	updateNotebookUri(notebookUri: URI, quartoNotebookUri: URI | undefined): void {
		this._proxy.$updateNotebookUriLanguageRuntime(this.handle, notebookUri, quartoNotebookUri);
	}

	async showProfile(): Promise<void> {
		return this._proxy.$showProfileLanguageRuntime(this.handle);
	}

	async getLaunchInfo(): Promise<ILanguageRuntimeLaunchInfo | undefined> {
		return this._proxy.$getLaunchInfo(this.handle);
	}

	/**
	 * Checks to see whether the runtime can be shut down or restarted.
	 *
	 * @returns true if the runtime can be shut down or restarted, false otherwise
	 */
	private canShutdown(): boolean {
		return this._currentState === RuntimeState.Busy ||
			this._currentState === RuntimeState.Idle ||
			this._currentState === RuntimeState.Ready;
	}

	start(): Promise<ILanguageRuntimeInfo> {
		return new Promise((resolve, reject) => {
			this._proxy.$startLanguageRuntime(this.handle).then((info) => {
				// Store the runtime information.
				this._runtimeInfo = info;

				// Update prompts in case user has customised them. Trim
				// trailing whitespace as the rendering code adds its own
				// whitespace.
				if (info.input_prompt) {
					this.dynState.inputPrompt = info.input_prompt.trimEnd();
				}
				if (info.continuation_prompt) {
					this.dynState.continuationPrompt = info.continuation_prompt.trimEnd();
				}

				this._startupEmitter.fire(info);
				resolve(info);
			}).catch((err) => {
				// Combine error details and stack trace if both are present
				const errorDetails = `${err.details ? err.details : ''}${err.stack ? '\n\n' + err.stack : ''}`;
				// Examine the error object to see what kind of failure it is
				if (err.message && errorDetails) {
					// We have an error message and details; use both
					this._startupFailureEmitter.fire({
						message: err.message,
						details: errorDetails
					} satisfies ILanguageRuntimeStartupFailure);
					reject(err.message);
				} else if (err.message && err.errors) {
					// There are multiple errors (AggregateError)
					this._startupFailureEmitter.fire({
						message: err.message,
						// eslint-disable-next-line @typescript-eslint/no-explicit-any
						details: err.errors.map((e: any) => e.toString()).join('\n\n')
					} satisfies ILanguageRuntimeStartupFailure);
					reject(err.message);
				} else if (err.name && err.message) {
					// We have a name and a message.
					this._startupFailureEmitter.fire({
						message: err.name,
						details: err.message + (errorDetails ? '\n\n' + errorDetails : '')
					} satisfies ILanguageRuntimeStartupFailure);
					reject(err.message);
				} else if (err.message) {
					// We only have a message.
					this._startupFailureEmitter.fire({
						message: err.message,
						details: errorDetails
					} satisfies ILanguageRuntimeStartupFailure);
					reject(err.message);
				} else {
					// Not an error object, or it doesn't have a message; just use the string
					this._startupFailureEmitter.fire({
						message: err.toString(),
						details: errorDetails
					} satisfies ILanguageRuntimeStartupFailure);
					reject(err);
				}
			});
		});
	}

	/**
	 * Generates a client ID for a language runtime client instance.
	 *
	 * @param languageId The ID of the language that the client is associated with, such as "python"
	 * @param clientType The type of client for which to generate an ID
	 * @returns A unique ID for the client, such as "positron-environment-python-1-f2ef6a9a"
	 */
	private generateClientId(languageId: string, clientType: RuntimeClientType): string {
		// Generate a random 8-character hexadecimal string to serve as this client's ID
		const randomId = Math.floor(Math.random() * 0x100000000).toString(16);

		// Generate a unique auto-incrementing ID for this client
		const nextId = ExtHostLanguageRuntimeSessionAdapter.clientCounter++;

		// Replace periods in the language ID with hyphens, so that the generated ID contains only
		// alphanumeric characters and hyphens
		const client = clientType.replace(/\./g, '-');

		// Return the generated client ID
		return `${client}-${languageId}-${nextId}-${randomId}`;
	}

	/**
	 * Adds an event to the queue, then processes the event queue, or schedules
	 * a deferred processing if the event clock is not yet ready.
	 *
	 * @param event The new event to add to the queue.
	 */
	private addToEventQueue(event: QueuedRuntimeEvent): void {
		const clock = event.clock;

		// If the event happened before our current clock value, it's out of
		// order.
		if (clock < this._eventClock) {
			if (event instanceof QueuedRuntimeMessageEvent) {
				// Emit messages out of order, with a warning.
				this._logService.warn(`Received '${event.summary()}' at tick ${clock} ` +
					`while waiting for tick ${this._eventClock + 1}; emitting anyway`);
				this.processMessage(event.message);
			}

			// We intentionally ignore state changes here; runtime state
			// changes supercede each other, so emitting one out of order
			// would leave the UI in an inconsistent state.
			return;
		}

		// Add the event to the queue.
		this._eventQueue.push(event);

		if (clock === this._eventClock + 1 || this._eventClock === 0) {
			// We have received the next message in the sequence (or we have
			// never received a message); process the queue immediately.
			this.processEventQueue();
		} else {
			// Log an INFO level message; this can happen if we receive messages
			// out of order, but it's normal for this to happen due to message
			// batching from the extension host.
			this._logService.info(`Received '${event.summary()}' at tick ${clock} ` +
				`while waiting for tick ${this._eventClock + 1}; deferring`);

			// The message that arrived isn't the next one in the sequence, so
			// wait for the next message to arrive before processing the queue.
			//
			// We don't want to wait forever, so debounce the queue processing
			// to occur after a short delay. If the next message in the sequence
			// doesn't arrive by then, we'll process the queue anyway.
			if (this._eventQueueTimer) {
				clearTimeout(this._eventQueueTimer);
				this._eventQueueTimer = undefined;
			}
			this._eventQueueTimer = setTimeout(() => {
				// Warn that we're processing the queue after a timeout; this usually
				// means we're going to process messages out of order because the
				// next message in the sequence didn't arrive in time.
				this._logService.warn(`Processing runtime event queue after timeout; ` +
					`event ordering issues possible.`);
				this.processEventQueue();
			}, 250);
		}
	}

	private processEventQueue(): void {
		// Clear the timer, if there is one.
		clearTimeout(this._eventQueueTimer);
		this._eventQueueTimer = undefined;

		// Typically, there's only ever 1 message in the queue; if there are 2
		// or more, it means that we've received messages out of order
		if (this._eventQueue.length > 1) {

			// Sort the queue by event clock, so that we can process messages in
			// order.
			this._eventQueue.sort((a, b) => {
				return a.clock - b.clock;
			});

			// Emit an INFO level message with the number of events in the queue
			// and the clock value of each event, for diagnostic purposes.
			this._logService.info(`Processing ${this._eventQueue.length} runtime events. ` +
				`Clocks: ` + this._eventQueue.map((e) => {
					return `${e.clock}: ${e.summary()}`;
				}).join(', '));
		}

		// Process each event in the sorted queue.
		this._eventQueue.forEach((event) => {
			// Update our view of the event clock.
			this._eventClock = event.clock;

			// Handle the event.
			this.handleQueuedEvent(event);
		});

		// Clear the queue.
		this._eventQueue = [];
	}

	private handleQueuedEvent(event: QueuedRuntimeEvent): void {
		if (event instanceof QueuedRuntimeMessageEvent) {
			// If the message wasn't already handled by the extension host,
			// process it here.
			if (!event.handled) {
				this.processMessage(event.message);
			}
		} else if (event instanceof QueuedRuntimeStateEvent) {
			this._stateEmitter.fire(event.state);
		}
	}

	/**
	 * Given a message from the language runtime, infer the kind of output that
	 * we should display for the message. The protocol allows a message to
	 * contain output in multiple formats, designated by MIME types; the goal of
	 * this routine is to centralize the logic around which MIME type to use for
	 * display.
	 *
	 * @param message A message from the language runtime
	 * @returns The kind of output that the message represents
	 */
	private inferPositronOutputKind(message: ILanguageRuntimeMessageOutput): RuntimeOutputKind {
		const mimeTypes = Object.keys(message.data);

		// We have special treatment for messages that need to be bundled together so dependencies
		// are loaded properly.
		if (isWebviewReplayMessage(message)) {
			return RuntimeOutputKind.WebviewPreload;
		}

		// The most common type of output is plain text, so short-circuit for that before we
		// do any more expensive processing.
		if (mimeTypes.length === 1 && mimeTypes[0] === 'text/plain') {
			return RuntimeOutputKind.Text;
		}

		// Short-circuit for static image types
		if (mimeTypes.length === 1 && mimeTypes[0].startsWith('image/')) {
			return RuntimeOutputKind.StaticImage;
		}

		// Check to see if the message itself indicates where it'd like to be placed.
		if (Object.keys(message).includes('output_location')) {
			const webOutput = message as ILanguageRuntimeMessageWebOutput;
			switch (webOutput.output_location) {
				case PositronOutputLocation.Console:
					return RuntimeOutputKind.InlineHtml;
				case PositronOutputLocation.Viewer:
					return RuntimeOutputKind.ViewerWidget;
				case PositronOutputLocation.Plot:
					return RuntimeOutputKind.PlotWidget;
			}
		}

		// Check to see if there are any renderers registered for the type.
		// These renderers are custom built for displaying notebook output in VS
		// Code / Positron so should have priority over other visualization
		// types.
		for (const mimeType of mimeTypes) {
			// These mime types are exclusive to IPyWidgets, and should be coded as such.
			if (mimeType === MIME_TYPE_WIDGET_STATE || mimeType === MIME_TYPE_WIDGET_VIEW) {
				return RuntimeOutputKind.IPyWidget;
			}

			if (mimeType.startsWith('application/') ||
				mimeType === 'text/markdown' ||
				mimeType.startsWith('text/x-')) {
				const renderer = this._notebookService.getPreferredRenderer(mimeType);
				if (renderer) {
					// Mime type guessing: if it has "table" in the name, it's
					// probably tabular data, which should go in the Viewer.
					// Same deal for text-based output types.
					if (mimeType.indexOf('table') >= 0 || mimeType.startsWith('text/')) {
						return RuntimeOutputKind.ViewerWidget;
					} else {
						return RuntimeOutputKind.PlotWidget;
					}
				}
			}
		}

		// If there's an HTML representation, use that.
		if (mimeTypes.includes('text/html')) {
			// Check to see if there are any tags that look like they belong in
			// a standalone HTML document.
			const htmlContent = message.data['text/html']!;

			if (isWebviewPreloadMessage(htmlContent)) {
				return RuntimeOutputKind.WebviewPreload;
			} else if (/<(script|html|body|iframe|!DOCTYPE)/.test(htmlContent)) {
				// This looks like standalone HTML.
				if (htmlContent.includes('<table') ||
					htmlContent.includes('<!DOCTYPE')) {
					// Tabular data or document? Probably best in the Viewer pane.
					return RuntimeOutputKind.ViewerWidget;
				} else {
					// Guess that anything else is a plot.
					return RuntimeOutputKind.PlotWidget;
				}
			} else {
				// This looks like a small HTML fragment we can render inline.
				return RuntimeOutputKind.InlineHtml;
			}
		}

		// We have now eliminated all rich output types; if _any_ output type is an image, use it.
		for (const mimeType of mimeTypes) {
			if (mimeType.startsWith('image/')) {
				return RuntimeOutputKind.StaticImage;
			}
		}

		// At this point, use the lowest common denominator (plain text) if it exists.
		if (mimeTypes.includes('text/plain')) {
			return RuntimeOutputKind.Text;
		}

		// If we get here, we don't know what kind of output this is.
		return RuntimeOutputKind.Unknown;
	}

	private emitRuntimeMessageOutput(message: ILanguageRuntimeMessageOutput): void {
		const outputMessage: ILanguageRuntimeMessageOutput = {
			// The incoming message from the backend doesn't actually have a
			// 'kind' property; we amend it with one here.
			//
			// @ts-ignore
			kind: this.inferPositronOutputKind(message),
			...message,
		};
		this.emitDidReceiveRuntimeMessageOutput(outputMessage);
	}

	private emitRuntimeMessageResult(message: ILanguageRuntimeMessageResult): void {
		const resultMessage: ILanguageRuntimeMessageResult = {
			// The incoming message from the backend doesn't actually have a
			// 'kind' property; we amend it with one here.
			//
			// @ts-ignore
			kind: this.inferPositronOutputKind(message),
			...message,
		};
		this.emitDidReceiveRuntimeMessageResult(resultMessage);
	}

	private emitRuntimeMessageUpdateOutput(message: ILanguageRuntimeMessageUpdateOutput): void {
		const updateMessage: ILanguageRuntimeMessageUpdateOutput = {
			// The incoming message from the backend doesn't actually have a
			// 'kind' property; we amend it with one here.
			//
			// @ts-ignore
			kind: this.inferPositronOutputKind(message),
			...message,
		};
		this.emitDidReceiveRuntimeMessageUpdateOutput(updateMessage);
	}

	private processMessage(message: ILanguageRuntimeMessage): void {
		// Broker the message type to one of the discrete message events.
		switch (message.type) {
			case LanguageRuntimeMessageType.Stream:
				this.emitDidReceiveRuntimeMessageStream(message as ILanguageRuntimeMessageStream);
				break;

			case LanguageRuntimeMessageType.ClearOutput:
				this.emitDidReceiveRuntimeMessageClearOutput(message as ILanguageRuntimeMessageClearOutput);
				break;

			case LanguageRuntimeMessageType.Output:
				this.emitRuntimeMessageOutput(message as ILanguageRuntimeMessageOutput);
				break;

			case LanguageRuntimeMessageType.Result:
				this.emitRuntimeMessageResult(message as ILanguageRuntimeMessageResult);
				break;

			case LanguageRuntimeMessageType.Input:
				this.emitDidReceiveRuntimeMessageInput(message as ILanguageRuntimeMessageInput);
				break;

			case LanguageRuntimeMessageType.ExecutionRequested:
				this.emitDidReceiveRuntimeMessageExecutionRequested(
					message as ILanguageRuntimeMessageExecutionRequested);
				break;

			case LanguageRuntimeMessageType.Error:
				this.emitDidReceiveRuntimeMessageError(message as ILanguageRuntimeMessageError);
				break;

			case LanguageRuntimeMessageType.Prompt:
				this.emitDidReceiveRuntimeMessagePrompt(message as ILanguageRuntimeMessagePrompt);
				break;

			case LanguageRuntimeMessageType.State:
				this.emitDidReceiveRuntimeMessageState(message as ILanguageRuntimeMessageState);
				break;

			case LanguageRuntimeMessageType.IPyWidget:
				this.emitRuntimeMessageIPyWidget(message as ILanguageRuntimeMessageIPyWidget);
				break;

			case LanguageRuntimeMessageType.CommOpen:
				this.openClientInstance(message as ILanguageRuntimeMessageCommOpen);
				break;

			case LanguageRuntimeMessageType.CommData:
				this.emitDidReceiveClientMessage(message as ILanguageRuntimeMessageCommData);
				break;

			case LanguageRuntimeMessageType.CommClosed:
				this.emitClientState((message as ILanguageRuntimeMessageCommClosed).comm_id, RuntimeClientState.Closed);
				break;

			case LanguageRuntimeMessageType.UpdateOutput:
				this.emitRuntimeMessageUpdateOutput(message as ILanguageRuntimeMessageUpdateOutput);
				break;
		}
	}

	static clientCounter = 0;

	override dispose(): void {
		super.dispose();
		// Cleanup (dispose) the ExtHost side of the session.
		if (this._connection) {
			this._connection.proxy.$disposeLanguageRuntime(this._connection.handle);
		}
		this.disconnect();
	}
}

enum PendingRpcStatus {
	/**
	 * The RPC was sent to the kernel, but the kernel didn't start working on it yet.
	 */
	Pending,
	/**
	 * The Kernel sent a state message with the RPC ID (as the parent id) and state 'Busy'
	 * indicating that it has started handling the RPC.
	 */
	Executing,
	/**
	 * The Kernel sent a state message with the RPC ID (as the parent id) and status 'Idle'
	 * indicating that it has finished handling the RPC.
	 * Note: Completed means that the server finished processing the RPC, but it doesn't
	 * mean that the RPC was successful. The promise may still be rejected.
	 */
	Completed,
	/***
	 * The Kernel closed before the RPC was completed, or the RPC response never arrived
	 * within the timeout period.
	 */
	Error,
}

/**
 * Represents a pending RPC call that has been sent to the server side of a
 * comm.
 */
class PendingRpc<T> {
	public readonly promise: DeferredPromise<IRuntimeClientOutput<T>>;

	private readonly _onDidChangeStatus = new Emitter<PendingRpcStatus>();
	private _status: PendingRpcStatus = PendingRpcStatus.Pending;

	/**
	 * Can be used to check if the RPC is waiting to execute, or if it has already started.
	 */
	public readonly onDidChangeStatus: Event<PendingRpcStatus> = this._onDidChangeStatus.event;


	constructor(
		public readonly responseKeys: Array<string>
	) {
		this.promise = new DeferredPromise<IRuntimeClientOutput<T>>();
	}

	public setStatus(status: PendingRpcStatus): void {
		if (this._status !== status) {
			this._status = status;
			this._onDidChangeStatus.fire(status);
		}
	}

	public getStatus(): PendingRpcStatus {
		return this._status;
	}

	public error(error: Error): void {
		this.setStatus(PendingRpcStatus.Error);
		this.promise.error(error);
	}
}

/**
 * Represents the front-end instance of a client widget inside a language runtime.
 *
 * Its lifetime is tied to the lifetime of the client widget and associated server
 * component. It is presumed that the comm channel has already been established
 * between the client and server; this class is responsible for managing the
 * communication channel and closing it when the client is disposed.
 */
class ExtHostRuntimeClientInstance<Input, Output>
	extends Disposable
	implements IRuntimeClientInstance<Input, Output> {

	private readonly _dataEmitter = new Emitter<IRuntimeClientOutput<Output>>();

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private readonly _pendingRpcs = new Map<string, PendingRpc<any>>();

	/**
	 * An observable value that tracks the number of messages sent and received
	 * by this client.
	 */
	public messageCounter: ISettableObservable<number>;

	/**
	 * An observable value that tracks the current state of the client.
	 */
	public clientState: ISettableObservable<RuntimeClientState>;

	/**
	 * An observable value that tracks the current status of the client.
	 */
	public clientStatus: ISettableObservable<RuntimeClientStatus>;

	constructor(
		private readonly _id: string,
		private readonly _type: RuntimeClientType,
		private readonly _handle: number,
		private readonly _proxy: ExtHostLanguageRuntimeShape) {
		super();

		this.messageCounter = observableValue(`msg-counter-${this._id}`, 0);

		this.clientState = observableValue(`client-state-${this._id}`, RuntimeClientState.Uninitialized);
		this.clientStatus = observableValue(`client-status-${this._id}`, RuntimeClientStatus.Disconnected);

		const clientStateEvent = Event.fromObservable(this.clientState);
		this._register(clientStateEvent((state) => {
			switch (state) {
				case RuntimeClientState.Connected:
					if (this._pendingRpcs.size > 0) {
						this.setClientStatus(RuntimeClientStatus.Busy);
					} else {
						this.setClientStatus(RuntimeClientStatus.Idle);
					}
					break;
				case RuntimeClientState.Closed:
				case RuntimeClientState.Closing:
				case RuntimeClientState.Uninitialized:
				case RuntimeClientState.Opening:
					this.setClientStatus(RuntimeClientStatus.Disconnected);
					break;
			}
		}));

		this.onDidReceiveData = this._dataEmitter.event;
		this._register(this._dataEmitter);
	}

	/**
	 * Performs an RPC call to the server side of the comm.
	 *
	 * @param request The request to send to the server.
	 * @param timeout Timeout in milliseconds after which to error if the server
	 *   does not respond. `undefined` to disable timeouts.
	 * @param responseKeys Optional list of keys; if specified, at least one
	 *   must be present in the response. This helps distinguish RPC responses
	 *   from other messages that have the request as the parent ID.
	 * @returns A promise that will be resolved with the response from the server.
	 */
	performRpcWithBuffers<T>(request: Input, timeout: number | undefined, responseKeys: Array<string> = []): Promise<IRuntimeClientOutput<T>> {
		// Generate a unique ID for this message.
		let messageId;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		if ((request as any)?.id) {
			// If the request already has an id field, use it as id. This is typically
			// the case with nested JSON-RPC messages.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			messageId = (request as any).id;
		} else {
			messageId = generateUuid();
		}

		// Add the promise to the list of pending RPCs.
		const pending = new PendingRpc<T>(responseKeys);
		this._pendingRpcs.set(messageId, pending);
		this.setClientStatus(RuntimeClientStatus.Busy);

		// When the status becomes complete, we wait a maximum of 2s for the
		// promise to be resolved, otherwise we reject it.
		const statusListener = pending.onDidChangeStatus((status) => {
			if (status === PendingRpcStatus.Completed) {
				statusListener.dispose();
				// Kernels might return the the result of an RPC slightly after the 'Idle' status is sent,
				// so we need to wait a bit before rejecting the promise.
				// This currently only happens with Ark/Amalthea. IPykernel always sends the RPC result before
				// sending the 'Idle' status.
				const timeout = 5000;
				setTimeout(() => {
					if (pending.promise.isSettled) {
						return;
					}
					const timeoutSeconds = Math.round(timeout / 100) / 10;  // round to 1 decimal place
					pending.error(new Error(`RPC request completed, but response not received after ${timeoutSeconds} seconds: ${JSON.stringify(request)}`));
					this.deletePendingRpc(messageId);
				}, timeout);
			}
		});

		// When the promise resolves/rejects we dispose of the listener
		pending.promise.p.finally(() => {
			statusListener.dispose();
		});

		// Send the message to the server side.
		this._proxy.$sendClientMessage(this._handle, this._id, messageId, request);

		// Tick the message counter.
		this.messageCounter.set(this.messageCounter.get() + 1, undefined);

		// Start a timeout to reject the promise if the server doesn't respond.
		if (timeout) {
			setTimeout(() => {
				// If the promise has already been resolved, do nothing.
				if (pending.promise.isSettled) {
					return;
				}

				// Otherwise, reject the promise and remove it from the list of pending RPCs.
				const timeoutSeconds = Math.round(timeout / 100) / 10;  // round to 1 decimal place
				pending.error(new Error(`RPC timed out after ${timeoutSeconds} seconds: ${JSON.stringify(request)}`));
				this.deletePendingRpc(messageId);
			}, timeout);
		}

		// Return a promise that will be resolved when the server responds.
		return pending.promise.p;
	}

	/**
	 * Performs an RPC call to the server side of the comm.
	 *
	 * This method is a convenience wrapper around {@link performRpcWithBuffers} that returns
	 * only the data portion of the RPC response.
	 */
	async performRpc<T>(request: Input, timeout: number, responseKeys: Array<string> = []): Promise<T> {
		return (await this.performRpcWithBuffers<T>(request, timeout, responseKeys)).data;
	}

	updatePendingRpcState(message: ILanguageRuntimeMessageState): void {
		// Check to see if the message is related to a pending RPC.
		if (this._pendingRpcs.has(message.parent_id)) {
			const pending = this._pendingRpcs.get(message.parent_id)!;
			switch (message.state) {
				case RuntimeOnlineState.Busy:
					// The server is busy processing the RPC; update the status.
					pending.setStatus(PendingRpcStatus.Executing);
					break;
				case RuntimeOnlineState.Idle:
					// The server is idle; update the status.
					pending.setStatus(PendingRpcStatus.Completed);
					break;
				case RuntimeOnlineState.Starting:
					// This is probably impossible to happen. In this case
					// we shouldn't change the RPC state.
					break;
			}
		}
	}

	deletePendingRpc(messageId: string): void {
		this._pendingRpcs.delete(messageId);
		if (this._pendingRpcs.size <= 0) {
			this.setClientStatus(RuntimeClientStatus.Idle);
		}
	}

	/**
	 * Sends a message (of any type) to the server side of the comm. This is only used for
	 * fire-and-forget messages; RPCs should use performRpc instead.
	 *
	 * @param message Message to send to the server
	 * @param buffers Optional binary buffers to send with the message
	 */
	sendMessage(message: unknown, buffers?: VSBuffer[]): void {
		// Generate a unique ID for this message.
		const messageId = generateUuid();

		// Prepare payload: wrap JSON + raw buffers when provided
		const payload = buffers && buffers.length > 0
			? new SerializableObjectWithBuffers({ data: message, buffers })
			: message;
		// Send the message to the server side.
		this._proxy.$sendClientMessage(this._handle, this._id, messageId, payload);

		// Tick the message counter.
		this.messageCounter.set(this.messageCounter.get() + 1, undefined);
	}

	/**
	 * Emits a message (of any type) to the client side of the comm. Handles
	 * both events and RPC responses.
	 *
	 * @param message The message to emit to the client
	 */
	emitData(message: ILanguageRuntimeMessageCommData): void {
		// Tick the message counter.
		this.messageCounter.set(this.messageCounter.get() + 1, undefined);

		if (message.parent_id && this._pendingRpcs.has(message.parent_id)) {
			// This may be a response to an RPC call.
			const pending = this._pendingRpcs.get(message.parent_id)!;

			// Read the keys from the response and the pending RPC.
			const responseKeys = Object.keys(message.data);


			// Are any of the response keys present in the message?
			if (pending.responseKeys.length === 0 || pending.responseKeys.some((key: string) => responseKeys.includes(key))) {
				// This is a response to an RPC call; resolve the promise.
				pending.promise.complete(message);
				this.deletePendingRpc(message.parent_id);
			} else {
				// This is a regular message or event; emit it to the client as-is
				this._dataEmitter.fire({ data: message.data as Output, buffers: message.buffers, parent_id: message.parent_id });
			}
		} else {
			// This is a regular message; emit it to the client as an event.
			this._dataEmitter.fire({ data: message.data as Output, buffers: message.buffers, parent_id: message.parent_id });
		}
	}

	/**
	 * Sets the state of the client by firing an event bearing the new state.
	 *
	 * @param state The new state of the client
	 */
	setClientState(state: RuntimeClientState): void {
		this.clientState.set(state, undefined);
	}

	/**
	 * Sets the status of the client by firing an event bearing the new status.
	 *
	 * @param status The new status of the client
	 */
	setClientStatus(status: RuntimeClientStatus): void {
		this.clientStatus.set(status, undefined);
	}

	onDidReceiveData: Event<IRuntimeClientOutput<Output>>;

	getClientId(): string {
		return this._id;
	}

	getClientType(): RuntimeClientType {
		return this._type;
	}

	public override dispose(): void {
		// Cancel any pending RPCs
		for (const [id, pending] of this._pendingRpcs) {
			pending.error(new Error(`The language runtime exited before RPC completed for client '${this.getClientId()}'.`));
			this.deletePendingRpc(id);
		}

		// If we aren't currently closed, clean up before completing disposal.
		if (this.clientState.get() !== RuntimeClientState.Closed) {
			// If we are actually connected to the backend, notify the backend that we are
			// closing the connection from our side.
			if (this.clientState.get() === RuntimeClientState.Connected) {
				this.setClientState(RuntimeClientState.Closing);
				this._proxy.$removeClient(this._handle, this._id);
			}

			// Emit the closed event.
			this.setClientState(RuntimeClientState.Closed);
		}

		// Dispose of the base class. We do this last so that the emitters for
		// close events aren't disposed before we emit the close event.
		super.dispose();
	}
}

/**
 * Revives a suspended session record received from the extension host.
 */
function reviveSuspendedSession(info: Dto<IRuntimeSuspendedSessionInfo>): IRuntimeSuspendedSessionInfo {
	const result = info as IRuntimeSuspendedSessionInfo;
	return result.sessionMetadata
		? { ...result, sessionMetadata: reviveRuntimeSessionMetadata(result.sessionMetadata) }
		: result;
}

@extHostNamedCustomer(MainPositronContext.MainThreadLanguageRuntime)
export class MainThreadLanguageRuntime
	implements MainThreadLanguageRuntimeShape, ILanguageRuntimeSessionManager, IRuntimeManager {

	private readonly _disposables = new DisposableStore();

	private readonly _proxy: ExtHostLanguageRuntimeShape;

	private readonly _sessions: Map<number, ExtHostLanguageRuntimeSessionAdapter> = new Map();

	private readonly _registeredRuntimes: Map<string, ILanguageRuntimeMetadata> = new Map();

	/** Tracks disposables for picker contributions by handle, for cleanup on unregister */
	private readonly _pickerContributionDisposables: Map<number, IDisposable> = new Map();

	// Suspend store providers by handle, with the emitters of their change events
	private readonly _suspendStoreProviders = new DisposableMap<number>();
	private readonly _suspendStoreChanges = new Map<number, Emitter<void>>();

	/** Per-session evaluation queues for $evaluateCode */
	private readonly _evaluationQueues: Map<string, EvaluationEntry[]> = new Map();

	/** Per-session state listeners for the evaluation queue, to avoid duplicate registrations */
	private readonly _evaluationStateListeners: Map<string, IDisposable> = new Map();

	/**
	 * Per-session event forwarding subscriptions for proxy handles held by this
	 * extension host (sessions it does not own). Keyed by session ID.
	 */
	private readonly _proxySessionSubscriptions: Map<string, DisposableStore> = new Map();

	/**
	 * Instance counter
	 */
	private static MAX_ID = 0;

	/**
	 * Instance ID; helps us distinguish between different instances of this class
	 * in the debug logs.
	 */
	private readonly _id;

	constructor(
		extHostContext: IExtHostContext,
		@ILanguageRuntimeService private readonly _languageRuntimeService: ILanguageRuntimeService,
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@IRuntimeStartupService private readonly _runtimeStartupService: IRuntimeStartupService,
		@IRuntimeNotebookKernelService private readonly _runtimeNotebookKernelService: IRuntimeNotebookKernelService,
		@IPositronConsoleService private readonly _positronConsoleService: IPositronConsoleService,
		@IPositronDataExplorerService private readonly _positronDataExplorerService: IPositronDataExplorerService,
		@IPositronVariablesService private readonly _positronVariablesService: IPositronVariablesService,
		@IPositronHelpService private readonly _positronHelpService: IPositronHelpService,
		@IPositronPlotsService private readonly _positronPlotService: IPositronPlotsService,
		@IPositronIPyWidgetsService private readonly _positronIPyWidgetsService: IPositronIPyWidgetsService,
		@IPositronWebviewPreloadService private readonly _positronWebviewPreloadService: IPositronWebviewPreloadService,
		@IPositronConnectionsService private readonly _positronConnectionsService: IPositronConnectionsService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IQuartoExecutionManager private readonly _quartoExecutionManager: IQuartoExecutionManager,
		@IPathService private readonly _pathService: IPathService,
		@ILogService private readonly _logService: ILogService,
		@ICommandService private readonly _commandService: ICommandService,
		@INotebookService private readonly _notebookService: INotebookService,
		@IEditorService private readonly _editorService: IEditorService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IExecutionHistoryService private readonly _executionHistoryService: IExecutionHistoryService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IRuntimeSuspendStoreService private readonly _suspendStoreService: IRuntimeSuspendStoreService,
	) {
		// TODO@softwarenerd - We needed to find a central place where we could ensure that certain
		// Positron services were up and running early in the application lifecycle. For now, this
		// is where we're doing this.
		this._runtimeNotebookKernelService.initialize();
		this._positronHelpService.initialize();
		this._positronConsoleService.initialize();
		this._positronDataExplorerService.initialize();
		this._positronVariablesService.initialize();
		this._positronPlotService.initialize();
		this._positronIPyWidgetsService.initialize();
		this._positronWebviewPreloadService.initialize();
		this._positronConnectionsService.initialize();
		this._proxy = extHostContext.getProxy(ExtHostPositronContext.ExtHostLanguageRuntime);
		this._id = MainThreadLanguageRuntime.MAX_ID++;

		this._disposables.add(
			this._runtimeStartupService.registerRuntimeManager(this)
		);

		// Forward every runtime registration to the extension host so that
		// `positron.runtime.onDidRegisterRuntime` mirrors the main-thread
		// truth. Without this, runtimes registered by the discovery cache
		// (or by any other main-thread-only path) would be invisible to
		// extensions, since the ext-host emitter would only fire for
		// extension-driven `registerLanguageRuntime` calls.
		this._disposables.add(
			this._languageRuntimeService.onDidRegisterRuntime(metadata => {
				this._proxy.$onDidRegisterLanguageRuntime(metadata);
			}));

		// Keep the extension host's copy of the language IDs up to date, so
		// extensions can read them synchronously.
		this._proxy.$acceptLanguageIds(this._runtimeStartupService.languageIds);
		this._disposables.add(
			this._runtimeStartupService.onDidChangeLanguageIds(languageIds => {
				this._proxy.$acceptLanguageIds(languageIds);
			}));

		// Track code execution events in the Console, Notebooks, and Quarto
		// documents and forward them to the event host
		this._disposables.add(
			this._positronConsoleService.onDidExecuteCode(
				(event) => {
					this._proxy.$notifyCodeExecuted(event);
				}
			));
		this._disposables.add(
			this._runtimeNotebookKernelService.onDidExecuteCode(
				(event) => {
					this._proxy.$notifyCodeExecuted(event);
				}
			));
		this._disposables.add(
			this._quartoExecutionManager.onDidExecuteCode(
				(event) => {
					this._proxy.$notifyCodeExecuted(event);
				}
			));

		this._disposables.add(this._runtimeSessionService.registerSessionManager(this));
	}

	/**
	 * Unique ID for this instance.
	 *
	 * (part of implementation of IRuntimeManager)
	 */
	get id() {
		return this._id;
	}

	/**
	 * Discover all of the runtimes that are available to the extension host.
	 *
	 * (part of implementation of IRuntimeManager)
	 *
	 * @param disabledLanguageIds The list of language IDs for which runtimes
	 * should not be discovered
	 */
	async discoverAllRuntimes(disabledLanguageIds: string[], skipLanguageIds?: string[]): Promise<void> {
		this._proxy.$discoverLanguageRuntimes(disabledLanguageIds, skipLanguageIds);
	}

	/**
	 * Tell the extension host that initial discovery is over on the warm-start
	 * fast path. The ext host enumerates any managers whose language isn't in
	 * `skipLanguageIds` (the cache-satisfied set), so late-registered managers
	 * aren't stranded, but skips the cache-backed languages the main thread
	 * already served. Used by the warm-start fast path in
	 * `RuntimeStartupService.discoverAllRuntimes`.
	 *
	 * (part of implementation of IRuntimeManager)
	 *
	 * @param skipLanguageIds The cache-satisfied languages to skip enumerating.
	 */
	markDiscoveryComplete(skipLanguageIds?: string[]): void {
		this._proxy.$markRuntimeDiscoveryComplete(skipLanguageIds);
	}

	/**
	 * Return a list of runtimes that are recommended for the current workspace.
	 *
	 * (part of implementation of IRuntimeManager)
	 *
	 * @param disabledLanguageIds The list of language IDs for which runtimes
	 * should not be recommended
	 * @returns A list of runtimes
	 */
	async recommendWorkspaceRuntimes(disabledLanguageIds: string[], afterDiscovery?: boolean): Promise<ILanguageRuntimeRecommendation[]> {
		return this._proxy.$recommendWorkspaceRuntimes(disabledLanguageIds, afterDiscovery);
	}

	/**
	 * The languages whose runtime manager lets core recommend the first
	 * defined interpreter (part of implementation of IRuntimeManager).
	 */
	getLanguagesDeferringToFirstDefinition(): Promise<string[]> {
		return this._proxy.$getLanguagesDeferringToFirstDefinition();
	}

	/**
	 * Snapshot the directories the extension scans for interpreters of the
	 * given language. Forwarded to the extension host where each registered
	 * `LanguageRuntimeManager` is asked for its own signature.
	 *
	 * (part of implementation of IRuntimeManager)
	 */
	async getDiscoveryRootSignature(extensionId: string, languageId: string): Promise<IRuntimeRootSignature | undefined> {
		return this._proxy.$getDiscoveryRootSignature(extensionId, languageId);
	}

	/**
	 * Ask the extension for the interpreter its pin setting names for this
	 * workspace.
	 *
	 * (part of implementation of IRuntimeManager)
	 */
	async pinnedWorkspaceRuntime(extensionId: string, languageId: string): Promise<ILanguageRuntimeMetadata | undefined> {
		return this._proxy.$pinnedWorkspaceRuntime(extensionId, languageId);
	}

	/**
	 * (part of implementation of IRuntimeManager)
	 */
	async registerRuntimeFromPath(languageId: string, path: string): Promise<ILanguageRuntimeMetadata | undefined> {
		return this._proxy.$registerLanguageRuntimeFromPath(languageId, path);
	}

	/**
	 * Per-contribution view of the language-runtime managers registered in
	 * this extension host (one entry per `LanguageRuntimeManager`), including
	 * the `alwaysRediscover` flag the extension declared. Used by the
	 * discovery-cache layer to make per-`(extensionId, languageId)` decisions.
	 *
	 * (part of implementation of IRuntimeManager)
	 */
	async getHostedLanguageContributions(): Promise<IHostedLanguageContribution[]> {
		return this._proxy.$getHostedLanguageContributions();
	}

	$emitLanguageRuntimeMessage(sessionId: string, handled: boolean, message: SerializableObjectWithBuffers<ILanguageRuntimeMessage>): void {
		this.findSession(sessionId).handleRuntimeMessage(message.value, handled);
	}

	$emitLanguageRuntimeState(sessionId: string, clock: number, state: RuntimeState): void {
		this.findSession(sessionId).emitState(clock, state);
	}

	$emitLanguageRuntimeExit(sessionId: string, exit: ILanguageRuntimeExit): void {
		this.findSession(sessionId).emitExit(exit);
	}

	$emitLanguageRuntimeResourceUsage(sessionId: string, usage: ILanguageRuntimeResourceUsage): void {
		this.findSession(sessionId).emitResourceUsage(usage);
	}

	$emitLanguageRuntimeSuspendProgress(sessionId: string, progress: IRuntimeSuspendProgress): void {
		this.findSession(sessionId).emitSuspendProgress(progress);
	}

	$emitLanguageRuntimeRestoreProgress(sessionId: string, progress: IRuntimeRestoreProgress): void {
		this.findSession(sessionId).emitRestoreProgress(progress);
	}

	$emitLanguageRuntimeDisconnect(sessionId: string): void {
		this.findSession(sessionId).emitDisconnect();
	}

	$emitLanguageRuntimeReconnect(sessionId: string): void {
		this.findSession(sessionId).emitReconnect();
	}

	// Called by the extension host to register a language runtime
	$registerLanguageRuntime(metadata: ILanguageRuntimeMetadata): void {
		this._registeredRuntimes.set(metadata.runtimeId, metadata);
		this._runtimeStartupService.registerDiscoveredRuntime(metadata);
	}

	$getPreferredRuntime(languageId: string): Promise<ILanguageRuntimeMetadata | undefined> {
		return Promise.resolve(this._runtimeStartupService.getPreferredRuntime(languageId));
	}

	$getActiveSessions(): Promise<IActiveRuntimeSessionMetadataDto[]> {
		return Promise.resolve(
			this._runtimeSessionService.getActiveSessions().map(
				activeSession => this.toActiveSessionMetadata(activeSession.session)!));
	}

	toActiveSessionMetadata(session?: ILanguageRuntimeSession): IActiveRuntimeSessionMetadataDto | undefined {
		if (!session) {
			return undefined;
		}
		return {
			metadata: session.metadata,
			runtimeMetadata: session.runtimeMetadata,
			runtimeState: session.getRuntimeState(),
		};
	}

	$getForegroundSession(): Promise<IActiveRuntimeSessionMetadataDto | undefined> {
		const session = this._runtimeSessionService.foregroundSession;
		return Promise.resolve(this.toActiveSessionMetadata(session));
	}

	$getSession(sessionId: string): Promise<IActiveRuntimeSessionMetadataDto | undefined> {
		const session = this._runtimeSessionService.getSession(sessionId);
		return Promise.resolve(this.toActiveSessionMetadata(session));
	}

	$getNotebookSession(notebookUri: URI): Promise<IActiveRuntimeSessionMetadataDto | undefined> {
		// Revive the URI from the serialized form
		const uri = URI.revive(notebookUri);

		// Get the session for the notebook URI
		const session = this._runtimeSessionService.getNotebookSessionForNotebookUri(uri);
		return Promise.resolve(this.toActiveSessionMetadata(session));
	}

	/**
	 * Subscribes this extension host to state changes and connection events for
	 * a session it does not own, so that its proxy handle stays in sync. Called
	 * by the extension host when it creates a proxy for a session.
	 */
	$subscribeToSession(sessionId: string): void {
		// If we're already forwarding events for this session, there's nothing
		// to do.
		if (this._proxySessionSubscriptions.has(sessionId)) {
			return;
		}

		const session = this._runtimeSessionService.getSession(sessionId);
		if (!session) {
			return;
		}

		const store = new DisposableStore();
		store.add(session.onDidChangeRuntimeState(state => {
			this._proxy.$updateProxySessionState(sessionId, state);
		}));

		// Connection events are only available on API-backed sessions.
		if (session instanceof ExtHostLanguageRuntimeSessionAdapter) {
			store.add(session.onDidDisconnect(() => {
				this._proxy.$notifyProxySessionDisconnected(sessionId);
			}));
			store.add(session.onDidReconnect(() => {
				this._proxy.$notifyProxySessionReconnected(sessionId);
			}));
		}

		this._proxySessionSubscriptions.set(sessionId, store);

		// Push the current state now that the subscription is in place. The
		// extension host seeds the proxy from a separate `$getSession` call, so
		// a state change could have occurred between that read and the
		// subscription being registered above. Forwarding the current state
		// closes that gap; it's a no-op on the proxy if the state is unchanged.
		this._proxy.$updateProxySessionState(sessionId, session.getRuntimeState());
	}

	/**
	 * Stops forwarding events for a proxied session. Called by the extension
	 * host when it disposes a proxy.
	 */
	$unsubscribeFromSession(sessionId: string): void {
		this._proxySessionSubscriptions.get(sessionId)?.dispose();
		this._proxySessionSubscriptions.delete(sessionId);
	}

	$getSessionDynState(sessionId: string): Promise<LanguageRuntimeDynState> {
		const session = this.findSession(sessionId);
		return Promise.resolve(session.dynState);
	}

	$getSessionWorkingDirectory(sessionId?: string): Promise<string | undefined> {
		let session;
		if (sessionId) {
			session = this.findSession(sessionId);
		} else {
			session = this._runtimeSessionService.foregroundSession;
		}
		if (session) {
			return Promise.resolve(session.dynState.currentWorkingDirectory || undefined);
		}
		return Promise.resolve(undefined);
	}

	$callMethod(sessionId: string, method: string, args: unknown[]): Thenable<unknown> {
		const session = this.findSession(sessionId);
		return session.callMethod(method, args);
	}

	// Called by the extension host to select a previously registered language runtime
	$selectLanguageRuntime(runtimeId: string, requestingExtensionId: string): Promise<void> {
		return this._runtimeSessionService.selectRuntime(
			runtimeId, { id: SessionStartReasonId.ExtensionApiSelect, requestingExtensionId });
	}

	// Called by the extension host to get a list of all registered runtimes
	$getRegisteredRuntimes(): Promise<ILanguageRuntimeMetadata[]> {
		// Return the full registry, not just the runtimes that this ext host
		// happens to have registered itself. The discovery cache and other
		// main-thread paths register runtimes directly on
		// `ILanguageRuntimeService` without round-tripping through
		// `$registerLanguageRuntime`, so the local `_registeredRuntimes`
		// map is incomplete by design.
		return Promise.resolve(this._languageRuntimeService.registeredRuntimes);
	}

	// Called by the extension host to start a previously registered language runtime
	async $startLanguageRuntime(
		runtimeId: string,
		sessionName: string,
		sessionMode: LanguageRuntimeSessionMode,
		notebookUri: URI | undefined,
		requestingExtensionId: string,
		options: RuntimeSessionStartOptions | undefined): Promise<string> {
		// Revive the URI from the serialized form
		const uri = URI.revive(notebookUri);

		// Start the runtime session. Extensions may omit the options: the
		// session is then the user's and takes the foreground.
		const sessionId = await this._runtimeSessionService.startNewRuntimeSession(
			runtimeId,
			sessionName,
			sessionMode,
			uri,
			{
				id: options?.owner === 'agent' ? SessionStartReasonId.ExtensionStartedAgentSession : SessionStartReasonId.ExtensionApiStart,
				requestingExtensionId,
			},
			RuntimeStartMode.Starting,
			options?.activate ?? true,
			{ owner: options?.owner ?? 'user' });

		return sessionId;
	}

	// Called by the extension host to restart a running language runtime
	$restartSession(sessionId: string, requestingExtensionId: string): Promise<boolean> {
		return this._runtimeSessionService.restartSession(
			sessionId,
			'Extension-requested runtime restart via Positron API',
			true,
			requestingExtensionId);
	}

	// Called by the extension host to interrupt a running session
	$interruptSession(sessionId: string): Promise<void> {
		return this._runtimeSessionService.interruptSession(sessionId);
	}

	async $cancelPendingExecution(sessionId: string, executionId: string): Promise<boolean> {
		const instance = this._positronConsoleService.positronConsoleInstances.find(i => i.sessionId === sessionId);
		return instance?.cancelPendingExecution(executionId) ?? false;
	}

	$focusSession(sessionId: string): void {
		return this._runtimeSessionService.focusSession(sessionId);
	}

	$deleteSession(sessionId: string): Promise<boolean> {
		return this._runtimeSessionService.deleteSession(sessionId);
	}

	$getSessionVariables(sessionId: string, accessKeys?: Array<Array<string>>): Promise<Array<Array<Variable>>> {
		return getSessionVariables(this._positronVariablesService, sessionId, accessKeys);
	}

	$querySessionTables(sessionId: string, accessKeys: Array<Array<string>>, queryTypes: Array<string>): Promise<Array<QueryTableSummaryResult>> {
		return querySessionTables(this._positronVariablesService, sessionId, accessKeys, queryTypes);
	}

	async $getConsoleHistory(sessionId: string, numberOfEntries?: number): Promise<ISerializedConsoleHistoryEntry[]> {
		return getConsoleHistory(
			this._executionHistoryService, this._runtimeSessionService, this._configurationService, sessionId, numberOfEntries);
	}

	/**
	 * Emit a performance mark for a given extension. This is used to track the
	 * timing of startup actions that happen in extensions.
	 *
	 * @param extensionId The ID of the extension emitting the performance mark
	 * @param name The name of the performance mark
	 */
	$emitPerfMark(extensionId: string, name: string): void {
		perf.mark(`code/positron/${extensionId}/${name}`);
	}

	// Signals that language runtime discovery is complete.
	$completeLanguageRuntimeDiscovery(): void {
		this._runtimeStartupService.completeDiscovery(this._id);
	}

	// Signals that language runtime discovery is complete for one language.
	$completeLanguageRuntimeDiscoveryForLanguage(languageId: string): void {
		this._runtimeStartupService.completeLanguageDiscovery(this._id, languageId);
	}

	// Called by the extension host to unregister a language runtime
	$unregisterLanguageRuntime(runtimeId: string): void {
		const runtime = this._registeredRuntimes.get(runtimeId);
		if (runtime) {
			this._languageRuntimeService.unregisterRuntime(runtimeId);
			this._registeredRuntimes.delete(runtimeId);
		}
	}

	/**
	 * Gets the kernel session that relayed code through an extension, if any.
	 * Extensions can pass any session ID to `positron.methods.call`, so only
	 * a real session counts; otherwise an extension could hide that it sent
	 * the code.
	 */
	private getRelayedFromSessionId(callerSessionId: string | undefined): string | undefined {
		return callerSessionId && this._runtimeSessionService.getSession(callerSessionId) ?
			callerSessionId : undefined;
	}

	/**
	 * Creates the attribution metadata for code an extension requested.
	 * Caller metadata is merged first so that the caller cannot forge
	 * Positron's own fields.
	 */
	private createAttributionMetadata(extensionId: string, callerSessionId: string | undefined, attributionMetadata?: Record<string, unknown>): Record<string, unknown> {
		return {
			...attributionMetadata,
			extensionId: extensionId,
			callerSessionId: this.getRelayedFromSessionId(callerSessionId),
		};
	}

	async $executeCode(languageId: string,
		extensionId: string,
		sessionId: string | undefined,
		code: string,
		focus: boolean,
		allowIncomplete?: boolean,
		mode?: RuntimeCodeExecutionMode,
		errorBehavior?: RuntimeErrorBehavior,
		executionId?: string,
		documentUri?: URI,
		executionMetadata?: Record<string, unknown>,
		attributionMetadata?: Record<string, unknown>,
		callerSessionId?: string,
		preserveActiveTab?: boolean): Promise<string> {

		// Revive the URI from the serialized form, if provided.
		const revivedUri = documentUri ? URI.revive(documentUri) : undefined;

		// Attribute this code to the extension that requested it. If a document
		// URI is provided, use Script attribution so that the code location is
		// forwarded to the kernel (e.g. for plot file attribution).
		//
		// Any caller-supplied attribution metadata is merged in first, so
		// Positron's own fields (extensionId, callerSessionId, codeLocation)
		// always win and the caller cannot forge them. Positron retains sole
		// authority over `source`, which is never caller-supplied.
		let attribution: IConsoleCodeAttribution;
		if (revivedUri) {
			const codeLocation: ICodeLocation = {
				uri: revivedUri,
				range: {
					start: { line: 0, character: 0 },
					end: { line: 0, character: 0 },
				}
			};
			attribution = {
				source: CodeAttributionSource.Script,
				metadata: { ...this.createAttributionMetadata(extensionId, callerSessionId, attributionMetadata), codeLocation },
			};
		} else {
			attribution = {
				source: CodeAttributionSource.Extension,
				metadata: this.createAttributionMetadata(extensionId, callerSessionId, attributionMetadata),
			};
		}

		// A cell the Quarto extension runs in ggsql, with inline output off, comes
		// with its document but not its place in it; the cell is found by its
		// code, so that it runs against its database (see consoleCode).
		if (revivedUri && languageId === GGSQL_LANGUAGE && isQuartoDocument(revivedUri.path, undefined)) {
			({ code, sessionId } = await prepareQuartoConsoleCode(
				revivedUri, undefined, code, languageId, sessionId,
				{ quartoExecutionManager: this._quartoExecutionManager, runtimeSessionService: this._runtimeSessionService }));
		}

		return this._positronConsoleService.executeCode(
			languageId, sessionId, code, attribution, focus, allowIncomplete, mode, errorBehavior, executionId, undefined, executionMetadata, preserveActiveTab);
	}

	/**
	 * Starts a new background console session and runs code in it, without
	 * changing the active console or revealing the Console view.
	 *
	 * When a session sent the request, the new session uses that session's
	 * runtime, so that the code runs in the same interpreter. Otherwise it uses
	 * the preferred runtime for the language.
	 *
	 * @returns The new session ID, once the code is queued in the session.
	 */
	async $executeCodeInNewSession(languageId: string, code: string, sessionName: string, extensionId: string, callerSessionId: string | undefined): Promise<string> {
		const runtime = callerSessionId ?
			this.getCallerRuntime(languageId, callerSessionId) :
			this._runtimeStartupService.getPreferredRuntime(languageId);
		if (!runtime) {
			throw new Error(localize('positron.executeCodeInNewSession.noInterpreter', "No interpreter is available for the language '{0}' to start a new session.", languageId));
		}

		const newSessionId = await this._runtimeSessionService.startNewRuntimeSession(
			runtime.runtimeId,
			sessionName,
			LanguageRuntimeSessionMode.Console,
			undefined,
			// Kernel requests are relayed by the Kernel Supervisor; don't credit it.
			{ id: SessionStartReasonId.CodeRequestedNewSession, requestingExtensionId: this.getRelayedFromSessionId(callerSessionId) ? undefined : extensionId },
			RuntimeStartMode.Starting,
			false,
			{ owner: 'user', requireNewSession: true, takeForegroundIfEmpty: false });
		if (!newSessionId) {
			throw new Error(localize('positron.executeCodeInNewSession.notStarted', "Could not start a new {0} session.", runtime.languageName));
		}

		const attribution: IConsoleCodeAttribution = {
			source: CodeAttributionSource.Extension,
			metadata: {
				...this.createAttributionMetadata(extensionId, callerSessionId),
				// Skip completeness checks: the caller is blocked on this request,
				// so its language server cannot answer an input boundary request.
				// The kernel already checked that the code parses.
				[COMPLETENESS_VERIFIED_METADATA_KEY]: true,
			},
		};
		await this._positronConsoleService.executeCode(
			languageId, newSessionId, code, attribution, false, false, RuntimeCodeExecutionMode.Interactive, RuntimeErrorBehavior.Continue,
			undefined, undefined, undefined, true, false);
		return newSessionId;
	}

	/**
	 * Returns the runtime of the session that requested a new session. Throws
	 * if that session does not exist or runs another language, rather than
	 * starting a session in an interpreter the caller did not ask for.
	 */
	private getCallerRuntime(languageId: string, callerSessionId: string): ILanguageRuntimeMetadata {
		const callerRuntime = this._runtimeSessionService.getSession(callerSessionId)?.runtimeMetadata;
		if (!callerRuntime) {
			throw new Error(localize('positron.executeCodeInNewSession.callerNotFound', "Could not start a new session because the calling session '{0}' was not found.", callerSessionId));
		}
		if (callerRuntime.languageId !== languageId) {
			throw new Error(localize('positron.executeCodeInNewSession.callerLanguageMismatch', "Could not start a new session for the language '{0}' because the calling session runs {1}.", languageId, callerRuntime.languageName));
		}
		return callerRuntime;
	}

	$executeInlineCells(_extensionId: string, documentUri: URI, ranges: IRange[], executionMetadata?: Record<string, unknown>[]): Promise<void> {
		const revivedUri = URI.revive(documentUri);
		// Convert IRange objects (with startLineNumber, etc.) to editor Range objects
		const cellRanges = ranges.map(r => Range.lift(r));
		return this._quartoExecutionManager.executeInlineCells(revivedUri, cellRanges, undefined, executionMetadata);
	}

	$executeInSession(sessionId: string, code: string, id: string, mode: RuntimeCodeExecutionMode, errorBehavior: RuntimeErrorBehavior, executionMetadata?: Record<string, unknown>): Promise<void> {
		const session = this._runtimeSessionService.getSession(sessionId);
		if (!session) {
			return Promise.reject(new Error(`No such session: ${id}`));
		}
		return Promise.resolve(session.execute(code, id, mode, errorBehavior, undefined, executionMetadata));
	}

	$shutdownSession(sessionId: string, exitReason: RuntimeExitReason): Promise<void> {
		const session = this._runtimeSessionService.getSession(sessionId);
		if (!session) {
			return Promise.reject(new Error(`No such session: ${sessionId}`));
		}
		return Promise.resolve(session.shutdown(exitReason));
	}

	async $evaluateCode(
		languageId: string,
		extensionId: string,
		sessionId: string | undefined,
		code: string,
		evaluationId: string,
		whenBusy: RuntimeBusyBehavior = RuntimeBusyBehavior.Queue
	): Promise<EvalResult> {
		// Find the appropriate session
		let activeSession;
		if (sessionId) {
			activeSession = this._runtimeSessionService.getActiveSessions()
				.find(s => s.session.sessionId === sessionId);
		} else {
			activeSession = this._runtimeSessionService.getActiveSessions()
				.find(s => s.session.runtimeMetadata.languageId === languageId);
		}

		if (!activeSession) {
			// Start a session via the console service, following the $executeCode pattern
			const newSessionId = await this._positronConsoleService.executeCode(
				languageId,
				undefined,
				'', // empty code just to start the session
				{ source: CodeAttributionSource.Extension, metadata: { extensionId } },
				false,
				true,
			);

			// Try to find the session again after starting
			activeSession = this._runtimeSessionService.getActiveSessions()
				.find(s => s.session.sessionId === newSessionId ||
					s.session.runtimeMetadata.languageId === languageId);
		}

		if (!activeSession) {
			throw new Error(`No session available for language '${languageId}'`);
		}

		const resolvedSessionId = activeSession.session.sessionId;

		// If the caller asked to fail closed when the runtime is busy, reject the
		// evaluation instead of queueing it. The session is considered busy if it
		// is not idle, or if there is already queued or executing work for it.
		if (whenBusy === RuntimeBusyBehavior.Reject) {
			const state = activeSession.session.getRuntimeState();
			const isIdle = state === RuntimeState.Idle || state === RuntimeState.Ready;
			const existingQueue = this._evaluationQueues.get(resolvedSessionId);
			const hasPendingWork = !!existingQueue && existingQueue.length > 0;
			if (!isIdle || hasPendingWork) {
				throw new Error(
					`Cannot evaluate code: session '${resolvedSessionId}' is busy ` +
					`(state '${state}').`);
			}
		}

		// If the UI client isn't ready yet, wait for it. This handles the case
		// where we just started a session and the UI comm hasn't been established.
		if (!activeSession.uiClient) {
			await new Promise<void>((resolve, reject) => {
				const timeout = setTimeout(() => {
					listener.dispose();
					reject(new Error(`Timed out waiting for UI client on session '${resolvedSessionId}'`));
				}, 30_000);

				const listener = activeSession.onUiClientStarted(() => {
					clearTimeout(timeout);
					listener.dispose();
					resolve();
				});

				// Check again in case it arrived between our check and registering the listener
				if (activeSession.uiClient) {
					clearTimeout(timeout);
					listener.dispose();
					resolve();
				}
			});
		}

		// Create the evaluation entry
		const deferred = new DeferredPromise<any>();
		const entry: EvaluationEntry = {
			evaluationId,
			code,
			sessionId: resolvedSessionId,
			deferred,
			executing: false,
		};

		// Add to the per-session queue
		let queue = this._evaluationQueues.get(resolvedSessionId);
		if (!queue) {
			queue = [];
			this._evaluationQueues.set(resolvedSessionId, queue);
		}
		queue.push(entry);

		// Try to process the queue immediately
		this.processEvaluationQueue(resolvedSessionId);

		return deferred.p;
	}

	$cancelEvaluation(sessionId: string, evaluationId: string): void {
		// Find the entry across all queues. The caller may not know the
		// resolved session ID (e.g. when no sessionId was supplied to
		// evaluateCode), so search by evaluationId.
		let foundQueue: EvaluationEntry[] | undefined;
		let foundSessionId: string | undefined;
		let foundIndex = -1;

		if (sessionId) {
			foundQueue = this._evaluationQueues.get(sessionId);
			if (foundQueue) {
				foundIndex = foundQueue.findIndex(e => e.evaluationId === evaluationId);
				foundSessionId = sessionId;
			}
		}
		if (foundIndex < 0) {
			// Search all queues
			for (const [sid, queue] of this._evaluationQueues) {
				const idx = queue.findIndex(e => e.evaluationId === evaluationId);
				if (idx >= 0) {
					foundQueue = queue;
					foundSessionId = sid;
					foundIndex = idx;
					break;
				}
			}
		}

		if (!foundQueue || foundIndex < 0 || !foundSessionId) {
			return;
		}

		const entry = foundQueue[foundIndex];
		if (!entry.executing) {
			// Not yet executing: remove from queue and reject
			foundQueue.splice(foundIndex, 1);
			entry.deferred.error(new CancellationError());
		} else {
			// Currently executing our evaluation: interrupt the session
			this._runtimeSessionService.interruptSession(foundSessionId);
		}
	}

	private processEvaluationQueue(sessionId: string): void {
		const queue = this._evaluationQueues.get(sessionId);
		if (!queue || queue.length === 0) {
			return;
		}

		// Check if something is already executing
		if (queue.some(e => e.executing)) {
			return;
		}

		// Find the session and check if it's idle
		const activeSession = this._runtimeSessionService.getActiveSessions()
			.find(s => s.session.sessionId === sessionId);

		if (!activeSession) {
			// Session is gone; reject all queued entries
			this.rejectEvaluationQueue(sessionId, new Error(`Session '${sessionId}' is no longer available`));
			return;
		}

		const session = activeSession.session;
		const state = session.getRuntimeState();

		if (state === RuntimeState.Idle || state === RuntimeState.Ready) {
			// Session is idle; process the next entry
			const entry = queue[0];
			entry.executing = true;

			if (!activeSession.uiClient) {
				// UI client went away
				queue.shift();
				entry.deferred.error(new Error(`Session '${sessionId}' UI client is not available`));
				this.processEvaluationQueue(sessionId);
				return;
			}

			activeSession.uiClient.evaluateCode(entry.code).then(
				(result) => {
					queue.shift();
					entry.deferred.complete(result);
					// Process next entry in queue
					this.processEvaluationQueue(sessionId);
				},
				(err) => {
					queue.shift();
					entry.deferred.error(err);
					// Process next entry in queue
					this.processEvaluationQueue(sessionId);
				}
			);
		} else if (state === RuntimeState.Busy || state === RuntimeState.Starting ||
			state === RuntimeState.Initializing) {
			// Session is not idle; subscribe to state changes and wait.
			// Guard against duplicate listeners for the same session.
			if (this._evaluationStateListeners.has(sessionId)) {
				return;
			}

			const listener = session.onDidChangeRuntimeState((newState) => {
				if (newState === RuntimeState.Idle || newState === RuntimeState.Ready) {
					this._evaluationStateListeners.get(sessionId)?.dispose();
					this._evaluationStateListeners.delete(sessionId);
					this.processEvaluationQueue(sessionId);
				} else if (newState === RuntimeState.Exited) {
					this._evaluationStateListeners.get(sessionId)?.dispose();
					this._evaluationStateListeners.delete(sessionId);
					this.rejectEvaluationQueue(sessionId, new Error('The session exited'));
				}
			});
			this._evaluationStateListeners.set(sessionId, listener);
		} else if (state === RuntimeState.Exited) {
			// Session has already exited; reject all queued entries
			this.rejectEvaluationQueue(sessionId, new Error('The session has exited'));
		} else {
			// Session is in an unexpected state; reject the first entry and try again
			const entry = queue.shift()!;
			entry.deferred.error(new Error(`Session is in unexpected state '${state}'`));
			this.processEvaluationQueue(sessionId);
		}
	}

	/**
	 * Rejects all entries in the evaluation queue for a given session and cleans up.
	 */
	private rejectEvaluationQueue(sessionId: string, error: Error): void {
		const queue = this._evaluationQueues.get(sessionId);
		if (queue) {
			for (const entry of queue) {
				if (!entry.deferred.isSettled) {
					entry.deferred.error(error);
				}
			}
			this._evaluationQueues.delete(sessionId);
		}
		this._evaluationStateListeners.get(sessionId)?.dispose();
		this._evaluationStateListeners.delete(sessionId);
	}

	public dispose(): void {
		// Reject all pending evaluations
		for (const sessionId of this._evaluationQueues.keys()) {
			this.rejectEvaluationQueue(sessionId,
				new Error('Extension host is shutting down'));
		}

		// Check each session that is still running and emit an exit event for it
		// so we can clean it up properly on the front end. Every session then
		// loses its connection; one that is restored later reconnects.
		this._sessions.forEach((session) => {
			if (session.getRuntimeState() !== RuntimeState.Exited) {
				session.markExited();
				const exit: ILanguageRuntimeExit = {
					runtime_name: session.runtimeMetadata.runtimeName,
					session_name: session.dynState.sessionName,
					exit_code: 0,
					reason: RuntimeExitReason.ExtensionHost,
					message: 'Extension host is shutting down'
				};
				session.emitExit(exit);
			}
			session.disconnect();
		});

		// Dispose any remaining picker contributions
		this._pickerContributionDisposables.forEach((disposable) => disposable.dispose());
		this._pickerContributionDisposables.clear();
		this._suspendStoreProviders.dispose();

		// Dispose any proxy session event forwarding subscriptions
		this._proxySessionSubscriptions.forEach((store) => store.dispose());
		this._proxySessionSubscriptions.clear();

		this._disposables.dispose();
	}

	/**
	 * Checks to see whether we manage the given runtime.
	 */
	async managesRuntime(runtime: ILanguageRuntimeMetadata): Promise<boolean> {
		// Check to see if the runtime is already registered locally. This only
		// works after all runtimes are registered, but saves us a trip to the
		// proxy.
		let manages = false;
		for (const registeredRuntime of this._registeredRuntimes.values()) {
			if (registeredRuntime.runtimeId === runtime.runtimeId) {
				manages = true;
				break;
			}
		}

		// If the runtime isn't registered, ask the proxy.
		if (!manages) {
			manages = await this._proxy.$isHostForLanguageRuntime(runtime);
		}

		this._logService.debug(`[Ext host ${this._id}] Runtime manager for ` +
			`'${runtime.runtimeName}': ${manages}`);

		return manages;
	}

	/**
	 * Creates (provisions) a new language runtime session.
	 */
	async createSession(
		runtimeMetadata: ILanguageRuntimeMetadata,
		sessionMetadata: IRuntimeSessionMetadata,
		sessionName: string,
	):
		Promise<ILanguageRuntimeSession> {

		const initialState = await this._proxy.$createLanguageRuntimeSession(
			runtimeMetadata,
			sessionMetadata,
			sessionName,
		);
		const session = this.createSessionAdapter(initialState, runtimeMetadata, sessionMetadata);
		this._sessions.set(initialState.handle, session);
		return session;
	}

	/**
	 * Restores (prepares for reconnection to) a language runtime session. An
	 * existing session object is connected to this extension host and
	 * returned, rather than replaced.
	 */
	async restoreSession(
		runtimeMetadata: ILanguageRuntimeMetadata,
		sessionMetadata: IRuntimeSessionMetadata,
		sessionName: string,
		existingSession?: ILanguageRuntimeSession
	):
		Promise<ILanguageRuntimeSession> {

		const initialState = await this._proxy.$restoreLanguageRuntimeSession(runtimeMetadata,
			sessionMetadata, sessionName);
		let session: ExtHostLanguageRuntimeSessionAdapter;
		if (existingSession instanceof ExtHostLanguageRuntimeSessionAdapter) {
			session = existingSession;
			session.reconnect(this._proxy, initialState);
		} else {
			session = this.createSessionAdapter(initialState, runtimeMetadata, sessionMetadata);
			// A session restored for another interpreter replaces its adapter.
			for (const [handle, existing] of this._sessions) {
				if (existing.sessionId === sessionMetadata.sessionId) {
					this._sessions.delete(handle);
				}
			}
		}
		this._sessions.set(initialState.handle, session);
		return session;
	}

	/**
	 * Validates the metadata for a language runtime.
	 *
	 * @param metadata The metadata to validate
	 */
	async validateMetadata(metadata: ILanguageRuntimeMetadata): Promise<ILanguageRuntimeMetadata> {
		return this._proxy.$validateLanguageRuntimeMetadata(metadata);
	}

	/**
	 * Validates a language runtime sesssion.
	 *
	 * @param sessionId The session ID to validate
	 */
	async validateSession(metadata: ILanguageRuntimeMetadata, sessionId: string): Promise<boolean> {
		return this._proxy.$validateLanguageRuntimeSession(metadata, sessionId);
	}

	/**
	 * Creates a new language runtime session adapter, to wrap a new or existing
	 * runtime session.
	 *
	 * @param initialState The handle and initial state of the runtime session
	 * @param runtimeMetadata The metadata for the language runtime
	 * @param sessionMetadata The metadata for the session
	 *
	 * @returns A new language runtime session adapter
	 */
	private createSessionAdapter(
		initialState: RuntimeInitialState,
		runtimeMetadata: ILanguageRuntimeMetadata,
		sessionMetadata: IRuntimeSessionMetadata): ExtHostLanguageRuntimeSessionAdapter {

		return new ExtHostLanguageRuntimeSessionAdapter(initialState,
			runtimeMetadata,
			sessionMetadata,
			this._runtimeSessionService,
			this._notificationService,
			this._logService,
			this._commandService,
			this._notebookService,
			this._editorService,
			this._pathService,
			this._environmentService,
			this._proxy,
			this._openerService);
	}

	/**
	 * Register a runtime picker contribution from an extension.
	 *
	 * @param handle The handle for this contribution
	 * @param languageId The language ID this contribution applies to
	 */
	$registerRuntimePickerContribution(handle: number, languageId: string): void {
		const contribution = {
			handle,
			languageId,
			getItems: () => this._proxy.$getRuntimePickerItems(handle),
			onSelect: (itemId: string) => this._proxy.$handleRuntimePickerSelection(handle, itemId),
		};

		const disposable = this._languageRuntimeService.registerPickerContribution(contribution);
		this._pickerContributionDisposables.set(handle, disposable);
	}

	/**
	 * Unregister a runtime picker contribution.
	 *
	 * @param handle The handle of the contribution to unregister
	 */
	$unregisterRuntimePickerContribution(handle: number): void {
		const disposable = this._pickerContributionDisposables.get(handle);
		if (disposable) {
			disposable.dispose();
			this._pickerContributionDisposables.delete(handle);
			this._logService.trace(`Picker contribution with handle ${handle} unregistered`);
		}
	}

	/**
	 * Register the extension host's suspended-session store provider.
	 */
	$registerSuspendStoreProvider(handle: number): void {
		const onDidChangeStore = new Emitter<void>();
		const registration = this._suspendStoreService.registerProvider({
			getStoreInfo: () => this._proxy.$getSuspendStoreInfo(handle),
			listSuspendedSessions: async () => (await this._proxy.$listSuspendedSessions(handle)).map(reviveSuspendedSession),
			deleteSuspendedSession: sessionId => this._proxy.$deleteSuspendedSession(handle, sessionId),
			adoptSuspendedSession: async sessionId => reviveSuspendedSession(await this._proxy.$adoptSuspendedSession(handle, sessionId)),
			updateSessionMetadata: (sessionId, sessionMetadata) => this._proxy.$updateSessionMetadata(handle, sessionId, sessionMetadata),
			onDidChangeStore: onDidChangeStore.event,
		});
		this._suspendStoreChanges.set(handle, onDidChangeStore);
		this._suspendStoreProviders.set(handle, combinedDisposable(registration, onDidChangeStore,
			{ dispose: () => this._suspendStoreChanges.delete(handle) }));
	}

	$unregisterSuspendStoreProvider(handle: number): void {
		this._suspendStoreProviders.deleteAndDispose(handle);
	}

	$emitSuspendStoreChange(handle: number): void {
		this._suspendStoreChanges.get(handle)?.fire();
	}

	/**
	 * Finds a language runtime session by its ID.
	 *
	 * @param sessionId The ID of the session to find.
	 * @returns The found language runtime session.
	 * @throws An error if the session ID is not known.
	 */
	private findSession(sessionId: string): ExtHostLanguageRuntimeSessionAdapter {
		for (const session of this._sessions.values()) {
			if (session.sessionId === sessionId) {
				return session;
			}
		}
		throw new Error(`Unknown language runtime session ID: ${sessionId}`);
	}
}
