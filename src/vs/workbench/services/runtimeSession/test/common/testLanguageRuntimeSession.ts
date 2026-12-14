/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ILanguageRuntimeSession, IRuntimeClientInstance, IRuntimeSessionMetadata, LanguageRuntimeSessionChannel, RuntimeClientType } from '../../common/runtimeSessionService.js';
import { ILanguageRuntimeClientCreatedEvent, ILanguageRuntimeExit, ILanguageRuntimeInfo, ILanguageRuntimeMessage, ILanguageRuntimeMessageClearOutput, ILanguageRuntimeMessageCommOpen, ILanguageRuntimeMessageError, ILanguageRuntimeMessageExecutionRequested, ILanguageRuntimeMessageInput, ILanguageRuntimeMessageIPyWidget, ILanguageRuntimeMessageOutput, ILanguageRuntimeMessagePrompt, ILanguageRuntimeMessageResult, ILanguageRuntimeMessageState, ILanguageRuntimeMessageStream, ILanguageRuntimeMessageUpdateOutput, ILanguageRuntimeMetadata, ILanguageRuntimeResourceUsage, ILanguageRuntimeSessionState, ILanguageRuntimeStartupFailure, IRuntimeRestoreProgress, LanguageRuntimeMessageType, LanguageRuntimeSessionMode, RuntimeCodeExecutionMode, RuntimeCodeFragmentStatus, RuntimeErrorBehavior, RuntimeExitReason, RuntimeOnlineState, RuntimeOutputKind, RuntimeState } from '../../../languageRuntime/common/languageRuntimeService.js';
import { IRuntimeClientEvent } from '../../../languageRuntime/common/languageRuntimeUiClient.js';
import { TestRuntimeClientInstance } from '../../../languageRuntime/test/common/testRuntimeClientInstance.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { TestUiClientInstance } from '../../../languageRuntime/test/common/testUiClientInstance.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { IConsoleCodeAttribution } from '../../../positronConsole/common/positronConsoleCodeExecution.js';
import { ICodeLocation } from '../../../positronConsole/common/codeLocation.js';

export class TestLanguageRuntimeSession extends Disposable implements ILanguageRuntimeSession {
	private readonly _onDidChangeRuntimeState = this._register(new Emitter<RuntimeState>());
	private readonly _onDidChangeRestoreProgress = this._register(new Emitter<IRuntimeRestoreProgress | undefined>());
	private readonly _onDidCompleteStartup = this._register(new Emitter<ILanguageRuntimeInfo>());
	private readonly _onDidEncounterStartupFailure = this._register(new Emitter<ILanguageRuntimeStartupFailure>());
	private readonly _onDidReceiveRuntimeMessage = this._register(new Emitter<ILanguageRuntimeMessage>());
	private readonly _onDidEndSession = this._register(new Emitter<ILanguageRuntimeExit>());
	private readonly _onDidCreateClientInstance = this._register(new Emitter<ILanguageRuntimeClientCreatedEvent>());

	private readonly _onDidReceiveRuntimeMessageClearOutput = this._register(new Emitter<ILanguageRuntimeMessageClearOutput>());
	private readonly _onDidReceiveRuntimeMessageOutput = this._register(new Emitter<ILanguageRuntimeMessageOutput>());
	private readonly _onDidReceiveRuntimeMessageResult = this._register(new Emitter<ILanguageRuntimeMessageResult>());
	private readonly _onDidReceiveRuntimeMessageStream = this._register(new Emitter<ILanguageRuntimeMessageStream>());
	private readonly _onDidReceiveRuntimeMessageInput = this._register(new Emitter<ILanguageRuntimeMessageInput>());
	private readonly _onDidReceiveRuntimeMessageExecutionRequested = this._register(new Emitter<ILanguageRuntimeMessageExecutionRequested>());
	private readonly _onDidReceiveRuntimeMessageError = this._register(new Emitter<ILanguageRuntimeMessageError>());
	private readonly _onDidReceiveRuntimeMessagePrompt = this._register(new Emitter<ILanguageRuntimeMessagePrompt>());
	private readonly _onDidReceiveRuntimeMessageState = this._register(new Emitter<ILanguageRuntimeMessageState>());
	private readonly _onDidReceiveRuntimeMessageUpdateOutput = this._register(new Emitter<ILanguageRuntimeMessageUpdateOutput>());
	private readonly _onDidReceiveRuntimeClientEvent = this._register(new Emitter<IRuntimeClientEvent>());
	private readonly _onDidReceiveRuntimeMessagePromptConfig = this._register(new Emitter<void>());
	private readonly _onDidReceiveRuntimeMessageIPyWidgetEmitter = new Emitter<ILanguageRuntimeMessageIPyWidget>();
	private readonly _onDidUpdateResourceUsage = this._register(new Emitter<ILanguageRuntimeResourceUsage>());

	private _currentState = RuntimeState.Uninitialized;

	private _clients = new Map<string, TestRuntimeClientInstance>();

	private _uiClient: TestUiClientInstance | undefined;

	private readonly _executionCodeLocations = new Map<string, ICodeLocation>();

	onDidChangeRuntimeState = this._onDidChangeRuntimeState.event;
	onDidChangeRestoreProgress = this._onDidChangeRestoreProgress.event;
	restoreProgress: IRuntimeRestoreProgress | undefined;
	onDidCompleteStartup = this._onDidCompleteStartup.event;
	onDidEncounterStartupFailure = this._onDidEncounterStartupFailure.event;
	onDidReceiveRuntimeMessage = this._onDidReceiveRuntimeMessage.event;
	onDidEndSession = this._onDidEndSession.event;
	onDidCreateClientInstance = this._onDidCreateClientInstance.event;

	onDidReceiveRuntimeMessageClearOutput = this._onDidReceiveRuntimeMessageClearOutput.event;
	onDidReceiveRuntimeMessageOutput = this._onDidReceiveRuntimeMessageOutput.event;
	onDidReceiveRuntimeMessageResult = this._onDidReceiveRuntimeMessageResult.event;
	onDidReceiveRuntimeMessageStream = this._onDidReceiveRuntimeMessageStream.event;
	onDidReceiveRuntimeMessageInput = this._onDidReceiveRuntimeMessageInput.event;
	onDidReceiveRuntimeMessageExecutionRequested = this._onDidReceiveRuntimeMessageExecutionRequested.event;
	onDidReceiveRuntimeMessageError = this._onDidReceiveRuntimeMessageError.event;
	onDidReceiveRuntimeMessagePrompt = this._onDidReceiveRuntimeMessagePrompt.event;
	onDidReceiveRuntimeMessageState = this._onDidReceiveRuntimeMessageState.event;
	onDidReceiveRuntimeMessageUpdateOutput = this._onDidReceiveRuntimeMessageUpdateOutput.event;
	onDidReceiveRuntimeClientEvent = this._onDidReceiveRuntimeClientEvent.event;
	onDidReceiveRuntimeMessagePromptConfig = this._onDidReceiveRuntimeMessagePromptConfig.event;
	onDidReceiveRuntimeMessageIPyWidget = this._onDidReceiveRuntimeMessageIPyWidgetEmitter.event;
	onDidUpdateResourceUsage = this._onDidUpdateResourceUsage.event;

	// Test helper events
	private readonly _onDidExecute = this._register(new Emitter<string>());
	onDidExecute = this._onDidExecute.event;

	// Track the last execution ID for interrupts.
	private _lastExecutionId?: string;

	// Track the working directory.
	private _workingDirectory = '';

	/** Distinguishes a runtime that cannot exit from one that cannot answer `shutdown()`. */
	shutdownBehavior: 'exit' | 'noExit' | 'noReply' = 'exit';


	exitsOnForceQuit = true;


	forceQuitCount = 0;

	readonly sessionId: string;

	dynState: ILanguageRuntimeSessionState;

	clientInstances = new Array<IRuntimeClientInstance<unknown, unknown>>();

	private _runtimeInfo?: ILanguageRuntimeInfo;

	public hasConsole: boolean;

	constructor(
		readonly metadata: IRuntimeSessionMetadata,
		readonly runtimeMetadata: ILanguageRuntimeMetadata,
	) {
		super();

		this.dynState = {
			inputPrompt: `T>`,
			continuationPrompt: 'T+',
			currentWorkingDirectory: '',
			busy: false,
			sessionName: this.runtimeMetadata.runtimeName,
		};

		this.sessionId = this.metadata.sessionId;

		this.hasConsole = metadata.sessionMode === LanguageRuntimeSessionMode.Console;

		// Track the runtime state.
		this._register(this.onDidChangeRuntimeState(state => this._currentState = state));
	}

	updateSessionName(sessionName: string): void {
		this.dynState.sessionName = sessionName;
	}

	/** The URIs passed to each `updateNotebookUri` call, in order. */
	readonly notebookUriUpdates: { notebookUri: string; quartoNotebookUri: string | undefined }[] = [];

	updateNotebookUri(notebookUri: URI, quartoNotebookUri: URI | undefined): void {
		this.notebookUriUpdates.push({ notebookUri: notebookUri.toString(), quartoNotebookUri: quartoNotebookUri?.toString() });
	}

	getRuntimeState(): RuntimeState {
		return this._currentState;
	}

	get lastUsed(): number {
		return 0;
	}

	openResource(_resource: URI | string): Promise<boolean> {
		throw new Error('Not implemented.');
	}

	execute(
		_code: string,
		id: string,
		_mode: RuntimeCodeExecutionMode,
		_errorBehavior: RuntimeErrorBehavior,
		attribution?: IConsoleCodeAttribution,
	): Promise<void> {
		// Remember any code location so outputs can be attributed to their
		// source (see getExecutionCodeLocation), mirroring the real session.
		const codeLocation = attribution?.metadata?.codeLocation as ICodeLocation | undefined;
		if (codeLocation) {
			this._executionCodeLocations.set(id, codeLocation);
		}

		if (this._currentState === RuntimeState.Busy ||
			this._currentState === RuntimeState.Exited ||
			this._currentState === RuntimeState.Exiting ||
			this._currentState === RuntimeState.Initializing ||
			this._currentState === RuntimeState.Offline ||
			this._currentState === RuntimeState.Restarting ||
			this._currentState === RuntimeState.Starting ||
			this._currentState === RuntimeState.Uninitialized) {
			throw new Error(`Cannot execute code while runtime is '${this._currentState}'`);
		}

		this._lastExecutionId = id;

		// Go to busy on the next tick, trying to match real runtime behavior.
		setTimeout(() => {
			this._onDidChangeRuntimeState.fire(RuntimeState.Busy);

			// Fire onDidExecute on the next tick, so that tests can listen and fire their own
			// messages in response to the execution.
			setTimeout(() => {
				this._onDidExecute.fire(id);
			});
		});

		// Resolve immediately: the returned promise signals acceptance, not
		// completion (matching the real session's behavior).
		return Promise.resolve();
	}

	getExecutionCodeLocation(executionId: string): ICodeLocation | undefined {
		return this._executionCodeLocations.get(executionId);
	}

	async callMethod(_method: string, ..._args: unknown[]): Promise<unknown> {
		throw new Error('Not implemented.');
	}

	async isCodeFragmentComplete(_code: string): Promise<RuntimeCodeFragmentStatus> {
		throw new Error('Not implemented.');
	}

	getDynState(): Promise<ILanguageRuntimeSessionState> {
		return Promise.resolve(this.dynState);
	}

	async createClient(
		type: RuntimeClientType, params: unknown, metadata?: unknown, id?: string, buffers?: VSBuffer[]
	): Promise<TestRuntimeClientInstance> {
		const client = type === RuntimeClientType.Ui ?
			new TestUiClientInstance(id ?? generateUuid()) :
			new TestRuntimeClientInstance(id ?? generateUuid(), type);
		if (type === RuntimeClientType.Ui) {
			this._uiClient = client as TestUiClientInstance;
		}
		this.receiveClientCreatedMessage(client, {
			data: params as Record<string, unknown>,
			metadata: metadata as Record<string, unknown> | undefined,
			buffers: buffers ?? [],
		});
		return client;
	}

	/** Announces a client whose RPC handler and originating execution can be set before listeners run. */
	receiveClientCreatedMessage(client: TestRuntimeClientInstance, message: Partial<ILanguageRuntimeMessageCommOpen> = {}): void {
		this._register(client);
		this._clients.set(client.getClientId(), client);
		this._onDidCreateClientInstance.fire(
			{
				client,
				message: {
					id: generateUuid(),
					comm_id: client.getClientId(),
					target_name: client.getClientType(),
					data: {},
					event_clock: 0,
					parent_id: '',
					type: LanguageRuntimeMessageType.CommOpen,
					when: new Date().toISOString(),
					buffers: [],
					...message,
				}
			}
		);
	}

	async listClients(type?: RuntimeClientType): Promise<Array<TestRuntimeClientInstance>> {
		return Array.from(this._clients.values())
			.filter(client => !type || client.getClientType() === type);
	}

	removeClient(_id: string): void {
		throw new Error('Not implemented.');
	}

	sendClientMessage(_client_id: string, _message_id: string, _message: unknown): void {
		throw new Error('Not implemented.');
	}

	replyToPrompt(_id: string, _reply: string): void {
		throw new Error('Not implemented.');
	}

	setWorkingDirectory(dir: string): Promise<void> {
		if (this._uiClient) {
			this._workingDirectory = dir;
			this._uiClient.setWorkingDirectory(dir);
		} else {
			throw new Error('No UI client');
		}
		return Promise.resolve();
	}

	clearWorkingDirectory() {
		this._workingDirectory = '';
	}

	getWorkingDirectory() {
		return this._workingDirectory;
	}

	get runtimeInfo(): ILanguageRuntimeInfo | undefined {
		return this._runtimeInfo;
	}

	async start(): Promise<ILanguageRuntimeInfo> {
		this._onDidChangeRuntimeState.fire(RuntimeState.Starting);

		// Complete the startup on the next tick, trying to match real runtime behavior.
		setTimeout(() => {
			this._onDidChangeRuntimeState.fire(RuntimeState.Ready);
		}, 0);

		this._runtimeInfo = {
			banner: 'Test runtime started',
			implementation_version: this.runtimeMetadata.runtimeVersion,
			language_version: this.runtimeMetadata.languageVersion,
		};
		return this._runtimeInfo;
	}

	async suspend(_force: boolean): Promise<void> {
		this._onDidChangeRuntimeState.fire(RuntimeState.Suspending);
		this._onDidChangeRuntimeState.fire(RuntimeState.Suspended);
	}

	async resume(): Promise<ILanguageRuntimeInfo> {
		return this.start();
	}

	async interrupt(): Promise<void> {
		if (this._lastExecutionId) {
			this.receiveErrorMessage({
				parent_id: this._lastExecutionId,
				name: 'InterruptError',
				message: 'The session was interrupted.',
				traceback: [],
			});
		}
	}

	async restart(workingDirectory?: string): Promise<void> {
		// A suspended session has no process; it starts fresh.
		if (this._currentState === RuntimeState.Suspended) {
			this._workingDirectory = workingDirectory ?? this._workingDirectory;
			this._onDidChangeRuntimeState.fire(RuntimeState.Restarting);
			await this.start();
			return;
		}

		await this.shutdown(RuntimeExitReason.Restart);

		// Wait for the session to exit, then start it again.
		const disposable = this._register(this.onDidChangeRuntimeState(state => {
			this._workingDirectory = workingDirectory ?? this._workingDirectory;
			if (state === RuntimeState.Exited) {
				disposable.dispose();
				this.start();
			}
		}));
	}

	async shutdown(exitReason: RuntimeExitReason): Promise<void> {
		if (this._currentState !== RuntimeState.Idle &&
			this._currentState !== RuntimeState.Busy &&
			this._currentState !== RuntimeState.Ready &&
			this._currentState !== RuntimeState.Suspended) {
			throw new Error('Cannot shut down kernel; it is not (yet) running.' +
				` (state = ${this._currentState})`);
		}

		if (this.shutdownBehavior === 'noReply') {
			return new Promise<void>(() => { });
		}

		if (exitReason === RuntimeExitReason.Restart) {
			this._onDidChangeRuntimeState.fire(RuntimeState.Restarting);
		} else {
			this._onDidChangeRuntimeState.fire(RuntimeState.Exiting);
		}

		if (this.shutdownBehavior === 'exit') {
			this.exitOnNextTick(exitReason);
		}
	}

	async forceQuit(): Promise<void> {
		this.forceQuitCount++;
		if (this.exitsOnForceQuit) {
			this.exitOnNextTick(RuntimeExitReason.ForcedQuit);
		}
	}

	// Complete the exit on the next tick, trying to match real runtime behavior.
	private exitOnNextTick(reason: RuntimeExitReason) {
		setTimeout(() => {
			this._onDidChangeRuntimeState.fire(RuntimeState.Exited);
			this._onDidEndSession.fire({
				runtime_name: this.runtimeMetadata.runtimeName,
				session_name: this.dynState.sessionName,
				exit_code: 0,
				reason,
				message: '',
			});
		}, 0);
	}

	showOutput(): void {
		throw new Error('Not implemented.');
	}

	async listOutputChannels(): Promise<LanguageRuntimeSessionChannel[]> {
		throw new Error('Not implemented.');
	}

	async showProfile(): Promise<void> {
		throw new Error('Not implemented.');
	}

	// Test helpers

	setRuntimeState(state: RuntimeState) {
		this._onDidChangeRuntimeState.fire(state);
	}

	setRestoreProgress(progress: IRuntimeRestoreProgress) {
		this.restoreProgress = progress;
		this._onDidChangeRestoreProgress.fire(progress);
	}

	private _defaultMessage(
		message: Partial<ILanguageRuntimeMessage>,
		type: LanguageRuntimeMessageType,
	): ILanguageRuntimeMessage {
		return {
			id: message.id ?? generateUuid(),
			type: type,
			parent_id: message.parent_id ?? '',
			event_clock: message.event_clock ?? 0,
			when: message.when ?? new Date().toISOString(),
			metadata: message.metadata ?? {},
			buffers: [],
		};
	}

	private _clearOutputMessage(
		message: Partial<ILanguageRuntimeMessageClearOutput>,
	): ILanguageRuntimeMessageClearOutput {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.Output),
			wait: message.wait ?? false,
		};
	}

	private _outputMessage(message: Partial<ILanguageRuntimeMessageOutput>): ILanguageRuntimeMessageOutput {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.Output),
			kind: message.kind ?? RuntimeOutputKind.Unknown,
			data: message.data ?? {},
			output_id: message.output_id,
			outputMetadata: message.outputMetadata,
		};
	}

	private _updateOutputMessage(message: Partial<ILanguageRuntimeMessageUpdateOutput>): ILanguageRuntimeMessageUpdateOutput {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.UpdateOutput),
			kind: message.kind ?? RuntimeOutputKind.Unknown,
			data: message.data ?? {},
			output_id: message.output_id ?? '',
			outputMetadata: message.outputMetadata,
		};
	}

	private _resultMessage(message: Partial<ILanguageRuntimeMessageResult>): ILanguageRuntimeMessageResult {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.Result),
			kind: message.kind ?? RuntimeOutputKind.Unknown,
			data: message.data ?? {},
			output_id: message.output_id,
			outputMetadata: message.outputMetadata,
			execution_count: message.execution_count ?? 0,
		};
	}

	private _streamMessage(message: Partial<ILanguageRuntimeMessageStream>): ILanguageRuntimeMessageStream {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.Stream),
			name: message.name ?? 'stdout',
			text: message.text ?? '',
		};
	}

	private _inputMessage(message: Partial<ILanguageRuntimeMessageInput>): ILanguageRuntimeMessageInput {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.Input),
			code: message.code ?? '',
			execution_count: message.execution_count ?? 0,
		};
	}

	private _executionRequestedMessage(
		message: Partial<ILanguageRuntimeMessageExecutionRequested>
	): ILanguageRuntimeMessageExecutionRequested {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.ExecutionRequested),
			code: message.code ?? '',
			attribution: message.attribution ?? { source: 'agent' },
		};
	}

	private _errorMessage(message: Partial<ILanguageRuntimeMessageError>): ILanguageRuntimeMessageError {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.Error),
			name: message.name ?? 'Error',
			message: message.message ?? '',
			traceback: message.traceback ?? [],
		};
	}

	private _promptMessage(message: Partial<ILanguageRuntimeMessagePrompt>): ILanguageRuntimeMessagePrompt {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.Prompt),
			prompt: message.prompt ?? '',
			password: message.password ?? false,
		};
	}

	private _stateMessage(message: Partial<ILanguageRuntimeMessageState>): ILanguageRuntimeMessageState {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.State),
			state: message.state ?? RuntimeOnlineState.Idle,
		};
	}

	private _ipyWidgetMessage(
		message: Partial<ILanguageRuntimeMessageIPyWidget>,
		originalMessage: Partial<ILanguageRuntimeMessage> & { type: LanguageRuntimeMessageType },
	): ILanguageRuntimeMessageIPyWidget {
		return {
			...this._defaultMessage(message, LanguageRuntimeMessageType.IPyWidget),
			original_message: this._defaultMessage(originalMessage, originalMessage.type),
		};
	}

	receiveClearOutputMessage(message: Partial<ILanguageRuntimeMessageClearOutput>) {
		const clearOutput = this._clearOutputMessage(message);
		this._onDidReceiveRuntimeMessageClearOutput.fire(clearOutput);
		return clearOutput;
	}

	receiveOutputMessage(message: Partial<ILanguageRuntimeMessageOutput>) {
		const output = this._outputMessage(message);
		this._onDidReceiveRuntimeMessageOutput.fire(output);
		return output;
	}

	receiveUpdateOutputMessage(message: Partial<ILanguageRuntimeMessageUpdateOutput>) {
		const update = this._updateOutputMessage(message);
		this._onDidReceiveRuntimeMessageUpdateOutput.fire(update);
		return update;
	}

	receiveResultMessage(message: Partial<ILanguageRuntimeMessageResult>) {
		const result = this._resultMessage(message);
		this._onDidReceiveRuntimeMessageResult.fire(result);
		return result;
	}

	receiveStreamMessage(message: Partial<ILanguageRuntimeMessageStream>) {
		const stream = this._streamMessage(message);
		this._onDidReceiveRuntimeMessageStream.fire(stream);
		return stream;
	}

	receiveInputMessage(message: Partial<ILanguageRuntimeMessageInput>) {
		const input = this._inputMessage(message);
		this._onDidReceiveRuntimeMessageInput.fire(input);
		return input;
	}

	receiveExecutionRequestedMessage(message: Partial<ILanguageRuntimeMessageExecutionRequested>) {
		const requested = this._executionRequestedMessage(message);
		this._onDidReceiveRuntimeMessageExecutionRequested.fire(requested);
		return requested;
	}

	receiveErrorMessage(message: Partial<ILanguageRuntimeMessageError>) {
		const error = this._errorMessage(message);
		this._onDidReceiveRuntimeMessageError.fire(error);
		return error;
	}

	receivePromptMessage(message: Partial<ILanguageRuntimeMessagePrompt>) {
		const prompt = this._promptMessage(message);
		this._onDidReceiveRuntimeMessagePrompt.fire(prompt);
		return prompt;
	}

	receiveStateMessage(message: Partial<ILanguageRuntimeMessageState>) {
		const state = this._stateMessage(message);
		this._onDidReceiveRuntimeMessageState.fire(state);
		return state;
	}

	receiveIPyWidgetMessage(
		message: Partial<ILanguageRuntimeMessageIPyWidget>,
		originalMessage: Partial<ILanguageRuntimeMessage> & { type: LanguageRuntimeMessageType },
	) {
		const ipyWidget = this._ipyWidgetMessage(message, originalMessage);
		this._onDidReceiveRuntimeMessageIPyWidgetEmitter.fire(ipyWidget);
		return ipyWidget;
	}

	endSession(exit?: Partial<ILanguageRuntimeExit>) {
		this._onDidEndSession.fire({
			exit_code: exit?.exit_code ?? 0,
			message: exit?.message ?? '',
			reason: exit?.reason ?? RuntimeExitReason.Unknown,
			runtime_name: this.runtimeMetadata.runtimeName,
			session_name: this.dynState.sessionName
		});
	}
}

export async function waitForRuntimeState(
	session: ILanguageRuntimeSession,
	state: RuntimeState,
	timeout = 10_000,
) {
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			disposable.dispose();
			reject(new CancellationError());
		}, timeout);

		const disposable = session.onDidChangeRuntimeState(newState => {
			if (newState === state) {
				clearTimeout(timer);
				disposable.dispose();
				resolve();
			}
		});
	});
}
