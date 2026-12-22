/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { ILanguageRuntimeSession, IRuntimeSessionService, IRuntimeSessionStartReason, RuntimeStartMode, ILanguageRuntimeSessionStateEvent, ILanguageRuntimeGlobalEvent, IRuntimeSessionMetadata, IRuntimeSessionWillStartEvent, INotebookSessionUriChangedEvent, INotebookLanguageRuntimeSession, IRuntimeSessionDisplayInfo } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IExecutionHistoryService, ExecutionEntryType, IExecutionHistoryEntry, projectExecutionEntriesToConsoleHistory, DEFAULT_CONSOLE_HISTORY_ENTRY_COUNT, CONSOLE_HISTORY_API_ENABLED_KEY } from '../../common/executionHistoryService.js';
import { getConsoleHistory } from '../../common/helpers/sessionConsoleHistory.js';
import { IPreferredRuntime, IRuntimeAutoStartEvent, IRuntimeStartupService, ISessionRestoreFailedEvent, SerializedSessionMetadata } from '../../../../services/runtimeStartup/common/runtimeStartupService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ExecutionHistoryService } from '../../common/executionHistory.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFoldersWillChangeEvent, WorkbenchMode } from '../../../../../platform/workspace/common/workspace.js';
import { ILanguageRuntimeExit, ILanguageRuntimeInfo, ILanguageRuntimeMetadata, ILanguageRuntimeSessionState, IRuntimeManager, LanguageRuntimeSessionLocation, LanguageRuntimeSessionMode, LanguageRuntimeStartupBehavior, RuntimeCodeExecutionMode, RuntimeErrorBehavior, RuntimeExitReason, RuntimeStartupPhase, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { URI } from '../../../../../base/common/uri.js';
import { ActiveRuntimeSession } from '../../../runtimeSession/common/activeRuntimeSession.js';
import { UiClientInstance } from '../../../languageRuntime/common/languageRuntimeUiClient.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';

class TestWorkspaceContextService implements IWorkspaceContextService {
	private readonly _onWillChangeWorkspaceFolders = new Emitter<IWorkspaceFoldersWillChangeEvent>();
	readonly onWillChangeWorkspaceFolders = this._onWillChangeWorkspaceFolders.event;
	getCompleteWorkspace(): Promise<IWorkspace> {
		throw new Error('Method not implemented.');
	}
	_serviceBrand: undefined;

	private readonly _onDidChangeWorkspaceFolders = new Emitter<any>();
	readonly onDidChangeWorkspaceFolders = this._onDidChangeWorkspaceFolders.event;

	private readonly _onDidChangeWorkspaceName = new Emitter<void>();
	readonly onDidChangeWorkspaceName = this._onDidChangeWorkspaceName.event;

	private readonly _onDidChangeWorkbenchState = new Emitter<any>();
	readonly onDidChangeWorkbenchState = this._onDidChangeWorkbenchState.event;

	getWorkspace(): any {
		return { folders: [], id: 'test-workspace', name: 'Test Workspace' };
	}

	getWorkbenchState(): any {
		return 1; // WorkbenchState.EMPTY
	}

	readonly onDidChangeWorkbenchScope: Event<URI | undefined> = Event.None;
	readonly onDidChangeWorkbenchMode: Event<WorkbenchMode> = Event.None;

	getWorkbenchScope(): URI | undefined {
		return undefined;
	}

	getWorkbenchMode(): WorkbenchMode {
		return WorkbenchMode.Editor;
	}

	getWorkspaceFolder(): any {
		return undefined;
	}

	isInsideWorkspace(): boolean {
		return false;
	}

	isCurrentWorkspace(): boolean {
		return false;
	}

	hasWorkspaceData(): boolean {
		return false;
	}
}

class TestRuntimeSessionService implements IRuntimeSessionService {
	_serviceBrand: undefined;

	readonly sessions: Map<string, ILanguageRuntimeSession> = new Map();
	readonly activeSessions: ILanguageRuntimeSession[] = [];

	// Event handlers
	private readonly _onDidChangeActiveSession = new Emitter<void>();
	readonly onDidChangeActiveSession = this._onDidChangeActiveSession.event;

	private readonly _onDidEndSession = new Emitter<void>();
	readonly onDidEndSession = this._onDidEndSession.event;

	private readonly _onDidStartSession = new Emitter<void>();
	readonly onDidStartSession = this._onDidStartSession.event;

	private readonly _onDidDisposeSession = new Emitter<void>();
	readonly onDidDisposeSession = this._onDidDisposeSession.event;

	private readonly _onDidStartRuntime = new Emitter<ILanguageRuntimeSession>();
	readonly onDidStartRuntime = this._onDidStartRuntime.event;

	private readonly _onDidFailStartRuntime = new Emitter<ILanguageRuntimeSession>();
	readonly onDidFailStartRuntime = this._onDidFailStartRuntime.event;

	private readonly _onDidChangeRuntimeState = new Emitter<ILanguageRuntimeSessionStateEvent>();
	readonly onDidChangeRuntimeState = this._onDidChangeRuntimeState.event;

	private readonly _onDidReceiveRuntimeEvent = new Emitter<ILanguageRuntimeGlobalEvent>();
	readonly onDidReceiveRuntimeEvent = this._onDidReceiveRuntimeEvent.event;

	private readonly _onDidChangeForegroundSession = new Emitter<ILanguageRuntimeSession | undefined>();
	readonly onDidChangeForegroundSession = this._onDidChangeForegroundSession.event;

	private readonly _onDidDeleteRuntimeSession = new Emitter<string>();
	readonly onDidDeleteRuntimeSession = this._onDidDeleteRuntimeSession.event;

	private readonly _onWillStartSession = new Emitter<IRuntimeSessionWillStartEvent>();
	readonly onWillStartSession = this._onWillStartSession.event;

	private readonly _onDidUpdateNotebookSessionUri = new Emitter<INotebookSessionUriChangedEvent>();
	readonly onDidUpdateNotebookSessionUri = this._onDidUpdateNotebookSessionUri.event;

	private readonly _onDidUpdateSessionName = new Emitter<ILanguageRuntimeSession>();
	readonly onDidUpdateSessionName = this._onDidUpdateSessionName.event;

	private readonly _onDidStartUiClient = new Emitter<any>();
	readonly onDidStartUiClient = this._onDidStartUiClient.event;

	private readonly _onDidChangeDisplayRuntimeState = new Emitter<{ sessionId: string; state: RuntimeState }>();
	readonly onDidChangeDisplayRuntimeState = this._onDidChangeDisplayRuntimeState.event;

	foregroundSession: ILanguageRuntimeSession | undefined;
	foregroundSessionDisplayInfo: IRuntimeSessionDisplayInfo | undefined = undefined;
	private readonly _onDidChangeForegroundSessionDisplayInfo = new Emitter<IRuntimeSessionDisplayInfo | undefined>();
	readonly onDidChangeForegroundSessionDisplayInfo = this._onDidChangeForegroundSessionDisplayInfo.event;
	implicitStartupSuppressed = false;

	async updateNotebookSessionUri(oldUri: URI, newUri: URI): Promise<string | undefined> {
		return undefined;
	}

	activateSession(_sessionId: string): Promise<void> {
		throw new Error('Method not implemented.');
	}

	getSession(sessionId: string): ILanguageRuntimeSession | undefined {
		return this.sessions.get(sessionId);
	}

	getDisplayRuntimeState(_sessionId: string): RuntimeState | undefined {
		throw new Error('Method not implemented.');
	}

	// Helper method to fire session start event with proper structure
	fireWillStartSession(session: ILanguageRuntimeSession, startMode: RuntimeStartMode): void {
		this._onWillStartSession.fire({
			session,
			startMode,
			hasConsole: true,
			activate: true
		});
	}

	startSession(_sessionId: string): Promise<ILanguageRuntimeSession> {
		throw new Error('Method not implemented.');
	}

	restoreSession(_sessionId: string): Promise<ILanguageRuntimeSession> {
		throw new Error('Method not implemented.');
	}

	getActiveSession(_sessionId: string): any {
		throw new Error('Method not implemented.');
	}

	isSessionDisconnected(_sessionId: string): boolean {
		throw new Error('Method not implemented.');
	}

	getConsoleSessionForRuntime(_runtimeId: string): ILanguageRuntimeSession | undefined {
		throw new Error('Method not implemented.');
	}

	getConsoleSessionForLanguage(_languageId: string): ILanguageRuntimeSession | undefined {
		throw new Error('Method not implemented.');
	}

	getLastActiveConsoleSession(): ILanguageRuntimeSession | undefined {
		throw new Error('Method not implemented.');
	}

	getNotebookSessionForNotebookUri(_notebookUri: any): INotebookLanguageRuntimeSession | undefined {
		throw new Error('Method not implemented.');
	}

	getActiveSessions(): ActiveRuntimeSession[] {
		throw new Error('Method not implemented.');
	}

	hasStartingOrRunningConsole(_languageId?: string | undefined): boolean {
		throw new Error('Method not implemented.');
	}

	startNewRuntimeSession(_runtimeId: string, _sessionName: string, _sessionMode: any, _notebookUri: any, _startReason: IRuntimeSessionStartReason, _startMode: RuntimeStartMode, _activate: boolean): Promise<string> {
		throw new Error('Method not implemented.');
	}

	validateRuntimeSession(_runtimeMetadata: any, _sessionId: string): Promise<boolean> {
		throw new Error('Method not implemented.');
	}

	restoreRuntimeSession(_runtimeMetadata: any, _sessionMetadata: any, _sessionName: string, _activate: boolean): Promise<void> {
		throw new Error('Method not implemented.');
	}

	autoStartRuntime(_metadata: any, _startReason: IRuntimeSessionStartReason, _activate: boolean): Promise<string> {
		throw new Error('Method not implemented.');
	}

	selectRuntime(_runtimeId: string, _startReason: IRuntimeSessionStartReason, _notebookUri?: any): Promise<void> {
		throw new Error('Method not implemented.');
	}

	deleteSession(_sessionId: string): Promise<boolean> {
		throw new Error('Method not implemented.');
	}

	focusSession(_sessionId: string): void {
		throw new Error('Method not implemented.');
	}

	restartSession(_sessionId: string, _source: string): Promise<boolean> {
		throw new Error('Method not implemented.');
	}

	interruptSession(_sessionId: string): Promise<void> {
		throw new Error('Method not implemented.');
	}

	updateSessionName(_sessionId: string, _name: string): string | undefined {
		return undefined;
	}

	shutdownNotebookSession(_notebookUri: any, _exitReason: RuntimeExitReason, _source: string): Promise<void> {
		throw new Error('Method not implemented.');
	}

	removeNotebookSessionFromNotebookMap(_notebookUri: any): void {
		throw new Error('Method not implemented.');
	}

	updateActiveLanguages(): void {
		throw new Error('Method not implemented.');
	}

	registerSessionManager(_manager: any): IDisposable {
		throw new Error('Method not implemented.');
	}

	// Expose emitters for testing purposes
	get onDidChangeActiveSessionEmitter() {
		return this._onDidChangeActiveSession;
	}

	get onDidEndSessionEmitter() {
		return this._onDidEndSession;
	}

	get onDidStartSessionEmitter() {
		return this._onDidStartSession;
	}

	get onDidDisposeSessionEmitter() {
		return this._onDidDisposeSession;
	}

	get onDidStartRuntimeEmitter() {
		return this._onDidStartRuntime;
	}

	get onDidFailStartRuntimeEmitter() {
		return this._onDidFailStartRuntime;
	}

	get onDidChangeRuntimeStateEmitter() {
		return this._onDidChangeRuntimeState;
	}

	get onDidReceiveRuntimeEventEmitter() {
		return this._onDidReceiveRuntimeEvent;
	}

	get onDidChangeForegroundSessionEmitter() {
		return this._onDidChangeForegroundSession;
	}

	get onDidDeleteRuntimeSessionEmitter() {
		return this._onDidDeleteRuntimeSession;
	}

	get onWillStartSessionEmitter() {
		return this._onWillStartSession;
	}

	watchUiClient(sessionId: string, handler: (uiClient: UiClientInstance) => IDisposable | void): IDisposable {
		throw new Error('Method not implemented.');
	}
}

class TestRuntimeStartupService implements IRuntimeStartupService {
	_serviceBrand: undefined;

	private readonly _onWillAutoStartRuntime = new Emitter<IRuntimeAutoStartEvent>();
	readonly onWillAutoStartRuntime = this._onWillAutoStartRuntime.event;

	private readonly _onSessionRestoreFailure = new Emitter<ISessionRestoreFailedEvent>();
	readonly onSessionRestoreFailure = this._onSessionRestoreFailure.event;

	private readonly _onSessionStartupFinished = new Emitter<void>();
	readonly onSessionStartupFinished = this._onSessionStartupFinished.event;

	private readonly _onWillStartSessionStartup = new Emitter<void>();
	readonly onWillStartSessionStartup = this._onWillStartSessionStartup.event;

	private readonly _storedSessions: SerializedSessionMetadata[] = [];

	startupPhase: RuntimeStartupPhase = RuntimeStartupPhase.Complete;
	backgroundDiscoveryInProgress: boolean = false;
	lastDiscoveryRuntimeCount: number = 0;

	setRestoredSessions(sessions: SerializedSessionMetadata[]): void {
		this._storedSessions.length = 0;
		this._storedSessions.push(...sessions);
	}

	async getRestoredSessions(): Promise<SerializedSessionMetadata[]> {
		return [...this._storedSessions];
	}

	getPreferredRuntime(languageId: string): ILanguageRuntimeMetadata {
		throw new Error('Method not implemented.');
	}

	getPreferredRuntimeWithReason(languageId: string): IPreferredRuntime | undefined {
		throw new Error('Method not implemented.');
	}

	registerRuntimeFromPath(languageId: string, path: string): Promise<ILanguageRuntimeMetadata> {
		throw new Error('Method not implemented.');
	}

	languageIds: readonly string[] = [];
	onDidChangeLanguageIds = Event.None;

	hasLanguageRuntimeProvider(languageId: string): boolean {
		throw new Error('Method not implemented.');
	}

	hasAffiliatedRuntime(): boolean {
		return false;
	}

	getAffiliatedRuntimeMetadata(languageId: string): ILanguageRuntimeMetadata | undefined {
		return undefined;
	}

	getAffiliatedRuntimes(): Array<ILanguageRuntimeMetadata> {
		return [];
	}

	clearAffiliatedRuntime(_languageId: string): void {
		// No-op in test implementation
	}

	completeDiscovery(_id: number): void {
		// No-op in test implementation
	}

	completeLanguageDiscovery(_id: number, _languageId: string): void {
		// No-op in test implementation
	}

	public async rediscoverAllRuntimes() {
		// No-op in test implementation
	}

	registerDiscoveredRuntime(_metadata: ILanguageRuntimeMetadata): void { }

	registerRuntimeManager(_manager: IRuntimeManager): IDisposable {
		return Disposable.None;
	}

	startSession(_sessionId: string, _startupParams?: any): Promise<boolean> {
		return Promise.resolve(true);
	}

	reconnectSession(_sessionId: string): Promise<boolean> {
		return Promise.resolve(true);
	}

	setSessionStartupEvents(_sessionId: string, _languageId: string, _events: unknown[]): void {
		// No-op in test implementation
	}

	// Expose emitters for testing purposes
	get onWillAutoStartRuntimeEmitter() {
		return this._onWillAutoStartRuntime;
	}

	get onSessionRestoreFailureEmitter() {
		return this._onSessionRestoreFailure;
	}

	get onSessionStartupFinishedEmitter() {
		return this._onSessionStartupFinished;
	}

	get onWillStartSessionStartupEmitter() {
		return this._onWillStartSessionStartup;
	}

	resetArchitectureMismatchWarning(_languageId?: string): void {
		// No-op in test implementation
	}
}

const TestLanguageRuntimeMetadata: ILanguageRuntimeMetadata = {
	base64EncodedIconSvg: '',
	extensionId: { value: 'test.extension' } as ExtensionIdentifier,
	extraRuntimeData: {},
	languageId: 'test',
	runtimeId: 'test.runtime',
	runtimeName: 'Test Runtime',
	languageName: 'Test Language',
	languageVersion: '1.0.0',
	runtimePath: '/path/to/runtime',
	runtimeShortName: 'Test',
	runtimeSource: 'test',
	runtimeVersion: '1.0.0',
	sessionLocation: LanguageRuntimeSessionLocation.Machine,
	startupBehavior: LanguageRuntimeStartupBehavior.Explicit
};

function createSessionMetadata(sessionId: string): IRuntimeSessionMetadata {
	return {
		sessionId,
		createdTimestamp: 0,
		sessionMode: LanguageRuntimeSessionMode.Console,
		notebookUri: undefined,
		startReason: 'Unit Test',
		owner: 'user',
	};
}

function createSerializedSessionMetadata(session: ILanguageRuntimeSession): SerializedSessionMetadata {
	return {
		lastUsed: 0,
		metadata: createSessionMetadata(session.sessionId),
		runtimeMetadata: TestLanguageRuntimeMetadata,
		sessionName: session.dynState.sessionName,
		sessionState: RuntimeState.Idle,
		workingDirectory: '',
		hasConsole: false,
		localWindowId: 'test-window-id',
	};
}

class TestLanguageRuntimeSession extends Disposable implements ILanguageRuntimeSession {
	readonly _serviceBrand: undefined;
	readonly sessionId: string;
	readonly metadata: IRuntimeSessionMetadata;
	readonly runtimeMetadata: ILanguageRuntimeMetadata;
	readonly dynState: ILanguageRuntimeSessionState;

	private readonly _onDidCompleteStartup = new Emitter<any>();
	readonly onDidCompleteStartup = this._onDidCompleteStartup.event;

	private readonly _onDidReceiveRuntimeMessageInput = new Emitter<any>();
	readonly onDidReceiveRuntimeMessageInput = this._onDidReceiveRuntimeMessageInput.event;

	private readonly _onDidReceiveRuntimeMessageOutput = new Emitter<any>();
	readonly onDidReceiveRuntimeMessageOutput = this._onDidReceiveRuntimeMessageOutput.event;

	private readonly _onDidReceiveRuntimeMessageResult = new Emitter<any>();
	readonly onDidReceiveRuntimeMessageResult = this._onDidReceiveRuntimeMessageResult.event;

	private readonly _onDidReceiveRuntimeMessageStream = new Emitter<any>();
	readonly onDidReceiveRuntimeMessageStream = this._onDidReceiveRuntimeMessageStream.event;

	private readonly _onDidReceiveRuntimeMessageError = new Emitter<any>();
	readonly onDidReceiveRuntimeMessageError = this._onDidReceiveRuntimeMessageError.event;

	private readonly _onDidReceiveRuntimeMessageState = new Emitter<any>();
	readonly onDidReceiveRuntimeMessageState = this._onDidReceiveRuntimeMessageState.event;

	private readonly _onDidReceiveRuntimeMessageUpdateOutput = new Emitter<any>();
	readonly onDidReceiveRuntimeMessageUpdateOutput = this._onDidReceiveRuntimeMessageUpdateOutput.event;

	private readonly _onDidEndSession = new Emitter<ILanguageRuntimeExit>();
	readonly onDidEndSession = this._onDidEndSession.event;

	// Additional required event handlers
	private readonly _onDidChangeRuntimeState = new Emitter<RuntimeState>();
	readonly onDidChangeRuntimeState = this._onDidChangeRuntimeState.event;
	readonly onDidEncounterStartupFailure = new Emitter<any>().event;
	readonly onDidCreateClientInstance = new Emitter<any>().event;
	readonly onDidReceiveRuntimeMessageClearOutput = new Emitter<any>().event;
	readonly onDidReceiveRuntimeMessageExecutionRequested = new Emitter<any>().event;
	readonly onDidReceiveRuntimeMessagePrompt = new Emitter<any>().event;
	readonly onDidReceiveRuntimeClientEvent = new Emitter<any>().event;
	readonly onDidReceiveRuntimeMessagePromptConfig = new Emitter<void>().event;
	readonly onDidReceiveRuntimeMessageIPyWidget = new Emitter<any>().event;
	readonly onDidUpdateResourceUsage = new Emitter<any>().event;

	constructor(
		sessionId: string,
	) {
		super();
		this.sessionId = sessionId;
		this.dynState = {
			busy: false,
			continuationPrompt: '',
			currentWorkingDirectory: '',
			inputPrompt: '',
			sessionName: `Test Session ${sessionId}`,
		};
		this.runtimeMetadata = TestLanguageRuntimeMetadata;
		this.metadata = createSessionMetadata(sessionId);
	}
	updateSessionName(sessionName: string): void {
		this.dynState.sessionName = sessionName;
	}

	cleanup(): Thenable<void> {
		throw new Error('Method not implemented.');
	}

	isIdle(): boolean {
		throw new Error('Method not implemented.');
	}

	isVoid(): boolean {
		throw new Error('Method not implemented.');
	}

	getRuntimeState(): any {
		throw new Error('Method not implemented.');
	}

	get runtimeInfo(): ILanguageRuntimeInfo | undefined {
		throw new Error('Method not implemented.');
	}

	get lastUsed(): number {
		return Date.now();
	}

	get clientInstances(): any[] {
		return [];
	}

	openResource(_resource: any): Promise<boolean> {
		throw new Error('Method not implemented.');
	}

	execute(_code: string, _id: string, _mode: RuntimeCodeExecutionMode, _errorBehavior: RuntimeErrorBehavior): Promise<void> {
		throw new Error('Method not implemented.');
	}

	executeCode(_code: string, _options?: any): Promise<any> {
		throw new Error('Method not implemented.');
	}

	isCodeFragmentComplete(_code: string): Promise<any> {
		throw new Error('Method not implemented.');
	}

	createClient<T, U>(_type: any, _params: any, _metadata?: any, _id?: string): Promise<any> {
		throw new Error('Method not implemented.');
	}

	listClients(_type?: any): Promise<Array<any>> {
		throw new Error('Method not implemented.');
	}

	replyToPrompt(_id: string, _value: string): void {
		throw new Error('Method not implemented.');
	}

	setWorkingDirectory(_directory: string): Promise<void> {
		throw new Error('Method not implemented.');
	}

	start(_showBanner?: boolean): Promise<any> {
		throw new Error('Method not implemented.');
	}

	interrupt(): void {
		throw new Error('Method not implemented.');
	}

	restart(_workingDirectory?: string): Promise<void> {
		throw new Error('Method not implemented.');
	}

	restore(_checkSession?: boolean): Promise<void> {
		throw new Error('Method not implemented.');
	}

	shutdown(_exitReason?: RuntimeExitReason, _force?: boolean): Promise<void> {
		throw new Error('Method not implemented.');
	}

	forceQuit(): Promise<void> {
		throw new Error('Method not implemented.');
	}

	showOutput(_channel?: any): void {
		throw new Error('Method not implemented.');
	}

	listOutputChannels(): Promise<any[]> {
		throw new Error('Method not implemented.');
	}

	showProfile(): Promise<void> {
		throw new Error('Method not implemented.');
	}

	// Expose emitters for testing purposes
	get onDidCompleteStartupEmitter() {
		return this._onDidCompleteStartup;
	}

	get onDidChangeRuntimeStateEmitter() {
		return this._onDidChangeRuntimeState;
	}

	get onDidReceiveRuntimeMessageInputEmitter() {
		return this._onDidReceiveRuntimeMessageInput;
	}

	get onDidReceiveRuntimeMessageOutputEmitter() {
		return this._onDidReceiveRuntimeMessageOutput;
	}

	get onDidReceiveRuntimeMessageResultEmitter() {
		return this._onDidReceiveRuntimeMessageResult;
	}

	get onDidReceiveRuntimeMessageStreamEmitter() {
		return this._onDidReceiveRuntimeMessageStream;
	}

	get onDidReceiveRuntimeMessageErrorEmitter() {
		return this._onDidReceiveRuntimeMessageError;
	}

	get onDidReceiveRuntimeMessageStateEmitter() {
		return this._onDidReceiveRuntimeMessageState;
	}

	get onDidEndSessionEmitter() {
		return this._onDidEndSession;
	}
}

describe('ExecutionHistoryService', () => {
	let runtimeSessionService: TestRuntimeSessionService;
	let runtimeStartupService: TestRuntimeStartupService;
	let storageService: TestStorageService;
	let configurationService: TestConfigurationService;
	let executionHistoryService: IExecutionHistoryService;

	// Build at describe scope -- the builder registers its own beforeEach to
	// create a fresh instantiation service each test. We re-stub with fresh
	// mock instances in the following beforeEach, which runs after the builder's.
	const ctx = createLightTestContainer()
		.withRuntimeServices()
		.build();

	beforeEach(() => {
		runtimeSessionService = new TestRuntimeSessionService();
		runtimeStartupService = new TestRuntimeStartupService();
		storageService = new TestStorageService();
		configurationService = new TestConfigurationService();

		// Re-stub with fresh instances each test (overrides builder defaults).
		ctx.instantiationService.stub(IRuntimeSessionService, runtimeSessionService);
		ctx.instantiationService.stub(IRuntimeStartupService, runtimeStartupService);
		ctx.instantiationService.stub(IStorageService, storageService);
		ctx.instantiationService.stub(ILogService, new NullLogService());
		ctx.instantiationService.stub(IConfigurationService, configurationService);
		ctx.instantiationService.stub(IWorkspaceContextService, new TestWorkspaceContextService());
		ctx.instantiationService.stub(IContextKeyService, new MockContextKeyService());

		executionHistoryService = ctx.instantiationService.createInstance(ExecutionHistoryService);
		ctx.disposables.add(executionHistoryService);
		ctx.disposables.add(storageService);
	});

	function createSession(sessionId: string): TestLanguageRuntimeSession {
		const session = new TestLanguageRuntimeSession(sessionId);
		runtimeSessionService.sessions.set(sessionId, session);
		runtimeSessionService.activeSessions.push(session);
		ctx.disposables.add(session);
		return session;
	}

	it('should create execution history for a session', () => {
		const session = createSession('test-session-1');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Verify execution history exists
		const entries = executionHistoryService.getExecutionEntries('test-session-1');
		expect(entries.length).toBe(0);
	});

	it('should record startup banner when session starts', () => {
		const session = createSession('test-session-2');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Simulate startup completion
		const runtimeInfo = { version: '1.0.0' };
		session.onDidCompleteStartupEmitter.fire(runtimeInfo);

		// Verify startup banner was recorded
		const entries = executionHistoryService.getExecutionEntries('test-session-2');
		expect(entries.length).toBe(1);
		expect(entries[0].outputType).toBe(ExecutionEntryType.Startup);
		expect(entries[0].output).toEqual(runtimeInfo);
	});

	it('should record code execution', () => {
		const session = createSession('test-session-3');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Simulate code execution
		const executionId = 'exec-1';
		const code = 'print("Hello")';
		const now = new Date().toISOString();

		// Input message
		session.onDidReceiveRuntimeMessageInputEmitter.fire({
			parent_id: executionId,
			id: 'input-1',
			code,
			when: now
		});

		// Output message
		session.onDidReceiveRuntimeMessageOutputEmitter.fire({
			parent_id: executionId,
			id: 'output-1',
			when: now,
			data: {
				'text/plain': 'Hello'
			}
		});

		// Idle state message
		session.onDidReceiveRuntimeMessageStateEmitter.fire({
			parent_id: executionId,
			id: 'state-1',
			state: 'idle',
			when: now
		});

		// Verify execution was recorded
		const entries = executionHistoryService.getExecutionEntries('test-session-3');
		expect(entries.length).toBe(1); // Input and output joined to a single message

		// Check execution entry
		const execEntry = entries.find(e => e.id === executionId)!;
		expect(execEntry.input).toBe(code);
		expect(execEntry.output).toBe('Hello');
	});

	it('should record error during execution', () => {
		const session = createSession('test-session-4');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Simulate code execution with error
		const executionId = 'exec-err-1';
		const code = 'undefined_variable';
		const now = new Date().toISOString();

		// Input message
		session.onDidReceiveRuntimeMessageInputEmitter.fire({
			parent_id: executionId,
			id: 'input-1',
			code,
			when: now
		});

		// Error message
		session.onDidReceiveRuntimeMessageErrorEmitter.fire({
			parent_id: executionId,
			id: 'error-1',
			when: now,
			name: 'NameError',
			message: 'name \'undefined_variable\' is not defined',
			traceback: ['Traceback (most recent call last):', '  File "<stdin>", line 1', 'NameError: name \'undefined_variable\' is not defined']
		});

		// Idle state message
		session.onDidReceiveRuntimeMessageStateEmitter.fire({
			parent_id: executionId,
			id: 'state-1',
			state: 'idle',
			when: now
		});

		// Verify execution was recorded with error
		const entries = executionHistoryService.getExecutionEntries('test-session-4');

		// Check execution entry
		const execEntry = entries.find(e => e.id === executionId)!;
		expect(execEntry.input).toBe(code);
		expect(execEntry.error).toBeTruthy();
		expect(execEntry.error?.name).toBe('NameError');
	});

	it('should store and retrieve input history for a session', () => {
		const session = createSession('test-session-5');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Simulate code executions
		const executionId1 = 'exec-1';
		const executionId2 = 'exec-2';
		const code1 = 'print("First")';
		const code2 = 'print("Second")';
		const now = new Date().toISOString();

		// Input messages
		session.onDidReceiveRuntimeMessageInputEmitter.fire({
			parent_id: executionId1,
			id: 'input-1',
			code: code1,
			when: now
		});

		session.onDidReceiveRuntimeMessageInputEmitter.fire({
			parent_id: executionId2,
			id: 'input-2',
			code: code2,
			when: now
		});

		// Complete executions
		session.onDidReceiveRuntimeMessageStateEmitter.fire({
			parent_id: executionId1,
			id: 'state-1',
			state: 'idle',
			when: now
		});

		session.onDidReceiveRuntimeMessageStateEmitter.fire({
			parent_id: executionId2,
			id: 'state-2',
			state: 'idle',
			when: now
		});

		// Verify input history
		const inputEntries = executionHistoryService.getSessionInputEntries('test-session-5');
		expect(inputEntries.length).toBe(2);
		expect(inputEntries[0].input).toBe(code1);
		expect(inputEntries[1].input).toBe(code2);
	});

	it('should clear execution history', () => {
		const session = createSession('test-session-6');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Simulate code execution
		const executionId = 'exec-1';
		const code = 'print("Hello")';
		const now = new Date().toISOString();

		// Input message and complete execution
		session.onDidReceiveRuntimeMessageInputEmitter.fire({
			parent_id: executionId,
			id: 'input-1',
			code,
			when: now
		});

		session.onDidReceiveRuntimeMessageStateEmitter.fire({
			parent_id: executionId,
			id: 'state-1',
			state: 'idle',
			when: now
		});

		// Verify execution was recorded
		let entries = executionHistoryService.getExecutionEntries('test-session-6');
		expect(entries.length).toBeGreaterThan(0);

		// Clear history
		executionHistoryService.clearExecutionEntries('test-session-6');

		// Verify history was cleared
		entries = executionHistoryService.getExecutionEntries('test-session-6');
		expect(entries.length).toBe(0);
	});

	it('should clear input history', () => {
		const session = createSession('test-session-7');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Simulate code execution
		const executionId = 'exec-1';
		const code = 'print("Hello")';
		const now = new Date().toISOString();

		// Input message and complete execution
		session.onDidReceiveRuntimeMessageInputEmitter.fire({
			parent_id: executionId,
			id: 'input-1',
			code,
			when: now
		});

		session.onDidReceiveRuntimeMessageStateEmitter.fire({
			parent_id: executionId,
			id: 'state-1',
			state: 'idle',
			when: now
		});

		// Verify input was recorded
		let inputEntries = executionHistoryService.getSessionInputEntries('test-session-7');
		expect(inputEntries.length).toBe(1);

		// Clear history
		executionHistoryService.clearSessionInputEntries('test-session-7');

		// Verify history was cleared
		inputEntries = executionHistoryService.getSessionInputEntries('test-session-7');
		expect(inputEntries.length).toBe(0);
	});

	describe('language input history errors', () => {
		function startSession() {
			const session = createSession('test-session-errors');
			runtimeSessionService.onWillStartSessionEmitter.fire({
				session,
				startMode: RuntimeStartMode.Starting,
				hasConsole: true,
				activate: false
			});
			return session;
		}

		function run(session: TestLanguageRuntimeSession, executionId: string, code: string, error: boolean) {
			session.onDidReceiveRuntimeMessageInputEmitter.fire({ parent_id: executionId, id: `input-${executionId}`, code, when: new Date().toISOString() });
			if (error) {
				session.onDidReceiveRuntimeMessageErrorEmitter.fire({ parent_id: executionId, id: `error-${executionId}`, name: 'Error', message: 'failed', traceback: [] });
			}
		}

		function inputErrors() {
			return executionHistoryService.getInputEntries('test').map(entry => [entry.input, entry.failed]);
		}

		it('records the session that ran each input', () => {
			run(startSession(), 'exec-1', 'fit()', false);
			expect(executionHistoryService.getInputEntries('test').map(entry => entry.sessionId)).toEqual(['test-session-errors']);
		});

		it('records when the session process that ran each input started, which restarting changes', () => {
			vi.useFakeTimers({ toFake: ['Date'], now: 1 });
			try {
				const session = startSession();
				run(session, 'exec-1', 'library(dplyr)', false);
				vi.setSystemTime(2);
				session.onDidChangeRuntimeStateEmitter.fire(RuntimeState.Restarting);
				run(session, 'exec-2', 'library(dplyr)', false);
				expect([
					executionHistoryService.getInputEntries('test').map(entry => entry.started),
					executionHistoryService.getSessionStart('test', 'test-session-errors'),
				]).toEqual([[1, 2], 2]);
			} finally {
				vi.useRealTimers();
			}
		});

		it('keeps the start of a reconnected session that restarted after its last input', () => {
			vi.useFakeTimers({ toFake: ['Date'], now: 1 });
			try {
				const session = startSession();
				run(session, 'exec-1', 'library(dplyr)', false);
				vi.setSystemTime(2);
				session.onDidChangeRuntimeStateEmitter.fire(RuntimeState.Restarting);
				vi.setSystemTime(3);
				runtimeSessionService.onWillStartSessionEmitter.fire({ session: createSession('test-session-errors'), startMode: RuntimeStartMode.Reconnecting, hasConsole: true, activate: false });
				expect(executionHistoryService.getSessionStart('test', 'test-session-errors')).toBe(2);
			} finally {
				vi.useRealTimers();
			}
		});

		it('records each input once after the session restarts', () => {
			const session = startSession();
			runtimeSessionService.onWillStartSessionEmitter.fire({ session, startMode: RuntimeStartMode.Restarting, hasConsole: true, activate: false });
			run(session, 'exec-1', 'fit()', false);
			expect(executionHistoryService.getInputEntries('test').map(entry => entry.input)).toEqual(['fit()']);
		});

		it('marks the entries whose run raised an error', () => {
			const session = startSession();
			run(session, 'exec-1', 'summry(m)', true);
			run(session, 'exec-2', 'summary(m)', false);
			expect(inputErrors()).toEqual([['summry(m)', true], ['summary(m)', undefined]]);
		});

		it('marks an entry that was already saved to storage', () => {
			const session = startSession();
			session.onDidReceiveRuntimeMessageInputEmitter.fire({ parent_id: 'exec-1', id: 'input-exec-1', code: 'fit()', when: new Date().toISOString() });
			storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
			session.onDidReceiveRuntimeMessageErrorEmitter.fire({ parent_id: 'exec-1', id: 'error-exec-1', name: 'Error', message: 'failed', traceback: [] });
			expect(inputErrors()).toEqual([['fit()', true]]);
		});

		it('ignores an error from another execution', () => {
			const session = startSession();
			run(session, 'exec-1', 'summary(m)', false);
			session.onDidReceiveRuntimeMessageErrorEmitter.fire({ parent_id: 'other', id: 'error-other', name: 'Error', message: 'failed', traceback: [] });
			expect(inputErrors()).toEqual([['summary(m)', undefined]]);
		});
	});

	it('should delete session history when session ends with shutdown reason', () => {
		const session = createSession('test-session-8');

		// Simulate session start
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Simulate code execution
		const executionId = 'exec-1';
		const code = 'print("Hello")';
		const now = new Date().toISOString();

		// Input message and complete execution
		session.onDidReceiveRuntimeMessageInputEmitter.fire({
			parent_id: executionId,
			id: 'input-1',
			code,
			when: now
		});

		session.onDidReceiveRuntimeMessageStateEmitter.fire({
			parent_id: executionId,
			id: 'state-1',
			state: 'idle',
			when: now
		});

		// Verify history exists, then spy on storage
		const storageSpy = vi.spyOn(storageService, 'store');

		// End session with shutdown reason
		session.onDidEndSessionEmitter.fire({
			runtime_name: 'test-runtime',
			session_name: 'test-session',
			exit_code: 0,
			message: 'Session ended',
			reason: RuntimeExitReason.Shutdown
		});

		// Verify storage.store was called with null to delete the histories.
		// store() signature is (key, value, scope, target) -- match scope/target with expect.any(Number).
		expect(storageSpy).toHaveBeenCalledWith(expect.stringMatching(/positron\.executionHistory\.test-session-8/), null, expect.any(Number), expect.any(Number));
		expect(storageSpy).toHaveBeenCalledWith(expect.stringMatching(/positron\.inputHistory\.test-session-8/), null, expect.any(Number), expect.any(Number));
	});

	it('should prune storage for inactive sessions', () => {
		// Setup restored sessions
		const activeSessionId = 'active-session';
		const inactiveSessionId = 'inactive-session';

		// Create a session that will be considered active
		createSession(activeSessionId);

		// Verify the active session can be retrieved from the runtimeSessionService
		const activeSession = runtimeSessionService.sessions.get(activeSessionId)!;

		runtimeSessionService.onWillStartSessionEmitter.fire({
			session: activeSession,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Set up restored sessions (only active one)
		runtimeStartupService.setRestoredSessions([
			createSerializedSessionMetadata(activeSession),
		]);

		// Add some fake storage for both active and inactive sessions
		const activeKey = `positron.executionHistory.${activeSessionId}`;
		const inactiveKey = `positron.executionHistory.${inactiveSessionId}`;

		storageService.store(activeKey, '[]', StorageScope.WORKSPACE, StorageTarget.MACHINE);
		storageService.store(inactiveKey, '[]', StorageScope.WORKSPACE, StorageTarget.MACHINE);

		// Create a spy on remove
		const removeSpy = vi.spyOn(storageService, 'remove');

		// Call prune storage
		(executionHistoryService as ExecutionHistoryService).pruneStorage([
			createSerializedSessionMetadata(activeSession),
		]);

		// Verify inactive session storage was removed but active was kept
		expect(removeSpy).toHaveBeenCalledWith(inactiveKey, StorageScope.WORKSPACE);
		expect(removeSpy).not.toHaveBeenCalledWith(activeKey, StorageScope.WORKSPACE);
	});

	it('should delete session history on restore failure', () => {
		// Create session
		const sessionId = 'failed-session';
		createSession(sessionId);
		runtimeSessionService.onWillStartSessionEmitter.fire({
			session: runtimeSessionService.sessions.get(sessionId)!,
			startMode: RuntimeStartMode.Starting,
			hasConsole: true,
			activate: false
		});

		// Add some history
		const key = `positron.executionHistory.${sessionId}`;
		storageService.store(key, '[]', StorageScope.WORKSPACE, StorageTarget.MACHINE);

		// Spy on store -- deleteSessionHistory() calls store(key, null, ...) to wipe entries.
		const storeSpy = vi.spyOn(storageService, 'store');

		// Simulate restore failure
		runtimeStartupService.onSessionRestoreFailureEmitter.fire({ sessionId, error: new Error('Restore failed') });

		// Verify storage was nulled out (store(key, null, ...)) to delete the histories.
		// store() signature is (key, value, scope, target) -- match scope/target with expect.any(Number).
		expect(storeSpy).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`positron\\..*\\.${sessionId}`)), null, expect.any(Number), expect.any(Number));
	});

	describe('getConsoleHistory', () => {
		/** Fire the messages that record a single completed code execution for a session. */
		function recordExecution(session: TestLanguageRuntimeSession, executionId: string, code: string, output: string): void {
			const now = new Date().toISOString();
			session.onDidReceiveRuntimeMessageInputEmitter.fire({ parent_id: executionId, id: `input-${executionId}`, code, when: now });
			session.onDidReceiveRuntimeMessageOutputEmitter.fire({ parent_id: executionId, id: `output-${executionId}`, when: now, data: { 'text/plain': output } });
			session.onDidReceiveRuntimeMessageStateEmitter.fire({ parent_id: executionId, id: `state-${executionId}`, state: 'idle', when: now });
		}

		it('projects the recent console history for a known session', () => {
			const session = createSession('console-session-1');
			runtimeSessionService.onWillStartSessionEmitter.fire({
				session,
				startMode: RuntimeStartMode.Starting,
				hasConsole: true,
				activate: false
			});
			recordExecution(session, 'exec-1', 'print("Hi")', 'Hi');

			const history = getConsoleHistory(executionHistoryService, runtimeSessionService, configurationService, 'console-session-1');

			expect(history.map(({ input, output, error }) => ({ input, output, error }))).toEqual([
				{ input: 'print("Hi")', output: 'Hi', error: undefined },
			]);
		});

		it('throws for an unknown session and does not allocate an execution history', () => {
			// getExecutionEntries() creates-on-read, so a bogus session ID must be
			// rejected before it reaches the service to avoid a permanent leak.
			const getEntriesSpy = vi.spyOn(executionHistoryService, 'getExecutionEntries');

			expect(() => getConsoleHistory(executionHistoryService, runtimeSessionService, configurationService, 'does-not-exist'))
				.toThrow(/No such session: does-not-exist/);
			expect(getEntriesSpy).not.toHaveBeenCalled();
		});

		it('throws when the privacy setting is disabled, without reading any session', () => {
			const session = createSession('console-session-2');
			runtimeSessionService.onWillStartSessionEmitter.fire({
				session,
				startMode: RuntimeStartMode.Starting,
				hasConsole: true,
				activate: false
			});
			configurationService.setUserConfiguration(CONSOLE_HISTORY_API_ENABLED_KEY, false);
			const getEntriesSpy = vi.spyOn(executionHistoryService, 'getExecutionEntries');

			expect(() => getConsoleHistory(executionHistoryService, runtimeSessionService, configurationService, 'console-session-2'))
				.toThrow(new RegExp(`"${CONSOLE_HISTORY_API_ENABLED_KEY}" setting is disabled`));
			expect(getEntriesSpy).not.toHaveBeenCalled();
		});
	});
});

describe('projectExecutionEntriesToConsoleHistory', () => {
	/** Build an execution history entry, defaulting to a completed code execution. */
	function entry(overrides: Partial<IExecutionHistoryEntry<unknown>>): IExecutionHistoryEntry<unknown> {
		return {
			id: 'id',
			when: 0,
			prompt: '',
			input: '',
			outputType: ExecutionEntryType.Execution,
			output: '',
			durationMs: 0,
			...overrides,
		};
	}

	it('projects completed executions to input/output/error/when, oldest first', () => {
		const entries = [
			entry({ input: 'a <- 1', output: '', when: 1 }),
			entry({ input: 'stop("boom")', output: '', error: { name: 'error', message: 'boom', traceback: [] }, when: 2 }),
			entry({ input: 'print(2)', output: '[1] 2\n', when: 3 }),
		];

		expect(projectExecutionEntriesToConsoleHistory(entries)).toEqual([
			{ input: 'a <- 1', output: '', when: 1 },
			{ input: 'stop("boom")', output: '', error: { name: 'error', message: 'boom', traceback: [] }, when: 2 },
			{ input: 'print(2)', output: '[1] 2\n', when: 3 },
		]);
	});

	it('excludes the startup banner, entries without input, and coerces non-string output', () => {
		const entries = [
			entry({ outputType: ExecutionEntryType.Startup, input: '', output: 'banner', when: 1 }),
			entry({ input: '', output: 'orphan output', when: 2 }),
			entry({ input: 'real()', output: 42, when: 3 }),
		];

		expect(projectExecutionEntriesToConsoleHistory(entries)).toEqual([
			{ input: 'real()', output: '42', when: 3 },
		]);
	});

	it('limits to the most recent DEFAULT_CONSOLE_HISTORY_ENTRY_COUNT when no count is given', () => {
		const entries = Array.from({ length: 8 }, (_, i) => entry({ input: `cmd${i}`, when: i }));

		const result = projectExecutionEntriesToConsoleHistory(entries);

		expect(result.map(e => e.input)).toEqual(['cmd3', 'cmd4', 'cmd5', 'cmd6', 'cmd7']);
		expect(result).toHaveLength(DEFAULT_CONSOLE_HISTORY_ENTRY_COUNT);
	});

	it('limits to the most recent numberOfEntries when given, and falls back to the default for non-positive values', () => {
		const entries = Array.from({ length: 8 }, (_, i) => entry({ input: `cmd${i}`, when: i }));

		expect(projectExecutionEntriesToConsoleHistory(entries, 2).map(e => e.input)).toEqual(['cmd6', 'cmd7']);
		expect(projectExecutionEntriesToConsoleHistory(entries, 0)).toHaveLength(DEFAULT_CONSOLE_HISTORY_ENTRY_COUNT);
	});
});
