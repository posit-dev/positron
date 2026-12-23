/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

// eslint-disable-next-line import/no-unresolved
import * as positron from 'positron';

export interface JupyterSessionState {
	/** The Jupyter session identifier; sent as part of every message */
	sessionId: string;

	/** The log file the kernel is writing to */
	logFile: string;

	/** The profile file the kernel is writing to */
	profileFile?: string;

	/** The connection file specifying the ZeroMQ ports, signing keys, etc. */
	connectionFile: string;

	/** The ID of the kernel's process, or 0 if the process is not running */
	processId: number;
}

export interface JupyterSession {
	readonly state: JupyterSessionState;
}

export interface JupyterKernel {
	connectToSession(session: JupyterSession): Promise<void>;
	log(msg: string): void;
}

/**
 * This set of type definitions defines the interfaces used by the Positron
 * Supervisor extension.
 */

/**
 * Represents a registered Jupyter Kernel. These types are defined in the
 * Jupyter documentation at:
 *
 * https://jupyter-client.readthedocs.io/en/stable/kernels.html#kernel-specs
 */
export interface JupyterKernelSpec {
	/** Command used to start the kernel and an array of command line arguments */
	argv: Array<string>;

	/** The kernel's display name */
	display_name: string;  // eslint-disable-line

	/** The language the kernel executes */
	language: string;

	/** Interrupt mode (signal or message) */
	interrupt_mode?: 'signal' | 'message'; // eslint-disable-line

	/** Environment variables to set when starting the kernel */
	env?: NodeJS.ProcessEnv;

	/**
	 * The Jupyter protocol version to use when connecting to the kernel.
	 *
	 * When protocol >= 5.5 is used, the supervisor will use a handshake
	 * to negotiate ports instead of picking them ahead of time (JEP 66)
	 */
	kernel_protocol_version: string; // eslint-disable-line

	/** Optional preflight command to run before starting the kernel */
	startup_command?: string;

	/** Function that starts the kernel given a JupyterSession object.
	 *  This is used to start the kernel if it's provided. In this case `argv`
	 *  is ignored.
	*/
	startKernel?: (session: JupyterSession, kernel: JupyterKernel) => Promise<void>;
}

/**
 * A language runtime that wraps a Jupyter kernel.
 */
export interface JupyterLanguageRuntimeSession extends positron.LanguageRuntimeSession {
	/**
	 * Convenience method for starting the Positron LSP server, if the
	 * language runtime supports it.
	 *
	 * @param clientId The ID of the client comm, created with
	 *  `createPositronLspClientId()`.
	 * @param ipAddress The address of the client that will connect to the
	 *  language server.
	 */
	startPositronLsp(clientId: string, ipAddress: string): Promise<number>;

	/**
	 * Convenience method for creating a client id to pass to
	 * `startPositronLsp()`. The caller can later remove the client using this
	 * id as well.
	 */
	createPositronLspClientId(): string;

	/**
	 * Start a comm for communication between frontend and backend.
	 *
	 * Unlike Positron clients, this kind of comm is private to the calling
	 * extension and its kernel. They open a direct line of communication that
	 * lives entirely on the extension host.
	 *
	 * The messages sent over these comms are expected to conform to JSON-RPC:
	 * - The message type is encoded in the `method` field.
	 * - Parameters are optional and encoded as object (named list of
	 *   parameters) in the `params` field.
	 * - If a response is expected, add an `id` field to indicate that this is a
	 *   request. This ID field is redundant with the one used in the Jupyter
	 *   layer but allows applications to make a distinction between notifications
	 *   and requests.
	 *
	 * Responses to requests follow this format:
	 * - `result` or `error` field.
	 * - `id` field corresponding to the request's `id`.
	 *
	 * @param target_name Comm type, also used to generate comm identifier.
	 * @param params Optionally, additional parameters included in `comm_open`.
	 */
	createComm(
		target_name: string,
		params?: Record<string, unknown>,
	): Promise<Comm>;

	/**
	 * Create a server comm.
	 *
	 * Server comms are a special type of comms (see `createComm()`) that
	 * wrap a TCP server (e.g. an LSP or DAP server). The backend is expected to
	 * handle `comm_open` messages for `targetName` comms in the following way:
	 *
	 * - The `comm_open` messages includes an `ip_address` field. The server
	 *   must be started on this addess. The server, and not the client, picks
	 *   the port to prevent race conditions where a port becomes used between
	 *   the time it was picked by the frontend and handled by the backend.
	 *
	 * - Once the server is started at `ip_address` on a port, the backend sends
	 *   back a notification message of type (method) `server_started` that
	 *   includes a field `port`.
	 *
	 * @param targetName The name of the comm target
	 * @param ip_address The IP address to which the server should bind to.
	 * @returns A promise that resolves to a tuple of [Comm, port number]
	 *   once the server has been started on the backend side.
	 */
	createServerComm(targetName: string, ip_address: string): Promise<[Comm, number]>;

	/**
	 * Constructs a new DapComm instance.
	 * Must be disposed. See `DapComm` documentation.
	 *
	 * @param session The Jupyter language runtime session.
	 * @param targetName The name of the comm target.
	 * @param debugType The type of debugger, as required by `vscode.DebugConfiguration.type`.
	 * @param debugName The name of the debugger, as required by `vscode.DebugConfiguration.name`.
	 * @returns A new `DapComm` instance.
	 */
	createDapComm(
		targetName: string,
		debugType: string,
		debugName: string,
	): Promise<DapComm>;

	/**
	 * Method for emitting a message to the language server's Jupyter output
	 * channel.
	 *
	 * @param message A message to emit to the Jupyter log.
	 * @param logLevel Optionally, the log level of the message.
	 */
	emitJupyterLog(message: string, logLevel?: vscode.LogLevel): void;

	/**
	 * Checks whether the session can be suspended, without suspending it.
	 */
	checkSuspend(): Promise<positron.RuntimeSuspendCheck>;

	/**
	 * Suspends the session: the kernel saves its state and exits. Resolves
	 * when it has; rejects if the suspend is blocked, fails or is cancelled.
	 *
	 * @param force Suspend even if objects can't be saved or child processes are running.
	 * @param blockUnserializable Reject with an error named `SuspendUnserializable`, whatever `force` and the settings say, if objects can't be saved.
	 */
	suspend(force: boolean, blockUnserializable?: boolean): Promise<void>;

	/**
	 * Cancels a suspend in progress.
	 */
	cancelSuspend(): Promise<void>;

	/**
	 * Resumes a suspended session with a new kernel process. Resolves when the
	 * kernel is ready; its saved state keeps loading in the background.
	 *
	 * @param kernelSpec A fresh kernel spec for the new process
	 */
	resumeKernel(kernelSpec: JupyterKernelSpec): Promise<positron.LanguageRuntimeInfo>;

	/**
	 * Acts on the saved state of a resumed session.
	 *
	 * @param action The action to take
	 * @param names The objects to act on; all when absent
	 */
	restoreState(action: positron.RuntimeRestoreAction, names?: string[]): Promise<void>;

	/** Fires as the kernel saves its state */
	onDidChangeSuspendProgress: vscode.Event<positron.RuntimeSuspendProgress>;

	/** Fires as a resumed kernel loads its saved state */
	onDidChangeRestoreProgress: vscode.Event<positron.RuntimeRestoreProgress>;

	/**
	 * A Jupyter kernel is guaranteed to have a `showOutput()`
	 * method, so we declare it non-optional.
	 *
	 * @param channel The name of the output channel to show.
	 * If not provided, the default channel is shown.
	 */
	showOutput(channel?: positron.LanguageRuntimeSessionChannel): void;

	/**
	 * Return a list of output channels
	 *
	 * @returns A list of output channels available on this runtime
	 */
	listOutputChannels(): positron.LanguageRuntimeSessionChannel[];

	/**
	 * A Jupyter kernel is guaranteed to have a `callMethod()` method; it uses
	 * the frontend comm to send a message to the kernel and wait for a
	 * response.
	 */
	callMethod(method: string, ...args: Array<any>): Promise<any>;

	/**
	 * Evaluates a code fragment silently in the runtime and returns the
	 * JSON-serialized result, without displaying output in the console.
	 *
	 * Prefer callMethod if you are able to add a method on the kernel side;
	 * evaluate should only be used for ad-hoc code execution. Extreme caution
	 * should be used if any portion of the code string being evaluated is
	 * derived from user input, as this presents a security risk.
	 *
	 * @param code The code string to evaluate
	 * @returns A promise that resolves with the result of the evaluation
	 */
	evaluate(code: string): Promise<positron.EvalResult>;

	/**
	 * Return logfile path
	 */
	getKernelLogFile(): string;
}

/**
 * The Positron Supervisor API as exposed by the Positron Supervisor extension.
 */
export interface PositronSupervisorApi extends vscode.Disposable {

	/**
	 * Create a session for a Jupyter-compatible kernel.
	 *
	 * @param runtimeMetadata The metadata for the language runtime to be
	 * wrapped by the adapter.
	 * @param sessionMetadata The metadata for the session to be created.
	 * @param kernel A Jupyter kernel spec containing the information needed to
	 *   start the kernel.
	 * @param dynState The initial dynamic state of the session.
	 * @param extra Optional implementations for extra functionality.
	 *
	 * @returns A JupyterLanguageRuntimeSession that wraps the kernel.
	 */
	createSession(
		runtimeMetadata: positron.LanguageRuntimeMetadata,
		sessionMetadata: positron.RuntimeSessionMetadata,
		kernel: JupyterKernelSpec,
		dynState: positron.LanguageRuntimeDynState,
		extra?: JupyterKernelExtra | undefined,
	): Promise<JupyterLanguageRuntimeSession>;

	/**
	 * Validate an existing session for a Jupyter-compatible kernel.
	 */
	validateSession(sessionId: string): Promise<boolean>;

	/**
	 * Get the environment variables a session's interpreter definition (from
	 * the `interpreters.definitions` setting) sets, including the ones its
	 * modules and startup script set. The values are complete: a variable the
	 * definition adds to, such as PATH, includes the value the interpreter
	 * started from.
	 *
	 * @param session The session.
	 * @returns The variables, or none if the session's runtime has no definition.
	 * @throws If the definition's modules or startup script fail.
	 */
	getInterpreterDefinitionEnv(session: positron.BaseLanguageRuntimeSession): Promise<Record<string, string>>;

	/**
	 * Get the environment variables that loading environment modules,
	 * sourcing a startup script, and setting variables produce, the same way
	 * an interpreter definition's are resolved. Modules and startup scripts
	 * are skipped on Windows.
	 *
	 * @param setup The modules to load, the startup script to source, and the
	 *   variables to set.
	 * @returns The variables that are set or changed, by name. The values are
	 *   complete: a variable the setup adds to, such as PATH, includes its
	 *   value in this process.
	 * @throws If the modules or the startup script fail.
	 */
	resolveEnvironmentSetup(setup: {
		readonly modules?: readonly string[];
		readonly startupScript?: string;
		readonly env?: Readonly<Record<string, string>>;
	}): Promise<Record<string, string>>;

	/**
	 * Restore a session for a Jupyter-compatible kernel.
	 *
	 * @param runtimeMetadata The metadata for the language runtime to be
	 * wrapped by the adapter.
	 * @param sessionMetadata The metadata for the session to be reconnected.
	 * @param dynState The initial dynamic state of the session.
	 *
	 * @returns A JupyterLanguageRuntimeSession that wraps the kernel.
	 */
	restoreSession(
		runtimeMetadata: positron.LanguageRuntimeMetadata,
		sessionMetadata: positron.RuntimeSessionMetadata,
		dynState: positron.LanguageRuntimeDynState,
	): Promise<JupyterLanguageRuntimeSession>;
}

/** Specific functionality implemented by runtimes */
export interface JupyterKernelExtra {
	attachOnStartup?: {
		init: (args: Array<string>) => void;
		attach: () => Promise<void>;
	};
	sleepOnStartup?: {
		init: (args: Array<string>, delay: number) => void;
	};
}

/**
 * Comm between an extension and its kernel.
 *
 * This type of comm is not mapped to a Positron client. It lives entirely in
 * the extension space and allows a direct line of communication between an
 * extension and its kernel.
 *
 * It's a disposable. Dispose of it once it's closed or you're no longer using
 * it. If the comm has not already been closed by the kernel, a client-initiated
 * `comm_close` message is emitted to clean the comm on the backend side.
 */
export interface Comm {
	/** The comm ID. */
	id: string;

	/**
	 * Async-iterable for messages sent from backend.
	 *
	 * - This receiver channel _must_ be awaited and handled to exhaustion.
	 * - When exhausted, you _must_ dispose of the comm.
	 *
	 * Yields `CommBackendMessage` messages which are a tagged union of
	 * notifications and requests. If a request, the `handle` method _must_ be
	 * called (see `CommBackendMessage` documentation).
	 */
	receiver: ReceiverChannel<CommBackendMessage>;

	/**
	 * Send a notification to the backend comm.
	 * Throws `CommClosedError` if comm was closed.
	 */
	notify: (method: string, params?: Record<string, unknown>) => void;

	/**
	 * Make a request to the backend comm.
	 *
	 * Resolves when backend responds with the result.
	 * Throws:
	 * - `CommClosedError` if comm was closed
	 * - `CommRpcError` for RPC errors.
	 */
	request: (method: string, params?: Record<string, unknown>) => Promise<any>;

	/** Clear resources and sends `comm_close` to backend comm (unless the channel
		* was closed by the backend already). */
	dispose: () => Promise<void>;
}

/**
 * Async-iterable receiver channel for comm messages from the backend.
 * The messages are buffered and must be received as long as the channel is open.
 * Dispose to close.
 */
export interface ReceiverChannel<T> extends AsyncIterable<T>, vscode.Disposable {
	next(): Promise<IteratorResult<T>>;
}

/**
 * Base class for communication errors.
 */
export interface CommError extends Error {
	readonly name: 'CommError' | 'CommClosedError' | 'CommRpcError';
	readonly method?: string;
}

/**
 * Error thrown when attempting to communicate through a closed channel.
 */
export interface CommClosedError extends CommError {
	readonly name: 'CommClosedError';
}

/**
 * Error thrown for RPC-specific errors with error codes.
 */
export interface CommRpcError extends CommError {
	readonly name: 'CommRpcError';
	readonly code: number;
}

/**
 * Message from the backend.
 *
 * If a request, the `handle` method _must_ be called.
 * Throw an error from `handle` to reject the request (e.g. if `method` is unknown).
 *
 * Note: Requests are currently not possible, see
 * <https://github.com/posit-dev/positron/issues/2061>
 */
export type CommBackendMessage =
	| {
		kind: 'request';
		method: string;
		params?: Record<string, unknown>;
		handle: (handler: () => any) => void;
	}
	| {
		kind: 'notification';
		method: string;
		params?: Record<string, unknown>;
	};

/**
 * A Debug Adapter Protocol (DAP) comm.
 *
 * This wraps a `Comm` that:
 *
 * - Implements the server protocol (see `createComm()` and
 *   `JupyterLanguageRuntimeSession::createServerComm()`).
 *
 * - Optionally handles a standard set of DAP comm messages.
 *
 * Must be disposed when no longer in use or if `comm.receiver` is exhausted.
 * Disposing the `DapComm` automatically disposes of the nested `Comm`.
 */
export interface DapComm {
	/** The `targetName` passed to `create()`. */
	readonly targetName: string;

	/** The `debugType` passed to `create()`. */
	readonly debugType: string;

	/** The `debugName` passed to `create()`. */
	readonly debugName: string;

	/**
	 * The comm for the DAP.
	 * Use it to receive messages or make notifications and requests.
	 */
	readonly comm: Comm;

	/**
	 * The port on which the DAP server is listening.
	 */
	readonly port: number;

	/**
	 * Handle a message received via `this.comm.receiver`.
	 *
	 * This is optional. If called, these message types are handled:
	 *
	 * - `start_debug`: A debugging session is started from the frontend side,
	 *   connecting to `this.serverPort`.
	 *
	 * - `execute`: A command is visibly executed in the console. Can be used to
	 *   handle DAP requests like "step" via the console, delegating to the
	 *   interpreter's own debugging infrastructure.
	 *
	 * - `restart`: The console session is restarted. Can be used to handle a
	 *   restart DAP request on the backend side.
	 *
	 * Returns whether the message was handled. Note that if the message was not
	 * handled, you _must_ check whether the message is a request, and either
	 * handle or reject it in that case.
	 */
	handleMessage(msg: any): Promise<boolean>;

	/** Connect to the DAP server. */
	connect(): Promise<void>;

	/** Disconnect from the DAP server. */
	disconnect(): Promise<void>;

	/**
	 * Dispose of the underlying comm.
	 * Must be called if the DAP comm is no longer in use.
	 * Closes the comm if not done already.
	 */
	dispose(): void;
}
