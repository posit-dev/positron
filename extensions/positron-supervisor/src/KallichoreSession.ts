/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as positron from 'positron';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { CommBackendMessage, JupyterKernelExtra, JupyterKernelSpec, JupyterLanguageRuntimeSession, JupyterSession, Comm } from './positron-supervisor';
import { ActiveSession, Blocker, ConnectionInfo, DefaultApi, InterruptMode, NewSession, RestartSession, StartupEnvironment, Status, SuspendCheck, SuspendReason, UnserializableAction, VarAction, VarActionType } from './kcclient/api';
import { JupyterMessage } from './jupyter/JupyterMessage';
import { JupyterRequest } from './jupyter/JupyterRequest';
import { KernelInfoReply, KernelInfoRequest } from './jupyter/KernelInfoRequest';
import { Barrier, PromiseHandles, withTimeout } from './async';
import { ExecuteRequest, JupyterExecuteRequest } from './jupyter/ExecuteRequest';
import { IsCompleteRequest, JupyterIsCompleteRequest } from './jupyter/IsCompleteRequest';
import { CODE_INCOMPLETE_ERROR, EXECUTION_CANCELLED_ERROR, shouldExecuteAfterCompletenessCheck, shouldSendKernelInterrupt } from './completenessHelpers';
import { CommInfoRequest } from './jupyter/CommInfoRequest';
import { JupyterCommOpen } from './jupyter/JupyterCommOpen';
import { CommOpenCommand } from './jupyter/CommOpenCommand';
import { JupyterCommand } from './jupyter/JupyterCommand';
import { CommCloseCommand } from './jupyter/CommCloseCommand';
import { JupyterCommMsg } from './jupyter/JupyterCommMsg';
import { RuntimeMessageEmitter } from './RuntimeMessageEmitter';
import { CommMsgCommand } from './jupyter/CommMsgCommand';
import { ShutdownRequest } from './jupyter/ShutdownRequest';
import { LogStreamer } from './LogStreamer';
import { JupyterMessageHeader } from './jupyter/JupyterMessageHeader';
import { JupyterChannel } from './jupyter/JupyterChannel';
import { InputReplyCommand } from './jupyter/InputReplyCommand';
import { RpcReplyCommand } from './jupyter/RpcReplyCommand';
import { JupyterCommRequest } from './jupyter/JupyterCommRequest';
import { Client } from './Client';
import { CommMsgRequest } from './jupyter/CommMsgRequest';
import { SocketSession } from './ws/SocketSession';
import { KernelExecutionRequestedMessage, KernelOutputMessage } from './ws/KernelMessage';
import { UICommRequest } from './UICommRequest';
import { createUniqueId, summarizeError, summarizeAxiosError, summarizeStartupFailure } from './util';
import { AdoptedSession } from './AdoptedSession';
import { DebugRequest } from './jupyter/DebugRequest';
import { JupyterMessageType } from './jupyter/JupyterMessageType.js';
import { isAxiosError } from 'axios';
import { KallichoreTransport } from './KallichoreApiInstance.js';
import { getTerminalMutation } from './interpreterDefinition';
import { JupyterCommClose } from './jupyter/JupyterCommClose';
import { CommBackendRequest, CommRpcMessage, CommImpl } from './Comm';
import { channel, Sender } from './Channel';
import { DapComm } from './DapComm';
import { JupyterKernelStatus } from './jupyter/JupyterKernelStatus.js';
import { OutputChannelFormatted, LogOutputChannelFormatted } from './OutputChannelFormatted';
import { DEFINITION_ENV_RECORD_VAR, redactEnv, redactEnvValue, redactText } from './envRedaction';
import { formatLaunchDetails, LaunchDetails, RequestedEnvAction } from './launchDetails';

/** A change an interpreter definition makes to an environment variable. */
type TerminalMutation = ReturnType<typeof getTerminalMutation>;

/**
 * How long to wait for the supervisor to return a failed session's launch
 * details before logging what Positron knows on its own.
 */
const LAUNCH_DETAILS_TIMEOUT_MS = 2000;

/**
 * Drops the source from a requested environment change, leaving the action
 * the supervisor's API takes.
 */
function toVarAction({ action, name, value }: SourcedVarAction): VarAction {
	return { action, name, value };
}

/**
 * The key that identifies this window's workspace in the suspend store: the
 * `.code-workspace` file or the folder, or undefined for an empty window.
 */
export function workspaceKey(): string | undefined {
	const file = vscode.workspace.workspaceFile;
	if (file && file.scheme !== 'untitled') {
		return file.toString();
	}
	return vscode.workspace.workspaceFolders?.[0]?.uri.toString();
}

/**
 * The Posit Workbench session this window runs in. The supervisor records it
 * with the sessions it suspends.
 */
export const instanceId = process.env.POSITRON_SUSPEND_INSTANCE_ID || undefined;

/**
 * Whether a suspended session belongs to this window: it has this window's
 * workspace and Posit Workbench session.
 */
export function isSuspendedHere(session: ActiveSession): boolean {
	return (session.workspace_key ?? undefined) === workspaceKey() &&
		(session.instance_id ?? undefined) === instanceId;
}

/** What to do with objects that can't be saved, from the settings. */
function unserializableAction(): UnserializableAction {
	const setting = vscode.workspace.getConfiguration('kernelSupervisor').get('suspend.unserializableObjects');
	return setting === 'block' ? UnserializableAction.Block : UnserializableAction.Skip;
}

/** Describes blockers for a person. */
function describeBlockers(blockers: Blocker[]): string {
	return blockers.map(b => b.objects?.length ? `${b.message} (${b.objects.join(', ')})` : b.message).join('; ');
}

/**
 * The error for a suspend blocked only by objects that can't be saved, which
 * Positron offers to suspend without. Its message lists them.
 */
function unserializableError(blockers: Blocker[]): Error | undefined {
	if (!blockers.length || blockers.some(b => b.kind !== 'unserializable')) {
		return undefined;
	}
	const error = new Error(describeBlockers(blockers));
	error.name = 'SuspendUnserializable';
	return error;
}

/**
 * The error for a failed suspend request. Positron tells these apart by name:
 * `SuspendLocationUnusable` when the supervisor can't use its suspend folder,
 * and `SuspendDisabled` when it was started without suspend, which a restart
 * fixes.
 */
export function suspendRequestError(err: unknown): Error {
	if (isAxiosError(err) && err.response?.data?.code === 'suspend_disabled') {
		const reason = err.response.data.details;
		const error = new Error(reason ?
			vscode.l10n.t('The supervisor can\'t save sessions: {0}. Change the suspend location in Settings, then restart the supervisor.', reason) :
			vscode.l10n.t('Suspend is turned on, but the supervisor was started without it. Restart the supervisor to use it.'));
		error.name = reason ? 'SuspendLocationUnusable' : 'SuspendDisabled';
		return error;
	}
	return new Error(summarizeError(err));
}

/** An environment variable action, with what asked for it. */
type SourcedVarAction = VarAction & Pick<RequestedEnvAction, 'source'>;

/**
 * The reason for a disconnection event.
 */
export enum DisconnectReason {
	/** Normal disconnect after kernel exits. */
	Exit = 'exit',

	/** Abnormal disconnect with no known reason. */
	Unknown = 'unknown',

	/**
	 * Disconnected because the connection was transferred to another client.
	 * This can happen in Server mode when another browser tab is opened with
	 * the same set of sessions as this browser tab.
	 */
	Transferred = 'transferred',
}

/**
 * The event emitted when the session's websocket is disconnected from the kernel.
 */
export interface DisconnectedEvent {
	/** The state of the kernel at the time of the disconnection */
	state: positron.RuntimeState;

	/** The reason for the disconnection */
	reason: DisconnectReason;
}

export class KallichoreSession implements JupyterLanguageRuntimeSession {
	/**
	 * The runtime messages emitter; consumes Jupyter messages and translates
	 * them to Positron language runtime messages
	 */
	private readonly _messages: RuntimeMessageEmitter = new RuntimeMessageEmitter();

	/** Emitter for runtime state changes */
	private readonly _state: vscode.EventEmitter<positron.RuntimeState>;

	/** Emitter for runtime exit events */
	private readonly _exit: vscode.EventEmitter<positron.LanguageRuntimeExit>;

	/** Emitter for resource usage updates */
	private readonly _resourceUsage: vscode.EventEmitter<positron.RuntimeResourceUsage>;

	/** Emitters for suspend and restore progress */
	private readonly _suspendProgress = new vscode.EventEmitter<positron.RuntimeSuspendProgress>();
	private readonly _restoreProgress = new vscode.EventEmitter<positron.RuntimeRestoreProgress>();

	/** Settles when a suspend in progress succeeds or fails */
	private _suspendOutcome: PromiseHandles<void> | undefined;

	/** The MCP workspace the session belongs to, sent again on resume */
	mcpWorkspaceId: string | undefined;

	/** Emitter for disconnection events  */
	readonly disconnected: vscode.EventEmitter<DisconnectedEvent>;

	/** Emitter fired when the connection to the underlying runtime is lost */
	private readonly _onDidDisconnect = new vscode.EventEmitter<void>();

	/** Emitter fired when the connection to the underlying runtime is re-established */
	private readonly _onDidReconnect = new vscode.EventEmitter<void>();

	/** Public event fired when the connection to the underlying runtime is lost */
	readonly onDidDisconnect = this._onDidDisconnect.event;

	/** Public event fired when the connection to the underlying runtime is re-established */
	readonly onDidReconnect = this._onDidReconnect.event;

	/**
	 * Whether the session has disconnected at least once; used to distinguish a
	 * reconnection from the initial connection so we only fire `onDidReconnect`
	 * after an actual disconnect.
	 */
	private _hasDisconnected = false;

	/** Barrier: opens when the session has been established on Kallichore */
	private readonly _established: Barrier = new Barrier();

	/** Barrier: opens when the WebSocket is connected and Jupyter messages can
	 * be sent and received */
	private _connected: Barrier = new Barrier();

	/** Cached exit reason; used to indicate an exit is expected so we can
	 * distinguish between expected and unexpected exits */
	private _exitReason: positron.RuntimeExitReason = positron.RuntimeExitReason.Unknown;

	/** The WebSocket connection to the Kallichore server for this session
	 */
	private _socket: SocketSession | undefined;

	/** The current runtime state of this session */
	private _runtimeState: positron.RuntimeState = positron.RuntimeState.Uninitialized;

	/**
	 * Pending unprocessed (Flow 2) completeness checks, keyed by execution ID.
	 * The value aborts the pending check, causing the corresponding `execute()`
	 * call to reject with an `ExecutionCancelledError`. See `execute()` and
	 * `interrupt()`.
	 */
	private _pendingUnprocessedExecutions: Map<string, () => void> = new Map();

	/** A map of pending RPCs, used to pair up requests and replies */
	private _pendingRequests: Map<string, JupyterRequest<any, any>> = new Map();

	/** An array of pending UI comm requests */
	private _pendingUiCommRequests: UICommRequest[] = [];

	/** Objects that should be disposed when the session is disposed */
	private _disposables: vscode.Disposable[] = [];

	/** Whether we are currently restarting the kernel */
	private _restarting = false;

	/** Whether it is possible to connect to the session's websocket */
	private _canConnect = true;

	/** A map of pending comm startups */
	private _startingComms: Map<string, PromiseHandles<number>> = new Map();

	/** The original kernelspec */
	private _kernelSpec: JupyterKernelSpec | undefined;

	/**
	 * Resolves the environment variables of the interpreter definition this
	 * session's runtime is a variant of, given the kernel spec's variables.
	 * Called on start and on every restart, so edits to the definition apply.
	 */
	definitionEnvResolver: ((kernelEnv: NodeJS.ProcessEnv | undefined) => Promise<Record<string, string>>) | undefined;

	/** The variables the interpreter definition set at the last start or restart */
	private _definitionEnv: Record<string, string> = {};

	/**
	 * The channel to which output for this specific kernel is logged, if any
	 */
	private readonly _kernelChannel: OutputChannelFormatted;

	/**
	 * The channel to which output for this specific console is logged
	 */
	private readonly _consoleChannel: LogOutputChannelFormatted;

	/**
	 * The channel to which profile output for this specific kernel is logged, if any
	 */
	private _profileChannel: vscode.OutputChannel | undefined;

	/** A map of active comms connected to Positron clients */
	private readonly _clients: Map<string, Client> = new Map();

	/** A map of active comms unmanaged by Positron */
	private readonly _comms: Map<string, [CommImpl, Sender<CommBackendMessage>]> = new Map();

	/** The kernel's log file, if any. */
	private _kernelLogFile: string | undefined;

	/**
	 * The active session on the Kallichore server. Currently, this is only
	 * defined for sessions that have been restored after reload or navigation.
	 */
	private _activeSession: ActiveSession | undefined;

	/**
	 * What Positron asked the supervisor for when it created (or last
	 * restarted) this session. Logged if the kernel fails to start.
	 */
	private _launchRequest: Omit<LaunchDetails, 'resolvedEnv'> | undefined;

	/**
	 * The session as the supervisor reported it after the kernel failed to
	 * start. Its `initial_env` is the environment the kernel was given.
	 */
	private _failedLaunchSession: ActiveSession | undefined;

	/** Cached OS process ID of the kernel, used for resource usage reporting. */
	private _processId: number | undefined;

	/** Guard flag to prevent concurrent getSession() calls when fetching the PID. */
	private _fetchingProcessId = false;

	/**
	 * The message header for the current requests if any is active.  This is
	 * used for input requests (e.g. from `readline()` in R) Concurrent requests
	 * are not supported.
	 */
	private _activeBackendRequestHeader: JupyterMessageHeader | null = null;

	/** Information about the runtime that is only available after starting */
	private _runtimeInfo: positron.LanguageRuntimeInfo | undefined;

	/**
	 * Constructor for the Kallichore session wrapper.
	 *
	 * @param metadata The session metadata
	 * @param runtimeMetadata The runtime metadata
	 * @param dynState The initial dynamic state of the runtime
	 * @param _api The API instance to use for communication
	 * @param _transport The transport mechanism to use for communication
	 * @param _ensureServerRunning A function that will ensure the Kallichore
	 * server is running
	 * @param _new Set to `true` when the session is created for the first time,
	 * and `false` when it is restored (reconnected).
	 * @param _extra Extra functionality to enable for this session
	 */
	constructor(readonly metadata: positron.RuntimeSessionMetadata,
		readonly runtimeMetadata: positron.LanguageRuntimeMetadata,
		readonly dynState: positron.LanguageRuntimeDynState,
		private _api: DefaultApi,
		private readonly _transport: KallichoreTransport,
		private readonly _ensureServerRunning: () => Promise<void>,
		private readonly _new: boolean,
		private readonly _extra?: JupyterKernelExtra | undefined) {

		// Create event emitters
		this._state = new vscode.EventEmitter<positron.RuntimeState>();
		this._exit = new vscode.EventEmitter<positron.LanguageRuntimeExit>();
		this._resourceUsage = new vscode.EventEmitter<positron.RuntimeResourceUsage>();
		this.disconnected = new vscode.EventEmitter<DisconnectedEvent>();

		// Ensure the emitters are disposed when the session is disposed
		this._disposables.push(this._messages);
		this._disposables.push(this._state);
		this._disposables.push(this._exit);
		this._disposables.push(this.disconnected);
		this._disposables.push(this._onDidDisconnect);
		this._disposables.push(this._onDidReconnect);

		this.onDidReceiveRuntimeMessage = this._messages.event;

		this.onDidChangeRuntimeState = this._state.event;

		this.onDidEndSession = this._exit.event;

		this.onDidUpdateResourceUsage = this._resourceUsage.event;

		// Establish log channels for the console and kernel we're connecting to
		this._consoleChannel = new LogOutputChannelFormatted(
			vscode.window.createOutputChannel(
				`${runtimeMetadata.languageName} Supervisor`,
				{ log: true }
			),
			(msg) => `${metadata.sessionId} ${msg}`
		);

		this._kernelChannel = new OutputChannelFormatted(
			positron.window.createRawLogOutputChannel(`${runtimeMetadata.languageName} Kernel`),
			(msg) => `${metadata.sessionId} ${msg}`
		);
		this._kernelChannel.appendLine(`** Begin kernel log for session ${dynState.sessionName} (${metadata.sessionId}) at ${new Date().toLocaleString()} **`);

		// Open the established barrier immediately if we're restoring an
		// existing session
		if (!this._new) {
			this._established.open();
		}
	}

	/**
	 * Builds the set of environment variable actions to be applied to the
	 * kernel when starting or restarting.
	 *
	 * @params restart Whether this is a restart or a new session
	 *
	 * @returns An array of environment variable actions
	 */
	async buildEnvVarActions(restart: boolean): Promise<VarAction[]> {
		const actions = await this.collectEnvVarActions(restart);
		return actions.map(toVarAction);
	}

	/**
	 * Builds the environment variable actions for the kernel, as
	 * {@link buildEnvVarActions} does, noting what asked for each one so a
	 * startup failure can say where each variable came from.
	 *
	 * @param restart Whether this is a restart or a new session
	 * @returns The actions, in the order they are applied
	 */
	private async collectEnvVarActions(restart: boolean): Promise<SourcedVarAction[]> {
		const varActions: Array<SourcedVarAction> = [];
		const positronSource = 'Positron';

		// Built-in variable POSITRON is always set to 1 to indicate that
		// this is a Positron session.
		varActions.push({
			action: VarActionType.Replace, name: 'POSITRON',
			value: '1', source: positronSource
		});

		// The Positron version.
		varActions.push({
			action: VarActionType.Replace, name: 'POSITRON_VERSION',
			value: positron.version, source: positronSource
		});

		// The long form of the Positron version (includes build number).
		varActions.push({
			action: VarActionType.Replace, name: 'POSITRON_LONG_VERSION',
			value: `${positron.version}+${positron.buildNumber}`, source: positronSource
		});

		// The Positron mode (desktop or server)
		varActions.push({
			action: VarActionType.Replace,
			name: 'POSITRON_MODE',
			value: vscode.env.uiKind === vscode.UIKind.Desktop ? 'desktop' : 'server',
			source: positronSource
		});

		// Start with the environment variables from any extension's
		// contributions. Kernels are spawned processes, so request only
		// contributions applied at process creation; shell-integration-only
		// contributions belong to interactive terminals.
		const contributedVars = await positron.environment.getEnvironmentContributions(
			positron.EnvironmentContributionFilter.ProcessCreation);
		for (const [extensionId, actions] of Object.entries(contributedVars)) {

			if (restart && extensionId === 'ms-python.python') {
				// The variables contributed by the Python extension are
				// intended for the "current" version of Python, which isn't
				// necessarily the version we are restarting here.
				// Ignore these for now, but consider: there should be a scoping
				// mechanism of some kind that would allow us to work with these
				// kinds of values.
				continue;
			}

			for (const action of actions) {
				// Convert VS Code's environment variable action type to our
				// internal Kallichore API type
				let actionType: VarActionType;
				switch (action.action) {
					case vscode.EnvironmentVariableMutatorType.Replace:
						actionType = VarActionType.Replace;
						break;
					case vscode.EnvironmentVariableMutatorType.Append:
						actionType = VarActionType.Append;
						break;
					case vscode.EnvironmentVariableMutatorType.Prepend:
						actionType = VarActionType.Prepend;
						break;
					default:
						this.log(`Unknown environment variable action type ${action.action} ` +
							`for extension ${extensionId}, ${action.name} => ${redactEnvValue(action.name, action.value)}; ignoring`,
							vscode.LogLevel.Error);
						continue;
				}

				// Construct the variable action and add it to the list
				const varAction: SourcedVarAction = {
					action: actionType,
					name: action.name,
					value: action.value,
					source: `extension ${extensionId}`
				};
				varActions.push(varAction);
			}
		}

		// Amend with any environment variables from the kernel spec; each becomes
		// a "replace" variable action since it overrides the default value if
		// set.
		//
		// This is done after the contributed variables so that the kernel spec
		// variables take precedence.
		//
		// For a restored session (reconnected after e.g. an extension host
		// restart) we no longer hold the original kernel spec, so fall back to
		// the environment the session was launched with, as recorded by the
		// supervisor. Without this, a restart rebuilds the environment without
		// spec-provided entries such as the bundled ipykernel path on
		// PYTHONPATH, and the restarted kernel fails to import its dependencies
		// (e.g. `ModuleNotFoundError: No module named 'psutil'`).
		const specEnv = this._kernelSpec?.env ?? this._activeSession?.initial_env;

		// A restored session's `initial_env` also holds what the interpreter
		// definition set at its last launch, which may no longer apply (e.g.
		// the startup script has since been edited). Read the record of those
		// changes so they can be undone before applying the current ones.
		let previousDefinitionEnv: Record<string, TerminalMutation> = {};
		if (!this._kernelSpec && specEnv?.[DEFINITION_ENV_RECORD_VAR]) {
			try {
				previousDefinitionEnv = JSON.parse(specEnv[DEFINITION_ENV_RECORD_VAR]) ?? {};
			} catch (err) {
				this.log(`Ignoring malformed ${DEFINITION_ENV_RECORD_VAR}: ${summarizeError(err)}`, vscode.LogLevel.Warning);
			}
		}

		if (specEnv) {
			for (const [key, value] of Object.entries(specEnv)) {
				if (typeof value !== 'string' || key === DEFINITION_ENV_RECORD_VAR) {
					continue;
				}
				// Undo what the definition set at the last launch: drop a
				// replaced variable, and strip a prepended or appended part.
				const previous = previousDefinitionEnv[key];
				let restored: string | undefined = value;
				if (previous?.type === 'replace') {
					restored = undefined;
				} else if (previous?.type === 'prepend' && value.startsWith(previous.value)) {
					restored = value.slice(previous.value.length);
				} else if (previous?.type === 'append' && value.endsWith(previous.value)) {
					restored = value.slice(0, value.length - previous.value.length);
				}
				if (restored !== undefined) {
					// Some kernel specs copy Positron's whole environment;
					// an entry that only restates it is not a change.
					varActions.push({
						action: VarActionType.Replace, name: key, value: restored,
						source: restored === process.env[key] ? undefined : 'kernel spec'
					});
				}
			}
		}

		// Last, the interpreter definition's variables, which take precedence
		// over the kernel spec's. Resolved fresh each time so a restart picks
		// up edits to the definition. The script starts from the kernel spec's
		// variables only: a restored session's `initial_env` already holds
		// what the script set last time, so starting from it would drop
		// unchanged variables and add to PATH twice.
		if (this.definitionEnvResolver) {
			this._definitionEnv = await this.definitionEnvResolver(this._kernelSpec?.env);
		}
		const definitionEnvRecord: Record<string, TerminalMutation> = {};
		const definitionSource = `interpreter definition "${this.runtimeMetadata.interpreterDefinition}"`;
		for (const [name, value] of Object.entries(this._definitionEnv)) {
			// Add only what the script added to the start or end of a
			// variable (as with PATH), so other extensions' changes are kept.
			// process.env finds `Path` for `PATH` on Windows; a spread copy does not.
			const mutation = getTerminalMutation(value, this._kernelSpec?.env?.[name] ?? process.env[name]);
			const action = {
				replace: VarActionType.Replace,
				prepend: VarActionType.Prepend,
				append: VarActionType.Append,
			}[mutation.type];
			varActions.push({ action, name, value: mutation.value, source: definitionSource });
			definitionEnvRecord[name] = mutation;
		}
		// Record the changes in the kernel's environment, so a restart after
		// the session is restored can undo them.
		if (Object.keys(definitionEnvRecord).length > 0) {
			varActions.push({
				action: VarActionType.Replace, name: DEFINITION_ENV_RECORD_VAR,
				value: JSON.stringify(definitionEnvRecord), source: positronSource
			});
		}

		return varActions;
	}

	/**
	 * Create the session in on the Kallichore server.
	 *
	 * @param kernelSpec The Jupyter kernel spec to use for the session
	 * @param mcpWorkspaceId This window's MCP workspace, when it has registered
	 *  one. It makes the session that workspace's: agents attached to another
	 *  workspace cannot see it or run code in it.
	 */
	public async create(kernelSpec: JupyterKernelSpec, mcpWorkspaceId?: string) {
		if (!this._new) {
			throw new Error(`Session ${this.metadata.sessionId} already exists`);
		}
		this.mcpWorkspaceId = mcpWorkspaceId;
		const session = await this.buildNewSession(kernelSpec, mcpWorkspaceId);
		await this._api.newSession(session);

		this.log(`Session ${session.display_name} (${this.metadata.sessionId}) created in ${session.working_directory} with command:`, vscode.LogLevel.Info);
		this.log(redactText(session.argv.join(' ')), vscode.LogLevel.Info);

		this._established.open();
	}

	/**
	 * Builds the request that launches this session's kernel.
	 *
	 * @param kernelSpec The Jupyter kernel spec to use for the session
	 * @param mcpWorkspaceId This window's MCP workspace, if any
	 */
	private async buildNewSession(kernelSpec: JupyterKernelSpec, mcpWorkspaceId?: string): Promise<NewSession> {
		// Save the kernel spec for later use
		this._kernelSpec = kernelSpec;
		const requestedEnv = await this.collectEnvVarActions(false);
		const varActions = requestedEnv.map(toVarAction);

		let workingDir = this.metadata.workingDirectory;
		if (!workingDir) {
			// Use the workspace root if available, otherwise the home directory
			workingDir = vscode.workspace.workspaceFolders?.[0].uri.fsPath || os.homedir();
		}

		// Form the command-line arguments to the kernel process
		const tempdir = os.tmpdir();
		const sep = path.sep;
		const kerneldir = fs.mkdtempSync(`${tempdir}${sep}kernel-`);
		const logFile = path.join(kerneldir, 'kernel.log');
		const profileFile = path.join(kerneldir, 'kernel-profile.log');
		const args = kernelSpec.argv.map((arg, _idx) => {

			// Replace {log_file} with the log file path. Not all kernels
			// have this argument.
			if (arg === '{log_file}') {
				fs.writeFile(logFile, '', { mode: 0o600 }, async () => {
					await this.streamLogFile(logFile);
				});
				return logFile;
			}

			// Same as `log_file` but for profiling logs
			if (profileFile && arg === '{profile_file}') {
				fs.writeFile(profileFile, '', { mode: 0o600 }, async () => {
					await this.streamProfileFile(profileFile);
				});
				return profileFile;
			}

			return arg;
		}) as Array<string>;

		// Default to message-based interrupts
		let interruptMode: 'signal' | 'message' = InterruptMode.Message;

		// If the kernel spec specifies an interrupt mode, use it
		if (kernelSpec.interrupt_mode) {
			switch (kernelSpec.interrupt_mode) {
				case 'signal':
					interruptMode = InterruptMode.Signal;
					break;
				case 'message':
					interruptMode = InterruptMode.Message;
					break;
			}
		}

		// Initialize extra functionality, if any. These settings modify the
		// argument list `args` in place, so need to happen right before we send
		// the arg list to the server.
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		const attachOnStartup = config.get('attachOnStartup', false) && this._extra?.attachOnStartup;
		const sleepOnStartup = config.get('sleepOnStartup', undefined) && this._extra?.sleepOnStartup;
		const connectionTimeout = config.get('connectionTimeout', 30);
		if (attachOnStartup) {
			this._extra!.attachOnStartup!.init(args);
		}
		if (sleepOnStartup) {
			const delay = config.get('sleepOnStartup', 0);
			this._extra!.sleepOnStartup!.init(args, delay);
		}

		// Whether to run the kernel in a login shell. Kallichore ignores this
		// on Windows.
		const runInShell = config.get('runInShell', false);
		let startup_environment_arg = '';
		let startup_environment: StartupEnvironment = runInShell ?
			StartupEnvironment.Shell : StartupEnvironment.None;

		// If a startup command is specified in the kernel spec, we need to
		// run the kernel in a login shell.
		if (kernelSpec.startup_command) {
			startup_environment = StartupEnvironment.Command;
			startup_environment_arg = kernelSpec.startup_command;
		}

		// Create the session in the underlying API
		const session: NewSession = {
			argv: args,
			session_id: this.metadata.sessionId,
			language: kernelSpec.language,
			display_name: this.dynState.sessionName,
			session_mode: this.metadata.sessionMode,
			notebook_uri: this.metadata.notebookUri?.toString(),
			input_prompt: '',
			continuation_prompt: '',
			env: varActions,
			working_directory: workingDir,
			startup_environment,
			startup_environment_arg,
			username: os.userInfo().username,
			interrupt_mode: interruptMode,
			connection_timeout: connectionTimeout,
			protocol_version: kernelSpec.kernel_protocol_version,
			workspace_id: mcpWorkspaceId,
			workspace_key: workspaceKey(),
			client_metadata: {
				runtimeMetadata: this.runtimeMetadata,
				sessionMetadata: this.metadata,
				sessionName: this.dynState.sessionName,
				workspaceLabel: vscode.workspace.name,
			},
		};
		this._launchRequest = {
			argv: args,
			workingDirectory: workingDir,
			startupEnvironment: startup_environment,
			startupCommand: startup_environment_arg || undefined,
			requestedEnv,
		};
		return session;
	}

	/**
	 * Requests that the kernel start a Language Server Protocol server, and
	 * connect it to the client with the given TCP address.
	 *
	 * Note: This is only useful if the kernel hasn't already started an LSP
	 * server.
	 *
	 * @param clientId The ID of the client comm, created with
	 *  `createPositronLspClientId()`.
	 * @param ipAddress The address of the client that will connect to the
	 *  language server.
	 */
	async startPositronLsp(clientId: string, ipAddress: string): Promise<number> {
		this.log(`Starting LSP server ${clientId} for ${ipAddress}`, vscode.LogLevel.Info);

		// Notify Positron that we're handling messages from this client
		this._disposables.push(positron.runtime.registerClientInstance(clientId));

		// Ask the backend to create the client
		await this.createClient(
			clientId,
			positron.RuntimeClientType.Lsp,
			{ ip_address: ipAddress }
		);

		// Create a promise that will resolve when the LSP starts on the server
		// side.
		const startPromise = new PromiseHandles<number>();
		this._startingComms.set(clientId, startPromise);
		return startPromise.promise;
	}

	createPositronLspClientId(): string {
		return `positron-lsp-${this.runtimeMetadata.languageId}-${createUniqueId()}`;
	}

	/** Create a raw server comm. See `positron-supervisor.d.ts` for documentation. */
	async createServerComm(target_name: string, ip_address: string): Promise<[Comm, number]> {
		this.log(`Starting server comm '${target_name}' for ${ip_address}`);
		const comm = await this.createComm(target_name, { ip_address });

		const result = await comm.receiver.next();

		if (result.done) {
			comm.dispose();
			throw new Error('Comm was closed before sending a `server_started` message');
		}

		const message = result.value;

		if (message.method !== 'server_started') {
			comm.dispose();
			throw new Error('Comm was closed before sending a `server_started` message');
		}

		const serverStarted = message.params as any;
		const port = serverStarted.port;

		if (typeof port !== 'number') {
			comm.dispose();
			throw new Error('`server_started` message doesn\'t include a port');
		}

		this.log(`Started server comm '${target_name}' for ${ip_address} on port ${port}`);
		return [comm, port];
	}

	/**
	 * Forwards a message to the Jupyter log output channel.
	 *
	 * @param message The message to log
	 * @param logLevel The log level of the message
	 */
	emitJupyterLog(message: string, logLevel?: vscode.LogLevel): void {
		this.log(message, logLevel);
	}

	/**
	 * Reveals the output channel for this kernel.
	 */
	showOutput(channel?: positron.LanguageRuntimeSessionChannel): void {
		switch (channel) {
			case positron.LanguageRuntimeSessionChannel.Kernel:
				this._kernelChannel?.show();
				break;
			case positron.LanguageRuntimeSessionChannel.Console:
				this._consoleChannel.show();
				break;
			case undefined:
				this._kernelChannel.show();
				break;
			default:
				throw new Error(`Unknown output channel ${channel}`);
		}
	}


	/**
	 * Get a list of output channels
	 * @returns A list of output channels available on this runtime
	 */
	listOutputChannels(): positron.LanguageRuntimeSessionChannel[] {
		// We always have a console channel and a kernel channel
		const channels = [positron.LanguageRuntimeSessionChannel.Console, positron.LanguageRuntimeSessionChannel.Kernel];
		return channels;
	}

	/**
	 * Calls a method on the UI comm for this kernel.
	 *
	 * @param method The method's name
	 * @param args Additional arguments to pass to the method
	 * @returns The result of the method call
	 */
	callMethod(method: string, ...args: Array<any>): Promise<any> {
		const promise = new PromiseHandles;

		// Create the request
		const request = new UICommRequest(method, args, promise);

		// Find the UI comm
		const uiComm = Array.from(this._clients.values())
			.find(c => c.target === positron.RuntimeClientType.Ui);

		if (!uiComm) {
			// No comm open yet?  No problem, we'll call the method when the
			// comm is opened.
			this._pendingUiCommRequests.push(request);
			this.log(`No UI comm open yet; queueing request '${method}'`, vscode.LogLevel.Debug);
			return promise.promise;
		}

		return this.performUiCommRequest(request, uiComm.id);
	}

	/**
	 * Performs a UI comm request.
	 *
	 * @param req The request to perform
	 * @param uiCommId  The ID of the UI comm
	 * @returns The result of the request
	 */
	performUiCommRequest(req: UICommRequest, uiCommId: string): Promise<any> {
		// NOTE: Currently using nested RPC messages for convenience but
		// we'd like to do better
		const request = {
			jsonrpc: '2.0',
			method: 'call_method',
			params: {
				method: req.method,
				params: req.args
			},
			id: createUniqueId(),
		};

		const commMsg: JupyterCommMsg = {
			comm_id: uiCommId,
			data: request
		};

		const commRequest = new CommMsgRequest(createUniqueId(), commMsg);
		this.sendRequest(commRequest).then((reply) => {
			const response = reply.data;

			// If the response is an error, throw it
			if (Object.keys(response).includes('error')) {
				// TODO: Could be more type-safe
				const error = response.error as any;

				// Populate the error object with the name of the error code
				// for conformity with code that expects an Error object.
				error.name = `RPC Error ${error.code}`;

				req.promise.reject(error);
			}

			// JSON-RPC specifies that the return value must have either a 'result'
			// or an 'error'; make sure we got a result before we pass it back.
			if (!Object.keys(response).includes('result')) {
				const error: positron.RuntimeMethodError = {
					code: positron.RuntimeMethodErrorCode.InternalError,
					message: `Invalid response from UI comm: no 'result' field. ` +
						`(response = ${JSON.stringify(response)})`,
					name: `InvalidResponseError`,
					data: {},
				};

				req.promise.reject(error);
			}

			// Otherwise, return the result
			req.promise.resolve(response.result);
		})
			.catch((err) => {
				this.log(`Failed to send UI comm request: ${JSON.stringify(err)}`, vscode.LogLevel.Error);
				req.promise.reject(err);
			});

		return req.promise.promise;
	}

	/**
	 * Evaluates a code fragment silently in the runtime and returns the
	 * JSON-serialized result, without displaying output in the console.
	 *
	 * @param code The code string to evaluate
	 * @returns A promise that resolves with the result of the evaluation
	 */
	async evaluate(code: string): Promise<positron.EvalResult> {
		// Wait for the runtime to be idle before evaluating
		await this.waitForIdle();

		const promise = new PromiseHandles<positron.EvalResult>;

		// Find the UI comm
		const uiComm = Array.from(this._clients.values())
			.find(c => c.target === positron.RuntimeClientType.Ui);

		if (!uiComm) {
			promise.reject(new Error('No UI comm is open; cannot evaluate code'));
			return promise.promise;
		}

		// Build the JSON-RPC request for evaluate_code
		const request = {
			jsonrpc: '2.0',
			method: 'evaluate_code',
			params: {
				code
			},
			id: createUniqueId(),
		};

		const commMsg: JupyterCommMsg = {
			comm_id: uiComm.id,
			data: request
		};

		const commRequest = new CommMsgRequest(createUniqueId(), commMsg);
		this.sendRequest(commRequest).then((reply) => {
			const response = reply.data;

			// If the response is an error, throw it
			if (Object.keys(response).includes('error')) {
				const error = response.error as any;
				error.name = `RPC Error ${error.code}`;
				promise.reject(error);
				return;
			}

			// JSON-RPC specifies that the return value must have either a
			// 'result' or an 'error'; make sure we got a result.
			if (!Object.keys(response).includes('result')) {
				const error: positron.RuntimeMethodError = {
					code: positron.RuntimeMethodErrorCode.InternalError,
					message: `Invalid response from UI comm: no 'result' field. ` +
						`(response = ${JSON.stringify(response)})`,
					name: `InvalidResponseError`,
					data: {},
				};
				promise.reject(error);
				return;
			}

			// Return the result
			promise.resolve(response.result as positron.EvalResult);
		})
			.catch((err) => {
				this.log(`Failed to send evaluate_code request: ${JSON.stringify(err)}`, vscode.LogLevel.Error);
				promise.reject(err);
			});

		return promise.promise;
	}

	/**
	 * Gets the path to the kernel's log file, if any.
	 *
	 * @returns The kernel's log file.
	 * @throws An error if the log file is not available.
	 */
	getKernelLogFile(): string {
		if (!this._kernelLogFile) {
			throw new Error('Kernel log file not available');
		}
		return this._kernelLogFile;
	}

	onDidReceiveRuntimeMessage: vscode.Event<positron.LanguageRuntimeMessage>;

	onDidChangeRuntimeState: vscode.Event<positron.RuntimeState>;

	onDidEndSession: vscode.Event<positron.LanguageRuntimeExit>;

	onDidUpdateResourceUsage: vscode.Event<positron.RuntimeResourceUsage>;

	readonly onDidChangeSuspendProgress = this._suspendProgress.event;

	readonly onDidChangeRestoreProgress = this._restoreProgress.event;

	/**
	 * Checks whether the session can be suspended, without suspending it.
	 * Objects that can't be saved are always reported, whatever the setting,
	 * so that the user can be told about them.
	 */
	async checkSuspend(): Promise<positron.RuntimeSuspendCheck> {
		try {
			const response = await this._api.suspendSession(this.metadata.sessionId, {
				reason: SuspendReason.User,
				dry_run: true,
				unserializable: UnserializableAction.Block,
			});
			return response.data as SuspendCheck;
		} catch (err) {
			if (isAxiosError(err) && err.response?.status === 409) {
				return err.response.data as SuspendCheck;
			}
			throw suspendRequestError(err);
		}
	}

	/**
	 * Suspends the session. Resolves when the kernel has saved its state and
	 * exited; rejects if the suspend is blocked, fails or is cancelled.
	 *
	 * @param force Suspend even if objects can't be saved or child processes are running.
	 * @param blockUnserializable Reject with an error named `SuspendUnserializable`, whatever `force` and the settings say, if objects can't be saved.
	 */
	async suspend(force: boolean, blockUnserializable = false): Promise<void> {
		if (this._suspendOutcome) {
			throw new Error(`${this.dynState.sessionName} is already being suspended.`);
		}
		const outcome = new PromiseHandles<void>();
		this._suspendOutcome = outcome;
		try {
			await this._api.suspendSession(this.metadata.sessionId, {
				reason: SuspendReason.User,
				allow_child_processes: force,
				unserializable: blockUnserializable ? UnserializableAction.Block :
					force ? UnserializableAction.Skip : unserializableAction(),
			});
		} catch (err) {
			this._suspendOutcome = undefined;
			if (isAxiosError(err) && err.response?.status === 409) {
				const check = err.response.data as SuspendCheck;
				throw unserializableError(check.blockers) ?? new Error(vscode.l10n.t('{0} can\'t be suspended: {1}',
					this.dynState.sessionName, describeBlockers(check.blockers)));
			}
			throw suspendRequestError(err);
		}
		return outcome.promise;
	}

	/**
	 * Cancels a suspend in progress.
	 */
	async cancelSuspend(): Promise<void> {
		await this._api.cancelSuspend(this.metadata.sessionId);
	}

	/**
	 * Resumes a suspended session with a new kernel process. Resolves when the
	 * kernel is ready; its saved state keeps loading in the background.
	 *
	 * @param kernelSpec A fresh kernel spec for the new process
	 */
	async resumeKernel(kernelSpec: JupyterKernelSpec): Promise<positron.LanguageRuntimeInfo> {
		if (this._runtimeState !== positron.RuntimeState.Suspended) {
			throw new Error(`Cannot resume ${this.dynState.sessionName}; it is ${this._runtimeState}.`);
		}
		const launch = await this.buildNewSession(kernelSpec, this.mcpWorkspaceId);
		const { client_metadata } = (await this._api.getSession(this.metadata.sessionId)).data;
		this.onStateChange(positron.RuntimeState.Starting, 'resuming');
		// Progress from the kernel is newer than the snapshot in the response.
		let progressReceived = false;
		const progressListener = this._restoreProgress.event(() => progressReceived = true);
		let result;
		try {
			// The client metadata names the interpreter, which may not be the one it suspended with.
			result = (await this._api.resumeSession(this.metadata.sessionId,
				{ launch, background: true, client_metadata: launch.client_metadata })).data;
		} catch (err) {
			progressListener.dispose();
			// The server keeps the client metadata of a resume that fails.
			if (client_metadata) {
				try {
					await this._api.updateClientMetadata(this.metadata.sessionId, { client_metadata });
				} catch (updateErr) {
					this.log(`Could not reset the session's metadata: ${summarizeError(updateErr)}`, vscode.LogLevel.Warning);
				}
			}
			this.onStateChange(positron.RuntimeState.Suspended, 'resume failed');
			// A kernel that fails to start is a StartupError; other failures are an Error.
			const data = isAxiosError(err) ? err.response?.data : undefined;
			throw new Error(data?.error?.message ?? data?.message ?? summarizeError(err));
		}
		// After a window reload the session has no websocket yet.
		let restore = result.restore;
		if (!this._socket) {
			await this.connect();
			// Progress made before the websocket connected was not received. A
			// session has no restore progress once its restore is complete.
			const session = (await this._api.getSession(this.metadata.sessionId)).data;
			restore = session.restore ?? { ...restore, state: 'complete' };
		}
		for (const warning of result.warnings ?? []) {
			this.log(`Resume: ${warning}`, vscode.LogLevel.Warning);
		}
		progressListener.dispose();
		if (!progressReceived) {
			this._restoreProgress.fire(restore as positron.RuntimeRestoreProgress);
		}
		const info = this.runtimeInfoFromKernelInfo(result.kernel_info as KernelInfoReply);
		this.markReady('resumed');
		return info;
	}

	/**
	 * Acts on the saved state of a resumed session.
	 *
	 * @param action The action to take
	 * @param names The objects to act on; all when absent
	 */
	async restoreState(action: positron.RuntimeRestoreAction, names?: string[]): Promise<void> {
		await this._api.restoreSession(this.metadata.sessionId, { action, names });
	}

	/**
	 * Sends a Debug Adapter Protocol request to the runtime's debugger.
	 *
	 * @param request The Debug Adapter Protocol request.
	 * @returns The Debug Adapter Protocol response.
	 */
	async debug(request: positron.DebugProtocolRequest): Promise<positron.DebugProtocolResponse> {
		const debug = new DebugRequest(request);
		return await this.sendRequest(debug);
	}

	/**
	 * Requests that the kernel execute a code fragment.
	 *
	 * @param code The code to execute
	 * @param id An ID for the code fragment; used to identify output and errors
	 * that come from this code fragment.
	 * @param mode The execution mode
	 * @param errorBehavior What to do if an error occurs
	 */
	async execute(
		code: string,
		id: string,
		mode: positron.RuntimeCodeExecutionMode,
		errorBehavior: positron.RuntimeErrorBehavior,
		codeLocation?: positron.Utf8Location,
		executionMetadata?: Record<string, unknown>
	): Promise<void> {

		// For unprocessed code, check completeness ourselves before executing.
		// This eliminates a client-to-(remote-)supervisor roundtrip: the
		// console does not have to send a separate is_complete_request and wait
		// for its reply before sending the execute_request. If the code is
		// incomplete, throw so the console can show the continuation prompt; if
		// the submission is cancelled while we wait, throw a cancellation error.
		if (mode === positron.RuntimeCodeExecutionMode.Unprocessed) {
			await this.checkUnprocessedCompleteness(code, id);
		}

		// Translate the parameters into a Jupyter execute request. `Unprocessed`
		// behaves exactly like `Interactive` on the wire (displayed to the user,
		// stored in history).
		const interactiveLike =
			mode === positron.RuntimeCodeExecutionMode.Interactive ||
			mode === positron.RuntimeCodeExecutionMode.Unprocessed;
		const request: JupyterExecuteRequest = {
			code,
			silent: mode === positron.RuntimeCodeExecutionMode.Silent,
			store_history: interactiveLike,
			user_expressions: {},
			allow_stdin: true,
			stop_on_error: errorBehavior === positron.RuntimeErrorBehavior.Stop,
		};

		// `cellId` and `attributionSource` are passed separately as Jupyter
		// message metadata (not as part of the request body), following the
		// JupyterLab/ipykernel convention. Ark uses `cellId` for breakpoint
		// injection to identify notebook cell executions; the supervisor
		// records `attributionSource` in the session's execution history.
		const { cellId, attributionSource, ...positronMetadata } = executionMetadata ?? {};

		// If a code location or execution metadata is provided, include it in the request
		if (codeLocation || Object.keys(positronMetadata).length > 0) {
			request.positron = {
				...(codeLocation ? {
					code_location: {
						uri: codeLocation.uri.toString(),
						range: codeLocation.range
					}
				} : {}),
				...positronMetadata
			};
		}

		// Create and send the execute request. The promise returned by
		// `execute()` signals ACCEPTANCE of the code (the request has been
		// dispatched to the kernel), not completion, so we do not await the
		// `execute_reply` here; it arrives once the code has run. For
		// `Unprocessed` code the completeness check above already established
		// acceptance (rejecting on incomplete/cancelled). The reply is logged
		// out of band.
		const execute = new ExecuteRequest(id, request, cellId as string, attributionSource as string);
		this.sendRequest(execute).then((reply) => {
			this.log(`Execution reply: ${JSON.stringify(reply)}`, vscode.LogLevel.Debug);
		}).catch((err) => {
			// This should be exceedingly rare; it represents a failure to send
			// the request to Kallichore rather than a failure to execute it
			this.log(`Failed to send execution request for '${code}': ${err}`, vscode.LogLevel.Error);
		});
	}

	/**
	 * Checks whether an unprocessed (Flow 2) code fragment is complete before
	 * executing it. Sends an `is_complete_request` and awaits the reply. Rejects
	 * (without sending the execute request) if the code is incomplete or if the
	 * submission is cancelled via `interrupt()` while waiting.
	 *
	 * @param code The code to check.
	 * @param id The execution ID, used to key the cancellation entry.
	 */
	private async checkUnprocessedCompleteness(code: string, id: string): Promise<void> {
		// Register a cancellation entry so interrupt() can abort this check.
		const abortPromise = new Promise<never>((_resolve, reject) => {
			this._pendingUnprocessedExecutions.set(id, () => {
				const err = new Error(
					`Execution ${id} was cancelled before it was submitted`);
				err.name = EXECUTION_CANCELLED_ERROR;
				reject(err);
			});
		});

		try {
			// Send the is_complete_request and race it against cancellation.
			const request: JupyterIsCompleteRequest = { code };
			const isComplete = new IsCompleteRequest(request);
			const reply = await Promise.race([this.sendRequest(isComplete), abortPromise]);

			if (!shouldExecuteAfterCompletenessCheck(reply.status)) {
				const err = new Error(
					`Code fragment of length ${code.length} is incomplete`);
				err.name = CODE_INCOMPLETE_ERROR;
				throw err;
			}
		} finally {
			this._pendingUnprocessedExecutions.delete(id);
		}
	}

	/**
	 * Tests whether a code fragment is complete.
	 * @param code The code to test
	 * @returns The status of the code fragment
	 */
	async isCodeFragmentComplete(code: string): Promise<positron.RuntimeCodeFragmentStatus> {
		// Form the Jupyter request
		const request: JupyterIsCompleteRequest = {
			code
		};
		const isComplete = new IsCompleteRequest(request);
		const reply = await this.sendRequest(isComplete);
		switch (reply.status) {
			case 'complete':
				return positron.RuntimeCodeFragmentStatus.Complete;
			case 'incomplete':
				return positron.RuntimeCodeFragmentStatus.Incomplete;
			case 'invalid':
				return positron.RuntimeCodeFragmentStatus.Invalid;
			case 'unknown':
				return positron.RuntimeCodeFragmentStatus.Unknown;
		}
	}

	/** Create raw comm. See `positron-supervisor.d.ts` for documentation. */
	async createComm(
		target_name: string,
		params: Record<string, unknown> = {},
	): Promise<Comm> {
		const id = `extension-comm-${target_name}-${this.runtimeMetadata.languageId}-${createUniqueId()}`;

		const [tx, rx] = channel<CommBackendMessage>();
		const comm = new CommImpl(id, this, rx);
		this._comms.set(id, [comm, tx]);

		// Disposal handler that allows extension to initiate close comm
		comm.register({
			dispose: () => {
				// If already deleted, it means a `comm_close` from the backend was
				// received and we don't need to send one.
				if (this._comms.delete(id)) {
					comm.closeAndNotify();
				}
			}
		});

		const msg: JupyterCommOpen = {
			target_name,
			comm_id: id,
			data: params,
		};
		const commOpen = new CommOpenCommand(msg);
		await this.sendCommand(commOpen);

		return comm as Comm;
	}

	/** Create DAP comm. See `positron-supervisor.d.ts` for documentation. */
	async createDapComm(
		targetName: string,
		debugType: string,
		debugName: string,
	): Promise<DapComm> {
		return DapComm.create(this, targetName, debugType, debugName);
	}

	/**
	 * Create a new client comm.
	 *
	 * @param id The ID of the client comm; must be unique among all comms
	 * connected to this kernel
	 * @param type The type of client comm to create
	 * @param params The parameters to pass to the client comm
	 * @param metadata Additional metadata to pass to the client comm
	 */
	async createClient(
		id: string,
		type: positron.RuntimeClientType,
		params: Record<string, unknown>,
		metadata?: Record<string, unknown>): Promise<void> {

		// Ensure the type of client we're being asked to create is a known type that supports
		// client-initiated creation
		if (type === positron.RuntimeClientType.Variables ||
			type === positron.RuntimeClientType.Lsp ||
			type === positron.RuntimeClientType.Ui ||
			type === positron.RuntimeClientType.Help ||
			type === positron.RuntimeClientType.IPyWidgetControl) {

			const msg: JupyterCommOpen = {
				target_name: type,
				comm_id: id,
				data: params
			};
			const commOpen = new CommOpenCommand(msg, metadata);
			await this.sendCommand(commOpen);
			this._clients.set(id, new Client(id, type));

			// If we have any pending UI comm requests and we just created the
			// UI comm, send them now
			if (type === positron.RuntimeClientType.Ui) {
				this.sendPendingUiCommRequests(id).then(() => {
					this.log(`Sent pending UI comm requests to ${id}`, vscode.LogLevel.Trace);
				});
			}
		} else {
			this.log(`Can't create ${type} client for ${this.runtimeMetadata.languageName} (not supported)`, vscode.LogLevel.Error);
		}
	}

	/**
	 * Get a list of open clients (comms) from the kernel.
	 *
	 * @param type The type of client to list, or undefined to list all clients
	 * @returns A map of client IDs to client names (targets)
	 */
	async listClients(type?: positron.RuntimeClientType): Promise<Record<string, string>> {
		const request = new CommInfoRequest(type || '');
		const reply = await this.sendRequest(request);
		const result: Record<string, string> = {};
		const comms = reply.comms;
		// Unwrap the comm info and add it to the result
		for (const key in comms) {
			// Don't list as client if this is an unmanaged comm
			if (this._comms.has(key)) {
				continue;
			}

			if (comms.hasOwnProperty(key)) {
				const target = comms[key].target_name;
				result[key] = target;
				// If we don't have a comm object for this comm, create one
				if (!this._clients.has(key)) {
					this._clients.set(key, new Client(key, target));
				}

				// If we just discovered a UI comm, send any pending UI comm
				// requests to it.
				if (target === positron.RuntimeClientType.Ui) {
					this.sendPendingUiCommRequests(key).then(() => {
						this.log(`Sent pending UI comm requests to ${key}`, vscode.LogLevel.Trace);
					});
				}
			}
		}
		return result;
	}

	removeClient(id: string): void {
		this._clients.delete(id);

		// Ignore this if the session is already exited; an exited session has
		// no clients
		if (this._runtimeState === positron.RuntimeState.Exited) {
			this.log(`Ignoring request to close comm ${id}; kernel has already exited`, vscode.LogLevel.Debug);
			return;
		}
		const commClose = new CommCloseCommand(id);
		this.sendCommand(commClose).catch((err) => {
			this.log(`Failed to close comm ${id}: ${err}`, vscode.LogLevel.Error);
		});
	}

	/**
	 * Sends a message to an open comm.
	 *
	 * @param client_id The ID of the client comm to send the message to
	 * @param message_id The ID of the message to send; used to help match
	 * replies
	 * @param message The message to send
	 */
	sendClientMessage(client_id: string, message_id: string, message: any): void {
		const msg: JupyterCommMsg = {
			comm_id: client_id,
			data: message
		};
		const commMsg = new CommMsgCommand(message_id, msg);
		this.sendCommand(commMsg).then(() => {
			// Nothing to do here; the message was sent successfully
		}).catch((err) => {
			this.log(`Failed to send message ${JSON.stringify(message)} to ${client_id}: ${err}`, vscode.LogLevel.Error);
		});
	}

	/**
	 * Sends a reply to an input prompt to the kernel.
	 *
	 * @param id The ID of the input request to reply to
	 * @param value The value to send as a reply
	 */
	replyToPrompt(id: string, value: string): void {
		if (!this._activeBackendRequestHeader) {
			this.log(`Failed to find parent for input request ${id}; sending anyway: ${value}`, vscode.LogLevel.Warning);
			return;
		}
		const reply = new InputReplyCommand(this._activeBackendRequestHeader, value);
		this.log(`Sending input reply for ${id}: ${value}`, vscode.LogLevel.Debug);
		this.sendCommand(reply).catch((err) => {
			this.log(`Failed to send input reply for ${id}: ${err}`, vscode.LogLevel.Error);
		});
	}

	/**
	 * Set the working directory for the kernel. This is a stub implementation since Jupyter
	 * doesn't have a concept of a working directory.
	 *
	 * @param workingDirectory The working directory to set
	 * @returns Nothing
	 * @throws An error message indicating that this method is not implemented
	 */
	setWorkingDirectory(workingDirectory: string): Promise<void> {
		return Promise.reject(
			`Cannot change working directory to ${workingDirectory} (not implemented)`);
	}

	/**
	 * Restores an existing session from the server.
	 *
	 * @param session The session to restore
	 */
	async restoreFromServer(session: ActiveSession) {
		// Re-establish the log stream by looking for the `--log` or `--logfile`
		// arguments.
		//
		// CONSIDER: This is a convention used by the R and Python kernels but
		// may not be reliable for other kernels. We could handle it more
		// generically by storing this information in the session metadata.
		for (const arg of ['--log', '--logfile']) {
			const logFileIndex = session.argv.indexOf(arg);
			if (logFileIndex > 0 && logFileIndex < session.argv.length - 1) {
				const logFile = session.argv[logFileIndex + 1];
				if (fs.existsSync(logFile)) {
					await this.streamLogFile(logFile);
					break;
				}
			}
		}

		// Do the same for the profile file
		const profileFileIndex = session.argv.indexOf('--profile');
		if (profileFileIndex > 0 && profileFileIndex < session.argv.length - 1) {
			const profileFile = session.argv[profileFileIndex + 1];
			if (fs.existsSync(profileFile)) {
				this.streamProfileFile(profileFile);
			}
		}

		// Save the kernel info
		this.runtimeInfoFromKernelInfo(session.kernel_info as KernelInfoReply);
		this._activeSession = session;
		this._processId = session.process_id;
	}

	/**
	 * Starts and then adopts a kernel owned by an external provider.
	 *
	 * @param kernelSpec The kernel spec to use for the session
	 * @returns The runtime info for the kernel
	 */
	async startAndAdoptKernel(
		kernelSpec: JupyterKernelSpec):
		Promise<positron.LanguageRuntimeInfo> {

		// Mark the session as starting
		this.onStateChange(positron.RuntimeState.Starting, 'starting kernel via external provider');

		try {
			const result = await this.tryStartAndAdoptKernel(kernelSpec);
			return result;
		} catch (err) {
			// If we never made it to the "ready" state, mark the session as
			// exited since we didn't ever start it fully.
			if (this._runtimeState === positron.RuntimeState.Starting) {
				const event: positron.LanguageRuntimeExit = {
					runtime_name: this.runtimeMetadata.runtimeName,
					session_name: this.dynState.sessionName,
					exit_code: 0,
					reason: positron.RuntimeExitReason.StartupFailed,
					message: summarizeError(err)
				};
				this._exit.fire(event);
				this.onStateChange(positron.RuntimeState.Exited, 'kernel adoption failed');
			}
			throw err;
		}
	}

	/**
	 * Updates the API instance used by this session.
	 *
	 * @param api The new API instance to use.
	 */
	public refreshApi(api: DefaultApi) {
		this._api = api;
	}

	/**
	 * Tries to start and then adopt a kernel owned by an external provider.
	 *
	 * @param kernelSpec The kernel spec to use for the session
	 */
	async tryStartAndAdoptKernel(kernelSpec: JupyterKernelSpec): Promise<positron.LanguageRuntimeInfo> {

		// Get the connection info for the session
		let connectionInfo: ConnectionInfo;
		try {
			// Read the connection info from the API. This arrives to us in the
			// form of a `ConnectionInfo` object.
			const result = await this._api.connectionInfo(this.metadata.sessionId);
			connectionInfo = result.data;
		} catch (err) {
			throw new Error(`Failed to aquire connection info for session ${this.metadata.sessionId}: ${summarizeError(err)}`);
		}

		// Keep the kernel's files where only the current user can read them:
		// mkdtemp creates the directory with mode 0700 on POSIX, and on Windows
		// the per-user temp folder's ACLs apply. Restarts reuse the directory,
		// recreating it if something (e.g. a tmp reaper) has removed it.
		const kerneldir = this._kernelLogFile ?
			path.dirname(this._kernelLogFile) :
			await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kernel-'));
		await fs.promises.mkdir(kerneldir, { recursive: true, mode: 0o700 });

		// Ensure we have a log file
		if (!this._kernelLogFile) {
			const logFile = path.join(kerneldir, 'kernel.log');
			this._kernelLogFile = logFile;
			fs.writeFile(logFile, '', { mode: 0o600 }, async () => {
				await this.streamLogFile(logFile);
			});
		}

		// Write the connection file to disk
		const connectionFile = path.join(kerneldir, 'connection.json');
		await fs.promises.writeFile(connectionFile, JSON.stringify(connectionInfo), { mode: 0o600 });
		const session: JupyterSession = {
			state: {
				sessionId: this.metadata.sessionId,
				connectionFile: connectionFile,
				logFile: this._kernelLogFile,
				processId: 0,
			}
		};

		// Create the "kernel"
		const kernel = new AdoptedSession(this, connectionInfo, this._api);

		// Start the kernel and wait for it to be ready
		await kernelSpec.startKernel!(session, kernel);

		// Wait for session adoption to finish
		await kernel.connected.wait();

		// Connect to the session's websocket
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		const connectTimeout = config.get<number>('startupTimeout', 15) * 1000;
		const connectStartTime = Date.now();
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				await withTimeout(
					this.connect(),
					connectTimeout,
					`Timed out connecting to adopted session ${this.metadata.sessionId} ` +
					`after ${connectTimeout}ms`);
				break;
			} catch (err) {
				// Allow one retry for Axios (connectivity) errors on the first attempt
				if (attempt === 0 && isAxiosError(err)) {
					this.log(
						`Failed to connect to adopted kernel; retrying: ${summarizeError(err)}`,
						vscode.LogLevel.Warning);
				} else {
					this.log(
						`Failed to connect to adopted kernel: ${summarizeError(err)}`,
						vscode.LogLevel.Error);
					throw err;
				}
			}
		}
		this.log(`Connected to adopted kernel after ${Date.now() - connectStartTime}ms`, vscode.LogLevel.Info);

		// Mark the session as ready
		this.markReady('kernel adoption complete');

		// Return the runtime info from the adopted session
		const info = kernel.runtimeInfo;
		if (info) {
			return this.runtimeInfoFromKernelInfo(info);
		} else {
			return this.getKernelInfo();
		}
	}

	/**
	 * Starts a previously established session.
	 *
	 * This method is used both to start a new session and to reconnect to an
	 * existing session.
	 *
	 * @returns The kernel info for the session.
	 */
	async start(): Promise<positron.LanguageRuntimeInfo> {
		// If this session needs to be started by an external provider, do that
		// instead of asking the supervisor to start it.
		if (this._kernelSpec?.startKernel) {
			return this.startAndAdoptKernel(this._kernelSpec);
		}

		// Forget the environment of any earlier failed launch
		this._failedLaunchSession = undefined;

		// A restored suspended session has no process to connect to; it
		// stays suspended until it is resumed.
		if (this._activeSession?.status === Status.Suspended && this._runtimeInfo) {
			this.onStateChange(positron.RuntimeState.Suspended, 'restored suspended session');
			return this._runtimeInfo;
		}

		try {
			// Attempt to start the session
			const info = await this.tryStart(true);
			return info;
		} catch (err) {
			// Report an exit so that the UI treats the runtime as exited.
			const failure = summarizeStartupFailure(err);
			let message = failure.message;

			// Log the command and environment rather than adding them to the
			// message, where they would bury the error; point to the log. A
			// 500 means the supervisor is reachable and can be asked for the
			// environment it resolved; otherwise it may be unreachable, so
			// log only what Positron asked it for.
			const askSupervisor = isAxiosError(err) && err.status === 500;
			if (await this.logLaunchDetails(askSupervisor)) {
				message += `\n\n${this.launchDetailsPointer()}`;
			}
			const event: positron.LanguageRuntimeExit = {
				runtime_name: this.runtimeMetadata.runtimeName,
				session_name: this.dynState.sessionName,
				exit_code: failure.exitCode,
				reason: positron.RuntimeExitReason.StartupFailed,
				message
			};
			this._exit.fire(event);

			this.onStateChange(positron.RuntimeState.Exited, 'startup failed');
			throw failure.error;
		}
	}

	/**
	 * Attempts to start the session; returns a promise that resolves when the
	 * session is ready to use.
	 *
	 * @param retry Whether to retry starting the session if it fails due to
	 * the server not being available.
	 */
	private async tryStart(retry: boolean): Promise<positron.LanguageRuntimeInfo> {
		// Wait for the session to be established before connecting. This
		// ensures either that we've created the session (if it's new) or that
		// we've restored it (if it's not new).
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		const timeout = config.get<number>('startupTimeout', 15) * 1000;
		const establishStartTime = Date.now();
		await withTimeout(
			this._established.wait(),
			timeout,
			`Timed out waiting for session ${this.metadata.sessionId} to be established ` +
			`after ${timeout}ms`);
		this.log(`Session ${this.metadata.sessionId} established after ${Date.now() - establishStartTime}ms`, vscode.LogLevel.Info);

		let runtimeInfo: positron.LanguageRuntimeInfo | undefined = this._runtimeInfo;

		// Mark the session as starting
		this.onStateChange(positron.RuntimeState.Starting, 'invoking start API');

		// If it's a new session, wait for it to be created before connecting
		if (this._new) {
			try {
				const result = await this._api.startSession(this.metadata.sessionId);
				// Typically, the API returns the kernel info as the result of
				// starting a new session, but the server doesn't validate the
				// result returned by the kernel, so check for a `status` field
				// before assuming it's a Jupyter message.
				if (result.data.status === 'ok') {
					runtimeInfo = this.runtimeInfoFromKernelInfo(result.data);
				}
			} catch (err) {
				if (!retry) {
					throw err;
				}
				if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') {
					// If it looks like the server is not running, try to
					// start it and then try again.
					this.log(`Server not available; attempting to start it: ${summarizeError(err)}`, vscode.LogLevel.Warning);

					// Ensure the server is running
					await this._ensureServerRunning();

					// Try to start the session again, but don't retry again
					return this.tryStart(false);
				} else {
					// Some other error; just rethrow it
					throw err;
				}
			}
		}

		// Before connecting, check if we should attach to the session on
		// startup
		const attachOnStartup = config.get('attachOnStartup', false) && this._extra?.attachOnStartup;
		if (attachOnStartup) {
			try {
				await this._extra!.attachOnStartup!.attach();
			} catch (err) {
				this.log(`Can't execute attach action: ${err}`, vscode.LogLevel.Error);
			}
		}

		// Connect to the session's websocket
		const connectStartTime = Date.now();
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				await withTimeout(
					this.connect(),
					timeout,
					`Timed out connecting to session ${this.metadata.sessionId} after ${timeout}ms`);
				break;
			} catch (err) {
				if (attempt === 0 && isAxiosError(err)) {
					this.log(
						`Failed to connect to session; retrying: ${summarizeError(err)}`,
						vscode.LogLevel.Warning
					);
				} else {
					this.log(
						`Failed to connect to session: ${summarizeError(err)}`,
						vscode.LogLevel.Error
					);
					throw err;
				}
			}
		}
		this.log(`Connected to session after ${Date.now() - connectStartTime}ms`, vscode.LogLevel.Info);

		if (this._new) {
			// If it's a new session and we got runtime info from starting it,
			// we're ready to go.
			if (runtimeInfo) {
				this.markReady('new session');
			}
		} else if (this._activeSession?.status === Status.Busy) {
			setTimeout(() => {
				// On the next tick, if we're still in the starting state,
				// notify the client that we're busy if we're not already in the
				// busy state. We need to do this on the next tick since the
				// client doesn't start listening for state changes until after
				// `start()` returns.
				//
				// An alternative would be to have the reconnect method return
				// the current state when connecting.
				if (this._runtimeState === positron.RuntimeState.Starting) {
					// If we have an active execution, synthesize a busy message
					// to update the client with the current execution state.
					const activeExecution =
						this._activeSession?.execution_queue.active as JupyterMessage;
					if (activeExecution) {
						const kernelStatus: JupyterKernelStatus = {
							execution_state: 'busy'
						};
						const statusMessage: JupyterMessage = {
							header: {
								msg_id: `status-replay-${createUniqueId()}`,
								session: activeExecution.header.session,
								msg_type: JupyterMessageType.Status,
								username: activeExecution.header.username,
								version: activeExecution.header.version,
								date: new Date().toISOString()
							},
							channel: JupyterChannel.IOPub,
							parent_header: activeExecution.header,
							metadata: {},
							content: kernelStatus,
							buffers: []
						};
						this._messages.onKernelStatus(statusMessage, kernelStatus);
					}
					// Notify client that we're busy
					this.onStateChange(positron.RuntimeState.Busy, 'reconnecting to busy session');
				}
			}, 0);

			// Mark ready when the session becomes idle
			this.waitForIdle().then(() => {
				this.markReady('idle after busy reconnect');
			});
		} else if (runtimeInfo) {
			// If we got runtime info from the kernel when starting the
			// session, we're ready to go.
			this.markReady('reconnecting to idle session');
		}

		// If we don't have runtime info yet, get it now.
		if (!runtimeInfo) {
			runtimeInfo = await this.getKernelInfo();
			this.markReady('idle after getting kernel info');
		}

		return runtimeInfo;
	}

	/**
	 * Requests that the user confirm whether they want to interrupt the
	 * session that is currently busy so that we can reconnect to it.
	 *
	 * @param progress The progress report to update with the status of the
	 *  interrupt request.
	 */
	private requestReconnectInterrupt() {
		// Show a confirmation dialog to the user asking if they want to
		// interrupt the session.
		positron.window.showSimpleModalDialogPrompt(
			vscode.l10n.t('Interrupt {0}', this.dynState.sessionName),
			vscode.l10n.t('Positron is waiting for {0} to complete work; it will reconnect automatically when {1} becomes idle. Do you want to interrupt the active computation in order to reconnect now?', this.runtimeMetadata.languageName, this.runtimeMetadata.languageName),
			vscode.l10n.t('Interrupt'),
			vscode.l10n.t('Wait'),
		).then((result) => {
			if (!result) {
				// A fun feature of the VS Code API is that it takes down
				// progress dialogs after the user invokes the cancellation
				// operation. So if the user chooses to wait, we need to show a
				// new progress dialog to continue waiting for the session to
				// become idle.
				//
				// It does NOT however prevent the original progress callback
				// from running, so this callback differs from the one in
				// `start()` in that it does not mark the session as ready (that
				// will happen in the original callback).
				vscode.window.withProgress({
					location: vscode.ProgressLocation.Notification,
					title: vscode.l10n.t('{0} is busy; continuing to wait for it to become idle.', this.dynState.sessionName),
					cancellable: true,
				}, async (_progress, token) => {
					const disposable = token.onCancellationRequested(() => {
						this.requestReconnectInterrupt();
					});
					try {
						await this.waitForIdle();
					} finally {
						disposable.dispose();
					}
				});
				return;
			}

			// The user chose to interrupt; send the interrupt request to the
			// API. This will send an interrupt request to the kernel's control
			// socket, which will then stop the current execution and
			// (hopefully) return to idle.
			vscode.window.withProgress({
				location: vscode.ProgressLocation.Notification,
				title: vscode.l10n.t('Interrupting {0}', this.dynState.sessionName),
				cancellable: false,
			}, async (_progress, _token) => {
				try {
					await this._api.interruptSession(this.metadata.sessionId);
				} catch (err) {
					// If the interrupt failed, log the error and report it to the
					// user. The session will continue to be busy, so we keep the
					// progress report up.
					this.log(`Failed to interrupt session ${this.metadata.sessionId}: ${summarizeError(err)}`, vscode.LogLevel.Error);
					vscode.window.showErrorMessage(vscode.l10n.t('Failed to interrupt {0}: {1}', this.dynState.sessionName, summarizeError(err)));
				}
			});
		});
	}

	/**
	 * Waits for the session to become idle.
	 *
	 * @returns A promise that resolves when the session is idle. Does not time
	 * out or reject.
	 */
	async waitForIdle(): Promise<void> {
		// If already idle, resolve immediately
		if (this._runtimeState === positron.RuntimeState.Idle) {
			return;
		}
		return new Promise((resolve, _reject) => {
			const listener = this._state.event(async (state) => {
				if (state === positron.RuntimeState.Idle) {
					listener.dispose();
					resolve();
				}
			});
		});
	}

	/**
	 * Fires the ready event.
	 */
	private markReady(reason: string) {
		// Move into the ready state if we're not already there
		if (this._runtimeState !== positron.RuntimeState.Ready) {
			this.onStateChange(positron.RuntimeState.Ready, reason);
		}
	}

	/**
	 * Determines the WebSocket URI for the session based on the API base path
	 * and transport type.
	 *
	 * @returns The websocket URI for the session.
	 */
	async getWebsocketUri(): Promise<string> {
		// @ts-ignore
		const basePath = this._api.basePath;
		let wsUri: string;

		if (this._transport === KallichoreTransport.UnixSocket) {
			// Unix domain socket transport - get socket path from channelsUpgrade API
			this.log(
				`Using Unix domain socket transport, getting socket path for session ${this.metadata.sessionId}`,
				vscode.LogLevel.Debug);
			const channelsResponse = await this._api.channelsUpgrade(this.metadata.sessionId);
			const socketPath = channelsResponse.data;

			// The socket path might be returned with or without the ws+unix:// prefix
			if (socketPath.startsWith('ws+unix://')) {
				// Already a complete WebSocket URI
				wsUri = socketPath;
			} else if (socketPath.startsWith('/')) {
				// Raw socket path, construct WebSocket URI
				wsUri = `ws+unix://${socketPath}:/api/channels/${this.metadata.sessionId}`;
			} else {
				// Fallback: assume it's a relative path from the Unix socket
				const socketMatch = basePath.match(/unix:([^:]+):/);
				if (socketMatch) {
					const baseSocketPath = socketMatch[1];
					wsUri = `ws+unix://${baseSocketPath}:/api/channels/${this.metadata.sessionId}`;
				} else {
					throw new Error(`Cannot extract socket path from base path: ${basePath}`);
				}
			}
		} else if (this._transport === KallichoreTransport.NamedPipe) {
			// Named pipe transport - get pipe name from channelsUpgrade API
			this.log(
				`Using named pipe transport, getting pipe name for session ${this.metadata.sessionId}`,
				vscode.LogLevel.Debug
			);
			const channelsResponse = await this._api.channelsUpgrade(this.metadata.sessionId);
			const pipeName = channelsResponse.data;

			// The pipe name might be returned with or without the ws+npipe:// prefix
			if (pipeName.startsWith('ws+npipe://')) {
				// Already a complete WebSocket URI
				wsUri = pipeName;
			} else if (pipeName.startsWith('\\\\.\\pipe\\') || pipeName.includes('pipe\\')) {
				// Raw pipe name with full path or partial path, construct WebSocket URI
				wsUri = `ws+npipe://${pipeName}:/api/channels/${this.metadata.sessionId}`;
			} else {
				// Fallback: assume it's a relative pipe name from the base pipe
				const pipeMatch = basePath.match(/npipe:([^:]+):/);
				if (pipeMatch) {
					const basePipeName = pipeMatch[1];
					// If the base pipe name doesn't have the full path, construct it
					const fullPipeName = basePipeName.startsWith('\\\\.\\pipe\\') ?
						basePipeName :
						(basePipeName.startsWith('pipe\\') ? `\\\\.\\${basePipeName}` : `\\\\.\\pipe\\${basePipeName}`);
					wsUri = `ws+npipe://${fullPipeName}:/api/channels/${this.metadata.sessionId}`;
				} else {
					throw new Error(`Cannot extract pipe name from base path: ${basePath}`);
				}
			}
		} else {
			// TCP transport - construct WebSocket URI directly from base path
			this.log(`Using TCP transport, constructing WebSocket URI from base path: ${basePath}`, vscode.LogLevel.Debug);
			if (!basePath) {
				throw new Error('API base path is not set for TCP transport');
			}

			// Convert HTTP base path to WebSocket URI
			const wsScheme = basePath.startsWith('https://') ? 'wss://' : 'ws://';
			const baseUrl = basePath.replace(/^https?:\/\//, '').replace(/\/$/, '');
			wsUri = `${wsScheme}${baseUrl}/sessions/${this.metadata.sessionId}/channels`;
		}
		return wsUri;
	}

	/**
	 * Connects or reconnects to the session's websocket.
	 *
	 * @returns A promise that resolves when the websocket is connected.
	 */
	async connect(): Promise<void> {
		// Ensure we are eligible for reconnection. We can't reconnect if
		// another client is connected to the session as it would disconnect the
		// other client.
		if (!this._canConnect) {
			return Promise.reject(new Error('This session cannot be reconnected.'));
		}

		// `start()` can reconnect an exited session through `connect()` without
		// calling `restart()`. Replace the cancelled barrier so sends wait for
		// this connection and `onopen` can release them.
		if (this._connected.isCancelled()) {
			this._connected = new Barrier();
		}

		// Get the WebSocket URI for the session. This will throw an error if
		// the URI cannot be determined.
		const wsUri = await this.getWebsocketUri();

		return new Promise((resolve, reject) => {
			// Ensure websocket is closed if it's open
			if (this._socket) {
				this._socket.close();
			}

			this.log(`Connecting to session WebSocket via ${wsUri}`, vscode.LogLevel.Info);

			// Get the bearer token from the API for WebSocket authentication
			// @ts-ignore
			const headers = this._api.configuration?.baseOptions?.headers;
			if (!headers) {
				this.log(`Warning: No Bearer token found for WebSocket authentication`, vscode.LogLevel.Warning);
			}

			this._socket = new SocketSession(wsUri, this.metadata.sessionId, this._consoleChannel, headers);
			this._disposables.push(this._socket);

			// Handle websocket events
			this._socket.ws.onopen = () => {
				this.log(`Connected to websocket ${wsUri}.`, vscode.LogLevel.Debug);
				// Open the connected barrier so that we can start sending messages
				this._connected.open();

				// If we had previously disconnected, this is a reconnection;
				// notify listeners that the connection has been re-established.
				if (this._hasDisconnected) {
					this._hasDisconnected = false;
					this._onDidReconnect.fire();
				}

				resolve();
			};

			this._socket.ws.onerror = (err) => {
				const errorText = summarizeError(err.error);
				this.log(`Websocket error: ${errorText}`, vscode.LogLevel.Error);
				if (this._connected.isOpen()) {
					// If the error happened after the connection was established,
					// the connection was lost. Close the connected barrier and
					// show an error.
					this.closeConnectedBarrier();
					vscode.window.showErrorMessage(vscode.l10n.t('Lost connection to {0} ({1}): {2}', this.dynState.sessionName, this.metadata.sessionId, errorText));
				} else {
					// The connection never established; reject the promise and
					// let the caller handle it.
					reject(err.error);
				}
			};

			this._socket.ws.onclose = (evt) => {
				this.log(`Websocket closed with kernel in status ${this._runtimeState} (code ${evt.code}${evt.reason ? `: ${evt.reason}` : ''})`, vscode.LogLevel.Info);

				// Only fire the disconnected event if we are eligible to
				// reconnect
				if (this._canConnect) {
					// A suspended session has no kernel to lose, as when the
					// supervisor restarts while it is suspended.
					const disconnectEvent: DisconnectedEvent = {
						reason: this._runtimeState === positron.RuntimeState.Exited ||
							this._runtimeState === positron.RuntimeState.Suspended ?
							DisconnectReason.Exit : DisconnectReason.Unknown,
						state: this._runtimeState,
					};
					this.disconnected.fire(disconnectEvent);
					this._hasDisconnected = true;
					this._onDidDisconnect.fire();
				}

				// When the socket is closed, reset the connected barrier and
				// clear the websocket instance.
				this.closeConnectedBarrier();
				this._socket = undefined;
			};

			// Main handler for incoming messages
			this._socket.ws.onmessage = (msg: any) => {
				try {
					const data = JSON.parse(msg.data.toString());
					this.handleMessage(data);
				} catch (err) {
					this.log(`Could not parse message: ${err}`, vscode.LogLevel.Error);
				}
			};
		});
	}

	/**
	 * Interrupt a running kernel.
	 *
	 * @returns A promise that resolves when the kernel interrupt request has
	 * been sent. Note that the kernel may not be interrupted immediately.
	 */
	async interrupt(): Promise<void> {
		// Abort any pending unprocessed (Flow 2) completeness checks first; each
		// abort makes the corresponding execute() reject with a cancellation
		// error. Capture the count before clearing so we can decide whether the
		// HTTP interrupt is still needed.
		const pendingUnprocessedCount = this._pendingUnprocessedExecutions.size;
		if (pendingUnprocessedCount > 0) {
			for (const abort of Array.from(this._pendingUnprocessedExecutions.values())) {
				abort();
			}
			this._pendingUnprocessedExecutions.clear();
		}

		// If we only had pending completeness checks to abort and the kernel is
		// not currently busy, there is nothing running to interrupt; skip the
		// HTTP interrupt (and the Interrupting state transition).
		const kernelBusy = this._runtimeState === positron.RuntimeState.Busy;
		if (!shouldSendKernelInterrupt(kernelBusy, pendingUnprocessedCount)) {
			return;
		}

		// Mark the session as interrupting
		this.onStateChange(positron.RuntimeState.Interrupting, 'interrupting kernel');

		// Clear current input request if any
		this._activeBackendRequestHeader = null;

		try {
			await this._api.interruptSession(this.metadata.sessionId);
		} catch (err) {
			if (isAxiosError(err)) {
				throw new Error(summarizeAxiosError(err));
			}
			throw err;
		}
	}

	getDynState(): Thenable<positron.LanguageRuntimeDynState> {
		return Promise.resolve(this.dynState);
	}

	/**
	 * Performs a restart of the kernel. Kallichore handles the mechanics of
	 * stopping the process and starting a new one; we just need to listen for
	 * the events and update our state.
	 */
	async restart(workingDirectory?: string): Promise<void> {
		// Remember that we're restarting so that when the exit event arrives,
		// we can label it as such. A suspended session has no process to exit;
		// restarting it discards its saved state.
		if (this._runtimeState !== positron.RuntimeState.Suspended) {
			this._exitReason = positron.RuntimeExitReason.Restart;
		}

		// Perform the restart
		this._restarting = true;

		// A cancelled barrier cannot be reopened. Replace it so sends wait for
		// the replacement kernel's connection instead of failing on the old exit.
		if (this._connected.isCancelled()) {
			this._connected = new Barrier();
		}

		try {
			// Build the set of environment variables to pass to the kernel.
			// This is done on every restart so that changes to extension
			// environment contributions can be respected.
			const requestedEnv = await this.collectEnvVarActions(true);

			// Create the restart request
			const restart: RestartSession = {
				// Supply working directory if provided
				working_directory: workingDirectory,
				env: requestedEnv.map(toVarAction),
			};
			this._failedLaunchSession = undefined;
			if (this._launchRequest) {
				this._launchRequest = {
					...this._launchRequest,
					workingDirectory: workingDirectory ?? this._launchRequest.workingDirectory,
					requestedEnv,
				};
			}
			await this._api.restartSession(this.metadata.sessionId, restart);

			// After a window reload a suspended session has no websocket yet.
			if (!this._socket) {
				await this.connect();
			}

			// Mark ready after a successful restart
			this.markReady('restart complete');
		} catch (err) {
			if (isAxiosError(err)) {
				let message = summarizeAxiosError(err);
				// A 500 means the replacement kernel failed to start.
				if (err.status === 500 && await this.logLaunchDetails(true)) {
					message += `\n\n${this.launchDetailsPointer()}`;
				}
				throw new Error(message);
			} else {
				throw err;
			}
		}
	}

	/**
	 * Performs a shutdown of the kernel.
	 *
	 * @param exitReason The reason for the shutdown
	 */
	async shutdown(exitReason: positron.RuntimeExitReason): Promise<void> {
		// A suspended session has no process; shutting it down deletes its saved state.
		if (this._runtimeState === positron.RuntimeState.Suspended) {
			await this._api.deleteSession(this.metadata.sessionId);
			this.markExited(0, exitReason);
			return;
		}
		this._exitReason = exitReason;
		const restarting = exitReason === positron.RuntimeExitReason.Restart;
		const shutdownRequest = new ShutdownRequest(restarting);
		await this.sendRequest(shutdownRequest);
	}

	/**
	 * Forces the kernel to quit immediately.
	 */
	async forceQuit(): Promise<void> {
		// A suspended session has no process to kill.
		if (this._runtimeState === positron.RuntimeState.Suspended) {
			return this.shutdown(positron.RuntimeExitReason.ForcedQuit);
		}
		// Preserve `Restart` while force-quitting a restarting kernel.
		// `onExited()` must retain its websocket for the supervisor's replacement,
		// even if `Starting` has cleared `_restarting`.
		const previousReason = this._exitReason;
		try {
			if (previousReason !== positron.RuntimeExitReason.Restart) {
				this._exitReason = positron.RuntimeExitReason.ForcedQuit;
			}
			await this._api.killSession(this.metadata.sessionId);
		} catch (err) {
			this._exitReason = previousReason;
			throw err;
		}
	}

	/**
	 * Shows the profile output for this kernel, if any.
	 */
	async showProfile?(): Promise<void> {
		this._profileChannel?.show();
	}

	/**
	 * Clean up the session.
	 */
	dispose() {
		// Close the websocket if it's open
		if (this._socket) {
			this._socket.close();
		}

		// Reject pending work without firing an exit event, since the kernel may
		// still be running. Prevent reconnection so `connect()` cannot replace
		// the cancelled barrier and allow sends on a disposed session.
		this._canConnect = false;
		this._connected.cancel(new Error(
			`Cannot send message to session ${this.metadata.sessionId}: the session was disposed`
		));
		this.releaseKernelConsumers('Session disposed');

		// Close the log streamer, the websocket, and any other disposables
		this._disposables.forEach(d => d.dispose());
		this._disposables = [];
	}

	/**
	 * Disconnect the session
	 */
	public disconnect() {
		this._socket?.ws.close();
	}

	/**
	 * Main entry point for handling messages delivered over the websocket from
	 * the Kallichore server.
	 *
	 * @param data The message payload
	 */
	handleMessage(data: any) {
		if (!data.kind) {
			this.log(`Kallichore session ${this.metadata.sessionId} message has no kind: ${JSON.stringify(data)}`, vscode.LogLevel.Warning);
			return;
		}
		switch (data.kind) {
			case 'kernel':
				this.handleKernelMessage(data);
				break;
			case 'jupyter':
				this.handleJupyterMessage(data);
				break;
		}
	}

	/**
	 * Handles kernel-level messages sent from the Kallichore server.
	 *
	 * @param data The message payload
	 */
	handleKernelMessage(data: any) {
		this.log(`<<< RECV [kernel]: ${JSON.stringify(data)}`, vscode.LogLevel.Debug);
		if (data.hasOwnProperty('status')) {
			// Extract the new status
			const status = data.status.status;

			// Check to see if the status is a valid runtime state
			if (Object.values(positron.RuntimeState).includes(status)) {
				// The 'starting' state typically follows 'uninitialized' (new
				// session) or 'exited' (a restart). We can ignore the message
				// in other cases as we've already broadcasted the state change
				// to the client.
				if (status === positron.RuntimeState.Starting &&
					this._runtimeState !== positron.RuntimeState.Uninitialized &&
					this._runtimeState !== positron.RuntimeState.Exited &&
					this._runtimeState !== positron.RuntimeState.Suspended) {
					this.log(`Ignoring 'starting' state message; already in state '${this._runtimeState}'`, vscode.LogLevel.Trace);
					return;
				}
				// Same deal for 'ready' state; if we've already broadcasted the
				// 'idle' state, ignore it.
				if (status === positron.RuntimeState.Ready &&
					this._runtimeState === positron.RuntimeState.Idle) {
					this.log(`Ignoring 'ready' state message; already in state '${this._runtimeState}'`, vscode.LogLevel.Trace);
					return;
				}
				this.onStateChange(status, data.status.reason);
				if (status === positron.RuntimeState.Suspended) {
					this.onSuspended();
				}
			} else {
				this.log(`Unknown state: ${status}`);
			}
		} else if (data.hasOwnProperty('output')) {
			const output = data as KernelOutputMessage;
			this._kernelChannel.append(output.output[1]);
		} else if (data.hasOwnProperty('resourceUsage')) {
			const resourceUsage = data.resourceUsage as positron.RuntimeResourceUsage;

			// Supplement with the kernel's OS process ID so the memory
			// usage service can exclude it from the Positron process tree.
			if (this._processId) {
				resourceUsage.process_id = this._processId;
			} else if (!this._fetchingProcessId) {
				// For new sessions, fetch the PID lazily from Kallichore.
				// Guard with an in-flight flag to avoid flooding the API
				// when resourceUsage events arrive faster than the fetch.
				this._fetchingProcessId = true;
				this._api.getSession(this.metadata.sessionId).then(result => {
					if (result.data.process_id) {
						this._processId = result.data.process_id;
					}
				}).catch(() => { /* ignore; will retry on next message */ })
					.finally(() => { this._fetchingProcessId = false; });
			}

			this._resourceUsage.fire(resourceUsage);
		} else if (data.hasOwnProperty('clientDisconnected')) {
			// Log the disconnection and close the socket
			this._kernelChannel.append(`Client disconnected: ${data.clientDisconnected}`);
			this.disconnect();

			// Treat the runtime as exited
			const disconnectEvent: DisconnectedEvent = {
				reason: DisconnectReason.Transferred,
				state: this._runtimeState,
			};
			this.disconnected.fire(disconnectEvent);
			this._hasDisconnected = true;
			this._onDidDisconnect.fire();
			this.onStateChange(positron.RuntimeState.Exited, data.clientDisconnected);

			const exitEvent: positron.LanguageRuntimeExit = {
				exit_code: 0,
				reason: positron.RuntimeExitReason.Transferred,
				runtime_name: this.runtimeMetadata.runtimeName,
				session_name: this.dynState.sessionName,
				message: ''
			};
			this._exit.fire(exitEvent);

			// Additional guard to ensure we don't try to reconnect
			this._canConnect = false;

			// A transferred session cannot reconnect from this client. Reject
			// sends that would otherwise wait indefinitely for a connection.
			this._connected.cancel(new Error(
				`Cannot send message to session ${this.metadata.sessionId}: it was transferred to another client`
			));
		} else if (data.hasOwnProperty('exited')) {
			this.onExited(data.exited);
		} else if (data.hasOwnProperty('executionRequested')) {
			const requested = data as KernelExecutionRequestedMessage;
			this._messages.onExecutionRequested(requested.executionRequested);
		} else if (data.hasOwnProperty('suspendProgress')) {
			this._suspendProgress.fire(data.suspendProgress);
		} else if (data.hasOwnProperty('suspendFailed')) {
			const failure = data.suspendFailed as { error: string; blockers: Blocker[] };
			const detail = failure.blockers.length ? describeBlockers(failure.blockers) : failure.error;
			this._suspendOutcome?.reject(unserializableError(failure.blockers) ?? new Error(
				vscode.l10n.t('{0} was not suspended: {1}', this.dynState.sessionName, detail)));
			this._suspendOutcome = undefined;
		} else if (data.hasOwnProperty('restoreProgress')) {
			this._restoreProgress.fire(data.restoreProgress);
		}
	}

	/**
	 * Handles the kernel saving its state and exiting.
	 */
	private onSuspended() {
		this._suspendOutcome?.resolve();
		this._suspendOutcome = undefined;
		this.releaseKernelConsumers('Kernel suspended');
	}

	updateSessionName(sessionName: string): void {
		// Update the dynamic state with the new values
		this.dynState.sessionName = sessionName;
	}

	/**
	 * Gets the current runtime state of the kernel.
	 */
	get runtimeState(): positron.RuntimeState {
		return this._runtimeState;
	}

	/**
	 * Synchronously gets the current runtime state of the session.
	 *
	 * @returns The session's current runtime state.
	 */
	getRuntimeState(): positron.RuntimeState {
		return this._runtimeState;
	}

	/**
	 * Gets the runtime information for the kernel, if available.
	 */
	get runtimeInfo(): positron.LanguageRuntimeInfo | undefined {
		return this._runtimeInfo;
	}

	/**
	 * Writes the command and environment used to launch the kernel to the
	 * session's log channel. Environment values are hidden unless known to be
	 * safe, and the command line is redacted. Called when the kernel fails to
	 * start.
	 *
	 * @param askSupervisor Whether to ask the supervisor for the environment
	 *  it resolved for the kernel. Pass false when it may be unreachable.
	 * @returns Whether anything was written.
	 */
	private async logLaunchDetails(askSupervisor: boolean): Promise<boolean> {
		let supervisorSession: ActiveSession | undefined;
		if (askSupervisor) {
			try {
				const result = await withTimeout(
					this._api.getSession(this.metadata.sessionId),
					LAUNCH_DETAILS_TIMEOUT_MS,
					`Timed out after ${LAUNCH_DETAILS_TIMEOUT_MS}ms`);
				supervisorSession = result.data;
				this._failedLaunchSession = supervisorSession;
			} catch (err) {
				this.log(`Could not get the kernel's environment from the supervisor: ${summarizeError(err)}`,
					vscode.LogLevel.Warning);
			}
		}

		const request = this._launchRequest;
		if (!request && !supervisorSession) {
			return false;
		}

		const details = formatLaunchDetails({
			argv: request?.argv ?? supervisorSession?.argv ?? [],
			workingDirectory: request?.workingDirectory ?? supervisorSession?.working_directory ?? '',
			startupEnvironment: request?.startupEnvironment ?? StartupEnvironment.None,
			startupCommand: request?.startupCommand,
			requestedEnv: request?.requestedEnv ?? [],
			resolvedEnv: supervisorSession?.initial_env,
		});

		// Write to the channel directly: `log()` truncates long messages, and
		// the environment alone is usually longer than its limit.
		this._consoleChannel.info(
			`Launch details for ${this.dynState.sessionName} ` +
			`(values not known to be safe are shown as <set>; review before sharing):\n${details}`);
		return true;
	}

	/**
	 * Returns a line for a startup failure message that tells the user where
	 * the launch details were logged.
	 */
	private launchDetailsPointer(): string {
		return vscode.l10n.t(
			'The command and environment used to start the kernel are in the {0} output channel, under "Launch details".',
			`${this.runtimeMetadata.languageName} Supervisor`);
	}

	/**
	 * Gets the parameters the kernel was launched with. Environment values
	 * are redacted, so the result is for display only; don't use it to
	 * launch anything.
	 */
	getLaunchInfo(): positron.LanguageRuntimeLaunchInfo | undefined {
		// For newly created sessions, use the original kernel spec which has
		// the most complete information.
		if (this._kernelSpec) {
			const env: Record<string, string> = {};
			if (this._kernelSpec.env) {
				for (const [key, value] of Object.entries(this._kernelSpec.env)) {
					if (typeof value === 'string') {
						env[key] = value;
					}
				}
			}

			// If the kernel failed to start, the supervisor has told us the
			// environment it actually gave the kernel; show that instead.
			const failedEnv = this._failedLaunchSession?.initial_env;
			const launchEnv = failedEnv && Object.keys(failedEnv).length > 0 ?
				failedEnv : { ...env, ...this._definitionEnv };
			return {
				argv: this._kernelSpec.argv.map(redactText),
				env: redactEnv(launchEnv),
				startupCommand: this._kernelSpec.startup_command &&
					redactText(this._kernelSpec.startup_command),
				interruptMode: this._kernelSpec.interrupt_mode,
				protocolVersion: this._kernelSpec.kernel_protocol_version,
			};
		}

		// For restored sessions, fall back to the ActiveSession data from
		// Kallichore. This has argv, initial_env, and interrupt_mode but
		// not startup_command or protocol_version.
		if (this._activeSession) {
			return {
				argv: this._activeSession.argv.map(redactText),
				env: redactEnv(this._activeSession.initial_env ?? {}),
				interruptMode: this._activeSession.interrupt_mode,
			};
		}

		return undefined;
	}

	/**
	 * Preserve closed barriers so existing waiters remain reachable by
	 * `open()` and `cancel()`.
	 *
	 * Preserve cancelled barriers so sends still reject if the socket's
	 * `onclose()` runs after `onExited()`. Only `connect()` and `restart()`
	 * replace a cancelled barrier.
	 */
	private closeConnectedBarrier() {
		if (this._connected.isOpen()) {
			this._connected = new Barrier();
		}
	}

	/**
	 * Processs and emit a state change.
	 *
	 * @param newState The new kernel state
	 * @param reason The reason for the state change
	 */
	private onStateChange(newState: positron.RuntimeState, reason: string) {
		if (newState === positron.RuntimeState.Ready) {
			// We're ready now!
			this.log(`Kernel is ready.`);
		}
		this.log(`State: ${this._runtimeState} => ${newState} (${reason})`, vscode.LogLevel.Debug);
		if (newState === positron.RuntimeState.Offline) {
			this.closeConnectedBarrier();
		}
		if (this._runtimeState === positron.RuntimeState.Offline &&
			newState !== positron.RuntimeState.Exited &&
			newState !== positron.RuntimeState.Offline) {
			// The kernel was offline but is back online; open the connected
			// barrier
			this.log(`The kernel is back online.`, vscode.LogLevel.Info);
			this._connected.open();
		}
		if (newState === positron.RuntimeState.Suspended) {
			// No kernel receives messages while suspended. Reject sends, such
			// as `startPositronLsp()`, that would otherwise wait indefinitely.
			this._connected.cancel(new Error(
				`Cannot send message to session ${this.metadata.sessionId}: the session is suspended`
			));
		} else if (this._runtimeState === positron.RuntimeState.Suspended && this._socket) {
			// The websocket outlives the suspended kernel, so `connect()` will
			// not run to replace the cancelled barrier.
			this._connected = new Barrier();
			this._connected.open();
		}
		if (newState === positron.RuntimeState.Starting) {
			if (this._restarting) {
				this.log(`The kernel has started up after a restart.`, vscode.LogLevel.Info);
				this._restarting = false;
			}
		}

		// Fire an event if the state has changed.
		if (this._runtimeState !== newState) {
			this._runtimeState = newState;
			this._state.fire(newState);
		}
	}

	/**
	 * Marks the kernel as exited.
	 *
	 * @param exitCode The exit code
	 * @param reason The reason for the exit
	 */
	markExited(exitCode: number, reason: positron.RuntimeExitReason) {
		this._exitReason = reason;
		this.onStateChange(positron.RuntimeState.Exited, 'kernel exited with code ' + exitCode);
		this.onExited(exitCode);
	}

	/**
	 * Marks the kernel as offline.
	 *
	 * @param reason The reason for the kernel going offline
	 */
	markOffline(reason: string) {
		this.onStateChange(positron.RuntimeState.Offline, reason);
	}

	private onExited(exitCode: number) {
		// `_restarting` is cleared as soon as the replacement kernel reports that
		// it's starting, which can happen before this exit arrives. The exit
		// reason isn't affected by that ordering, so check it too; otherwise we
		// tear down the websocket the replacement kernel is already using.
		const restarting = this._restarting ||
			this._exitReason === positron.RuntimeExitReason.Restart;

		if (restarting) {
			// If we're restarting, wait for the kernel to start up again
			this.log(`Kernel exited with code ${exitCode}; waiting for restart to finish.`, vscode.LogLevel.Info);
		} else {
			// If we aren't going to be starting up again, clean up the session
			// websocket
			this.log(`Kernel exited with code ${exitCode}; cleaning up.`, vscode.LogLevel.Info);
			this._socket?.close();
			this._socket = undefined;

			// Without a restart, no connection will release waiting sends.
			// Reject them so `startPositronLsp()` cannot block an R session's
			// services queue and later LSP activations.
			this._connected.cancel(new Error(
				`Cannot send message to session ${this.metadata.sessionId}: the kernel has exited`
			));
		}

		this.releaseKernelConsumers('Kernel exited');

		this._suspendOutcome?.reject(new Error(
			vscode.l10n.t('{0} exited while it was being suspended.', this.dynState.sessionName)));
		this._suspendOutcome = undefined;

		// If we don't know the exit reason and there's a nonzero exit code,
		// consider this exit to be due to an error.
		if (this._exitReason === positron.RuntimeExitReason.Unknown && exitCode !== 0) {
			this._exitReason = positron.RuntimeExitReason.Error;
		}

		// Create and fire the exit event.
		const event: positron.LanguageRuntimeExit = {
			runtime_name: this.runtimeMetadata.runtimeName,
			session_name: this.dynState.sessionName,
			exit_code: exitCode,
			reason: this._exitReason,
			message: ''
		};
		this._exit.fire(event);

		// We have now consumed the exit reason; restore it to its default
		this._exitReason = positron.RuntimeExitReason.Unknown;
	}

	/**
		* Release pending consumers on both exit and disposal. `deleteSession()`
		* can dispose a runtime that never exits and could leave e.g.
		* `startPositronLsp()` waiting for a reply.
	 */
	private releaseKernelConsumers(reason: string) {
		// All clients are now closed
		this._clients.clear();

		// Close all raw comms
		for (const [comm, tx] of this._comms.values()) {
			// Don't dispose of comm, this resource is owned by caller of `createComm()`.
			comm.close();
			tx.dispose();
		}
		this._comms.clear();

		// Clear any starting comms
		this._startingComms.forEach((promise) => {
			promise.reject(new Error(reason));
		});
		this._startingComms.clear();


		this._pendingRequests.forEach((req) => {
			req.reject(new Error(reason));
		});
		this._pendingRequests.clear();
		this._pendingUiCommRequests.forEach((req) => {
			req.promise.reject(new Error(reason));
		});
		this._pendingUiCommRequests = [];
	}

	/**
	 * Gets the kernel's information, using the `kernel_info` request.
	 *
	 * @returns The kernel's information
	 */
	async getKernelInfo(): Promise<positron.LanguageRuntimeInfo> {
		// Send the info request to the kernel; note that this waits for the
		// kernel to be connected.
		const request = new KernelInfoRequest();
		const reply = await this.sendRequest(request);
		return this.runtimeInfoFromKernelInfo(reply);
	}

	/**
	 * Translates a kernel info reply into a runtime info object and updates the
	 * dynamic state.
	 *
	 * @param reply The Jupyter kernel info reply
	 * @returns The Positron runtime info object
	 */
	private runtimeInfoFromKernelInfo(reply: KernelInfoReply) {
		// Read the input and continuation prompts
		const input_prompt = reply.language_info.positron?.input_prompt;
		const continuation_prompt = reply.language_info.positron?.continuation_prompt;

		// Populate the initial dynamic state with the input and continuation
		// prompts
		if (input_prompt && !this.dynState.inputPrompt) {
			this.dynState.inputPrompt = input_prompt;
		}
		if (continuation_prompt && !this.dynState.continuationPrompt) {
			this.dynState.continuationPrompt = continuation_prompt;
		}

		// Translate the kernel info into a runtime info object
		this._runtimeInfo = {
			banner: reply.banner,
			implementation_version: reply.implementation_version,
			language_version: reply.language_info.version,
			supported_features: reply.supported_features,
			input_prompt,
			continuation_prompt,
			build_version: reply.language_info.positron?.build_version,
			commit: reply.language_info.positron?.commit,
		};

		return this._runtimeInfo;
	}

	/**
	 * Main entry point for handling Jupyter messages delivered over the
	 * websocket from the Kallichore server.
	 *
	 * @param data The message payload
	 */
	async handleJupyterMessage(data: any) {
		// Deserialize the message buffers from base64, if any
		if (data.buffers?.length > 0) {
			data.buffers = data.buffers.map((b: string) => {
				return Buffer.from(b, 'base64');
			});
		}

		// Cast the data to a Jupyter message
		const msg = data as JupyterMessage;

		// Log the message
		this.log(`<<< RECV ${msg.header.msg_type} [${msg.channel}]: ${JSON.stringify(msg.content)}`, vscode.LogLevel.Debug);

		// Check to see if the message is a reply to a request; if it is,
		// resolve the associated promise and remove it from the pending
		// requests map
		if (msg.parent_header && msg.parent_header.msg_id) {
			const request = this._pendingRequests.get(msg.parent_header.msg_id);
			if (request) {
				if (request.replyType === msg.header.msg_type) {
					request.resolve(msg.content);
					this._pendingRequests.delete(msg.parent_header.msg_id);

					// If this is a reply for an unmanaged comm, return early.
					// The comm socket gets the response via the now resolved request
					// promise.
					if (msg.header.msg_type === 'comm_msg') {
						const commMsg = msg.content as JupyterCommMsg;
						if (this._comms.has(commMsg.comm_id)) {
							return;
						}
					}
				}
			}
		}

		// Special handling for stdin messages, which have reversed control flow
		if (msg.channel === JupyterChannel.Stdin) {
			switch (msg.header.msg_type) {
				// If this is an input request, save the header so we can can
				// line it up with the client's response.
				case JupyterMessageType.InputRequest:
					this._activeBackendRequestHeader = msg.header;
					break;
				case JupyterMessageType.RpcRequest: {
					try {
						await this.onCommRequest(msg);
						this.log(`Handled comm request: ${JSON.stringify(msg.content)}`, vscode.LogLevel.Debug);
					} catch (err) {
						this.log(`Failed to handle comm request: ${JSON.stringify(err)}`, vscode.LogLevel.Error);
					}
					break;
				}
			}
		}

		// Handle comms that are not managed by Positron first
		switch (msg.header.msg_type) {
			case 'comm_close': {
				const closeMsg = msg.content as JupyterCommClose;
				const commHandle = this._comms.get(closeMsg.comm_id);

				if (commHandle) {
					// Delete first, this prevents the channel disposable from sending a
					// `comm_close` back
					this._comms.delete(closeMsg.comm_id);

					const [comm, _] = commHandle;
					comm.close();
					return;
				}

				break;
			}

			case 'comm_msg': {
				const commMsg = msg.content as JupyterCommMsg;
				const commHandle = this._comms.get(commMsg.comm_id);

				if (commHandle) {
					const [_, tx] = commHandle;
					const rpcMsg = commMsg.data as CommRpcMessage;

					if (rpcMsg.id) {
						tx.send(new CommBackendRequest(this, commMsg.comm_id, rpcMsg));
					} else {
						tx.send({ kind: 'notification', method: rpcMsg.method, params: rpcMsg.params });
					}

					return;
				}

				break;
			}
		}

		// TODO: Make LSP comms unmanaged and remove this branch
		if (msg.header.msg_type === 'comm_msg') {
			const commMsg = msg.content as JupyterCommMsg;
			// If this is a `server_started` message, resolve the promise that
			// was created when the comm was started.
			if (commMsg.data.msg_type === 'server_started') {
				// TODO: Could be more type-safe
				const serverStarted = commMsg.data.content as any;
				const startingPromise = this._startingComms.get(commMsg.comm_id);
				if (startingPromise) {
					startingPromise.resolve(serverStarted.port);
					this._startingComms.delete(commMsg.comm_id);
				}
			}
		}

		// Translate the Jupyter message to a LanguageRuntimeMessage and emit it
		this._messages.emitJupyter(msg);
	}

	/**
	 * Part of a reverse request from the UI comm. These requests are fulfilled
	 * by Positron and the results sent back to the kernel.
	 *
	 * @param msg The message payload
	 */
	async onCommRequest(msg: JupyterMessage): Promise<void> {
		const request = msg.content as JupyterCommRequest;

		// Get the response from Positron
		const response = await positron.methods.call(request.method, request.params,
			{ sessionId: this.metadata.sessionId, parentId: msg.parent_header?.msg_id });

		// Send the response back to the kernel
		const reply = new RpcReplyCommand(msg.header, response);
		return this.sendCommand(reply);
	}

	/**
	 * Sends an RPC request to the kernel and waits for a response.
	 *
	 * @param request The request to send
	 * @returns The response from the kernel
	 */
	async sendRequest<T>(request: JupyterRequest<any, T>): Promise<T> {
		// Ensure we're connected before sending the request; if requests are
		// sent before the connection is established, they'll fail
		await this._connected.wait();

		// Add the request to the pending requests map so we can match up the
		// reply when it arrives
		this._pendingRequests.set(request.msgId, request);

		// Send the request over the websocket
		return request.sendRpc(this._socket!);
	}

	/**
	 * Send a command to the kernel. Does not wait for a response.
	 *
	 * @param command The command to send
	 */
	async sendCommand<T>(command: JupyterCommand<T>): Promise<void> {
		// Ensure we're connected before sending the command
		await this._connected.wait();

		// Send the command over the websocket
		return command.sendCommand(this._socket!);
	}

	/**
	 * Begins streaming a log file to the kernel channel.
	 *
	 * @param logFile The path to the log file to stream
	 */
	private async streamLogFile(logFile: string) {
		const logStreamer = new LogStreamer(this._kernelChannel, logFile, this.runtimeMetadata.languageName);
		this._kernelChannel.appendLine(`Streaming kernel log file: ${logFile}`);
		this._disposables.push(logStreamer);
		this._kernelLogFile = logFile;
		return logStreamer.watch();
	}

	/**
	 * Begins streaming a profile file to the kernel channel.
	 *
	 * @param profileFilePath The path to the profile file to stream
	 */
	private async streamProfileFile(profileFilePath: string) {

		this._profileChannel = positron.window.createRawLogOutputChannel(
			this.metadata.notebookUri ?
				`Notebook: Profiler ${path.basename(this.metadata.notebookUri.path)} (${this.runtimeMetadata.runtimeName})` :
				`Positron ${this.runtimeMetadata.languageName} Profiler`);

		this.log('Streaming profile file: ' + profileFilePath, vscode.LogLevel.Debug);

		const profileStreamer = new LogStreamer(this._profileChannel, profileFilePath);
		this._disposables.push(profileStreamer);

		await profileStreamer.watch();
	}

	/**
	 * Emits a message to the the log channel
	 *
	 * @param msg The message to log
	 */
	public log(msg: string, logLevel?: vscode.LogLevel) {
		// Ensure message isn't over the maximum length
		if (msg.length > 2048) {
			msg = msg.substring(0, 2048) + '... (truncated)';
		}

		switch (logLevel) {
			case vscode.LogLevel.Error:
				this._consoleChannel.error(msg);
				break;
			case vscode.LogLevel.Warning:
				this._consoleChannel.warn(msg);
				break;
			case vscode.LogLevel.Info:
				this._consoleChannel.info(msg);
				break;
			case vscode.LogLevel.Debug:
				this._consoleChannel.debug(msg);
				break;
			case vscode.LogLevel.Trace:
				this._consoleChannel.trace(msg);
				break;
			default:
				this._consoleChannel.appendLine(msg);
		}
	}

	/**
	 * Sends any pending messages to the UI comm.
	 *
	 * @param uiCommId The ID of the UI comm to send the messages to
	 */
	private async sendPendingUiCommRequests(uiCommId: string) {
		// No work to do if there are no pending requests
		if (this._pendingUiCommRequests.length === 0) {
			return;
		}

		// Move the pending requests to a local variable so we can clear the
		// pending list and send the requests without worrying about reentrancy.
		const pendingRequests = this._pendingUiCommRequests;
		this._pendingUiCommRequests = [];

		// Wait for the kernel to be idle before sending any pending UI comm
		// requests.
		await this.waitForIdle();

		const count = pendingRequests.length;
		for (let i = 0; i < pendingRequests.length; i++) {
			const req = pendingRequests[i];
			this.log(`Sending queued UI comm request '${req.method}' (${i + 1} of ${count})`, vscode.LogLevel.Debug);
			try {
				await this.performUiCommRequest(req, uiCommId);
			} catch (err) {
				this.log(`Failed to perform queued request '${req.method}': ${err}`, vscode.LogLevel.Error);
			}
		}
	}
}
