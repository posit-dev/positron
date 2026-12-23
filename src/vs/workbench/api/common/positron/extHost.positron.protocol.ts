/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IHostedLanguageContribution, ILanguageRuntimeInfo, ILanguageRuntimeMetadata, ILanguageRuntimeRecommendation, IRuntimeRootSignature, RuntimeBusyBehavior, RuntimeCodeExecutionMode, RuntimeCodeFragmentStatus, RuntimeErrorBehavior, RuntimeState, ILanguageRuntimeMessage, ILanguageRuntimeExit, RuntimeExitReason, LanguageRuntimeSessionMode, ILanguageRuntimeResourceUsage, ILanguageRuntimeLaunchInfo, IRuntimeSuspendCheck, IRuntimeSuspendProgress, IRuntimeRestoreProgress, RuntimeRestoreAction } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { createProxyIdentifier, Dto, IRPCProtocol, SerializableObjectWithBuffers } from '../../../services/extensions/common/proxyIdentifier.js';
import { MainContext, IWebviewPortMapping, WebviewExtensionDescription, ExtHostQuickOpenShape, ITextEditorAddData, IEditorPropertiesChangeData } from '../extHost.protocol.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { IProcessEnvironment, OperatingSystem } from '../../../../base/common/platform.js';
import { IEditorContext } from '../../../services/frontendMethods/common/editorContext.js';
import { IPackageMetadataOptions, IPackageRepositoryRequest, IPackageRepositoryResponse } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { RuntimeClientType, LanguageRuntimeSessionChannel } from './extHostTypes.positron.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { INotebookCellOutputDTO, INotebookContextDTO, NotebookCellType } from '../../../common/positron/notebookAssistant.js';
export type { INotebookCellOutputDTO };
import { ActiveRuntimeSessionMetadata, EnvironmentContributionFilter, EnvironmentVariableAction, LanguageRuntimeDynState, LanguageRuntimePackage, PackageSpec, RuntimeConsoleError, RuntimeMissingPackage, RuntimeMissingPackagesTarget, RuntimeSessionMetadata, RuntimeSessionStartOptions, type notebooks, type dataExplorer } from 'positron';
import { IDriverMetadata, Input } from '../../../services/positronConnections/common/interfaces/positronConnectionsDriver.js';
import { IAvailableDriverMethods } from '../../browser/positron/mainThreadConnections.js';
import { ErrorAction, IErrorActionContext } from '../../../contrib/positronAssistant/common/errorAction.js';
import { IGenerateAssistantPromptRequest } from '../../../contrib/positronAssistant/common/interfaces/positronAssistantService.js';
import { DataConnectionParameterValuesDTO, IDataConnectionCodeVariantDTO, IDataConnectionParameterValidationDTO, IDataConnectionDriverMetadataDTO, IDataConnectionDriverSummaryDTO, IDataConnectionLineageDTO, IDataConnectionLineageRequestDTO, IDataConnectionNodeDetailsDTO, IDataConnectionNodeDTO, IDataConnectionSummaryDTO, IDiscoveredDataConnectionDTO } from '../../../services/positronDataConnections/common/interfaces/dataConnectionDTOs.js';
import { IDataConnectionSchemaSummaryOptions, IDataConnectionSchemaWalk } from '../../../services/positronDataConnections/common/dataConnectionSchemaSummary.js';
import { IDataExplorerRpcDto, IDataExplorerResponseDto, IDataExplorerUiEventDto } from '../../../services/positronDataExplorer/common/dataExplorerRpcTransport.js';
import { IDataImporterMetadata, IDataImportRequestDto, IDataImportResult } from '../../../services/positronDataExplorer/common/positronDataImporterRegistry.js';
import { PlotRenderSettings } from '../../../services/positronPlots/common/positronPlots.js';
import { QueryTableSummaryResult, Variable } from '../../../services/languageRuntime/common/positronVariablesComm.js';
import { ILanguageRuntimeCodeExecutedEvent } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { ICodeLocation } from '../../../services/positronConsole/common/codeLocation.js';
import { EvalResult, PlotPoint } from '../../../services/languageRuntime/common/positronUiComm.js';
import { IPlotSize } from '../../../services/positronPlots/common/sizingPolicy.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { Event } from '../../../../base/common/event.js';
import { IThreeButtonModalDialogPromptOptions } from '../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreInfo } from '../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';

// NOTE: This check is really to ensure that extHost.protocol is included by the TypeScript compiler
// as a dependency of this module, and therefore that it's initialized first. This is to avoid a
// race condition where VSCode and Positron proxy identifiers are created in a different order in
// the main process vs the extension host process breaking interprocess RPC calls.
if (Object.values(MainContext)[0].nid !== 1) {
	console.error('MainContext was initialized out of order!');
}

/**
 * Which optional missing-package methods the extension's session object
 * implements. Method presence does not survive the RPC boundary (the
 * main-thread adapter would otherwise have to define every method), so the
 * extension host reports the capabilities explicitly when the session is
 * created or restored, and the adapter wires only the supported methods.
 */
export interface RuntimeSessionCapabilities {
	readonly listMissingPackages: boolean;
	readonly getMissingPackageProbe: boolean;
	readonly suspend: boolean;
}

/**
 * The initial state returned when starting or resuming a runtime session.
 */
export interface RuntimeInitialState {
	handle: number;
	dynState: LanguageRuntimeDynState;
	capabilities: RuntimeSessionCapabilities;
}

/**
 * Wire representation of a session handle returned to the extension host. It
 * extends the public {@link ActiveRuntimeSessionMetadata} with the session's
 * current runtime state so that proxy session objects can expose a synchronous
 * state accessor immediately, without an additional round trip.
 */
export interface IActiveRuntimeSessionMetadataDto extends ActiveRuntimeSessionMetadata {
	/** The session's runtime state at the time of the query. */
	runtimeState: RuntimeState;
}


/**
 * An item contributed to the runtime picker.
 */
export interface IRuntimePickerItem {
	id: string;
	label: string;
	detail?: string;
	separatorLabel?: string;
	/** List this item at the top of the Suggested section. */
	suggested?: boolean;
}

// This is the interface that the main process exposes to the extension host
export interface MainThreadLanguageRuntimeShape extends IDisposable {
	$registerLanguageRuntime(metadata: ILanguageRuntimeMetadata): void;
	$selectLanguageRuntime(runtimeId: string, requestingExtensionId: string): Promise<void>;
	$startLanguageRuntime(runtimeId: string, sessionName: string, sessionMode: LanguageRuntimeSessionMode, notebookUri: URI | undefined, requestingExtensionId: string, options: RuntimeSessionStartOptions | undefined): Promise<string>;
	$completeLanguageRuntimeDiscovery(): void;
	$completeLanguageRuntimeDiscoveryForLanguage(languageId: string): void;
	$unregisterLanguageRuntime(runtimeId: string): void;
	$executeCode(languageId: string, extensionId: string, sessionId: string | undefined, code: string, focus: boolean, allowIncomplete?: boolean, mode?: RuntimeCodeExecutionMode, errorBehavior?: RuntimeErrorBehavior, executionId?: string, documentUri?: URI, executionMetadata?: Record<string, unknown>, attributionMetadata?: Record<string, unknown>, callerSessionId?: string, preserveActiveTab?: boolean): Promise<string>;
	$executeCodeInNewSession(languageId: string, code: string, sessionName: string, extensionId: string, callerSessionId: string | undefined): Promise<string>;
	$executeInlineCells(extensionId: string, documentUri: URI, cellRanges: IRange[], executionMetadata?: Record<string, unknown>[]): Promise<void>;
	$getPreferredRuntime(languageId: string): Promise<ILanguageRuntimeMetadata | undefined>;
	$getRegisteredRuntimes(): Promise<ILanguageRuntimeMetadata[]>;
	$getActiveSessions(): Promise<IActiveRuntimeSessionMetadataDto[]>;
	$getSession(sessionId: string): Promise<IActiveRuntimeSessionMetadataDto | undefined>;
	$getForegroundSession(): Promise<IActiveRuntimeSessionMetadataDto | undefined>;
	$getNotebookSession(notebookUri: URI): Promise<IActiveRuntimeSessionMetadataDto | undefined>;
	$subscribeToSession(sessionId: string): void;
	$unsubscribeFromSession(sessionId: string): void;
	$restartSession(sessionId: string, requestingExtensionId: string): Promise<boolean>;
	$interruptSession(sessionId: string): Promise<void>;
	$cancelPendingExecution(sessionId: string, executionId: string): Promise<boolean>;
	$focusSession(sessionId: string): void;
	$deleteSession(sessionId: string): Promise<boolean>;
	$shutdownSession(sessionId: string, exitReason: RuntimeExitReason): Promise<void>;
	$executeInSession(sessionId: string, code: string, id: string, mode: RuntimeCodeExecutionMode, errorBehavior: RuntimeErrorBehavior, executionMetadata?: Record<string, unknown>): Promise<void>;
	$getSessionDynState(sessionId: string): Promise<LanguageRuntimeDynState>;
	$getSessionWorkingDirectory(sessionId?: string): Promise<string | undefined>;
	$getSessionVariables(sessionId: string, accessKeys?: Array<Array<string>>): Promise<Array<Array<Variable>>>;
	$querySessionTables(sessionId: string, accessKeys: Array<Array<string>>, queryTypes: Array<string>): Promise<Array<QueryTableSummaryResult>>;
	$getConsoleHistory(sessionId: string, numberOfEntries?: number): Promise<ISerializedConsoleHistoryEntry[]>;
	$callMethod(sessionId: string, method: string, args: unknown[]): Thenable<unknown>;
	$emitPerfMark(extensionId: string, name: string): void;
	$emitLanguageRuntimeMessage(sessionId: string, handled: boolean, message: SerializableObjectWithBuffers<ILanguageRuntimeMessage>): void;
	$emitLanguageRuntimeState(sessionId: string, clock: number, state: RuntimeState): void;
	$emitLanguageRuntimeExit(sessionId: string, exit: ILanguageRuntimeExit): void;
	$emitLanguageRuntimeResourceUsage(sessionId: string, usage: ILanguageRuntimeResourceUsage): void;
	$emitLanguageRuntimeSuspendProgress(sessionId: string, progress: IRuntimeSuspendProgress): void;
	$emitLanguageRuntimeRestoreProgress(sessionId: string, progress: IRuntimeRestoreProgress): void;
	$emitLanguageRuntimeDisconnect(sessionId: string): void;
	$emitLanguageRuntimeReconnect(sessionId: string): void;
	$evaluateCode(languageId: string, extensionId: string, sessionId: string | undefined, code: string, evaluationId: string, whenBusy?: RuntimeBusyBehavior): Promise<EvalResult>;
	$cancelEvaluation(sessionId: string, evaluationId: string): void;
	$registerRuntimePickerContribution(handle: number, languageId: string): void;
	$unregisterRuntimePickerContribution(handle: number): void;
	$registerSuspendStoreProvider(handle: number): void;
	$unregisterSuspendStoreProvider(handle: number): void;
	$emitSuspendStoreChange(handle: number): void;
}

// The interface to the main thread exposed by the extension host
export interface ExtHostLanguageRuntimeShape {
	$isHostForLanguageRuntime(runtimeMetadata: ILanguageRuntimeMetadata): Promise<boolean>;
	$createLanguageRuntimeSession(runtimeMetadata: ILanguageRuntimeMetadata, sessionMetadata: RuntimeSessionMetadata, sessionName: string): Promise<RuntimeInitialState>;
	$restoreLanguageRuntimeSession(runtimeMetadata: ILanguageRuntimeMetadata, sessionMetadata: RuntimeSessionMetadata, sessionName: string): Promise<RuntimeInitialState>;
	$validateLanguageRuntimeMetadata(metadata: ILanguageRuntimeMetadata): Promise<ILanguageRuntimeMetadata>;
	$validateLanguageRuntimeSession(metadata: ILanguageRuntimeMetadata, sessionId: string): Promise<boolean>;
	$disposeLanguageRuntime(handle: number): Promise<void>;
	$startLanguageRuntime(handle: number): Promise<ILanguageRuntimeInfo>;
	$openResource(handle: number, resource: URI | string): Promise<boolean>;
	$executeCode(handle: number, code: string, id: string, mode: RuntimeCodeExecutionMode, errorBehavior: RuntimeErrorBehavior, codeLocation?: ICodeLocation, executionId?: string, executionMetadata?: Record<string, unknown>): Promise<void>;
	$isCodeFragmentComplete(handle: number, code: string): Promise<RuntimeCodeFragmentStatus>;
	$createClient(handle: number, id: string, type: RuntimeClientType, params: unknown, metadata?: unknown): Promise<void>;
	$listClients(handle: number, type?: RuntimeClientType): Promise<Record<string, string>>;
	$removeClient(handle: number, id: string): void;
	$sendClientMessage(handle: number, client_id: string, message_id: string, message: unknown): void;
	$replyToPrompt(handle: number, id: string, response: string): void;
	$setWorkingDirectory(handle: number, directory: string): Promise<void>;
	$interruptLanguageRuntime(handle: number): Promise<void>;
	$restartSession(handle: number, workingDirectory?: string): Promise<void>;
	$callMethod(handle: number, method: string, args: unknown[]): Thenable<unknown>;
	$shutdownLanguageRuntime(handle: number, exitReason: RuntimeExitReason): Promise<void>;
	$forceQuitLanguageRuntime(handle: number): Promise<void>;
	$showOutputLanguageRuntime(handle: number, channel?: LanguageRuntimeSessionChannel): void;
	$listOutputChannelsLanguageRuntime(handle: number): Promise<LanguageRuntimeSessionChannel[]>;
	$updateSessionNameLanguageRuntime(handle: number, sessionName: string): void;
	$updateNotebookUriLanguageRuntime(handle: number, notebookUri: UriComponents, quartoNotebookUri: UriComponents | undefined): void;
	$showProfileLanguageRuntime(handle: number): void;
	$getLaunchInfo(handle: number): Promise<ILanguageRuntimeLaunchInfo | undefined>;
	$checkSuspend(handle: number): Promise<IRuntimeSuspendCheck>;
	$suspendSession(handle: number, force: boolean, blockUnserializable?: boolean): Promise<void>;
	$cancelSuspend(handle: number): Promise<void>;
	$resumeSession(handle: number): Promise<ILanguageRuntimeInfo>;
	$restoreSession(handle: number, action: RuntimeRestoreAction, names?: string[]): Promise<void>;
	$discoverLanguageRuntimes(disabledLanguageIds: string[], skipLanguageIds?: string[]): void;
	$markRuntimeDiscoveryComplete(skipLanguageIds?: string[]): void;
	$recommendWorkspaceRuntimes(disabledLanguageIds: string[], afterDiscovery?: boolean): Promise<ILanguageRuntimeRecommendation[]>;
	$getLanguagesDeferringToFirstDefinition(): Promise<string[]>;
	$getDiscoveryRootSignature(extensionId: string, languageId: string): Promise<IRuntimeRootSignature | undefined>;
	$pinnedWorkspaceRuntime(extensionId: string, languageId: string): Promise<ILanguageRuntimeMetadata | undefined>;
	$getHostedLanguageContributions(): Promise<IHostedLanguageContribution[]>;
	$registerLanguageRuntimeFromPath(languageId: string, path: string): Promise<ILanguageRuntimeMetadata | undefined>;
	$onDidRegisterLanguageRuntime(metadata: ILanguageRuntimeMetadata): void;
	$acceptLanguageIds(languageIds: readonly string[]): void;
	$notifyForegroundSessionChanged(sessionId: string | undefined): void;
	$updateProxySessionState(sessionId: string, state: RuntimeState): void;
	$notifyProxySessionDisconnected(sessionId: string): void;
	$notifyProxySessionReconnected(sessionId: string): void;
	$notifyCodeExecuted(event: ILanguageRuntimeCodeExecutedEvent): void;
	$getPackages(handle: number, token: CancellationToken): Promise<LanguageRuntimePackage[]>;
	$installPackages(handle: number, packages: PackageSpec[], token: CancellationToken): Promise<void>;
	$uninstallPackages(handle: number, packageNames: string[], token: CancellationToken): Promise<void>;
	$updatePackages(handle: number, packages: PackageSpec[], token: CancellationToken): Promise<void>;
	$updateAllPackages(handle: number, token: CancellationToken): Promise<void>;
	$searchPackages(handle: number, query: string, token: CancellationToken): Promise<LanguageRuntimePackage[]>;
	$searchPackageVersions(handle: number, name: string, token: CancellationToken): Promise<string[]>;
	$getPackageMetadata(handle: number, packageNames: string[], options: IPackageMetadataOptions | undefined, token: CancellationToken): Promise<Record<string, Partial<LanguageRuntimePackage>> | undefined>;
	$packageRepositoryUrl(handle: number, token: CancellationToken): Promise<string | undefined>;
	$packageRepositoryRequest(handle: number, request: IPackageRepositoryRequest, token: CancellationToken): Promise<IPackageRepositoryResponse>;
	$listMissingPackages(handle: number, target: RuntimeMissingPackagesTarget, token: CancellationToken): Promise<RuntimeMissingPackage[]>;
	$getMissingPackageProbe(handle: number, error: RuntimeConsoleError, token: CancellationToken): Promise<string | undefined>;
	$getPackageDetail(handle: number, name: string, token: CancellationToken): Promise<Partial<LanguageRuntimePackage> | undefined>;
	$getRuntimePickerItems(handle: number): Promise<IRuntimePickerItem[]>;
	$handleRuntimePickerSelection(handle: number, itemId: string): Promise<string | undefined>;
	$getSuspendStoreInfo(handle: number): Promise<IRuntimeSuspendStoreInfo>;
	$listSuspendedSessions(handle: number): Promise<Dto<IRuntimeSuspendedSessionInfo>[]>;
	$deleteSuspendedSession(handle: number, sessionId: string): Promise<void>;
	$adoptSuspendedSession(handle: number, sessionId: string): Promise<Dto<IRuntimeSuspendedSessionInfo>>;
	$updateSessionMetadata(handle: number, sessionId: string, sessionMetadata: RuntimeSessionMetadata): Promise<void>;
}

// This is the interface that the main process exposes to the extension host
export interface MainThreadModalDialogsShape extends IDisposable {
	$showSimpleModalDialogPrompt(title: string, message: string, okButtonTitle?: string, cancelButtonTitle?: string): Promise<boolean>;
	$showThreeButtonModalDialogPrompt(options: IThreeButtonModalDialogPromptOptions): Promise<string | undefined>;
	$showSimpleModalDialogMessage(title: string, message: string, okButtonTitle?: string): Promise<null>;
	$showSimpleModalDialogInput(title: string, message: string, defaultValue?: string, placeholder?: string, timeout?: number): Promise<string | null>;
}

// The interface to the main thread exposed by the extension host
export interface ExtHostModalDialogsShape { }

// Interface that the main process exposes to the extension host
export interface MainThreadContextKeyServiceShape {
	$evaluateWhenClause(whenClause: string): Promise<boolean>;
}

// Interface to the main thread exposed by the extension host
export interface ExtHostContextKeyServiceShape { }

export interface ConsoleLinkContextDto {
	sessionId: string;
	languageId: string;
	line: string;
}

export interface ConsoleLinkDto {
	startIndex: number;
	length: number;
	target: UriComponents;
	line?: number;
	column?: number;
	tooltip?: string;
}

export interface MainThreadConsoleServiceShape {
	$getConsoleWidth(): Promise<number>;
	$getSessionIdForLanguage(languageId: string): Promise<string | undefined>;
	$tryPasteText(sessionId: string, text: string): void;
	$getActiveConsoleSessionId(): Promise<string | undefined>;
	$getConsoleInputFocusedLastSessionId(): Promise<string | undefined>;
	$registerConsoleLinkProvider(handle: number, languageId: string): void;
	$unregisterConsoleLinkProvider(handle: number): void;
}

export interface ExtHostConsoleServiceShape {
	$onDidChangeConsoleWidth(newWidth: number): void;
	$addConsole(sessionId: string): void;
	$removeConsole(sessionId: string): void;
	$onDidChangeActiveConsole(sessionId: string | undefined): void;

	// Console input editors travel over this Positron-only channel rather than the core
	// `$acceptDocumentsAndEditorsDelta` one, so they never surface through the standard VS Code
	// editor APIs (`visibleTextEditors`, `onDidChangeTextEditorSelection`, ...).
	$addConsoleEditor(sessionId: string, data: ITextEditorAddData): void;
	$removeConsoleEditor(sessionId: string): void;
	$acceptConsoleEditorPropertiesChanged(sessionId: string, data: IEditorPropertiesChangeData): void;
	$provideConsoleLinks(handle: number, context: ConsoleLinkContextDto, token: CancellationToken): Promise<ConsoleLinkDto[]>;
}

/**
 * A text editor that lives in the main thread's editor map -- so operations the extension host
 * addresses by id (`edit()`, `insertSnippet()`, selection writes) can resolve it -- but which is
 * deliberately absent from the core documents-and-editors state.
 */
export interface IHiddenTextEditorRegistration extends IDisposable {
	/** The data the extension host needs to build its own editor object for this editor. */
	readonly addData: ITextEditorAddData;

	/** Fires when the editor's selections, options or visible ranges change. */
	readonly onPropertiesChanged: Event<IEditorPropertiesChangeData>;
}

/**
 * Implemented by MainThreadDocumentsAndEditors so Positron can register editors that are hidden
 * from the core editor pipeline, without exposing the full upstream internals.
 */
export interface IMainThreadHiddenEditorManager {
	/**
	 * Registers a hidden text editor.
	 *
	 * @param id A stable id for this editor (e.g. `console-<sessionId>`)
	 * @param codeEditor The Monaco editor to expose
	 * @param model The text model attached to `codeEditor`
	 * @returns A registration the caller must forward to the extension host over its own channel,
	 * and dispose when the editor goes away
	 */
	registerHiddenTextEditor(id: string, codeEditor: ICodeEditor, model: ITextModel): IHiddenTextEditorRegistration;
}

export interface MainThreadMethodsShape { }

export interface ExtHostMethodsShape {
	lastActiveEditorContext(): Promise<IEditorContext | null>;
	showDialog(title: string, message: string): Promise<null>;
	showQuestion(title: string, message: string, okButtonTitle: string, cancelButtonTitle: string): Promise<boolean>;
}

export interface MainThreadConnectionsShape {
	$registerConnectionDriver(driverId: string, metadata: IDriverMetadata, availableMethods: IAvailableDriverMethods): void;
	$removeConnectionDriver(driverId: string): void;
}

export interface ExtHostConnectionsShape {
	$driverGenerateCode(driverId: string, inputs: Input[]): Promise<string | { code: string; errorMessage: string }>;
	$driverConnect(driverId: string, code: string): Promise<void>;
	$driverCheckDependencies(driverId: string): Promise<boolean>;
	$driverInstallDependencies(driverId: string): Promise<boolean>;
}

/**
 * Main thread side of the data connections RPC channel. The ext host calls
 * these methods to register/unregister drivers with the main thread service.
 */
export interface MainThreadDataConnectionsShape extends IDisposable {
	/**
	 * Called by the ext host when an extension registers a data connection driver.
	 * Wraps the driver in an adapter and registers it with the service.
	 * @param driverId The unique identifier for the driver.
	 * @param metadata Serializable driver info (name, parameters, supported languages, etc.).
	 */
	$registerDataConnectionDriver(driverId: string, metadata: IDataConnectionDriverMetadataDTO): void;

	/**
	 * Called by the ext host when a driver is unregistered (its Disposable was disposed).
	 * @param driverId The unique identifier for the driver to remove.
	 */
	$removeDataConnectionDriver(driverId: string): void;

	/**
	 * Returns summaries of all registered data connection drivers.
	 */
	$getDataConnectionDrivers(): Promise<IDataConnectionDriverSummaryDTO[]>;

	/**
	 * Connects to a driver and returns a connection handle. The main thread
	 * adapter calls back into the ext host via $driverConnect, so the full
	 * RPC round trip is exercised.
	 */
	$connectToDataConnectionDriver(driverId: string, mechanismId: string, params: DataConnectionParameterValuesDTO): Promise<number>;

	/**
	 * Checks whether a connection is read-only via the main thread service.
	 */
	$connectionIsReadOnlyViaService(connectionHandle: number): Promise<boolean>;

	/**
	 * Gets top-level children of a connection via the main thread service.
	 */
	$connectionGetChildrenViaService(connectionHandle: number): Promise<IDataConnectionNodeDTO[]>;

	/**
	 * Disconnects a connection via the main thread service.
	 */
	$connectionDisconnectViaService(connectionHandle: number): Promise<void>;

	/**
	 * Checks whether a connection is still connected via the main thread service.
	 */
	$connectionIsConnectedViaService(connectionHandle: number): Promise<boolean>;

	/**
	 * Gets children of a node via the main thread service.
	 */
	$nodeGetChildrenViaService(connectionHandle: number, nodeHandle: number): Promise<IDataConnectionNodeDTO[]>;

	/**
	 * Previews a node via the main thread service. Resolves to the dataset id the preview was
	 * opened under, or undefined when the driver did not report one.
	 */
	$nodePreviewViaService(connectionHandle: number, nodeHandle: number): Promise<string | undefined>;

	/**
	 * Gets a node's details via the main thread service.
	 */
	$nodeGetDetailsViaService(connectionHandle: number, nodeHandle: number): Promise<IDataConnectionNodeDetailsDTO>;

	/**
	 * Releases a connection handle via the main thread service.
	 */
	$releaseConnectionViaService(connectionHandle: number): void;

	/**
	 * Returns the connections the user has configured, live or not.
	 *
	 * Unlike the methods above, this is about connections the *user* opened rather than ones the
	 * calling extension opened itself, so it is keyed by profile id rather than by a connection
	 * handle. No handle is handed out: a handle carries `disconnect` and `release`, neither of
	 * which an extension should be able to do to a connection it does not own.
	 *
	 * Rejects when the Data Connections feature is disabled, rather than answering with an empty
	 * list that would read the same as having none.
	 */
	$getDataConnections(): Promise<IDataConnectionSummaryDTO[]>;

	/**
	 * Opens the user's connection for a profile, if it is not already open.
	 *
	 * The counterpart to $getDataConnections for a caller that knows which connection it needs. No
	 * handle comes back, so an extension can ask for one of the user's connections to be opened
	 * but still cannot disconnect or release it. Idempotent: the service returns the existing
	 * instance when there is one rather than reconnecting.
	 *
	 * Resolves false when no such profile exists. Rejects when the feature is disabled, and with the
	 * driver's error when the connection was attempted and failed.
	 */
	$openDataConnection(profileId: string): Promise<boolean>;

	/**
	 * Summarizes one live connection's schema tree, bounded by `options`.
	 *
	 * A single call rather than a handle to walk, because walking costs a round trip per node and
	 * a warehouse has thousands of them. The summary says whether a bound truncated it, which a
	 * caller needs in order to know it cannot tell a name the schema is missing from one the user
	 * got wrong.
	 *
	 * Resolves to `undefined` when the profile has no live connection. Rejects when the feature is
	 * disabled.
	 */
	$getDataConnectionSchema(profileId: string, options: IDataConnectionSchemaSummaryOptions, token: CancellationToken): Promise<IDataConnectionSchemaWalk | undefined>;

	/**
	 * The code behind the connection comm a runtime session opened most recently -- for a ggsql
	 * session, the `-- @connect: <uri>` line for the database it is on. Resolves to `undefined`
	 * when none has been seen. Rejects when the Data Connections feature is off.
	 */
	$getSessionConnectionCode(sessionId: string): Promise<string | undefined>;

	/**
	 * Called by the ext host when a connection's `onDidChangeChildren` fires: its contents changed.
	 * The main thread asks the Data Connections pane to re-fetch what it has loaded for the
	 * connection. Ignored for a handle that is not one of the user's live connections.
	 * @param connectionHandle The handle $driverConnect returned for the connection.
	 */
	$onDidChangeConnectionChildren(connectionHandle: number): void;
}

/**
 * Extension host side of the data connections RPC channel. The main thread
 * calls these methods to connect, browse the schema tree, and manage the
 * lifecycle of connections that live in the extension process.
 */
export interface ExtHostDataConnectionsShape {
	/**
	 * Called by the main thread when the user's connections change: one opened or closed, or a
	 * profile added, renamed or removed.
	 *
	 * Carries no payload. The set is small and an extension that cares re-reads it, which is one
	 * fewer thing for the two sides to keep in step than a diff would be.
	 */
	$onDidChangeDataConnections(): void;

	/** Called by the main thread when a session's connection code changes; see $getSessionConnectionCode. */
	$onDidChangeSessionConnectionCode(sessionId: string, code: string | undefined): void;
	$driverConnect(driverId: string, mechanismId: string, params: DataConnectionParameterValuesDTO): Promise<number>;
	$generateConnectionCode(driverId: string, mechanismId: string, languageId: string, params: DataConnectionParameterValuesDTO): Promise<IDataConnectionCodeVariantDTO[]>;
	$getSupportedLanguageIds(driverId: string, mechanismId: string, params: DataConnectionParameterValuesDTO): Promise<string[]>;
	$redactParameterValue(driverId: string, mechanismId: string, parameterId: string, value: string): Promise<string | undefined>;
	$validateParameters(driverId: string, mechanismId: string, params: DataConnectionParameterValuesDTO): Promise<IDataConnectionParameterValidationDTO>;
	$discoverConnections(driverId: string): Promise<IDiscoveredDataConnectionDTO[]>;
	$connectionIsReadOnly(connectionHandle: number): Promise<boolean>;
	$connectionGetChildren(connectionHandle: number, retainNodes?: boolean): Promise<IDataConnectionNodeDTO[]>;
	$releaseNodes(connectionHandle: number, nodeHandles: number[]): void;
	$connectionDisconnect(connectionHandle: number): Promise<void>;
	$connectionIsConnected(connectionHandle: number): Promise<boolean>;
	/**
	 * Reads an object's lineage from the connection. Resolves to undefined when the connection does
	 * not implement getLineage.
	 */
	$connectionGetLineage(connectionHandle: number, request: IDataConnectionLineageRequestDTO): Promise<IDataConnectionLineageDTO | undefined>;
	$nodeGetChildren(connectionHandle: number, nodeHandle: number): Promise<IDataConnectionNodeDTO[]>;
	$nodePreview(connectionHandle: number, nodeHandle: number): Promise<string | undefined>;
	$nodeGetDetails(connectionHandle: number, nodeHandle: number): Promise<IDataConnectionNodeDetailsDTO>;
	$releaseConnection(connectionHandle: number): void;
}

/**
 * Main thread side of the data explorer RPC channel. A backend-providing extension calls these to
 * register/unregister its RPC handler, push frontend UI events, and ask Positron to open a dataset
 * in the Data Explorer.
 */
export interface MainThreadDataExplorerShape extends IDisposable {
	$registerRpcHandler(providerId: string, supportsRefresh: boolean): void;
	$unregisterRpcHandler(providerId: string): void;
	$sendUiEvent(event: IDataExplorerUiEventDto): void;
	$open(providerId: string, datasetId: string, displayName: string): Promise<void>;
	$registerDataImporter(handle: number, metadata: IDataImporterMetadata): void;
	$unregisterDataImporter(handle: number): void;
	$getActiveDataExplorerContext(): Promise<dataExplorer.DataExplorerContext | undefined>;
}

/**
 * Extension host side of the data explorer RPC channel. The main thread calls this to service a
 * Data Explorer request via the extension that registered `providerId`.
 */
export interface ExtHostDataExplorerShape {
	$handleRpc(providerId: string, rpc: IDataExplorerRpcDto): Promise<IDataExplorerResponseDto>;
	$disposeBackend(providerId: string, datasetId: string): void;
	$refreshDataset(providerId: string, datasetId: string): Promise<void>;
	$generateImportCode(handle: number, request: IDataImportRequestDto): Promise<IDataImportResult | undefined>;
}

export interface MainThreadEnvironmentShape extends IDisposable {
	$getEnvironmentContributions(filter?: EnvironmentContributionFilter): Promise<Record<string, EnvironmentVariableAction[]>>;
	$resolveTerminalEnvironment(baseEnv: IProcessEnvironment, workspaceFolder: UriComponents | undefined, excludeExtensions: readonly string[], os: OperatingSystem): Promise<IProcessEnvironment>;
}

export interface ExtHostEnvironmentShape { }

export interface ISerializedAgentCommandArg {
	name: string;
	description?: string;
	/** JSON Schema describing valid values for this argument. Serialized as a plain object. */
	schema?: object;
	/** Whether the argument is required. Defaults to `true`. */
	required?: boolean;
}

export interface ISerializedAgentCommandSource {
	type: 'builtin' | 'extension';
	/** Extension identifier (e.g. `ms-python.python`). Only present when type is 'extension'. */
	id?: string;
	/** Extension display name. Only present when type is 'extension'. */
	displayName?: string;
}

export interface ISerializedAgentCommand {
	id: string;
	title?: string;
	description?: string;
	args?: ISerializedAgentCommandArg[];
	returns?: string;
	readOnly?: boolean;
	source: ISerializedAgentCommandSource;
}

export type ISerializedValidateAndExecuteCommandResult =
	| { ok: true; result: unknown }
	| {
		ok: false;
		reason: 'not-found' | 'disabled' | 'error' | 'unknown';
		precondition?: string;
		message?: string;
	};

export interface ISerializedConsoleHistoryEntry {
	input: string;
	output: string;
	error?: { name: string; message: string; traceback: string[] };
	when: number;
}

export interface MainThreadAiFeaturesShape {
	$getCurrentPlotUri(): Promise<string | undefined>;
	$generateAssistantPrompt(request: IGenerateAssistantPromptRequest): Thenable<string>;
	$isProviderEnabled(id: string): Thenable<boolean>;
	$getProviderBaseUrl(id: string): Thenable<string | undefined>;
	$getAgentAllowedCommands(options?: { includeDisabled?: boolean }): Promise<ISerializedAgentCommand[]>;
	$validateAndExecuteCommand(
		commandId: string,
		args: unknown[] | undefined,
	): Promise<ISerializedValidateAndExecuteCommandResult>;
	$registerErrorActionHandler(handle: number, id: string, label: string, supportsChatContinuation: boolean): void;
	$unregisterErrorActionHandler(handle: number): void;
}

export interface ExtHostAiFeaturesShape {
	$onDidChangeProviderEnablement(id: string, enabled: boolean): void;
	$askErrorActionHandler(handle: number, action: ErrorAction, context: IErrorActionContext, continueChat: boolean): Promise<void>;
}

export interface IEditReviewEntryDto {
	readonly uri: UriComponents;
	readonly state: 'pending' | 'kept' | 'undone';
	readonly edits: readonly { readonly operationId: number; readonly state: 'pending' | 'kept' | 'undone' | 'partial' }[];
}

export interface MainThreadEditReviewShape extends IDisposable {
	$createSession(handle: number): Promise<void>;
	$startEdits(handle: number, resources: UriComponents[]): Promise<number>;
	$stopEdits(handle: number, operationId: number): Promise<void>;
	$keep(handle: number, resources: UriComponents[] | undefined): Promise<void>;
	$undo(handle: number, resources: UriComponents[] | undefined): Promise<void>;
	$show(handle: number): Promise<void>;
	$disposeSession(handle: number): void;
}

export interface ExtHostEditReviewShape {
	$onDidChangeEntries(handle: number, entries: IEditReviewEntryDto[]): void;
}

export interface MainThreadPlotsServiceShape {
	$getPlotsRenderSettings(): Promise<PlotRenderSettings>;
	$locatePlotPoint(sessionId: string, plotId: string, size: IPlotSize, executionId?: string): Promise<PlotPoint | undefined>;
}

export interface ExtHostPlotsServiceShape {
	$onDidChangePlotsRenderSettings(settings: PlotRenderSettings): void;
}


/**
 * Interface that the main process exposes to the extension host for notebook features.
 */
export interface MainThreadNotebookFeaturesShape extends IDisposable {
	$getActiveNotebookContext(): Promise<INotebookContextDTO | undefined>;
	$getCells(notebookUri: string): Promise<notebooks.NotebookCell[]>;
	$getCell(notebookUri: string, cellIndex: number): Promise<notebooks.NotebookCell | undefined>;
	$runCells(notebookUri: string, cellIndices: number[]): Promise<void>;
	$addCell(notebookUri: string, type: NotebookCellType, index: number, content: string): Promise<number>;
	$deleteCell(notebookUri: string, cellIndex: number): Promise<void>;
	$deleteCells(notebookUri: string, cellIndices: number[]): Promise<void>;
	$updateCellContent(notebookUri: string, cellIndex: number, content: string): Promise<void>;
	$getCellOutputs(notebookUri: string, cellIndex: number): Promise<INotebookCellOutputDTO[]>;
	$moveCell(notebookUri: string, fromIndex: number, toIndex: number): Promise<void>;
	$reorderCells(notebookUri: string, newOrder: number[]): Promise<void>;
	$scrollToCellIfNeeded(notebookUri: string, cellIndex: number): Promise<void>;
	$clearCellOutputs(notebookUri: string, cellIndices?: number[]): Promise<void>;
	$getOutputCache(): Promise<IOutputCacheDTO | undefined>;
	$loadOutputsFromFile(notebookUri: UriComponents, file: UriComponents): Promise<ILoadOutputsResultDTO>;
}

/**
 * Where the notebook output cache lives, as sent to the extension host.
 */
export interface IOutputCacheDTO {
	readonly uri: UriComponents;
	readonly schema: number;
}

/**
 * The result of loading outputs from a file, as sent to the extension host.
 */
export interface ILoadOutputsResultDTO {
	readonly matched: number;
	readonly skipped: number;
	readonly live: boolean;
}

/**
 * Interface to the main thread exposed by the extension host for notebook features.
 */
export interface ExtHostNotebookFeaturesShape {
	// Future: could add events like $onDidExecuteCell
}

/**
 * The view state of a preview in the Preview panel. Only one preview can be
 * active at a time (the one currently loaded into the panel); the active
 * preview also has a visibility state (visible or hidden) that tracks the
 * visibility of the panel itself.
 */
export interface PreviewPanelViewStateData {
	[handle: string]: {
		readonly active: boolean;
		readonly visible: boolean;
	};
}

export type PreviewHandle = string;

export interface ExtHostPreviewPanelShape {
	$onDidChangePreviewPanelViewStates(newState: PreviewPanelViewStateData): void;
	$onDidDisposePreviewPanel(handle: PreviewHandle): Promise<void>;
	$onDidRequestStop(handle: PreviewHandle): void;
}

/**
 * Preview content options. This is a strict subset of `WebviewContentOptions`
 * and contains only the options that are supported by the preview panel.
 */
export interface IPreviewContentOptions {
	readonly enableScripts?: boolean;
	readonly enableForms?: boolean;
	readonly localResourceRoots?: readonly UriComponents[];
	readonly portMapping?: readonly IWebviewPortMapping[];
}

/**
 * The initial data needed to create a preview panel.
 */
export interface IPreviewInitData {
	readonly title: string;
	readonly webviewOptions: IPreviewContentOptions;
}

export interface MainThreadPreviewPanelShape extends IDisposable {
	$createPreviewPanel(
		extension: WebviewExtensionDescription,
		handle: PreviewHandle,
		viewType: string,
		initData: IPreviewInitData,
		preserveFocus: boolean,
	): void;
	$previewUrl(
		extension: WebviewExtensionDescription,
		handle: PreviewHandle,
		uri: URI,
		source?: { type: string; id: string }
	): void;
	$previewHtml(
		extension: WebviewExtensionDescription,
		handle: PreviewHandle,
		path: string
	): void;
	$disposePreview(handle: PreviewHandle): void;
	$reveal(handle: PreviewHandle, preserveFocus: boolean): void;
	$setTitle(handle: PreviewHandle, value: string): void;
	$setStoppable(handle: PreviewHandle, stoppable: boolean): void;
}

export interface MainThreadLifecycleShape extends IDisposable {
}

export interface ExtHostLifecycleShape {
	$onWillShutdown(reason: ShutdownReason): Promise<void>;
}

export interface MainThreadFileTransferShape extends IDisposable {
}

export interface ExtHostFileTransferShape {
	$onDidUploadFile(resource: UriComponents): void;
	$onDidDownloadFile(resource: UriComponents): void;
}

/**
 * Mirrors the workbench's `ShutdownReason` so it can be transferred over RPC
 * without importing renderer-only modules into the extension host.
 */
export const enum ShutdownReason {
	Close = 1,
	Quit = 2,
	Reload = 3,
	Load = 4,
}

export interface IMainPositronContext extends IRPCProtocol {
}

export const ExtHostPositronContext = {
	ExtHostLanguageRuntime: createProxyIdentifier<ExtHostLanguageRuntimeShape>('ExtHostLanguageRuntime'),
	ExtHostPreviewPanel: createProxyIdentifier<ExtHostPreviewPanelShape>('ExtHostPreviewPanel'),
	ExtHostModalDialogs: createProxyIdentifier<ExtHostModalDialogsShape>('ExtHostModalDialogs'),
	ExtHostConsoleService: createProxyIdentifier<ExtHostConsoleServiceShape>('ExtHostConsoleService'),
	ExtHostContextKeyService: createProxyIdentifier<ExtHostContextKeyServiceShape>('ExtHostContextKeyService'),
	ExtHostMethods: createProxyIdentifier<ExtHostMethodsShape>('ExtHostMethods'),
	ExtHostEnvironment: createProxyIdentifier<ExtHostEnvironmentShape>('ExtHostEnvironment'),
	ExtHostConnections: createProxyIdentifier<ExtHostConnectionsShape>('ExtHostConnections'),
	ExtHostAiFeatures: createProxyIdentifier<ExtHostAiFeaturesShape>('ExtHostAiFeatures'),
	ExtHostEditReview: createProxyIdentifier<ExtHostEditReviewShape>('ExtHostEditReview'),
	ExtHostQuickOpen: createProxyIdentifier<ExtHostQuickOpenShape>('ExtHostQuickOpen'),
	ExtHostPlotsService: createProxyIdentifier<ExtHostPlotsServiceShape>('ExtHostPlotsService'),
	ExtHostNotebookFeatures: createProxyIdentifier<ExtHostNotebookFeaturesShape>('ExtHostNotebookFeatures'),
	ExtHostDataConnections: createProxyIdentifier<ExtHostDataConnectionsShape>('ExtHostDataConnections'),
	ExtHostDataExplorer: createProxyIdentifier<ExtHostDataExplorerShape>('ExtHostDataExplorer'),
	ExtHostLifecycle: createProxyIdentifier<ExtHostLifecycleShape>('ExtHostLifecycle'),
	ExtHostFileTransfer: createProxyIdentifier<ExtHostFileTransferShape>('ExtHostFileTransfer'),
};

export interface MainThreadPositronEphemeralStorageShape extends IDisposable {
	$initializeEphemeralStorage(extensionId: string): Promise<string | undefined>;
	$setEphemeralValue(extensionId: string, value: string): Promise<void>;
	$deleteEphemeralValue(extensionId: string): Promise<void>;
}

export const MainPositronContext = {
	MainThreadHiddenEditorManager: createProxyIdentifier<IMainThreadHiddenEditorManager>('MainThreadHiddenEditorManager'),
	MainThreadLanguageRuntime: createProxyIdentifier<MainThreadLanguageRuntimeShape>('MainThreadLanguageRuntime'),
	MainThreadPreviewPanel: createProxyIdentifier<MainThreadPreviewPanelShape>('MainThreadPreviewPanel'),
	MainThreadModalDialogs: createProxyIdentifier<MainThreadModalDialogsShape>('MainThreadModalDialogs'),
	MainThreadConsoleService: createProxyIdentifier<MainThreadConsoleServiceShape>('MainThreadConsoleService'),
	MainThreadEnvironment: createProxyIdentifier<MainThreadEnvironmentShape>('MainThreadEnvironment'),
	MainThreadContextKeyService: createProxyIdentifier<MainThreadContextKeyServiceShape>('MainThreadContextKeyService'),
	MainThreadMethods: createProxyIdentifier<MainThreadMethodsShape>('MainThreadMethods'),
	MainThreadConnections: createProxyIdentifier<MainThreadConnectionsShape>('MainThreadConnections'),
	MainThreadAiFeatures: createProxyIdentifier<MainThreadAiFeaturesShape>('MainThreadAiFeatures'),
	MainThreadEditReview: createProxyIdentifier<MainThreadEditReviewShape>('MainThreadEditReview'),
	MainThreadPlotsService: createProxyIdentifier<MainThreadPlotsServiceShape>('MainThreadPlotsService'),
	MainThreadNotebookFeatures: createProxyIdentifier<MainThreadNotebookFeaturesShape>('MainThreadNotebookFeatures'),
	MainThreadPositronEphemeralStorage: createProxyIdentifier<MainThreadPositronEphemeralStorageShape>('MainThreadPositronEphemeralStorage'),
	MainThreadDataConnections: createProxyIdentifier<MainThreadDataConnectionsShape>('MainThreadDataConnections'),
	MainThreadDataExplorer: createProxyIdentifier<MainThreadDataExplorerShape>('MainThreadDataExplorer'),
	MainThreadLifecycle: createProxyIdentifier<MainThreadLifecycleShape>('MainThreadLifecycle'),
	MainThreadFileTransfer: createProxyIdentifier<MainThreadFileTransferShape>('MainThreadFileTransfer'),
};
