/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as positron from 'positron';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { BlockedAction, ClientHeartbeat, DefaultApi, ServerConfiguration, ServerStatus, Status } from './kcclient/api';
import { PositronSupervisorApi, JupyterKernelExtra, JupyterKernelSpec, JupyterLanguageRuntimeSession } from './positron-supervisor';
import { DisconnectedEvent, DisconnectReason, isSuspendedHere, KallichoreSession, suspendRequestError } from './KallichoreSession';
import { KallichoreSuspendStore } from './KallichoreSuspendStore';
import { expandPath, RelocateChoice, SuspendLocation } from './suspendLocation';
import { Barrier, PromiseHandles, withTimeout } from './async';
import { LogStreamer } from './LogStreamer';
import { createUniqueId, summarizeError, summarizeAxiosError } from './util';
import { isAxiosError } from 'axios';
import { KallichoreServerState } from './ServerState.js';
import { KallichoreApiInstance, KallichoreTransport } from './KallichoreApiInstance.js';
import { KallichoreInstances } from './KallichoreInstances.js';
import { DefinitionTerminalEnvironment, getModuleInitScript, InterpreterDefinition, InterpreterEnvironmentSetup, resolveDefinitionEnv } from './interpreterDefinition';
import { DapComm } from './DapComm';
import { HandshakeSocket } from './HandshakeSocket.js';
import { describeServerOutput, findTerminalPathOverride, terminalEnvSetting } from './serverOutput.js';
import { McpChannelTarget, McpFrontend, loadMcpState, mcpFeatureEnabled, saveMcpState } from './McpFrontend.js';
import { CONFIGURE_AGENT_COMMAND, SHOW_CONNECTION_DETAILS_COMMAND, configureAgent, onMcpRegistered, promptToEnable, removeConfiguredAgents, showConnectionDetails } from './McpAgentConfig.js';
import { MCP_DEFINITION_PROVIDER_ID, McpServerDefinitions } from './McpServerDefinitions.js';
import { MCP_ENV_VARS } from './mcpConnection.js';
import { McpClientsStatusBar, SHOW_CONNECTED_AGENTS_COMMAND, showConnectedAgents } from './McpClientsStatusBar.js';

/**
 * The environment variable naming a handshake-broker socket. In web/server
 * mode, `server-main.ts` launches kcserver at server startup, receives its
 * connection details over a handshake socket, and re-serves those details to
 * each window's extension host over the same socket. The socket path/pipe name
 * is published here; the bearer token itself never crosses the env boundary.
 */
const HANDSHAKE_SOCKET_ENV_VAR = 'POSITRON_SUPERVISOR_HANDSHAKE_SOCKET';

export const KALLICHORE_STATE_KEY = 'positron-supervisor.v2';

/**
 * Determines if a base path is using a domain socket transport
 * @param basePath The base path to check
 * @returns True if the base path uses a domain socket
 */
function isDomainSocketPath(basePath: string): boolean {
	return basePath.includes('unix:');
}

/**
 * Determines if a base path is using a named pipe transport
 * @param basePath The base path to check
 * @returns True if the base path uses a named pipe
 */
function isNamedPipePath(basePath: string): boolean {
	return basePath.includes('npipe:');
}

/**
 * Extracts the socket path from a domain socket base path
 * @param basePath The base path containing the socket reference
 * @returns The socket file path, or null if not a domain socket path
 */
function extractSocketPath(basePath: string): string | null {
	const match = basePath.match(/unix:([^:]+)/);
	return match ? match[1] : null;
}

/**
 * Extracts the pipe name from a named pipe base path
 * @param basePath The base path containing the pipe reference
 * @returns The pipe name, or null if not a named pipe path
 */
function extractPipeName(basePath: string): string | null {
	const match = basePath.match(/npipe:([^:]+)/);
	return match ? match[1] : null;
}

/**
 * Determines whether an error represents an HTTP 401 Unauthorized response.
 * This is the symptom of a stale bearer token: the server is reachable but
 * rejects our credentials because it is a different instance than the one that
 * issued the token.
 *
 * Exported so the detection can be exercised in tests without driving the full
 * extension lifecycle.
 *
 * @param err The error to inspect.
 * @returns True if the error is a 401 Unauthorized response.
 */
export function isUnauthorizedError(err: any): boolean {
	return isAxiosError(err) && (err.response?.status === 401 || err.status === 401);
}

/**
 * Determines whether a live server's identity indicates that our saved
 * connection is stale: the server we saved has gone away and a different server
 * instance is now answering at the same address (so the bearer token we saved
 * belongs to the old server and will be rejected).
 *
 * Only a confirmed mismatch counts. If either identity is missing -- the saved
 * state predates the `server_id` field, or the live server is too old to report
 * one -- we cannot conclude the connection is stale and return false, leaving
 * the decision to the other liveness checks.
 *
 * Exported so the comparison can be exercised in tests without driving the full
 * extension lifecycle.
 *
 * @param savedServerId The `server_id` saved with the reconnect state.
 * @param liveServerId The `server_id` reported by the server now answering.
 * @returns True if the identities are both present and differ.
 */
export function isServerIdentityStale(
	savedServerId: string | undefined,
	liveServerId: string | undefined,
): boolean {
	return !!savedServerId && !!liveServerId && savedServerId !== liveServerId;
}

/**
 * Whether a supervisor server is expected to share the application's lifetime,
 * and therefore should be shut down when the application quits, rather than
 * being run detached so it can outlive the application.
 *
 * Exported so the policy can be exercised in tests without driving the full
 * extension lifecycle.
 *
 * @param uiKind The UI kind the application is running as.
 * @param shutdownTimeout The `kernelSupervisor.shutdownTimeout` setting value.
 * @returns True if the server shares the application's lifetime.
 */
export function sharesApplicationLifetime(
	uiKind: vscode.UIKind,
	shutdownTimeout: string,
): boolean {
	// Web servers are expected to be long-lived and to survive client
	// disconnects, so they outlive the application.
	if (uiKind === vscode.UIKind.Web) {
		return false;
	}

	// A non-default shutdown timeout means the server is run detached and is
	// meant to outlive the application. Otherwise the server shares the
	// application's lifetime.
	//
	// Note that 'when idle' does *not* share the application's lifetime: the
	// server is left running detached past quit so in-flight computations can
	// finish, then it shuts itself down once idle. It is therefore deliberately
	// excluded here (so we don't force-shut-it-down on quit), even though it is
	// not a reconnect target (see {@link isReconnectTarget}).
	return shutdownTimeout === 'immediately';
}

/**
 * Whether a supervisor server is a reconnect target: a server we expect to find
 * still running, and reconnect to, in a future application session. This
 * governs whether its reconnect state is persisted on disk (a reconnect target)
 * or kept ephemeral and cleared when the application exits (not a reconnect
 * target).
 *
 * Two shutdown timeouts produce servers that outlive a window reload but are
 * never reconnected to across an application exit, so they are not reconnect
 * targets:
 * - 'immediately': the server is shut down when the application quits.
 * - 'when idle': the server lingers past quit only to let in-flight
 *   computations finish, then shuts itself down once idle. The goal is to avoid
 *   killing running work, not to reconnect to it later.
 *
 * Exported so the policy can be exercised in tests without driving the full
 * extension lifecycle.
 *
 * @param uiKind The UI kind the application is running as.
 * @param shutdownTimeout The `kernelSupervisor.shutdownTimeout` setting value.
 * @returns True if the server is a reconnect target whose state should persist.
 */
export function isReconnectTarget(
	uiKind: vscode.UIKind,
	shutdownTimeout: string,
): boolean {
	// Web servers are long-lived and survive client disconnects, so we expect
	// to reconnect to them after a restart.
	if (uiKind === vscode.UIKind.Web) {
		return true;
	}

	// Only timeouts that keep the server alive for the purpose of later
	// reconnection ('indefinitely' or a fixed number of hours) are reconnect
	// targets. 'immediately' and 'when idle' are not.
	return shutdownTimeout !== 'immediately' && shutdownTimeout !== 'when idle';
}

type IdlePolicy = Required<Pick<ServerConfiguration, 'idle_shutdown_hours' | 'idle_suspend_seconds' | 'no_client_grace_seconds'>>;

/**
 * What a supervisor server does with idle sessions once no window is connected.
 *
 * @param uiKind The UI kind the application is running as.
 * @param shutdownTimeout The `kernelSupervisor.shutdownTimeout` setting value.
 * @param suspend Whether the server suspends its sessions, rather than ending them.
 */
export function idlePolicy(uiKind: vscode.UIKind, shutdownTimeout: string, suspend: boolean): IdlePolicy {
	const keepRunning = { idle_shutdown_hours: -1, idle_suspend_seconds: 0, no_client_grace_seconds: 0 };
	if (uiKind === vscode.UIKind.Web) {
		return keepRunning;
	}
	if (shutdownTimeout === 'immediately') {
		// The server is told to exit when Positron quits; these stop it if it
		// is orphaned.
		return { idle_shutdown_hours: 1, idle_suspend_seconds: 0, no_client_grace_seconds: 30 };
	}
	if (shutdownTimeout === 'when idle') {
		// Zero hours means after 30 seconds
		return { idle_shutdown_hours: 0, idle_suspend_seconds: 0, no_client_grace_seconds: 30 };
	}
	const hours = parseInt(shutdownTimeout, 10);
	if (isNaN(hours)) {
		return keepRunning;
	}
	// When suspending, the server suspends each session as its time comes, and
	// exits once none are running.
	return suspend ?
		{ idle_shutdown_hours: -1, idle_suspend_seconds: hours * 3600, no_client_grace_seconds: 30 } :
		{ idle_shutdown_hours: hours, idle_suspend_seconds: 0, no_client_grace_seconds: 0 };
}

/**
 * Writes the server reconnect state to the appropriate storage tier and clears
 * it from the other, so there is always a single source of truth for the saved
 * connection.
 *
 * Exported so the storage-tier routing can be exercised in tests with stubbed
 * mementos, without driving the full extension lifecycle.
 *
 * @param useEphemeral Whether ephemeral storage is the appropriate tier (see {@link isReconnectTarget}).
 * @param ephemeralState The ephemeral (process-scoped) store.
 * @param persistentState The persistent (workspace) store.
 * @param state The state to save, or undefined to clear the saved state.
 */
export async function saveServerStateToTier(
	useEphemeral: boolean,
	ephemeralState: Pick<vscode.Memento, 'update'>,
	persistentState: Pick<vscode.Memento, 'update'>,
	state: KallichoreServerState | undefined,
): Promise<void> {
	if (useEphemeral) {
		await ephemeralState.update(KALLICHORE_STATE_KEY, state);
		await persistentState.update(KALLICHORE_STATE_KEY, undefined);
	} else {
		await persistentState.update(KALLICHORE_STATE_KEY, state);
		await ephemeralState.update(KALLICHORE_STATE_KEY, undefined);
	}
}

/**
 * Selects the server reconnect state from the appropriate storage tier, falling
 * back to the other tier.
 *
 * The fallback covers a shutdown timeout change made while the application was
 * closed: the state will have been persisted under the previous setting (and so
 * lives in the other tier), and is migrated to the correct tier on the next
 * save.
 *
 * Exported so the fallback can be exercised in tests without driving the full
 * extension lifecycle.
 *
 * @param useEphemeral Whether ephemeral storage is the appropriate tier.
 * @param ephemeral The value read from the ephemeral store.
 * @param persistent The value read from the persistent store.
 * @returns The selected state, or undefined if neither tier holds one.
 */
export function selectServerState(
	useEphemeral: boolean,
	ephemeral: KallichoreServerState | undefined,
	persistent: KallichoreServerState | undefined,
): KallichoreServerState | undefined {
	return useEphemeral ? (ephemeral ?? persistent) : (persistent ?? ephemeral);
}

export class KCApi implements PositronSupervisorApi {
	/** The DAP comm class */
	readonly DapComm = DapComm;

	/** The instance of the API; the API is code-generated from the Kallichore
	 * OpenAPI spec */
	private _api: KallichoreApiInstance;

	/** A barrier that opens when the Kallichore server has successfully started;
	 * used to hold operations until we're online */
	private _started: Barrier = new Barrier();

	/** The shutdown action last given to the server, which may differ from the setting when it is `ask`. */
	private _shutdownAction?: 'exit' | 'suspend';

	/**
	 * If we're currently starting, this is the promise that resolves when the
	 * server is online.
	 */
	private _starting: PromiseHandles<void> | undefined;

	/** The currently active sessions (only the ones used by this client; does
	 * not track the full set of sessions on the Kallichore server) */
	private readonly _sessions: Array<KallichoreSession> = [];

	/**
	 * The streamer for the Kallichore server logs
	 */
	private _logStreamer: LogStreamer | undefined;

	/**
	 * The wrapper script output files of the servers that this window
	 * started. `removeOutputFiles()` removes them, and their log
	 * directories, at quit.
	 */
	private readonly _outFiles: string[] = [];

	/**
	 * An array of disposables that need to be cleaned up when the API is disposed.
	 */
	private _disposables: vscode.Disposable[] = [];

	/**
	 * The terminal hosting the server, if we know it. We only know the
	 * terminal if it has been started in this session; reconnecting to an
	 * existing server doesn't give us the terminal.
	 */
	private _terminal: vscode.Terminal | undefined;

	/**
	 * Whether or not we are showing the disconnected warning dialog
	 */
	private _showingDisconnectedWarning = false;

	/**
	 * The environment variables set by the interpreter definition of each
	 * session started from one, by session ID. Applied to terminals while that
	 * session is in the foreground.
	 */
	private readonly _definitionEnvBySessionId = new Map<string, Record<string, string>>();

	/**
	 * The terminal environment variables set from the foreground session's
	 * interpreter definition.
	 */
	private readonly _terminalEnvironment: DefinitionTerminalEnvironment<positron.BaseLanguageRuntimeSession>;

	/**
	 * Per-workspace ephemeral storage for the server reconnect state. Used
	 * instead of persistent workspace storage when the server shares the
	 * application's lifetime, so that a stale reconnect target is never read
	 * back after the application (and the server it owns) have exited. See
	 * {@link useEphemeralState}.
	 */
	private readonly _ephemeralState: positron.context.EphemeralMemento = positron.context.ephemeralState;

	/**
	 * The state of the server we are connected to, once it is online. Held so
	 * that the transport details and bearer token are on hand for connections
	 * opened after startup, such as the MCP frontend channel.
	 */
	private _serverState: KallichoreServerState | undefined;

	/**
	 * Registers this window with the server's MCP server, so external coding
	 * agents can reach its sessions.
	 */
	private readonly _mcp: McpFrontend;

	/** The suspended sessions, as the server lists them. */
	private readonly _suspendStore = new KallichoreSuspendStore(() => this._api.api, () => this.ensureStarted());

	/** The folder that holds suspended sessions. */
	private readonly _suspendLocation: SuspendLocation;

	/**
	 * Create a new Kallichore API object.
	 *
	 * @param _context The extension context
	 * @param _log A log output channel for the extension
	 * @param _transport The transport type to use
	 * @param _reconnect Whether to attempt reconnect to an existing server
	 */
	constructor(
		private readonly _context: vscode.ExtensionContext,
		private readonly _log: vscode.OutputChannel,
		private readonly _transport: KallichoreTransport,
		private readonly _reconnect: boolean) {

		this._api = new KallichoreApiInstance(_transport);
		this._suspendLocation = this.createSuspendLocation();
		this._mcp = new McpFrontend(
			_context.globalStorageUri,
			_context.environmentVariableCollection,
			message => this.log(message),
			() => loadMcpState(_context.workspaceState),
			state => saveMcpState(_context.workspaceState, state),
			() => this._sessions.map(session => session.metadata.sessionId),
			() => this.getKallichorePath(),
			mcpFeatureEnabled,
			launch => onMcpRegistered(_context, launch, message => this.log(message)),
			() => removeConfiguredAgents(_context, message => this.log(message)));
		this._disposables.push(this._mcp);

		// Offer the same registration to the editor itself, so chat extensions
		// hosted in this window need no configuration of their own.
		const mcpDefinitions = new McpServerDefinitions(this._mcp);
		this._disposables.push(mcpDefinitions);
		this._disposables.push(vscode.lm.registerMcpServerDefinitionProvider(
			MCP_DEFINITION_PROVIDER_ID, mcpDefinitions));

		// Show which coding agents are connected, so code arriving in the
		// console from an agent is never a surprise.
		this._disposables.push(new McpClientsStatusBar(this._mcp));
		positron.runtime.emitPerfMark('initializing');

		// Give terminals the environment of the foreground session's interpreter
		// definition, if it has one. MCP's variables share the collection.
		this._terminalEnvironment = new DefinitionTerminalEnvironment(
			_context.environmentVariableCollection,
			MCP_ENV_VARS,
			sessionId => positron.runtime.getSession(sessionId),
			session => this.getInterpreterDefinitionEnv(session));
		_context.subscriptions.push(positron.runtime.onDidChangeForegroundSession(sessionId => {
			this._terminalEnvironment.update(sessionId).catch(err => {
				this.log(`Failed to update terminal environment: ${summarizeError(err)}`);
			});
		}));

		// Start Kallichore eagerly so it's warm when we start trying to create
		// or restore sessions.
		this.ensureStarted().then(async () => {
			// Once the server is started, begin sending client heartbeats to
			// keep the server alive.
			this.startClientHeartbeat();

			// The suspend location may have changed without being applied
			this.offerSuspendLocation();

			// Offer the MCP server to users who have an agent CLI installed
			// but have not turned it on. Asked at most once per user.
			await promptToEnable(_context);
		}).catch((err) => {
			this.log(`Failed to start Kallichore server: ${err}`);
		});
	}

	/**
	 * Register commands for the supervisor.
	 */
	public registerCommands(): void {
		this._context.subscriptions.push(vscode.commands.registerCommand('positron.supervisor.reconnectSession', () => {
			this.reconnectActiveSession();
		}));

		this._context.subscriptions.push(vscode.commands.registerCommand('positron.supervisor.restartSupervisor', () => {
			this.restartSupervisor();
		}));

		this._context.subscriptions.push(vscode.commands.registerCommand('positron.supervisor.setShutdownAction', (action: 'exit' | 'suspend') => {
			return this.updateShutdownAction(action);
		}));

		this._context.subscriptions.push(this._suspendStore, positron.runtime.registerSuspendStoreProvider(this._suspendStore));

		this._context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(async event => {
			// Every window sees the change; only the one it was made in asks
			if (event.affectsConfiguration('kernelSupervisor.suspend.location') && vscode.window.state.focused) {
				this.offerSuspendLocation();
			}
			if (event.affectsConfiguration('kernelSupervisor.suspend.maxSizeMB') && this._started.isOpen()) {
				try {
					await this._api.api.setServerConfiguration({ suspend_max_bytes: this.suspendMaxBytes() });
				} catch (err) {
					this.log(`Failed to update the suspend store size limit: ${summarizeError(err)}`);
				}
				this._suspendStore.notifyChanged();
			}
		}));

		this._context.subscriptions.push(vscode.commands.registerCommand(SHOW_CONNECTION_DETAILS_COMMAND, () => {
			return showConnectionDetails(this._mcp.launch, this._mcp.connection);
		}));

		this._context.subscriptions.push(vscode.commands.registerCommand(SHOW_CONNECTED_AGENTS_COMMAND, () => {
			return showConnectedAgents(this._mcp.clients);
		}));

		this._context.subscriptions.push(vscode.commands.registerCommand(CONFIGURE_AGENT_COMMAND, (agentId?: string) => {
			return configureAgent(this._context, this._mcp.launch, this._mcp.connection, agentId);
		}));

		// Listen for changes to the settings that decide what happens to idle
		// sessions; if the server is running, apply the change immediately
		if (vscode.env.uiKind === vscode.UIKind.Desktop) {
			const configListener = vscode.workspace.onDidChangeConfiguration(async (event) => {
				if (event.affectsConfiguration('kernelSupervisor.shutdownTimeout') ||
					event.affectsConfiguration('kernelSupervisor.shutdownAction') ||
					event.affectsConfiguration('kernelSupervisor.suspend.blockedSessions')) {
					if (this._started.isOpen()) {
						this.updateIdlePolicy();

						// The shutdown timeout governs which storage tier holds
						// the reconnect state (ephemeral vs persistent), so
						// re-save to move it into the now-appropriate tier and
						// clear the other.
						if (this._reconnect) {
							await this.migrateServerState();
						}
					}
				}
			});
			this._context.subscriptions.push(configListener);
		}

		// Listen for changes to the resource monitor settings
		this._context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('kernelSupervisor.resourceUsagePollInterval') ||
				event.affectsConfiguration('kernelSupervisor.resourceUsageIncludeChildren')) {
				if (this._started.isOpen()) {
					this.updateResourceMonitorConfig();
				}
			}
			if (event.affectsConfiguration('kernelSupervisor.shutdownAction')) {
				this.updateShutdownAction();
			}
		}));
	}

	/**
	 * Ensures that the server has been started. If the server is already
	 * started, this is a no-op. If the server is starting, this waits for the
	 * server to start. If the server is not started, this starts the server.
	 *
	 * @returns A promise that resolves when the Kallichore server is online.
	 */
	public async ensureStarted(): Promise<void> {

		// If the server is already started, we're done
		if (this._started.isOpen()) {
			return;
		}

		// If we're currently starting, just wait for that to finish
		if (this._starting) {
			return this._starting.promise;
		}

		// Create a new starting promise and start the server
		this._starting = new PromiseHandles<void>();
		this.start().then(() => {
			this._starting?.resolve();
			this._starting = undefined;
		}).catch((err) => {
			this._starting?.reject(err);
			this._starting = undefined;
		});
		return this._starting.promise;
	}

	/**
	 * Describes the captured output of the supervisor process, formatted for
	 * appending to a startup error or log message. If the wrapper script
	 * captured no output and a terminal setting changes PATH, the description
	 * names that setting and its PATH value.
	 *
	 * @param outFile The path of the wrapper script's output file.
	 */
	private async describeSupervisorOutput(outFile: string): Promise<string> {
		const platform = os.platform();
		const env = vscode.workspace.getConfiguration()
			.get<Record<string, string | null>>(terminalEnvSetting(platform));
		return describeServerOutput(outFile, findTerminalPathOverride(platform, env));
	}

	/**
	 * Provides a human-readable description of a terminal exit reason, for use
	 * in logging and error messages.
	 *
	 * @param reason  The terminal exit reason to describe.
	 * @returns The description of the exit reason as a string.
	 */
	describeExitReason(reason: vscode.TerminalExitReason | undefined): string {
		if (reason === undefined) {
			return 'unknown reason';
		} else if (reason === vscode.TerminalExitReason.Process) {
			return 'the process exited';
		} else if (reason === vscode.TerminalExitReason.User) {
			return 'the user closed the terminal';
		} else if (reason === vscode.TerminalExitReason.Unknown) {
			return 'an unknown error occurred';
		} else if (reason === vscode.TerminalExitReason.Extension) {
			return 'the extension closed the terminal';
		} else if (reason === vscode.TerminalExitReason.Shutdown) {
			return 'the terminal was closed due to shutdown';
		} else {
			return `reason code ${reason}`;
		}
	}

	/**
	 * Starts a new Kallichore server. If a server is already running, it will
	 * attempt to reconnect to it. Returns a promise that resolves when the
	 * server is online.
	 *
	 * Waits up to the configured startup timeout for the terminal to start and
	 * for the same timeout for the server to connect to the handshake socket and
	 * become responsive.
	 *
	 * @throws An error if the server cannot be started or reconnected to.
	 */
	async start() {
		// Check the POSITRON_SUPERVISOR_HANDSHAKE_SOCKET environment variable to
		// see if we're trying to connect to an existing server.
		//
		// In web/server mode, the server is started concurrently with the node
		// server, and its connection details are brokered to Positron over a
		// handshake socket named by this environment variable. We connect to the
		// broker as a client and read the cached connection details from it.
		const handshakeSocket = process.env[HANDSHAKE_SOCKET_ENV_VAR];
		if (handshakeSocket) {
			this.log(`Using handshake socket from ` +
				`${HANDSHAKE_SOCKET_ENV_VAR}: ${handshakeSocket}`);
			try {
				const config = vscode.workspace.getConfiguration('kernelSupervisor');
				const startupTimeout = config.get<number>('startupTimeout', 10) * 1000;
				const connectionContents = await HandshakeSocket.connect(handshakeSocket, startupTimeout);
				if (await this.reconnect(connectionContents)) {
					this.log(`Connected to previously established supervisor.`);
					return;
				}
				// No action if connection does not work; we will start a new
				// server.
			} catch (err) {
				// Non-fatal. We can still start a new server if the broker is
				// unreachable or serves an invalid payload.
				this.log(
					`Error connecting to Kallichore over handshake socket ` +
					`(${handshakeSocket}): ${summarizeError(err)}`);
			}
		}

		// Check to see if there's a server already running for this workspace,
		// if reconnect is permitted.
		const serverState = this._reconnect ?
			await this.loadServerState() :
			undefined;

		// If there is, and we can reconnect to it, do so
		const connectionInfo = serverState ?
			this.connectionInfoFromState(serverState) :
			undefined;
		if (connectionInfo && serverState) {
			try {
				if (await this.reconnect(serverState)) {
					// Successfully reconnected
					return;
				} else {
					// Did not reconnect; start a new server. This isn't
					// necessarily an error condition since we always try to
					// reconnect to the server saved in the state, and it's
					// normal for it to have exited if this is a new Positron
					// session.
					this.log(`Could not reconnect to Kallichore server ` +
						`at ${connectionInfo}. Starting a new server`);
				}
			} catch (err) {
				this.log(`Failed to reconnect to Kallichore server ` +
					` at ${connectionInfo}: ${err}. Starting a new server.`);
			}
		}

		// Get the path to the Kallichore server binary. This will throw an
		// error if the server binary cannot be found.
		const shellPath = await this.getKallichorePath();

		// Create a server session ID (8 characters)
		const sessionId = `${createUniqueId()}-${process.pid}`;

		// Create and listen on a handshake socket. kcserver connects to this
		// socket once at startup and writes its connection details (transport,
		// address, bearer token, etc.); we await that payload below. The socket
		// is same-user-locked, so the token travels over a channel no other
		// local user can open.
		const handshake = await HandshakeSocket.create(`kallichore-${sessionId}`);
		this.log(`Listening for supervisor handshake on ${handshake.socketPath}`);

		// Ensure the handshake socket is cleaned up when the API is disposed.
		this._disposables.push(handshake);

		// Start a timer so we can track server startup time
		const startTime = Date.now();

		// Consult configuration to see if we should show this terminal
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		const showTerminal = config.get<boolean>('showTerminal', false);
		const startupTimeout = config.get<number>('startupTimeout', 10) * 1000;

		// Keep the server's logs where only the current user can read them:
		// mkdtemp creates the directory with mode 0700 on POSIX, and on Windows
		// the per-user temp folder's ACLs apply.
		const logDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kallichore-'));
		const logFile = path.join(logDir, 'server.log');

		// Create a second file to capture the server's stdout and stderr
		const outFile = path.join(logDir, 'server.out.log');

		// Determine the path to the wrapper script.
		const wrapperName = os.platform() === 'win32' ? 'supervisor-wrapper.bat' : 'supervisor-wrapper.sh';
		let wrapperPath = path.join(this._context.extensionPath, 'resources', wrapperName);

		// The first argument to the wrapper script is the path to the log file
		let shellArgs = [
			outFile
		];

		// Get the log level from the configuration
		const logLevel = config.get<string>('logLevel') ?? 'warn';

		// Get the resource monitor settings from the configuration
		const resourcePollInterval = config.get<number>('resourceUsagePollInterval', 1000);
		const resourceIncludeChildren = config.get<boolean>('resourceUsageIncludeChildren', true);

		// Add the path to Kallichore itself
		shellArgs.push(shellPath);
		shellArgs.push(...[
			'--log-level', logLevel,
			'--log-file', logFile,
			'--handshake-socket', handshake.socketPath,
			'--resource-sample-interval', resourcePollInterval.toString()
		]);

		// Only pass the child process flag when it differs from the server's
		// default, so that we remain compatible with servers that predate it
		if (!resourceIncludeChildren) {
			shellArgs.push('--resource-include-children', 'false');
		}

		// Add transport option
		if (this._transport === KallichoreTransport.TCP) {
			// Use TCP transport
			shellArgs.push('--transport', 'tcp');
			this.log(`Using TCP transport`);
		} else if (this._transport === KallichoreTransport.UnixSocket) {
			// Use Unix socket transport
			shellArgs.push('--transport', 'socket');
			this.log(`Using Unix socket transport`);
		} else if (this._transport === KallichoreTransport.NamedPipe) {
			// Use named pipe transport
			shellArgs.push('--transport', 'named-pipe');
			this.log(`Using named pipe transport`);
		} else {
			// Fallback - this shouldn't happen with the current enum values
			this.log(`Unknown transport type '${this._transport}', using default`);
		}

		// Set the idle shutdown hours from the configuration. This is used to
		// determine how long to wait before shutting down the server when
		// idle.
		const policy = this.idlePolicy();
		if (policy.idle_shutdown_hours >= 0) {
			shellArgs.push('--idle-shutdown-hours', policy.idle_shutdown_hours.toString());
		}

		// Let sessions be suspended to a store on disk
		if (config.get<boolean>('suspend.enabled', true)) {
			const suspendDir = await this._suspendLocation.prepareStart();
			shellArgs.push('--suspend-dir', suspendDir, '--suspend-max-size', this.suspendMaxBytes().toString(),
				'--shutdown-action', this.serverShutdownAction(),
				'--no-client-grace', policy.no_client_grace_seconds.toString(),
				'--idle-suspend-seconds', policy.idle_suspend_seconds.toString(),
				'--idle-suspend-blocked', this.blockedAction());
		}

		// Run the server detached when it is meant to outlive the terminal: to
		// keep sessions running, or to suspend them after Positron exits. The
		// shutdown action can change at any time, so any server that can
		// suspend runs detached.
		const shutdownTimeout = config.get<string>('shutdownTimeout', 'immediately');
		const detached = shutdownTimeout !== 'immediately' || config.get<boolean>('suspend.enabled', true);
		if (detached) {
			const kernelWrapper = wrapperPath;
			if (os.platform() === 'win32') {
				// Use PowerShell with Start-Process to create a truly detached process
				this.log(`Running Kallichore server with PowerShell detached process to persist sessions`);
				wrapperPath = 'powershell.exe';
				// Build the arguments for the wrapper script
				const escapedWrapper = kernelWrapper.replace(/'/g, "''");
				const escapedArgs = shellArgs.map(arg => {
					const escapedArg = arg.replace(/'/g, "''");
					// Start-Process joins -ArgumentList elements with spaces when
					// building the cmd.exe command line for .bat invocation. Wrap
					// args that contain spaces in double-quotes so cmd.exe treats
					// them as single tokens.
					return arg.includes(' ') ? `'"${escapedArg}"'` : `'${escapedArg}'`;
				}).join(', ');
				shellArgs = [
					'-WindowStyle', 'Hidden',
					'-Command',
					`Start-Process -FilePath '${escapedWrapper}' -ArgumentList @(${escapedArgs}) -WindowStyle Hidden`
				];
			} else {
				// Use nohup as the wrapper on Unix-like systems; this becomes
				// the first argument to the wrapper script.
				this.log(`Running Kallichore server with nohup to persist sessions`);
				shellArgs.unshift('nohup');
			}
		}

		// Listen for the terminal to close. If it closes unexpectedly before
		// the start barrier opens, provide some feedback.
		const closeListener = vscode.window.onDidCloseTerminal(async (closedTerminal) => {
			// Ignore closed terminals that aren't the one we started
			if (closedTerminal !== this._terminal) {
				return;
			}

			// Ignore if the start barrier is already open (that means the
			// server started successfully), or if more than 5 minutes have elapsed
			if (this._started.isOpen()) {
				return;
			}

			// Ignore if it's been more than 5 minutes since the start time
			if (Date.now() - startTime > 300000) {
				return;
			}

			// If we're running detached, and the terminal closes without an
			// error code (or with a "successful" exit), don't treat it as a
			// failure since the server process can outlive the terminal.
			if (detached) {
				if (this._terminal.exitStatus?.code === undefined || this._terminal.exitStatus?.code === 0) {
					this.log(`Supervisor terminal closed (` +
						this.describeExitReason(this._terminal.exitStatus?.reason) +
						`) during startup; ignoring because the server runs detached`);
					return;
				}
			}

			// Mark the terminal as exited
			exited = true;

			// Log the exit. The startup error that follows includes the
			// output that the server process captured, so it is not logged here.
			if (this._terminal.exitStatus && this._terminal.exitStatus.code) {
				this.log(`Supervisor terminal closed (` +
					this.describeExitReason(this._terminal.exitStatus.reason) +
					`) with exit code ${this._terminal.exitStatus.code}`);
			} else {
				this.log(`Supervisor terminal closed unexpectedly (` +
					this.describeExitReason(this._terminal.exitStatus?.reason) +
					`)`);
			}

			// Display a notification that directs users to open the log to get more information
			const selection = await vscode.window.showInformationMessage(
				vscode.l10n.t('There was an error starting the kernel supervisor. Check the log for more information.'), {
				title: vscode.l10n.t('Open Log'),
				execute: () => {
					this._log.show(false);
				}
			});
			if (selection) {
				selection.execute();
			}
		});


		// Start the server in a new terminal
		this.log(`Starting Kallichore server ${shellPath} ` +
			`with handshake socket ${handshake.socketPath} and ` +
			`${startupTimeout}ms startup timeout`);

		this._terminal = vscode.window.createTerminal({
			name: 'Kallichore',
			shellPath: wrapperPath,
			shellArgs,
			message: `*** Kallichore Server (${shellPath}) ***`,
			hideFromUser: !showTerminal,
			isTransient: false
		} satisfies vscode.TerminalOptions);
		positron.runtime.emitPerfMark('terminalOpened');

		// Flag to track if the terminal exited before the start barrier opened
		let exited = false;

		// Ensure this listener is disposed when the API is disposed
		this._disposables.push(closeListener);

		// Remove the output file at quit
		this._outFiles.push(outFile);

		// Wait for the terminal to start and get the PID
		let processId = await withTimeout(this._terminal.processId,
			startupTimeout, `Timed out waiting for terminal to start after ${startupTimeout}ms`);
		positron.runtime.emitPerfMark('started');

		// Now that the terminal has started, log the PID and
		// start the timer for server startup
		this.log(`Kallichore terminal started in ${Date.now() - startTime}ms with PID ${processId}`);
		const supervisorStartTime = Date.now();

		// Wait for the supervisor to connect to the handshake socket and report
		// its connection details. Race the handshake payload against
		// server-process-exit detection so a crashed kcserver fails fast with its
		// captured output instead of waiting out the full startup timeout.
		let connectionData: KallichoreServerState | undefined = undefined;
		let basePath: string = '';
		let serverPort: number = 0;
		let elapsed = 0;
		let retry = 0;

		// Rejects if the supervisor process exits before it reports in. The
		// `exited` flag is also set by the terminal close listener above.
		let rejectOnExit!: (err: Error) => void;
		let exitError: Error | undefined;
		const processExited = new Promise<never>((_, reject) => {
			rejectOnExit = reject;
		});
		// A detached start on Windows runs in a PowerShell launcher that exits
		// once it has launched the server, so its PID says nothing about the
		// server's health.
		const pollProcess = !(detached && os.platform() === 'win32');
		const exitPoller = setInterval(async () => {
			if (!exited && pollProcess && processId) {
				try {
					process.kill(processId, 0);
				} catch (err) {
					this.log(`Kallichore server PID ${processId} is not running`);
					exited = true;
				}
			}
			if (exited) {
				clearInterval(exitPoller);
				exitError = new Error(
					`The supervisor process exited unexpectedly during startup` +
					await this.describeSupervisorOutput(outFile));
				rejectOnExit(exitError);
			}
		}, 100);
		exitPoller.unref?.();

		try {
			connectionData = await Promise.race([
				handshake.payload(startupTimeout),
				processExited,
			]);
		} catch (err) {
			// A process-exit rejection already includes the captured output; a
			// handshake timeout does not, so append it here for diagnosability.
			const base = err instanceof Error ? err.message : String(err);
			const message = err === exitError ? base : base + await this.describeSupervisorOutput(outFile);
			this.log(message);
			throw new Error(message);
		} finally {
			clearInterval(exitPoller);
		}

		// The socket has served its one payload; close it and remove the backing
		// socket file now rather than waiting for API disposal.
		handshake.dispose();

		// Construct the API base path from the reported connection details.
		// Handle base_path (TCP), socket_path (domain socket), and named_pipe
		// (named pipe) formats.
		if (connectionData.base_path) {
			// TCP connection with explicit base_path
			basePath = connectionData.base_path;
			serverPort = connectionData.port || 0;
			this.log(`Received TCP connection information: ${basePath}`);
		} else if (connectionData.socket_path) {
			// Domain socket connection - construct HTTP over Unix socket URL
			basePath = `http://unix:${connectionData.socket_path}:`;
			serverPort = 0; // No port for domain sockets
			this.log(`Received domain socket connection information: ${connectionData.socket_path}, constructed base path: ${basePath}`);
		} else if (connectionData.named_pipe) {
			// Named pipe connection - construct HTTP over named pipe URL
			basePath = `http://npipe:${connectionData.named_pipe}:`;
			serverPort = 0; // No port for named pipes
			this.log(`Received named pipe connection information: ${connectionData.named_pipe}, constructed base path: ${basePath}`);
		} else {
			throw new Error(`Handshake payload missing base_path, socket_path, and named_pipe`);
		}

		// Create a bearer auth object with the token
		const bearerToken = connectionData.bearer_token;
		this.refreshServerState(connectionData);

		// List the sessions to verify that the server is up. The process is
		// alive for a few milliseconds (or more, on slower systems) before the
		// HTTP server is ready, so we may need to retry a few times.
		retry = 0;
		let status: ServerStatus | undefined = undefined;
		do {

			// Update elapsed time
			elapsed = Date.now() - supervisorStartTime;
			retry++;

			try {
				const serverStatus = await this._api.api.serverStatus();
				status = serverStatus.data;
				this.log(`Kallichore ${status.version} server online with ${status.sessions} sessions`);

				// Update the process ID; this can be different than the process
				// ID in the hosting terminal when the supervisor is run in an
				// shell and/or with nohup
				if (processId !== status.process_id) {
					this.log(`Running as pid ${status.process_id} (terminal pid ${processId})`);
					processId = status.process_id;
				}

				// Make sure the version is the one expected in package.json.
				const version = this._context.extension.packageJSON.positron.binaryDependencies.kallichore;
				if (status.version !== version) {
					vscode.window.showWarningMessage(vscode.l10n.t(
						'Positron Supervisor version {0} is unsupported (expected {1}). ' +
						'This may result in unexpected behavior or errors.',
						status.version,
						version)
					);
				}
				break;
			} catch (err) {

				// Has the terminal exited? if it has, there's no point in continuing to retry.
				if (exited) {
					throw new Error(`The supervisor process exited before the server was ready` +
						await this.describeSupervisorOutput(outFile));
				}

				// ECONNREFUSED (for TCP) and ENOENT (for sockets) are normal
				// conditions during startup; the server isn't ready yet. Keep
				// trying up to the startup timeout from the time we got a
				// process ID established.
				if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') {
					if (elapsed < startupTimeout) {
						// Log every few attempts. We don't want to overwhelm
						// the logs, and it's normal for us to encounter a few
						// connection refusals before the server is ready.
						if (retry > 0 && retry % 5 === 0) {
							this.log(`Waiting for Kallichore server to start (attempt ${retry}, ${elapsed}ms)`);
						}
						// Wait a bit before trying again
						await new Promise((resolve) => setTimeout(resolve, 100));
					} else {
						// Give up; it shouldn't take this long to start
						let message = `Kallichore server did not start after ${Date.now() - startTime}ms`;

						// The error that we're about to throw will show up in
						// the Console. Append any output that the server
						// process captured so that the user can see it
						// without clicking over to the logs.
						message += await this.describeSupervisorOutput(outFile);
						this.log(message);
						throw new Error(message);
					}
				} else if (err.code === 'ETIMEDOUT' && elapsed < startupTimeout) {
					// If the request times out, go ahead and try again as long as
					// the startup timeout hasn't been reached. This can happen if
					// the server is slow to start.
					this.log(`Request for server status timed out; retrying (attempt ${retry + 1}, ${elapsed}ms)`);
				} else {
					// We don't know what happened; re-raise the error
					this.log(`Failed to get initial server status from Kallichore; ` +
						`server may not be running or may not be ready. Check the terminal for errors. ` +
						`Error: ${JSON.stringify(err)}`);
					throw err;
				}
			}
		} while (elapsed < startupTimeout);

		// If we don't have a status here, something went wrong.
		if (!status) {
			let message = `Could not get Kallichore server status after ${elapsed}ms`;
			this.log(message);
			throw new Error(message);
		}

		positron.runtime.emitPerfMark('ready');
		this.log(`Kallichore server started in ${Date.now() - supervisorStartTime}ms`);

		// Begin streaming the logs (cleaning up any existing streamer)
		if (this._logStreamer) {
			this._logStreamer.dispose();
		}
		this._logStreamer = new LogStreamer(this._log, logFile);
		this._logStreamer.watch().then(() => {
			this.log(`Streaming Kallichore server logs from ${logFile} (log level: ${logLevel})`);
		});

		// Now that we're online, we can dispose of the close listener
		closeListener.dispose();

		// Open the started barrier and save the server state since we're online
		this._started.open();

		const state: KallichoreServerState = {
			// Save the constructed basePath for API usage
			base_path: this._api.basePath,
			port: serverPort,
			server_path: shellPath,
			server_pid: processId || 0,
			bearer_token: bearerToken,
			log_path: logFile,
			transport: this._api.transport,
			// For domain sockets, also save the original socket_path from connection data
			socket_path: connectionData?.socket_path || (isDomainSocketPath(basePath) ? extractSocketPath(basePath) || undefined : undefined),
			// For named pipes, also save the original named_pipe from connection data
			named_pipe: connectionData?.named_pipe || (isNamedPipePath(basePath) ? extractPipeName(basePath) || undefined : undefined),
			// Record the server's identity so we can later detect when a saved
			// connection points at a different server instance (stale token).
			server_id: status.server_id,
		};

		// Load the finalized state into the API instance so that subsequent
		// identity checks (e.g. in testServerExited) can read the server_id.
		this.refreshServerState(state);

		this.checkSuspendStore();

		// Save the server state for reconnect if enabled
		if (this._reconnect) {
			await this.saveServerState(state);
		}

		await KallichoreInstances.recordSupervisor(this.getWorkspaceName(), state);

		await this._mcp.attach(this._api.api, id => this.mcpChannelTarget(id));
	}

	/**
	 * Whether the server reconnect state should be stored in ephemeral
	 * (in-memory, process-scoped) storage rather than persistent workspace
	 * storage.
	 *
	 * The lifetime of ephemeral storage closely matches the validity window of
	 * a bearer token: it survives window reloads and extension host restarts
	 * but is cleared when the application process exits. We use it whenever the
	 * server is not a reconnect target, so that a stale reconnect target is
	 * never read back from disk after the application has exited. When the
	 * server is a reconnect target (see {@link isReconnectTarget}), we use
	 * persistent storage so we can reconnect to it after a restart.
	 *
	 * Note this is governed by {@link isReconnectTarget}, not
	 * {@link sharesApplicationLifetime}: a 'when idle' server outlives the
	 * application (so it does not share its lifetime) but is still not a
	 * reconnect target, so its state stays ephemeral.
	 *
	 * @returns True to use ephemeral storage, false to use persistent storage.
	 */
	private useEphemeralState(): boolean {
		// Ephemeral storage is the right fit precisely when the server is not a
		// reconnect target: the storage is cleared when the application exits,
		// just as a non-reconnect-target server is either shut down on quit
		// ('immediately') or left to finish in-flight work and then exit
		// ('when idle').
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		const shutdownTimeout = config.get<string>('shutdownTimeout', 'immediately');
		return !isReconnectTarget(vscode.env.uiKind, shutdownTimeout);
	}

	/**
	 * What the server does with its sessions when it shuts down. Kallichore
	 * knows only `exit` and `suspend`; `ask` suspends until it is answered, so
	 * that no data is lost when nobody is there to answer.
	 */
	private serverShutdownAction(): 'exit' | 'suspend' {
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		return config.get<boolean>('suspend.enabled', true) &&
			config.get<string>('shutdownAction') !== 'exit' ? 'suspend' : 'exit';
	}

	/**
	 * Whether the supervisor server connected to this window is expected to
	 * share the application's lifetime, reading the current UI kind and
	 * `shutdownTimeout` configuration. See the module-level
	 * {@link sharesApplicationLifetime} for the policy.
	 *
	 * @returns True if the server shares the application's lifetime.
	 */
	private serverSharesApplicationLifetime(): boolean {
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		const shutdownTimeout = config.get<string>('shutdownTimeout', 'immediately');
		return sharesApplicationLifetime(vscode.env.uiKind, shutdownTimeout);
	}

	/**
	 * Save the current server state for reconnect.
	 *
	 * The state is written to whichever storage tier is currently appropriate
	 * (see {@link useEphemeralState}) and cleared from the other tier, so there
	 * is always a single source of truth.
	 *
	 * @param state The server state to save, or undefined to clear the saved state.
	 */
	private async saveServerState(state: KallichoreServerState | undefined): Promise<void> {
		await saveServerStateToTier(
			this.useEphemeralState(),
			this._ephemeralState,
			this._context.workspaceState,
			state);
	}

	/**
	 * Load the current server state for reconnect.
	 *
	 * Reads from the storage tier that is currently appropriate (see
	 * {@link useEphemeralState}), falling back to the other tier. The fallback
	 * covers a shutdown timeout change made while the application was closed:
	 * the state will have been persisted under the previous setting, and is
	 * migrated to the correct tier on the next save.
	 *
	 * @returns The saved server state, or undefined if not found.
	 */
	private async loadServerState(): Promise<KallichoreServerState | undefined> {
		// Ensure the ephemeral store has finished its initial async load before
		// we read from it; a synchronous read at startup (e.g. after a window
		// reload) would otherwise race the load and miss the persisted value.
		await this._ephemeralState.whenReady;

		const ephemeral = this._ephemeralState.get<KallichoreServerState>(KALLICHORE_STATE_KEY);
		const persistent = this._context.workspaceState.get<KallichoreServerState>(KALLICHORE_STATE_KEY);

		return selectServerState(this.useEphemeralState(), ephemeral, persistent);
	}

	/**
	 * Re-saves the current server state so it lives in the storage tier that is
	 * now appropriate. Called when the shutdown timeout changes, since that
	 * setting governs which tier is used.
	 */
	private async migrateServerState(): Promise<void> {
		const state = await this.loadServerState();
		if (state) {
			await this.saveServerState(state);
		}
	}

	/**
	 * Where this window's frontend channel lives, in terms of the transport its
	 * supervisor is using. The channel upgrades in place on every transport, so
	 * the path is the same one the REST API uses.
	 *
	 * @param workspaceId The ID the supervisor issued at registration.
	 * @returns The channel's WebSocket URI and the headers to open it with.
	 */
	private mcpChannelTarget(workspaceId: string): McpChannelTarget {
		const path = `/mcp/workspaces/${encodeURIComponent(workspaceId)}/channel`;
		const state = this._serverState;
		let uri: string;
		if (this._api.transport === KallichoreTransport.UnixSocket && state?.socket_path) {
			uri = `ws+unix://${state.socket_path}:${path}`;
		} else if (this._api.transport === KallichoreTransport.NamedPipe && state?.named_pipe) {
			uri = `ws+npipe://${state.named_pipe}:${path}`;
		} else {
			const basePath = this._api.basePath;
			if (!basePath) {
				throw new Error('The supervisor has no base path for the MCP frontend channel');
			}
			const scheme = basePath.startsWith('https://') ? 'wss://' : 'ws://';
			uri = `${scheme}${basePath.replace(/^https?:\/\//, '').replace(/\/$/, '')}${path}`;
		}
		return {
			uri,
			headers: { Authorization: `Bearer ${state?.bearer_token}` },
		};
	}

	/** Creates the suspend location and follows changes other windows make to it. */
	private createSuspendLocation(): SuspendLocation {
		const storage = this._context.globalStorageUri;
		const file = 'suspend-location.json';
		const location = new SuspendLocation(path.join(storage.fsPath, file), {
			configured: () => vscode.workspace.getConfiguration('kernelSupervisor').get<string>('suspend.location', '').trim(),
			// Kallichore refuses a store that others can read, so it gets a
			// folder of its own, which it creates with mode 0700.
			resolve: value => path.join(value ? expandPath(value) : storage.fsPath, 'suspended-sessions'),
			offerApply: async () => {
				const apply = vscode.l10n.t('Apply');
				return await vscode.window.showInformationMessage(
					vscode.l10n.t('The location for suspended sessions has changed.'), apply) === apply;
			},
			chooseRelocation: (count, from, to) => this.chooseRelocation(count, from, to),
			switchTo: dir => this.switchSuspendDir(dir),
			reportRelocated: (choice, failed, count, from, to) => this.reportRelocated(choice, failed, count, from, to),
			onDidSwitch: () => {
				this._suspendStore.notifyChanged();
				this.offerRestartForSuspendLocation();
			},
			log: message => this.log(message),
		});

		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(storage, file));
		const refresh = () => location.refresh().catch(err =>
			this.log(`Failed to follow the suspend location: ${summarizeError(err)}`));
		this._disposables.push(watcher, watcher.onDidCreate(refresh), watcher.onDidChange(refresh));
		return location;
	}

	/** Offers to apply the suspend location in the settings if it is not in use. */
	private offerSuspendLocation(): void {
		this._suspendLocation.offer().catch(err =>
			this.log(`Failed to change the suspend location: ${summarizeError(err)}`));
	}

	/**
	 * Points the server at a suspend folder. A server that is not running, or
	 * that can't suspend, has nothing to switch.
	 *
	 * @returns Whether the folder can be used.
	 */
	private async switchSuspendDir(dir: string): Promise<boolean> {
		if (!this._started.isOpen()) {
			return true;
		}
		try {
			await this._api.api.setServerConfiguration({ suspend_dir: dir });
			// The server forgets suspended sessions that are not in the new
			// folder. Disconnect from them, so that resuming one connects to
			// the session the server creates for it.
			for (const session of this._sessions) {
				if (session.runtimeState === positron.RuntimeState.Suspended) {
					session.disconnect();
				}
			}
			return true;
		} catch (err) {
			const error = isAxiosError(err) ? err.response?.data : undefined;
			if (error?.code === 'suspend_disabled') {
				return true;
			}
			const message = error?.message || summarizeError(err);
			this.log(`Failed to change the suspend location to ${dir}: ${message}`);
			vscode.window.showWarningMessage(vscode.l10n.t(
				'The kernel supervisor could not switch to the suspend location {0}: {1}', dir, message));
			return false;
		}
	}

	/**
	 * The error the server gives for its suspend folder, if suspend is turned
	 * on in the settings but off in the server.
	 */
	private async suspendStoreError(): Promise<Error | undefined> {
		if (!this._started.isOpen() ||
			!vscode.workspace.getConfiguration('kernelSupervisor').get<boolean>('suspend.enabled', true)) {
			return undefined;
		}
		try {
			await this._api.api.getSuspendStore();
			return undefined;
		} catch (err) {
			const error = suspendRequestError(err);
			return ['SuspendDisabled', 'SuspendLocationUnusable'].includes(error.name) ? error : undefined;
		}
	}

	/** Warns the user if the server could not open its suspend folder. */
	private async checkSuspendStore(): Promise<void> {
		const error = await this.suspendStoreError();
		if (error?.name !== 'SuspendLocationUnusable') {
			return;
		}
		const openSettings = vscode.l10n.t('Open Settings');
		if (await vscode.window.showWarningMessage(error.message, openSettings) === openSettings) {
			await vscode.commands.executeCommand('workbench.action.openSettings', '@id:kernelSupervisor.suspend.location');
		}
	}

	/** Offers a restart if the server needs one to use a new suspend location. */
	private async offerRestartForSuspendLocation(): Promise<void> {
		if (!await this.suspendStoreError()) {
			return;
		}
		const restart = vscode.l10n.t('Restart Supervisor');
		if (await vscode.window.showInformationMessage(
			vscode.l10n.t('Restart the supervisor to use the new location for suspended sessions.'), restart) === restart) {
			await this.restartSupervisor();
		}
	}

	/** The most bytes suspended sessions may use, from the settings; 0 means no limit. */
	private suspendMaxBytes(): number {
		return vscode.workspace.getConfiguration('kernelSupervisor').get<number>('suspend.maxSizeMB', 5120) * 1024 * 1024;
	}

	/**
	 * Asks what to do with the sessions suspended in a folder that is about
	 * to stop being the suspend location.
	 *
	 * @returns The choice, or undefined to keep the previous location.
	 */
	private async chooseRelocation(count: number, from: string, to: string): Promise<RelocateChoice | undefined> {
		const items: (vscode.MessageItem & { choice: RelocateChoice })[] = [
			{ title: vscode.l10n.t('Move'), choice: 'move' },
			{ title: vscode.l10n.t('Delete'), choice: 'delete' },
			{ title: vscode.l10n.t('Leave in Place'), choice: 'leave' },
		];
		const selected = await vscode.window.showWarningMessage(
			count === 1 ?
				vscode.l10n.t('There is 1 suspended session in the previous location. What do you want to do with it?') :
				vscode.l10n.t('There are {0} suspended sessions in the previous location. What do you want to do with them?', count),
			{
				modal: true,
				detail: vscode.l10n.t('Previous location: {0}\nNew location: {1}\n\nSessions left in the previous location can\'t be resumed until it is the suspend location again.', from, to),
			},
			...items);
		return selected?.choice;
	}

	/** Reports the outcome of moving or deleting suspended sessions. */
	private reportRelocated(choice: 'move' | 'delete', failed: number, count: number, from: string, to: string): void {
		this.log(choice === 'move' ?
			`Moved ${count - failed} of ${count} suspended sessions from ${from} to ${to}` :
			`Deleted ${count - failed} of ${count} suspended sessions from ${from}`);
		if (failed > 0) {
			vscode.window.showErrorMessage(choice === 'move' ?
				vscode.l10n.t('{0} of {1} suspended sessions could not be moved to {2}.', failed, count, to) :
				vscode.l10n.t('{0} of {1} suspended sessions could not be deleted from {2}.', failed, count, from));
		}
	}

	/**
	 * What the server does with idle sessions, from the settings.
	 */
	private idlePolicy(): IdlePolicy {
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		return idlePolicy(vscode.env.uiKind, config.get<string>('shutdownTimeout', 'immediately'),
			this.serverShutdownAction() === 'suspend');
	}

	/** What to do with idle sessions that can't be suspended, from the settings. */
	private blockedAction(): BlockedAction {
		return vscode.workspace.getConfiguration('kernelSupervisor').get<string>('suspend.blockedSessions') === 'stop' ?
			BlockedAction.Stop : BlockedAction.Keep;
	}

	/**
	 * Returns the connection information (base path, socket path, or named
	 * pipe) from the given server state.
	 *
	 * @param state The server state to extract the connection information from.
	 * @returns The connection information as a string.
	 */
	connectionInfoFromState(state: KallichoreServerState): string {
		return state.base_path ||
			(state.socket_path ? `socket:${state.socket_path}` : '') ||
			(state.named_pipe ? `npipe:${state.named_pipe}` : '');
	}

	/**
	 * Attempt to reconnect to a Kallichore server that was previously running.
	 *
	 * @param serverState The state of the server to reconnect to.
	 * @returns True if the server was successfully reconnected, false if the
	 *  server was not running.
	 * @throws An error if the server was running but could not be reconnected.
	 */
	async reconnect(serverState: KallichoreServerState): Promise<boolean> {
		// Check to see if the pid is still running
		const pid = serverState.server_pid;
		if (pid) {
			try {
				process.kill(pid, 0);
			} catch (err) {
				this.log(`Kallichore server PID ${pid} is not running`);
				return false;
			}
		}

		// Clear logs from previous connection; since we don't maintain our
		// position in the log file, we'll wind up with duplicate logs after
		// reconnecting.
		this._log.clear();
		const connectionInfo = this.connectionInfoFromState(serverState);
		this.log(`Reconnecting to Kallichore server at ${connectionInfo} (PID ${pid})`);

		// Re-establish the bearer token
		this.refreshServerState(serverState);

		// Re-establish the log stream
		if (this._logStreamer) {
			this._logStreamer.dispose();
		}
		this._logStreamer = new LogStreamer(this._log, serverState.log_path);
		this._logStreamer.watch().then(() => {
			this.log(`Streaming Kallichore server logs at ${serverState.log_path}`);
		});

		// Probe the server's status. This endpoint is not authenticated, so it
		// succeeds even if our saved bearer token is stale; that lets us detect
		// a stale connection here, before we make any authenticated calls that
		// would fail with a confusing 401.
		const status = await this._api.api.serverStatus();

		// If the server reports a different identity than the one we saved, the
		// original server has gone away and something else is now answering at
		// the same address. The saved bearer token belongs to the old server
		// and is therefore stale, so refuse to reconnect and let the caller
		// start a fresh server instead.
		const liveServerId = status.data.server_id;
		if (isServerIdentityStale(serverState.server_id, liveServerId)) {
			this.log(`Not reconnecting to Kallichore server at ${connectionInfo}: ` +
				`server identity changed (expected ${serverState.server_id}, found ` +
				`${liveServerId}). The saved bearer token is stale; a new server ` +
				`will be started.`);
			return false;
		}

		// Record the live server identity in case the saved state predates the
		// server_id field, so future identity checks have something to compare.
		if (!serverState.server_id && liveServerId) {
			serverState.server_id = liveServerId;
		}

		this._started.open();
		positron.runtime.emitPerfMark('ready');
		this.log(`Kallichore ${status.data.version} server reconnected with ${status.data.sessions} sessions`);

		// Update the idle policy from settings; web servers are configured by
		// their host
		if (vscode.env.uiKind !== vscode.UIKind.Web) {
			this.updateIdlePolicy();
		}

		// Update the resource monitor settings
		this.updateResourceMonitorConfig();

		// The shutdown action may have changed while this window was away
		this.updateShutdownAction();

		// So may the suspend location; web servers are configured by their host
		if (vscode.env.uiKind !== vscode.UIKind.Web) {
			await this.switchSuspendDir(await this._suspendLocation.currentDir());
			this.checkSuspendStore();
		}

		await KallichoreInstances.recordSupervisor(this.getWorkspaceName(), serverState);

		await this._mcp.attach(this._api.api, id => this.mcpChannelTarget(id));

		return true;
	}

	/**
	 * Called when server connection information changes, to update the API
	 * object and propagate the new API to all existing sessions.
	 *
	 * @param state The new server state
	 */
	refreshServerState(state: KallichoreServerState) {
		// Remember the state so that additions made after startup (such as the
		// MCP workspace identity) can be folded back into it and re-saved.
		this._serverState = state;

		// Update the API object with the new connection information
		this._api.loadState(state);

		// Update all existing sessions with the new API object
		for (const session of this._sessions) {
			session.refreshApi(this._api.api);
		}
	}

	/**
	 * Update what a server that has already started does with idle sessions.
	 */
	async updateIdlePolicy() {
		const policy = { ...this.idlePolicy(), idle_suspend_blocked: this.blockedAction() };
		this.log(`Updating the server's idle policy: ${JSON.stringify(policy)}`);
		try {
			await this._api.api.setServerConfiguration(policy);
		} catch (err) {
			this.log(`Failed to update the idle policy: ${summarizeError(err)}`);
		}
	}

	/**
	 * Update the shutdown action on a server that has already started. Only
	 * desktop servers take it from the settings; web servers are configured
	 * by their host.
	 *
	 * @param action The action, if it answers an `ask` setting or the setting
	 *   may not have reached this extension host yet.
	 */
	async updateShutdownAction(action = this.serverShutdownAction()) {
		this._shutdownAction = action;
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		if (vscode.env.uiKind === vscode.UIKind.Web || !config.get<boolean>('suspend.enabled', true) ||
			!this._started.isOpen()) {
			return;
		}
		try {
			await this._api.api.setServerConfiguration({ shutdown_action: action });
		} catch (err) {
			this.log(`Failed to update shutdown action to '${action}': ${summarizeError(err)}`);
		}
	}

	/**
	 * Update the resource monitor settings on the server. This is used to set
	 * the poll interval and child process accounting on a server that has
	 * already started.
	 */
	async updateResourceMonitorConfig() {
		const config = vscode.workspace.getConfiguration('kernelSupervisor');
		const resourcePollInterval = config.get<number>('resourceUsagePollInterval', 1000);
		const resourceIncludeChildren = config.get<boolean>('resourceUsageIncludeChildren', true);
		try {
			await this._api.api.setServerConfiguration({
				resource_sample_interval_ms: resourcePollInterval,
				resource_include_children: resourceIncludeChildren
			});
		} catch (err) {
			this.log(`Failed to update resource monitor settings ` +
				`(interval ${resourcePollInterval}, children ${resourceIncludeChildren}): ${summarizeError(err)}`);
		}
	}

	/**
	 * Start a long-running task that sends a heartbeat to the Kallichore server
	 * every 20 seconds. This is used to notify the server that we're connected,
	 * even if no sessions are currently running.
	 */
	async startClientHeartbeat() {
		// Wait for the server to start before starting the heartbeat loop
		await this._started.wait();

		// Get the PID of the current process to use for the heartbeat
		const pid = process.pid;
		const heartbeatPayload: ClientHeartbeat = {
			process_id: pid
		};

		// Begin the heartbeat loop
		const interval = setInterval(() => {
			if (this._started.isOpen()) {
				// The server is still started; send a heartbeat
				this._api.api.clientHeartbeat(heartbeatPayload).catch(async (err) => {
					if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') {
						// We thought the server was online, but ECONNREFUSED or
						// ENOENT suggests that it isn't. See if the server has
						// exited between heartbeats.
						this.log(
							`Connection refused while attempting to send heartbeat;` +
							`checking server status`);
						await this.testServerExited();
					} else {
						this.log(`Failed to send client heartbeat: ` +
							summarizeError(err));
					}
				});
			} else {
				// If the server is no longer started, stop this interval task
				// and start a new one when (or if) the server starts again.
				clearInterval(interval);
				setTimeout(async () => {
					this.startClientHeartbeat();
				}, 0);
			}
		}, 20000);
	}

	/**
	 * Get the environment variables an interpreter definition sets, loading its
	 * modules and running its startup script to capture the variables they set.
	 *
	 * @param definition The interpreter definition
	 * @param kernelEnv The environment variables the kernel spec sets, if any
	 */
	private async resolveDefinitionEnv(definition: InterpreterDefinition, kernelEnv: NodeJS.ProcessEnv | undefined): Promise<Record<string, string>> {
		if ((definition.startupScript || definition.modules?.length) && process.platform === 'win32') {
			this.log(`Ignoring startupScript and modules for "${definition.label}": they are not supported on Windows`);
		}
		const baseEnv: Record<string, string> = {};
		for (const [name, value] of Object.entries({ ...process.env, ...kernelEnv })) {
			if (value !== undefined) {
				baseEnv[name] = value;
			}
		}
		let env: Record<string, string>;
		try {
			const moduleInit = definition.startupScript || definition.modules?.length ? await getModuleInitScript() : undefined;
			env = await resolveDefinitionEnv(definition, baseEnv, process.platform, moduleInit);
		} catch (err) {
			throw new Error(vscode.l10n.t(
				'Setting up the interpreter "{0}" failed: {1}',
				definition.label, summarizeError(err)));
		}
		this.log(`Applying interpreter definition "${definition.label}" (env: ${Object.keys(env).join(', ') || 'none'})`);
		return env;
	}

	/**
	 * Get the environment variables that loading modules, sourcing a startup
	 * script, and setting variables produce, as for an interpreter definition,
	 * starting from this process's environment.
	 *
	 * @param setup The modules, startup script, and variables.
	 * @returns The variables that are set or changed, by name.
	 */
	async resolveEnvironmentSetup(setup: InterpreterEnvironmentSetup): Promise<Record<string, string>> {
		const baseEnv: Record<string, string> = {};
		for (const [name, value] of Object.entries(process.env)) {
			if (value !== undefined) {
				baseEnv[name] = value;
			}
		}
		const moduleInit = setup.startupScript || setup.modules?.length ? await getModuleInitScript() : undefined;
		return resolveDefinitionEnv(setup, baseEnv, process.platform, moduleInit);
	}

	/**
	 * Get a function that resolves the environment variables of the
	 * interpreter definition a runtime is a variant of. It reads the setting
	 * each time it is called, so a restart applies edits to the definition, and
	 * fails if the definition has been removed.
	 *
	 * @param runtimeMetadata The metadata of the session's runtime
	 * @param sessionId The ID of the session
	 * @returns The resolver, or undefined if the runtime is not a variant
	 */
	private definitionEnvResolver(runtimeMetadata: positron.LanguageRuntimeMetadata, sessionId: string):
		((kernelEnv: NodeJS.ProcessEnv | undefined) => Promise<Record<string, string>>) | undefined {
		const label = runtimeMetadata.interpreterDefinition;
		if (!label) {
			return undefined;
		}
		return async kernelEnv => {
			const definition = positron.runtime.findInterpreterDefinition(runtimeMetadata.languageId, label, runtimeMetadata.runtimePath);
			if (!definition) {
				throw new Error(vscode.l10n.t(
					'The interpreter "{0}" is no longer defined in the interpreters.definitions setting.',
					label));
			}
			const env = await this.resolveDefinitionEnv(definition, kernelEnv);
			this._definitionEnvBySessionId.set(sessionId, env);
			// Bring terminals up to date if a restart changed the variables.
			positron.runtime.getForegroundSession().then(async foreground => {
				if (foreground?.metadata.sessionId === sessionId) {
					await this._terminalEnvironment.update(sessionId);
				}
			}).then(undefined, err => {
				this.log(`Failed to update terminal environment: ${summarizeError(err)}`);
			});
			return env;
		};
	}

	/**
	 * Get the variables a session's interpreter definition sets, such as the
	 * ones its modules set. Used for the session's terminals, and by language
	 * extensions for the processes they start with the session's interpreter.
	 *
	 * @param session The session
	 * @returns The variables, or none if the session has no definition
	 */
	async getInterpreterDefinitionEnv(session: positron.BaseLanguageRuntimeSession): Promise<Record<string, string>> {
		const label = session.runtimeMetadata.interpreterDefinition;
		if (!label) {
			return {};
		}
		const sessionId = session.metadata.sessionId;
		let env = this._definitionEnvBySessionId.get(sessionId);
		if (!env) {
			// The session was restored rather than started in this window,
			// so capture its definition's variables now.
			const definition = positron.runtime.findInterpreterDefinition(session.runtimeMetadata.languageId, label, session.runtimeMetadata.runtimePath);
			if (!definition) {
				return {};
			}
			env = await this.resolveDefinitionEnv(definition, undefined);
			this._definitionEnvBySessionId.set(sessionId, env);
		}
		return env;
	}

	/**
	 * Create a new session for a Jupyter-compatible kernel.
	 *
	 * @param runtimeMetadata The metadata for the associated language runtime
	 * @param sessionMetadata The metadata for this specific kernel session
	 * @param kernel The Jupyter kernel spec for the kernel to be started
	 * @param dynState The kernel's initial dynamic state
	 * @param _extra Extra functionality for the kernel
	 *
	 * @returns A promise that resolves to the new session
	 * @throws An error if the session cannot be created
	 */
	async createSession(
		runtimeMetadata: positron.LanguageRuntimeMetadata,
		sessionMetadata: positron.RuntimeSessionMetadata,
		kernel: JupyterKernelSpec,
		dynState: positron.LanguageRuntimeDynState,
		_extra?: JupyterKernelExtra | undefined): Promise<JupyterLanguageRuntimeSession> {

		// Ensure the server is started before trying to create the session
		await this.ensureStarted();

		// Create the session object
		const session = new KallichoreSession(
			sessionMetadata,
			runtimeMetadata,
			dynState,
			this._api.api,
			this._api.transport,
			async () => {
				await this.testServerExited();
			},
			true,
			_extra);

		// Apply the interpreters.definitions entry this runtime is a variant
		// of, read at every start and restart so edits apply without a reload.
		session.definitionEnvResolver = this.definitionEnvResolver(runtimeMetadata, sessionMetadata.sessionId);

		this.log(`Creating session: ${JSON.stringify(sessionMetadata)}`);

		// Create the session on the server. We allow this to retry once if the server isn't started yet.
		let retried = false;
		while (true) {
			try {
				await session.create(kernel, this._mcp.connection?.workspaceId);
				break;
			} catch (err) {
				// A refused connection (the server may have exited) or a 401
				// Unauthorized (our bearer token is stale because the server was
				// replaced) both warrant re-checking the server. If it turns out
				// to be gone, testServerExited restarts it and we retry once
				// against the new server.
				if ((err.code === 'ECONNREFUSED' || err.code === 'ENOENT' || isUnauthorizedError(err)) && !retried) {
					this.log(`Could not create session (${summarizeError(err)}); checking server status`);
					await this.testServerExited();

					// If the open barrier is now open, the server was restarted;
					// retry the session creation once against it.
					if (this._started.isOpen()) {
						retried = true;
						// Point the session at the new server's API so it uses
						// the fresh bearer token rather than the stale one it
						// captured when it was created.
						session.refreshApi(this._api.api);
						continue;
					}
				}

				// Log the error; use a summary to unroll aggregate errors like
				// AggregateError
				const errorSummary = summarizeError(err);
				this.log(`Failed to create session '${sessionMetadata.sessionId}': ${errorSummary}`);
				if (err.stack) {
					this.log(`Stack trace: ${err.stack}`);
				}
				if (err.cause) {
					this.log(`Caused by: ${summarizeError(err.cause)}`);
					if (err.cause.stack) {
						this.log(`Stack trace: ${err.cause.stack}`);
					}
				}

				// Rethrow the error for the caller to handle.
				throw new Error(errorSummary);
			}
		}

		// Save the session now that it has been created on the server
		this.addDisconnectHandler(session);
		this._sessions.push(session);
		this._mcp.notifySessionsChanged();

		return session;
	}

	/**
	 * Adds a disconnect handler to a session that will check the server status
	 * when the session's websocket disconnects.
	 *
	 * @param session The session to add the disconnect handler to
	 */
	private addDisconnectHandler(session: KallichoreSession) {
		this._disposables.push(session.disconnected.event(async (evt: DisconnectedEvent) => {
			if (evt.reason === DisconnectReason.Unknown) {
				// The websocket disconnected while the session was still
				// running. This could signal a problem with the supervisor; we
				// should see if it's still running.
				this.log(`Session '${session.metadata.sessionId}' disconnected ` +
					`while in state '${evt.state}'. This is unexpected; checking server status.`);

				// If the server did not exit, and the session also appears to
				// still be running, try to reconnect the websocket. It's
				// possible the connection just got dropped or interrupted.
				const exited = await this.testServerExited();
				if (!exited) {
					this.log(`The server is still running; attempting to reconnect to session ${session.metadata.sessionId}`);
					try {
						await withTimeout(session.connect(), 2000, `Timed out reconnecting to session ${session.metadata.sessionId}`);
						this.log(`Successfully restored connection to  ${session.metadata.sessionId}`);
					} catch (err) {
						// The session could not be reconnected; mark it as
						// offline and explain to the user what happened.
						const errorMessage = summarizeError(err);
						session.markOffline('Lost connection to the session WebSocket event stream and could not restore it: ' + errorMessage);
						vscode.window.showErrorMessage(vscode.l10n.t('Unable to re-establish connection to {0}: {1}',
							session.metadata.sessionId,
							errorMessage));
					}
				}
			} else if (evt.reason === DisconnectReason.Transferred) {
				this.log(`Session '${session.metadata.sessionId}' disconnected ` +
					`because another client connected to it.`);
				if (!this._showingDisconnectedWarning) {
					this._showingDisconnectedWarning = true;
					try {
						await positron.window.showSimpleModalDialogMessage(
							vscode.l10n.t('Interpreters Disconnected'),
							vscode.l10n.t('This Positron session has been opened in another window. ' +
								'As a result, interpreters have been disconnected in the current window. Reload this window to reconnect to your sessions.'),
							vscode.l10n.t('Continue')
						);
					} finally {
						this._showingDisconnectedWarning = false;
					}
				}
			}
		}));
	}

	/**
	 * Tests the server after a session disconnects, or after an RPC fails with
	 * ECONNREFUSED or ENOENT, to see if it is still running.  If it isn't,
	 * marks all sessions as exited and restarts the server.
	 *
	 * Consider: This only tests the server's local process ID, not the server
	 * itself.  We can't use this technique on a remote server, and it doesn't
	 * handle the case where the server process is running but it's become
	 * unresponsive.
	 *
	 * @returns A promise that resolves when the server has been confirmed to
	 * be running or has been restarted. Resolves with `true` if the server did
	 * in fact exit, `false` otherwise.
	 */
	private async testServerExited(): Promise<boolean> {
		// If we're currently starting, it doesn't make sense to test the
		// server status since we're already in the process of starting it.
		if (this._starting) {
			await this._starting.promise;
			return false;
		}

		// Load the server state so we can check the process ID
		const serverState = this._api.state;

		// If there's no server state, return as we can't check its status
		if (!serverState) {
			this.log(`No Kallichore server state found; cannot test server process`);
			return false;
		}

		// Test the process ID to see if the server is still running.
		// If we have no process ID, we can't check the server status, so we
		// presume it's running to be safe.
		let serverRunning = true;
		if (serverState.server_pid) {
			try {
				process.kill(serverState.server_pid, 0);
				this.log(`Kallichore server PID ${serverState.server_pid} is still running`);
			} catch (err) {
				this.log(`Kallichore server PID ${serverState.server_pid} is not running`);
				serverRunning = false;
			}
		}

		// If the process still appears to be running, verify that it is the
		// same server instance we connected to. The status endpoint is not
		// authenticated, so this works even when our bearer token is stale. A
		// changed server_id means the original server is gone and something
		// else now answers at the same address (so our token is stale); treat
		// that the same as the server having exited so we tear down and restart.
		if (serverRunning && serverState.server_id) {
			try {
				const status = await this._api.api.serverStatus();
				const liveServerId = status.data.server_id;
				if (isServerIdentityStale(serverState.server_id, liveServerId)) {
					this.log(`Kallichore server identity changed (expected ` +
						`${serverState.server_id}, found ${liveServerId}); the saved ` +
						`bearer token is stale. Treating the server as exited.`);
					serverRunning = false;
				}
			} catch (err) {
				// If we cannot reach the server to check its identity, leave the
				// decision to the process check above; an unreachable server
				// surfaces elsewhere as ECONNREFUSED/ENOENT.
				this.log(`Could not verify Kallichore server identity: ${summarizeError(err)}`);
			}
		}

		// The server is still running; nothing to do
		if (serverRunning) {
			return false;
		}

		// The server has exited. Remove its record from the instances
		await KallichoreInstances.removeByPid(serverState.server_pid);

		// Clean up the state so we don't try to reconnect to a server that
		// isn't running.
		if (this._reconnect) {
			await this.saveServerState(undefined);
		}

		// We need to mark all sessions as exited since (at least right now)
		// they cannot live without the supervisor.
		let hadAbend = false;
		for (const session of this._sessions) {
			if (session.runtimeState !== positron.RuntimeState.Exited) {
				hadAbend = true;
				this.log(`Marking session ${session.metadata.sessionId} as exited because the server is no longer running`);
				session.markExited(1, positron.RuntimeExitReason.Error);
			}
		}

		// Forget the sessions; they will not exist on the new server.
		this._sessions.length = 0;
		this._definitionEnvBySessionId.clear();

		// Stop streaming the logs from the old server
		if (this._logStreamer) {
			this._logStreamer.dispose();
			this._logStreamer = undefined;
		}

		// Reset the start barrier and start the server again.
		this._starting = undefined;
		this._started = new Barrier();
		try {
			// Start the server again
			await this.ensureStarted();

			// If any sessions were running, show a message to the user
			if (hadAbend) {
				vscode.window.showInformationMessage(
					vscode.l10n.t('The process supervising the interpreters has exited unexpectedly and was automatically restarted. You may need to start your interpreter again.'));
			}

		} catch (err) {
			vscode.window.showInformationMessage(
				vscode.l10n.t('The process supervising the interpreters has exited unexpectedly and could not automatically restarted: ' + err));
		}

		// The server did exit.
		return true;
	}

	/**
	 * Validate an existing session for a Jupyter-compatible kernel.
	 */
	async validateSession(sessionId: string): Promise<boolean> {
		// Wait for the server to start if it's not already running
		await this.ensureStarted();

		try {
			// Get the session status from the server
			const session = await this._api.api.getSession(sessionId);

			// A suspended session is valid only in the window it belongs to.
			if (session.data.status === Status.Suspended || session.data.status === Status.Suspending) {
				return isSuspendedHere(session.data);
			}

			// The session is valid if it's in one of the running states (i.e.
			// not 'never started' or 'exited').
			//
			// Consider: This creates an edge case for sessions that exit
			// naturally before the idle shutdown timeout has expired. Those
			// sessions will be considered invalid, so Positron will not
			// reconnect to them and there will be no way to see any output
			// they emitted between the time Positron was closed and the time
			// the session exited.
			const status = session.data.status;
			return status !== Status.Exited && status !== Status.Uninitialized;
		} catch (e) {
			// Swallow errors; we're just checking to see if the session is
			// alive.
			if (isAxiosError(e) && e.status === 404) {
				// This is the expected error if the session is not found
				return false;
			}

			// Other errors are unexpected; log them and return false
			this.log(`Error validating session ${sessionId}: ${summarizeError(e)}`);
		}

		return false;
	}

	/**
	 * Restores (reconnects to) an already running session on the Kallichore
	 * server.
	 *
	 * @param runtimeMetadata The metadata for the associated language runtime
	 * @param sessionMetadata The metadata for the session to be restored
	 * @param dynState The kernel's initial dynamic state
	 * @returns The restored session
	 */
	async restoreSession(
		runtimeMetadata: positron.LanguageRuntimeMetadata,
		sessionMetadata: positron.RuntimeSessionMetadata,
		dynState: positron.LanguageRuntimeDynState
	): Promise<JupyterLanguageRuntimeSession> {

		// Ensure the server is started before trying to restore the session
		await this.ensureStarted();

		return new Promise<JupyterLanguageRuntimeSession>((resolve, reject) => {
			this._api.api.getSession(sessionMetadata.sessionId).then(async (response) => {
				// Make sure the session is still running; it may have exited
				// while we were disconnected.
				const kcSession = response.data;
				if (kcSession.status === Status.Exited) {
					this.log(`Attempt to reconnect to session ${sessionMetadata.sessionId} failed because it is no longer running`);
					reject(`Session (${sessionMetadata.sessionId}) is no longer running`);
					return;
				}

				// Create the session object
				const session = new KallichoreSession(sessionMetadata, runtimeMetadata, {
					sessionName: dynState.sessionName,
					continuationPrompt: kcSession.continuation_prompt,
					inputPrompt: kcSession.input_prompt
				}, this._api.api, this._api.transport, async () => { await this.testServerExited() }, false);
				session.definitionEnvResolver = this.definitionEnvResolver(runtimeMetadata, sessionMetadata.sessionId);
				session.mcpWorkspaceId = this._mcp.connection?.workspaceId;

				// Restore the session from the server
				try {
					session.restoreFromServer(kcSession);
				} catch (err) {
					this.log(`Failed to restore session ${sessionMetadata.sessionId}: ${JSON.stringify(err)}`);
					if (err.code === 'ECONNREFUSED') {
						this.log(`Connection refused while attempting to restore session; checking server status`);
						await this.testServerExited();
					}
					if (err.code === 'ENOENT') {
						this.log(`Socket/pipe not found while attempting to restore session; checking server status`);
						await this.testServerExited();
					}
					reject(err);
				}
				// Save the session
				this.addDisconnectHandler(session);
				this._sessions.push(session);
				this._mcp.notifySessionsChanged();
				resolve(session);
			}).catch((err) => {
				if (isAxiosError(err)) {
					const message = summarizeAxiosError(err);
					this.log(`Failed to reconnect to session ${sessionMetadata.sessionId}: ${message}`);
					reject(message);
					return;
				}
				this.log(`Failed to reconnect to session ${sessionMetadata.sessionId}: ${JSON.stringify(err)}`);
				reject(err);
			});
		});
	}

	/**
	 * Gets the status of the Kallichore server.
	 *
	 * @returns The server status.
	 */
	public async serverStatus(): Promise<ServerStatus> {
		const status = await this._api.api.serverStatus();
		return status.data;
	}

	/**
	 * Shut down the supervisor server because the application is quitting.
	 *
	 * Only servers that share the application's lifetime are shut down (see
	 * {@link serverSharesApplicationLifetime}); detached servers configured to
	 * outlive the application are left running so they can be reconnected to on
	 * the next launch. With the `suspend` shutdown action, the server suspends
	 * its sessions after it responds, then exits.
	 *
	 * Historically we relied on the server exiting on its own when its terminal
	 * was torn down on quit. That depends on the OS propagating SIGHUP through
	 * the pty's process group down to the (grand)child server process, which is
	 * fragile and is not reliable across pty host changes; an orphaned server
	 * would then linger until its idle-shutdown timeout reaped it. We now ask
	 * the server to shut down explicitly instead.
	 *
	 * Best-effort: the extension host is being torn down, so we bound the wait
	 * and swallow errors rather than blocking the application's exit.
	 */
	async shutdownForQuit(): Promise<void> {
		// Detached servers are meant to outlive the application; leave them
		// running so they can be reconnected to on the next launch.
		if (!this.serverSharesApplicationLifetime()) {
			return;
		}

		// If the server never came online there's nothing to shut down.
		if (!this._started.isOpen()) {
			return;
		}

		try {
			// Bound the wait since the extension host is being torn down and we
			// cannot block the application's exit indefinitely.
			await this._api.api.shutdownServer(
				{ suspend: (this._shutdownAction ?? this.serverShutdownAction()) === 'suspend' }, { timeout: 2000 });
			this.log('Requested Kallichore server shutdown on quit');
		} catch (err) {
			// Not fatal; the server's idle-shutdown timeout is the backstop.
			this.log(`Failed to shut down Kallichore server on quit: ${summarizeError(err)}`);
		}

		// Kill the terminal hosting the server so its shell doesn't linger.
		if (this._terminal) {
			this._terminal.dispose();
			this._terminal = undefined;
		}
	}

	/**
	 * Removes the wrapper script output files of the servers that this window
	 * started, along with their log directories when the servers shut down
	 * with the application. `dispose()` is synchronous and cannot wait for
	 * file removal, so call this before `dispose()` at quit.
	 */
	async removeOutputFiles(): Promise<void> {
		// A server that outlives the application keeps writing its log, which
		// the next launch streams when it reconnects
		const keepLogs = !this.serverSharesApplicationLifetime();
		const outFiles = this._outFiles.splice(0);
		await Promise.all(outFiles.map(async outFile => {
			const target = keepLogs ? outFile : path.dirname(outFile);
			try {
				// Retry while the exiting server may still hold its logs open
				// (EBUSY/EPERM on Windows)
				await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 3 });
			} catch (err) {
				this.log(`Error cleaning up ${target}: ${err}`);
			}
		}));
	}

	/**
	 * Clean up the Kallichore server and all sessions. Note that this doesn't
	 * actually remove the sessions from the server; it just disconnects them
	 * from the API.
	 */
	dispose() {
		// Dispose of each session
		this._sessions.forEach(session => session.dispose());
		this._sessions.length = 0;

		// Dispose of the log streamer
		if (this._logStreamer) {
			this._logStreamer.dispose();
			this._logStreamer = undefined;
		}

		// Dispose of any other disposables
		this._disposables.forEach(disposable => disposable.dispose());
	}

	/**
	 * Attempts to locate a copy of the Kallichore server binary.
	 *
	 * @returns A path to the Kallichore server binary.
	 * @throws An error if the server binary cannot be found.
	 */
	async getKallichorePath(): Promise<string> {

		// Get the name of the server binary for the current platform
		const serverBin = os.platform() === 'win32' ? 'kcserver.exe' : 'kcserver';

		// Look for locally built Debug or Release server binaries. If both exist, we'll use
		// whichever is newest. This is the location where the kernel is typically built
		// by developers, who have `positron` and `kallichore` directories side-by-side.
		let devBinary: string | undefined;
		const positronParent = path.dirname(path.dirname(path.dirname(this._context.extensionPath)));
		const devDebugBinary = path.join(positronParent, 'kallichore', 'target', 'debug', serverBin);
		const devReleaseBinary = path.join(positronParent, 'kallichore', 'target', 'release', serverBin);
		const modifiedTime = async (file: string) =>
			(await fs.promises.stat(file).catch(() => undefined))?.mtime;
		const debugModified = await modifiedTime(devDebugBinary);
		const releaseModified = await modifiedTime(devReleaseBinary);

		if (debugModified) {
			devBinary = (releaseModified && releaseModified > debugModified) ? devReleaseBinary : devDebugBinary;
		} else if (releaseModified) {
			devBinary = devReleaseBinary;
		}
		if (devBinary) {
			this.log(`Loading Kallichore from disk in adjacent repository (${devBinary}). Make sure it's up-to-date.`);
			return devBinary;
		}

		// Now try the default (embedded) kernel. This is where the kernel is placed in
		// development and release builds.
		const embeddedBinary = path.join(
			this._context.extensionPath, 'resources', 'kallichore', serverBin);
		try {
			await fs.promises.access(embeddedBinary);
			return embeddedBinary;
		} catch {
			// Not found; fall through to the error below
		}

		throw new Error(`Kallichore server not found (expected at ${embeddedBinary})`);
	}

	/**
	 * Reconnects to the active session, if one exists. Primarily useful as a
	 * troubleshooting tool.
	 */
	async reconnectActiveSession() {
		// Get the foreground session from the Positron API
		const session = await positron.runtime.getForegroundSession();
		if (!session) {
			vscode.window.showInformationMessage(vscode.l10n.t('No active session to reconnect to'));
			return;
		}

		// Find the session in our list
		const kallichoreSession = this._sessions.find(s => s.metadata.sessionId === session.metadata.sessionId);
		const sessionName = (await session.getDynState()).sessionName;
		if (!kallichoreSession) {
			vscode.window.showInformationMessage(vscode.l10n.t('Active session {0} not managed by the kernel supervisor', sessionName));
			return;
		}

		// Ensure the session is still active
		if (kallichoreSession.runtimeState === positron.RuntimeState.Exited) {
			vscode.window.showInformationMessage(vscode.l10n.t('Session {0} is not running', sessionName));
			return;
		}

		// Disconnect the session; since the session is active, this should
		// trigger a reconnect.
		kallichoreSession.log('Disconnecting by user request', vscode.LogLevel.Info);
		kallichoreSession.disconnect();
	}

	/**
	 * Restarts the supervisor. With suspend enabled, running sessions are
	 * suspended first and resumed afterwards, and suspended sessions are kept;
	 * otherwise all sessions end.
	 */
	private async restartSupervisor(): Promise<void> {

		// If we never started the supervisor, just start it
		if (!this._started.isOpen()) {
			return this.ensureStarted();
		}

		// Suspend the running sessions; the workbench asks the user what to do
		// with those that can't be, and gives the sessions to resume, or
		// nothing if the user cancelled.
		const keepSuspended = vscode.workspace.getConfiguration('kernelSupervisor').get<boolean>('suspend.enabled', true);
		let resume: string[] = [];
		if (keepSuspended) {
			const suspended = await vscode.commands.executeCommand<string[] | undefined>(
				'workbench.action.language.runtime.suspendForSupervisorRestart');
			if (!suspended) {
				return;
			}
			resume = suspended;
		}

		this.log('Restarting Kallichore server');
		const existingState = this._api.state;

		// End the sessions that are not suspended. Suspended sessions are in
		// the suspend store, where the new server finds them.
		const kept = this._sessions.filter(session =>
			keepSuspended && session.runtimeState === positron.RuntimeState.Suspended);
		this._sessions.forEach(session => {
			if (!kept.includes(session)) {
				session.markExited(0, positron.RuntimeExitReason.Shutdown);
				session.dispose();
			}
		});
		this._sessions.splice(0, this._sessions.length, ...kept);
		this._definitionEnvBySessionId.clear();

		// Clear the saved state so we don't try to reconnect to the old server
		await this.saveServerState(undefined);

		// Shut down the server itself
		try {
			await this._api.api.shutdownServer({ suspend: false });
		} catch (err) {
			// We can start a new server even if we failed to shut down the old
			// one, so just log this error
			const message = summarizeError(err);
			this.log(`Failed to shut down Kallichore server: ${message}`);
		}

		// Remove the existing server record
		if (existingState) {
			await KallichoreInstances.removeByPid(existingState.server_pid);
		}

		// If we know the terminal, kill it
		if (this._terminal) {
			this._terminal.dispose();
			this._terminal = undefined;
		}

		// Reset the start barrier
		this._started = new Barrier();

		// Start the new server
		try {
			await this.ensureStarted();
			for (const session of kept) {
				session.mcpWorkspaceId = this._mcp.connection?.workspaceId;
			}
			await Promise.all(resume.map(sessionId => vscode.commands.executeCommand(
				'workbench.action.language.runtime.resumeSession', sessionId)));
			vscode.window.showInformationMessage(vscode.l10n.t('Kernel supervisor successfully restarted'));
		} catch (err) {
			vscode.window.showErrorMessage(vscode.l10n.t('Failed to restart kernel supervisor: {0}', summarizeError(err)));
		}
	}

	/**
	 * Log an output message to the output channel.
	 *
	 * This will format the message with a timestamp and the Positron prefix.
	 * Since the output channel contains streaming logs from the supervisor,
	 * this helps identify messages that are specifically from extension side.
	 *
	 * @param message
	 */
	private log(message: string) {
		// Format the time as HH:MM:SS in UTC
		const logTime = new Date().toISOString().substring(11, 19);
		this._log.appendLine(`${logTime} [Positron] ${message}`);
	}

	private getWorkspaceName(): string | undefined {
		if (vscode.workspace.name) {
			return vscode.workspace.name;
		}
		const firstWorkspace = vscode.workspace.workspaceFolders?.[0];
		return firstWorkspace?.name;
	}
}
