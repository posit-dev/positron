/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IRuntimeClientInstance } from './languageRuntimeClientInstance.js';
import { ILanguageRuntimeSession } from '../../runtimeSession/common/runtimeSessionService.js';

export const ILanguageRuntimeService = createDecorator<ILanguageRuntimeService>('languageRuntimeService');

/**
 * Formats a language runtime metadata for logging.
 *
 * @param metadata The language runtime metadata to format for logging.
 *
 * @returns A string suitable for logging the language runtime.
 */
export const formatLanguageRuntimeMetadata = (metadata: ILanguageRuntimeMetadata) =>
	`${metadata.runtimeId} ` +
	`(language: ${metadata.languageName} ` +
	`name: ${metadata.runtimeName} ` +
	`version: ${metadata.languageVersion})`;

/**
 * Returns the display path for a runtime, preferring the human-friendly
 * runtimeDisplayPath (which may use ~ shorthand) over the raw runtimePath.
 * Use this everywhere a path is shown to the user.
 */
export const getRuntimeDisplayPath = (metadata: Pick<ILanguageRuntimeMetadata, 'runtimePath' | 'runtimeDisplayPath'>): string =>
	metadata.runtimeDisplayPath ?? metadata.runtimePath;

/**
 * Orders runtimes the way the interpreter picker lists them: picker group,
 * then rowOrder, then version descending, then label.
 */
export function comparePickerRuntimes(a: ILanguageRuntimeMetadata, b: ILanguageRuntimeMetadata): number {
	const groupOrder = (a.picker?.groupOrder ?? 0) - (b.picker?.groupOrder ?? 0);
	if (groupOrder !== 0) {
		return groupOrder;
	}
	const rowOrder = (a.picker?.rowOrder ?? 0) - (b.picker?.rowOrder ?? 0);
	if (rowOrder !== 0) {
		return rowOrder;
	}
	const aVersion = (a.languageVersion ?? '').split('.').map(Number);
	const bVersion = (b.languageVersion ?? '').split('.').map(Number);
	for (let i = 0; i < Math.max(aVersion.length, bVersion.length); i++) {
		const diff = (bVersion[i] || 0) - (aVersion[i] || 0);
		if (diff !== 0) {
			return diff;
		}
	}
	return (a.picker?.label ?? a.runtimeName).localeCompare(b.picker?.label ?? b.runtimeName);
}

/**
 * Formats a language runtime session for logging.
 *
 * @param languageRuntimeSession The language runtime session to format for logging.
 *
 * @returns A string suitable for logging the language runtime.
 */
export const formatLanguageRuntimeSession = (session: ILanguageRuntimeSession) => {
	return `Session ${session.dynState.sessionName} (${session.sessionId}) from runtime ${formatLanguageRuntimeMetadata(session.runtimeMetadata)}`;
};

/**
 * LanguageRuntimeMessage is an interface that defines an event occurring in a
 * language runtime, such as outputting text or plots.
 */
export interface ILanguageRuntimeMessage {
	/** The event ID */
	id: string;

	/** The type of event */
	type: LanguageRuntimeMessageType;

	/** The event clock time at which the event occurred */
	event_clock: number;

	/** The ID of this event's parent (the event that caused it), if applicable */
	parent_id: string;

	/** The message's date and time, in ISO 8601 format */
	when: string;

	/** Additional metadata, if any */
	metadata?: Record<string, unknown>;

	/** Additional binary data, if any */
	buffers?: VSBuffer[];
}

/**
 * An enum representing the different kinds of runtime output.
 */
export enum RuntimeOutputKind {
	/**
	 * Plain text output. Typically displayed only in the Console.
	 */
	Text = 'text',

	/**
	 * A static image, such as a PNG or JPG. These are typically displayed as
	 * plots.
	 */
	StaticImage = 'static_image',

	/**
	 * HTML that should be displayed inline. This is typically used for small
	 * HTML fragments that can be displayed directly in the Console. Inline HTML
	 * is heavily sanitized and doesn't support scripts or active content.
	 *
	 * Example: Simple display of Jupyter HTML tables.
	 */
	InlineHtml = 'inline_html',

	/**
	 * Viewer widget. This is typically displayed in the Viewer pane inside
	 * a WebView.
	 *
	 * Example: Interactive DataTables.
	 */
	ViewerWidget = 'viewer_widget',

	/**
	 * Plot widget. This is typically displayed in the Plots pane inside a
	 * WebView.
	 *
	 * Example: Interactive Plotly plots.
	 */
	PlotWidget = 'plot',

	/**
	 * IPy widget. This may be displayed either in the Viewer pane or the Plots pane inside a
	 * WebView.
	 *
	 * Example: Interactive widgets generated by ipywidget.
	 */
	IPyWidget = 'ipywidget',

	/**
	 * Webview preload message. These are messages that are batched together and handled by the
	 * webview preload service on the front end.
	 */
	WebviewPreload = 'webview_preload',

	/**
	 * Some other kind of output. We've never heard of it.
	 */
	Unknown = 'unknown',
}

/**
 * LanguageRuntimeClearOutput is a LanguageRuntimeMessage instructing the frontend to clear the
 * output of a runtime execution. */
export interface ILanguageRuntimeMessageClearOutput extends ILanguageRuntimeMessage {
	/** Wait to clear the output until new output is available. */
	readonly wait: boolean;
}

/** Known image MIME types. */
enum ImageMimeType {
	Gif = 'image/gif',
	Jpeg = 'image/jpeg',
	Jpg = 'image/jpg',
	Png = 'image/png',
	Svg = 'image/svg+xml',
}

/** Known text MIME types. */
enum TextMimeType {
	Markdown = 'text/markdown',
	Plain = 'text/plain',
	Html = 'text/html',
}

/** A language runtime output data bundle keyed by MIME type. */
export type ILanguageRuntimeMessageOutputData = {
	[K in (ImageMimeType | TextMimeType)]?: string;
} & {
	[key: string]: unknown;
};

/** LanguageRuntimeOutput is a LanguageRuntimeMessage representing output (text, plots, etc.) */
export interface ILanguageRuntimeMessageOutput extends ILanguageRuntimeMessage {
	/**
	 * The kind of output this message contains. Output messages often have
	 * multiple representations (as text, as HTML, etc.); this enum is used to
	 * determine how the output is presented in Positron.
	 */
	readonly kind: RuntimeOutputKind;

	/** A record of data MIME types to the associated data, e.g. `text/plain` => `'hello world'` */
	readonly data: ILanguageRuntimeMessageOutputData;

	/**
	 * Optional metadata about the output itself, keyed by MIME type. This is
	 * distinct from {@link ILanguageRuntimeMessage.metadata}, which describes the
	 * message more generally. It corresponds to the `metadata` field of a Jupyter
	 * `display_data`/`execute_result` message, e.g.
	 * `{ 'image/png': { width: 640, height: 480 } }`.
	 */
	readonly outputMetadata?: Record<string, unknown>;

	/**
	 * The optional identifier of the output. If specified, this output can be referenced
	 * in future messages e.g. when {@link LanguageRuntimeUpdateOutput updating an output}.
	 */
	readonly output_id?: string;
}

/**
 * LanguageRuntimeUpdateOutput is a LanguageRuntimeMessage instructing the frontend
 * to update the output of a previous runtime execution.
 */
export interface ILanguageRuntimeMessageUpdateOutput extends ILanguageRuntimeMessage {
	/**
	 * The kind of output this message contains. Output messages often have
	 * multiple representations (as text, as HTML, etc.); this enum is used to
	 * determine how the output is presented in Positron.
	 */
	readonly kind: RuntimeOutputKind;

	/** The updated output data */
	readonly data: ILanguageRuntimeMessageOutputData;

	/** The identifier of the output to update */
	readonly output_id: string;

	/**
	 * Optional metadata about the output itself, keyed by MIME type. This is
	 * distinct from {@link ILanguageRuntimeMessage.metadata}, which describes the
	 * message more generally. It corresponds to the `metadata` field of a Jupyter
	 * `update_display_data` message, e.g.
	 * `{ 'image/png': { width: 640, height: 480 } }`.
	 */
	readonly outputMetadata?: Record<string, unknown>;
}

/**
 * LanguageRuntimeResult is a LanguageRuntimeOutput representing the computational result of a
 * runtime execution.
 */
export interface ILanguageRuntimeMessageResult extends ILanguageRuntimeMessageOutput {
	/** The execution count. */
	readonly execution_count: number;
}

/**
 * The set of possible output locations for a LanguageRuntimeWebOutput.
 */
export enum PositronOutputLocation {
	/** The output should be displayed inline in Positron's Console */
	Console = 'console',

	/** The output should be displayed in Positron's Viewer pane */
	Viewer = 'viewer',

	/** The output should be displayed in Positron's Plots pane */
	Plot = 'plot',
}

/**
 * LanguageRuntimeWebOutput amends LanguageRuntimeOutput with additional information needed
 * to render web content in Positron.
 */
export interface ILanguageRuntimeMessageWebOutput extends ILanguageRuntimeMessageOutput {
	/** Where the web output should be displayed */
	output_location: PositronOutputLocation | undefined;

	/** The set of resource roots needed to display the output */
	resource_roots: UriComponents[] | undefined;
}

/**
 * ILanguageRuntimeMessageStream is a LanguageRuntimeMessage representing text
 * emitted on one of the standard streams (stdout or stderr)
 */
export interface ILanguageRuntimeMessageStream extends ILanguageRuntimeMessage {
	/** The stream name */
	name: 'stdout' | 'stderr';

	/** The text emitted from the stream */
	text: string;
}

/** ILanguageRuntimeInput is a ILanguageRuntimeMessage representing echoed user input */
export interface ILanguageRuntimeMessageInput extends ILanguageRuntimeMessage {
	/** The code that was input */
	code: string;

	/** The execution count */
	execution_count: number;
}

/**
 * ILanguageRuntimeMessageExecutionRequested is an ILanguageRuntimeMessage
 * announcing that code was submitted to the runtime by something other than
 * Positron, such as an external coding agent working through Positron's MCP
 * server.
 *
 * Its `parent_id` is the ID of the announced execution, which every message the
 * execution produces also carries. The runtime protocol carries no provenance
 * of its own, so without this message foreign code appears in the Console
 * unattributed and does not drive its busy state.
 */
export interface ILanguageRuntimeMessageExecutionRequested extends ILanguageRuntimeMessage {
	/** The code that is about to run. */
	code: string;

	/**
	 * Who asked for the execution. `source` holds a `CodeAttributionSource`
	 * value, typed as a string so this layer needn't depend on the Console
	 * layer that owns the attribution vocabulary.
	 */
	attribution: {
		source: string;
		metadata?: Record<string, unknown>;
	};
}

/** LanguageRuntimePrompt is a LanguageRuntimeMessage representing a prompt for input */
export interface ILanguageRuntimeMessagePrompt extends ILanguageRuntimeMessage {
	/** The prompt text */
	prompt: string;

	/** Whether this is a password prompt (and typing should be hidden)  */
	password: boolean;
}

/**
 * LanguageRuntimeMessageIPyWidget is a wrapped LanguageRuntimeMessage that should be handled
 * by an IPyWidget.
 *
 * Output widgets may intercept replies to an execution and instead render them inside the
 * output widget. See https://ipywidgets.readthedocs.io/en/latest/examples/Output%20Widget.html
 * for more.
 */
export interface ILanguageRuntimeMessageIPyWidget extends ILanguageRuntimeMessage {
	/** The original runtime message that was intercepted by an IPyWidget */
	original_message: ILanguageRuntimeMessage;
}

/** ILanguageRuntimeMessageCommOpen is a LanguageRuntimeMessage representing a comm open request */
export interface ILanguageRuntimeMessageCommOpen extends ILanguageRuntimeMessage {
	/** The comm ID */
	comm_id: string;

	/** The target name of the comm to open, e.g. 'jupyter.widget' */
	target_name: string;

	/** Data associated with the request (e.g. parameters to client-side comm constructor) */
	data: Record<string, unknown>;
}

/** ILanguageRuntimeMessageCommData is a LanguageRuntimeMessage representing data received from a comm */
export interface ILanguageRuntimeMessageCommData extends ILanguageRuntimeMessage {
	/** The comm ID */
	comm_id: string;

	/** The data received from the comm */
	data: Record<string, unknown>;
}

/**
 * ILanguageRuntimeMessageCommClosed is a LanguageRuntimeMessage indicating the
 * closure of a comm from the server side
 */
export interface ILanguageRuntimeMessageCommClosed extends ILanguageRuntimeMessage {
	/** The comm ID */
	comm_id: string;

	/** The shutdown data received from the comm, if any */
	data: Record<string, unknown>;
}

/**
 * ILanguageRuntimeClientCreatedEvent is an event indicating that a client has
 * been created for a comm open request.
 */
export interface ILanguageRuntimeClientCreatedEvent {
	/** The message that created the client */
	message: ILanguageRuntimeMessageCommOpen;

	/** The client that was created */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	client: IRuntimeClientInstance<any, any>;
}

/**
 * The set of possible statuses for a language runtime. Note that this includes
 * the `Restarting`, `Interrupting`, and `Exiting` states, which are not present
 * in at the API layer (in `positron.d.ts`). These states are used internally by
 * the language runtime service to track in-flight requests to change the
 * runtime's state, and are not emitted by the runtime itself.
 */
export enum RuntimeState {
	/** The runtime has not been started or initialized yet. */
	Uninitialized = 'uninitialized',

	/** The runtime is initializing (preparing to start). */
	Initializing = 'initializing',

	/** The runtime is in the process of starting up. It isn't ready for messages. */
	Starting = 'starting',

	/** The runtime has a heartbeat and is ready for messages. */
	Ready = 'ready',

	/** The runtime is ready to execute code. */
	Idle = 'idle',

	/** The runtime is busy executing code. */
	Busy = 'busy',

	/** The runtime is in the process of restarting. */
	Restarting = 'restarting',

	/** The runtime is in the process of shutting down. */
	Exiting = 'exiting',

	/** The runtime's host process has ended. */
	Exited = 'exited',

	/** The runtime is not responding to heartbeats and is presumed offline. */
	Offline = 'offline',

	/** The user has interrupted a busy runtime, but the runtime is not idle yet. */
	Interrupting = 'interrupting',

	/** The runtime is saving its state so that its process can exit. */
	Suspending = 'suspending',

	/** The runtime's state is saved and its process has exited; it can be resumed. */
	Suspended = 'suspended',
}

/**
 * Possible code execution modes for a language runtime
 */
export enum RuntimeCodeExecutionMode {
	/**
	 * Interactive code execution:
	 *          Displayed to user: Yes
	 * Combined with pending code: Yes
	 *          Stored in history: Yes
	 */
	Interactive = 'interactive',

	/**
	 * Non-interactive code execution:
	 *          Displayed to user: Yes
	 * Combined with pending code: No
	 *          Stored in history: Yes
	 */
	NonInteractive = 'non-interactive',

	/**
	 * Transient code execution:
	 *          Displayed to user: Yes
	 * Combined with pending code: No
	 *          Stored in history: No
	 */
	Transient = 'transient',

	/**
	 * Silent code execution:
	 *          Displayed to user: No
	 * Combined with pending code: No
	 *          Stored in history: No
	 */
	Silent = 'silent',

	/**
	 * Unprocessed code execution: behaves exactly like `Interactive`
	 * (displayed to the user, stored in history), except the code has NOT
	 * been checked for completeness. A session receiving this mode must check
	 * completeness itself before executing; if the code is incomplete it must
	 * not execute it and must reject the `execute()` call with an error whose
	 * `name` is `RUNTIME_CODE_INCOMPLETE_ERROR` ('CodeIncompleteError').
	 * Sessions that cannot check completeness should treat `Unprocessed`
	 * exactly as `Interactive` (the interpreter will surface a syntax error
	 * for incomplete code).
	 *
	 *          Displayed to user: Yes
	 * Combined with pending code: Yes
	 *          Stored in history: Yes
	 */
	Unprocessed = 'unprocessed'
}

/**
 * Error name used to signal that code submitted with
 * `RuntimeCodeExecutionMode.Unprocessed` was found to be incomplete and was
 * therefore not executed. The VS Code RPC layer preserves `error.name` and
 * `error.message`, so consumers check `error?.name === RUNTIME_CODE_INCOMPLETE_ERROR`
 * rather than relying on `instanceof` across the RPC boundary.
 */
export const RUNTIME_CODE_INCOMPLETE_ERROR = 'CodeIncompleteError';

/**
 * Error name used to signal that an in-flight code submission was cancelled
 * before the code was executed. See {@link RUNTIME_CODE_INCOMPLETE_ERROR} for
 * notes on cross-RPC error identification.
 */
export const RUNTIME_EXECUTION_CANCELLED_ERROR = 'ExecutionCancelledError';

/**
 * The CPU architecture of an interpreter.
 * Used to detect architecture mismatches between the interpreter and the system.
 */
export enum LanguageRuntimeArchitecture {
	/** 64-bit ARM architecture (Apple Silicon, ARM64 Windows, etc.) */
	Arm64 = 'arm64',
	/** 64-bit x86 architecture (Intel/AMD) */
	X64 = 'x64',
	/** Architecture was detected but is not arm64 or x64 */
	Other = 'other'
}

/** LanguageRuntimeInfo contains metadata about the runtime after it has started. */
export interface ILanguageRuntimeInfo {
	/** A startup banner */
	banner: string;

	/** The implementation version number */
	implementation_version: string;

	/** The language version number */
	language_version: string;

	// TODO: add sessionName here?

	/** Custom input prompt, if any */
	input_prompt?: string;

	/** Custom continuation prompt, if any */
	continuation_prompt?: string;

	/** List of supported features (e.g., 'debugger' for Jupyter debugging protocol support) */
	supported_features?: string[];

	/**
	 * The interpreter's CPU architecture.
	 * Used to detect architecture mismatches with the system.
	 */
	interpreterArch?: LanguageRuntimeArchitecture;
}

/**
 * ILanguageRuntimeLaunchInfo describes the kernel launch parameters used to
 * start a runtime session. This is the information from the Jupyter kernel
 * spec that was used to start the kernel.
 */
export interface ILanguageRuntimeLaunchInfo {
	/** The command line used to start the kernel */
	argv: string[];

	/** Environment variables set for the kernel process */
	env: Record<string, string>;

	/** Optional preflight command run before starting the kernel (e.g. conda activate) */
	startupCommand?: string;

	/** How the kernel handles interrupts */
	interruptMode?: string;

	/** The Jupyter protocol version in use */
	protocolVersion?: string;
}

/** LanguageRuntimeInfo contains metadata about the runtime after it has started. */
export interface ILanguageRuntimeStartupFailure {
	/** The error message to show to the user; at most one line of text */
	message: string;

	/** Error details, logs, etc. as a multi-line string */
	details: string;
}

/**
 * ILanguageRuntimeResourceUsage represents resource usage information for a language runtime.
 */
export interface ILanguageRuntimeResourceUsage {
	/** CPU usage percentage for the kernel and its children */
	cpu_percent: number;

	/** Memory usage in bytes for the kernel and its children */
	memory_bytes: number;

	/** Number of threads used by the kernel and its children */
	thread_count: number;

	/** Sampling period in milliseconds for the resource usage data */
	sampling_period_ms: number;

	/** Timestamp of the resource usage data in milliseconds since epoch */
	timestamp: number;

	/** The OS process ID of the kernel, if known */
	process_id?: number;
}

/** Something that prevents a runtime session from being suspended. */
export interface IRuntimeSuspendBlocker {
	kind: string;
	message: string;
	objects?: string[];
}

/** The result of checking whether a runtime session can be suspended. */
export interface IRuntimeSuspendCheck {
	blockers: IRuntimeSuspendBlocker[];
	estimate_bytes?: number;
	object_count?: number;
}

/** Progress of a runtime session's suspend. */
export interface IRuntimeSuspendProgress {
	objects_done?: number;
	objects_total?: number;
	bytes_done?: number;
	current?: string;
}

/** Progress of loading the saved state of a resumed runtime session. */
export interface IRuntimeRestoreProgress {
	state: 'preparing' | 'loading' | 'paused' | 'complete' | 'failed';
	pause_reason?: 'user' | 'low_memory' | 'interrupted';
	total_bytes: number;
	loaded_bytes: number;
	total_objects: number;
	loaded_objects: number;
	failed_objects: number;
	current?: { name: string; bytes: number };
}

/** An action on the saved state of a resumed runtime session. */
export type RuntimeRestoreAction = 'load' | 'pause' | 'discard';

/**
 * Possible reasons a language runtime could exit.
 */
export enum RuntimeExitReason {
	/** The runtime exited because it could not start correctly. */
	StartupFailed = 'startupFailed',

	/** The runtime is shutting down at the request of the user. */
	Shutdown = 'shutdown',

	/** The runtime exited because it was forced to quit. */
	ForcedQuit = 'forcedQuit',

	/** The runtime is exiting in order to restart. */
	Restart = 'restart',

	/** The runtime is exiting in order to switch to a new runtime. */
	SwitchRuntime = 'switchRuntime',

	/** The runtime exited because of an error, most often a crash. */
	Error = 'error',

	/** The runtime exited because the extension hosting it was stopped. */
	ExtensionHost = 'extensionHost',

	/**
	 * The runtime session was transferred somewhere else. This happens when
	 * it is loaded into a different Positron window; it 'exits' from the
	 * old window and is reconnected in the new window.
	 */
	Transferred = 'transferred',

	/**
	 * The runtime exited for an unknown reason. This typically means that
	 * it exited unexpectedly but with a normal exit code (0).
	 */
	Unknown = 'unknown',
}

/**
 * LanguageRuntimeExit is an interface that defines an event occurring when a
 * language runtime exits.
 */
export interface ILanguageRuntimeExit {
	/** Runtime name */
	runtime_name: string;

	/** Session name */
	session_name: string;

	/**
	 * The process exit code, if the runtime is backed by a process. If the
	 * runtime is not backed by a process, this should just be 0 for a
	 * succcessful exit and 1 for an error.
	 */
	exit_code: number;

	/**
	 * The reason the runtime exited.
	 */
	reason: RuntimeExitReason;

	/** The exit message, if any. */
	message: string;
}

/**
 * Possible error dispositions for a language runtime
 */
export enum RuntimeErrorBehavior {
	/** The runtime should stop when an error is encountered. */
	Stop = 'stop',

	/** The runtime should continue execution when an error is encountered */
	Continue = 'continue',
}

/**
 * Determines what happens when code is submitted for evaluation while the target
 * runtime is busy. Mirrors the `RuntimeBusyBehavior` enum in the Positron
 * extension API (positron.d.ts).
 */
export enum RuntimeBusyBehavior {
	/** Queue the code to run when the runtime next becomes idle. */
	Queue = 'queue',

	/** Reject the evaluation with an error instead of queueing it. */
	Reject = 'reject',
}

/**
 * Results of analyzing code fragment for completeness
 */
export enum RuntimeCodeFragmentStatus {
	/** The code fragment is complete: it is a valid, self-contained expression */
	Complete = 'complete',

	/** The code is incomplete: it is an expression that is missing elements or operands, such as "1 +" or "foo(" */
	Incomplete = 'incomplete',

	/** The code is invalid: an expression that cannot be parsed because of a syntax error */
	Invalid = 'invalid',

	/** It was not possible to ascertain the code fragment's status */
	Unknown = 'unknown'
}

export enum RuntimeOnlineState {
	/** The runtime is starting up */
	Starting = 'starting',

	/** The runtime is currently processing an instruction or code fragment */
	Busy = 'busy',

	/** The runtime is idle */
	Idle = 'idle',
}

/** The set of possible language runtime messages */
export enum LanguageRuntimeMessageType {
	/** A message instructing the frontend to clear the output of a runtime execution. */
	ClearOutput = 'clear_output',

	/** A message representing output (text, plots, etc.) */
	Output = 'output',

	/** A message representing the computational result of a runtime execution */
	Result = 'result',

	/** A message representing output from one of the standard streams (stdout or stderr) */
	Stream = 'stream',

	/** A message representing echoed user input */
	Input = 'input',

	/** A message representing an error that occurred while executing user code */
	Error = 'error',

	/** A message representing a prompt for user input */
	Prompt = 'prompt',

	/** A message representing a change in the runtime's online state */
	State = 'state',

	/** A message representing a runtime event */
	Event = 'event',

	/** A message representing a new comm (client instance) being opened from the runtime side */
	CommOpen = 'comm_open',

	/** A message representing data received via a comm */
	CommData = 'comm_data',

	/** A message indicating that a comm (client instance) was closed from the server side */
	CommClosed = 'comm_closed',

	/** A message representing a debug event to the frontend */
	DebugEvent = 'debug_event',

	/** A message representing a debug reply to the frontend */
	DebugReply = 'debug_reply',

	/** A message that should be handled by an IPyWidget */
	IPyWidget = 'ipywidget',

	/** A message representing a request to update an output */
	UpdateOutput = 'update_output',

	/**
	 * A message announcing that something other than Positron submitted code
	 * to the runtime, sent before the code's echo and output arrive.
	 */
	ExecutionRequested = 'execution_requested',
}

/**
 * An enumeration of possible locations for runtime sessions.
 */
export enum LanguageRuntimeSessionLocation {
	/**
	 * The runtime session is persistent on the machine; it should be
	 * restored when the workspace is re-opened, and may persist across
	 * Positron sessions.
	 */
	Machine = 'machine',

	/**
	 * The runtime session is located in the current workspace (usually a
	 * terminal); it should be restored when the workspace is re-opened in
	 * the same Positron session (e.g. during a browser reload or
	 * reconnect)
	 */
	Workspace = 'workspace',

	/**
	 * The runtime session is browser-only; it should not be restored when the
	 * workspace is re-opened.
	 */
	Browser = 'browser',
}

/**
 * Possible values for individual language runtimes' `startupBehavior`.
 */
export enum LanguageRuntimeStartupBehavior {
	/**
	 * The runtime should be started immediately after registration; usually used for runtimes
	 * that are affiliated with the current workspace.
	 */
	Immediate = 'immediate',

	/**
	 * The runtime should start automatically; usually used for runtimes that provide LSPs
	 */
	Implicit = 'implicit',

	/**
	 * The runtime should start when the user explicitly requests it;
	 * usually used for runtimes that only provide REPLs
	 */
	Explicit = 'explicit',

	/**
	 * The runtime only starts up if manually requested by the user.
	 * The difference from Explicit, is that Manual startup never
	 * starts automatically, even if the run time is affiliated to the
	 * workspace.
	 */
	Manual = 'manual'
}

/**
 * Possible values for the `interpreters.startupBehavior` configuration
 * setting. This setting is used to control the startup behavior for a language
 * itself rather than a specific interpreter.
 */
export enum LanguageStartupBehavior {
	/**
	 * A runtime for this language should be started in every new Positron
	 * window.
	 */
	Always = 'always',

	/**
	 * The default; automatically start whatever was last used in the
	 * workspace, or a recommended runtime if nothing was used.
	 */
	Auto = 'auto',

	/**
	 * Start whatever version of the runtime is recommended by the extension.
	 */
	Recommended = 'recommended',

	/**
	 * A runtime for this language should only start when manually selected.
	 */
	Manual = 'manual',

	/**
	 * Disable runtime startup entirely for this language.
	 */
	Disabled = 'disabled'
}

/**
 * The phases through which the runtime startup service progresses as Positron
 * starts.
 */
export enum RuntimeStartupPhase {
	/**
	 * Phase 1: The startup sequence has not yet begun.
	 */
	Initializing = 'initializing',

	/**
	 * Phase 2: If the workspace is not trusted, we cannot proceed with startup,
	 * since many runtimes run arbitrary code at startup (often from the
	 * workspace contents) and we cannot trust them to do so safely. The startup
	 * sequence stays at `AwaitingTrust` until workspace trust is granted.
	 */
	AwaitingTrust = 'awaitingTrust',

	/**
	 * Phase 3: Positron is reconnecting to runtimes that are already running.
	 * We only enter this phase when reloading the UI, or when reopening a
	 * browser tab.
	 */
	Reconnecting = 'reconnecting',

	/**
	 * Phase 4: Positron is resuming console sessions that were suspended
	 * automatically (on shutdown, when idle, or by the host) since the
	 * workspace was last open. Sessions the user suspended stay suspended.
	 */
	Resuming = 'resuming',

	/**
	 * Phase 5: Positron is setting up new runtimes for the workspace. We only
	 * enter this phase when starting up a workspace for the first time via the
	 * New Folder templates. This sets up affilated runtimes for the workspace.
	 */
	NewFolderTasks = 'newFolderTasks',

	/**
	 * Phase 6: Positron is starting any runtimes that are affiliated with the
	 * workspace. We enter this phase on a fresh start of Positron, when no
	 * existing sessions are running.
	 */
	Starting = 'starting',

	/**
	 * Phase 7: Positron is loading system-scoped runtimes from the cross-window
	 * discovery cache. Each cached entry is fingerprint-checked (`stat` and
	 * compare) and registered if it passes. Skipped entirely when the cache is
	 * disabled or empty for every (extension, language) bucket. Entries whose
	 * fingerprint changed are queued for background revalidation rather than
	 * blocking startup. This phase is a strict subset of `Discovering`: it
	 * never invokes a manager's full enumeration (filesystem walks, registry
	 * scans, etc.).
	 */
	LoadingCache = 'loadingCache',

	/**
	 * Phase 8: Positron is running a full discovery pass against each language
	 * runtime manager. Only entered when a manager actually needs to enumerate
	 * (cold start, periodic refresh, user-triggered rediscovery, or cache
	 * disabled). On warm starts where the cache satisfies every bucket, this
	 * phase is skipped.
	 */
	Discovering = 'discovering',

	/**
	 * Phase 9: Startup is complete. User-visible startup work is done and
	 * auto-start has been decided. Background discovery (e.g. revalidation of
	 * cache entries whose fingerprint changed) may still be running. See
	 * IRuntimeStartupService for the background-in-progress signal.
	 */
	Complete = 'complete',
}

export interface ILanguageRuntimeMessageState extends ILanguageRuntimeMessage {
	/** The new state */
	state: RuntimeOnlineState;
}

export interface ILanguageRuntimeMessageError extends ILanguageRuntimeMessage {
	/** The error name */
	name: string;

	/** The error message */
	message: string;

	/** The error stack trace */
	traceback: Array<string>;
}
/**
 * One root that a runtime manager scans for interpreters. The `path` is
 * resolved (symlinks followed) before being reported; `mtimeMs` is 0 when
 * `exists` is false. Direct equality of this struct determines whether a
 * change has occurred since the last full discovery.
 */
export interface IRuntimeRootEntry {
	/** Resolved absolute path of the directory or file. */
	readonly path: string;
	/** Whether the path resolved to anything stat-able. */
	readonly exists: boolean;
	/** mtime in ms since epoch; 0 if `exists` is false. */
	readonly mtimeMs: number;
}

/**
 * Fingerprint of every root directory a runtime manager watches for
 * interpreters. Cheap to compute (one stat per root) and cheap to compare;
 * persisted with the cache bucket so warm starts can detect "a new
 * interpreter showed up somewhere we scan" without running a full discovery.
 */
export interface IRuntimeRootSignature {
	/** Roots in stable insertion order. Order is part of the signature. */
	readonly entries: readonly IRuntimeRootEntry[];
	/**
	 * Optional opaque blob folded into equality. Lets a manager mix in
	 * non-stat-able state (env-modules version, conda config hash) without
	 * teaching the cache layer about it.
	 */
	readonly opaque?: string;
}

/**
 * Element-by-element comparison of two root signatures. `undefined` on either
 * side counts as a mismatch (no signal to compare against).
 */
export function signaturesEqual(
	a: IRuntimeRootSignature | undefined,
	b: IRuntimeRootSignature | undefined,
): boolean {
	if (!a || !b) {
		return false;
	}
	if (a.opaque !== b.opaque) {
		return false;
	}
	if (a.entries.length !== b.entries.length) {
		return false;
	}
	for (let i = 0; i < a.entries.length; i++) {
		const ae = a.entries[i];
		const be = b.entries[i];
		if (ae.path !== be.path
			|| ae.exists !== be.exists
			|| ae.mtimeMs !== be.mtimeMs) {
			return false;
		}
	}
	return true;
}

/**
 * A runtime an extension recommends for the workspace.
 */
export interface ILanguageRuntimeRecommendation {
	/** The recommended runtime. */
	readonly metadata: ILanguageRuntimeMetadata;

	/**
	 * Whether a recommendation that is not started right away may be saved as
	 * the project default. False when the runtime manager sets
	 * `recommendationIsProjectDefault` to false.
	 */
	readonly isProjectDefault: boolean;
}

/**
 * How the interpreter picker groups and labels a runtime.
 */
export interface ILanguageRuntimePickerInfo {
	/** Header of the picker group, e.g. 'Project environments' or 'R'. */
	readonly group: string;
	/** Orders groups within a language; lower first. */
	readonly groupOrder: number;
	/** Orders rows within a group, before version; lower first. Default 0. */
	readonly rowOrder?: number;
	/** Short row label, e.g. 'Python 3.12.4'. */
	readonly label: string;
	/** Gray text after the label, e.g. 'uv: myproject'. */
	readonly description?: string;
	/**
	 * Why the runtime is recommended for the workspace, e.g. 'project environment'.
	 * Set only on the runtime returned as the workspace recommendation, or on
	 * a pinned runtime that the workspace's project needs.
	 */
	readonly recommendationReason?: string;
}

/**
 * ILanguageRuntimeMetadata contains information about a language runtime that is known
 * before the runtime is started.
 */
export interface ILanguageRuntimeMetadata {
	/**
	 * The absolute path to the runtime executable. Always a fully-expanded path
	 * suitable for use with execFile; never contains ~ or other shorthand.
	 */
	readonly runtimePath: string;

	/**
	 * The runtime path formatted for display to the user. May use ~ as
	 * shorthand for the user's home directory on non-Windows platforms.
	 * Falls back to runtimePath when not set.
	 */
	readonly runtimeDisplayPath?: string;

	/** A unique identifier for this runtime; usually a GUID */
	readonly runtimeId: string;

	/** The name of the language that this runtime can execute; e.g. "R" */
	readonly languageName: string;

	/** The internal ID of the language that this runtime can execute; e.g. "r" */
	readonly languageId: string;

	/** The version of the language in question; e.g. "4.3.3" */
	readonly languageVersion: string;

	/** The Base64-encoded icon SVG for the language. */
	readonly base64EncodedIconSvg: string | undefined;

	/**
	 * The fully qualified name of the runtime displayed to the user; e.g. "R 4.2 (64-bit)".
	 * Should be unique across languages.
	 */
	readonly runtimeName: string;

	/**
	 * A language specific runtime name displayed to the user; e.g. "4.2 (64-bit)".
	 * Should be unique within a single language.
	 */
	readonly runtimeShortName: string;

	/** The internal version of the runtime that wraps the language; e.g. "1.0.3" */
	readonly runtimeVersion: string;

	/** The runtime's source or origin; e.g. PyEnv, System, Homebrew, Conda, etc. */
	readonly runtimeSource: string;

	/**
	 * How useful this runtime's source is to the user, lowest first; used to order
	 * the source headings in the interpreter picker. Sources left unranked are
	 * listed after ranked ones.
	 * The scale is shared by every extension that contributes runtimes for a language,
	 * so ranking one source and not another mixes them up.
	 */
	readonly runtimeSourceOrder?: number;

	/** How the interpreter picker shows this runtime. Runtimes without it use `runtimeSource` and `runtimeName`. */
	readonly picker?: ILanguageRuntimePickerInfo;

	/** Whether the runtime should start up automatically or wait until explicitly requested */
	readonly startupBehavior: LanguageRuntimeStartupBehavior;

	/** Where sessions will be located; used as a hint to control session restoration */
	readonly sessionLocation: LanguageRuntimeSessionLocation;

	/** The identifier of the extension that provides the language support. */
	readonly extensionId: ExtensionIdentifier;

	/** Extra data supplied by the extension; not read by Positron */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	readonly extraRuntimeData: any;

	/**
	 * Subscriptions to notifications from the UI. When subscribed, the frontend sends
	 * notifications to the backend via the UI client.
	 */
	readonly uiSubscriptions?: UiRuntimeNotifications[];

	/**
	 * Whether this runtime is eligible to be stored in the cross-window discovery
	 * cache. Extensions opt in per-runtime; defaults to `false` when omitted, so a
	 * runtime is only cached when its extension explicitly asserts it is system-
	 * scoped, has a real on-disk binary at `runtimePath`, and is not project-bound
	 * (e.g. a venv, renv library, or pyenv/asdf shim).
	 */
	readonly cacheable?: boolean;

	/**
	 * When set, this runtime is a variant of another runtime, created from the
	 * `interpreters.definitions` entry with this label.
	 */
	readonly interpreterDefinition?: string;

	/**
	 * When true, this runtime was found only because an `interpreters.definitions`
	 * entry points at it. It is not shown; only its variants are.
	 */
	readonly definitionOnly?: boolean;
}

/**
 * One language-runtime contribution as seen from inside an extension host:
 * the (extension, language) pair that registered a `LanguageRuntimeManager`
 * via `positron.runtime.registerLanguageRuntimeManager`, plus the per-manager
 * `alwaysRediscover` opt-out flag the extension declared.
 *
 * A single extension host typically hosts several of these (e.g. positron-r
 * and positron-zed both run in the node ext host, each registers one).
 */
export interface IHostedLanguageContribution {
	readonly extensionId: string;
	readonly languageId: string;
	readonly alwaysRediscover: boolean;
}

/**
 * Represents an object that manages the discovery of language runtimes. This
 * is implemented by each extension host in the form of a
* `MainThreadLanguageRuntime`.
 */
export interface IRuntimeManager {
	/** A unique ID for this manager */
	id: number;

	/**
	 * Discovers all available runtimes on the machine.
	 *
	 * @param disabledLanguageIds Languages the user has disabled; the
	 * extension host filters its discoverers by this set in addition to
	 * `skipLanguageIds`.
	 * @param skipLanguageIds Languages whose discovery the cache layer has
	 * decided to skip on this pass (typically because they're fully served
	 * from cache and not flagged `alwaysRediscover`). Treated identically to
	 * `disabledLanguageIds` at runtime; the split exists so the user-disabled
	 * set isn't conflated with cache-driven decisions.
	 */
	discoverAllRuntimes(disabledLanguageIds: string[], skipLanguageIds?: string[]): Promise<void>;

	/**
	 * Mark the manager's discovery-complete flag on the warm-start fast path:
	 * the discovery cache already satisfied every cache-backed bucket, so those
	 * languages don't need to enumerate. The ext host still enumerates any
	 * managers whose language is *not* in `skipLanguageIds` -- this catches
	 * runtime managers registered via `registerLanguageRuntimeManager` before
	 * the warm-start completion signal, whose languages aren't cache-backed and
	 * would otherwise be stranded -- and records that initial discovery is over
	 * so managers registered later self-trigger their own discovery.
	 *
	 * @param skipLanguageIds The cache-satisfied languages to skip enumerating.
	 */
	markDiscoveryComplete(skipLanguageIds?: string[]): void;

	/**
	 * Recommend runtimes for this specific workspace.
	 *
	 * @param disabledLanguageIds Languages for which no recommendations should
	 * be made.
	 * @param afterDiscovery Whether runtime discovery has completed; set when
	 * core asks again after discovery.
	 * @returns A list of recommended runtimes, asynchronously.
	 */
	recommendWorkspaceRuntimes(disabledLanguageIds: string[], afterDiscovery?: boolean): Promise<ILanguageRuntimeRecommendation[]>;

	/**
	 * The languages whose extension lets core recommend the first defined
	 * interpreter when it recommends nothing after discovery (see
	 * `defersToFirstDefinition` in the Positron API).
	 */
	getLanguagesDeferringToFirstDefinition?(): Promise<string[]>;

	/**
	 * Whether this manager is responsible for the given runtime. Used by the
	 * discovery-cache layer to attribute cached entries to the right manager
	 * before invoking `validateMetadata` on it.
	 */
	managesRuntime(metadata: ILanguageRuntimeMetadata): Promise<boolean>;

	/**
	 * Snapshot the directories the manager registered by `extensionId` scans
	 * for interpreters of `languageId`. Called on every warm start to detect
	 * newly-installed interpreters before deciding whether to skip full
	 * discovery.
	 *
	 * Disambiguates by `extensionId` because multiple extensions can register
	 * a runtime manager for the same `languageId` (e.g. `ms-python.python`
	 * and `positron.positron-reticulate` both register for `python`), and
	 * only one of them owns the discovery signature for any given
	 * (extensionId, languageId) bucket.
	 *
	 * Returns `undefined` when no manager matches (extensionId, languageId)
	 * or when the matched manager does not implement the signature API; the
	 * cache layer treats that as "fall back to the periodic-refresh trigger"
	 * and never spuriously triggers via this path.
	 */
	getDiscoveryRootSignature(extensionId: string, languageId: string): Promise<IRuntimeRootSignature | undefined>;

	/**
	 * Ask the manager registered by `extensionId` for `languageId` for the
	 * interpreter that the language's pin setting names for this workspace.
	 *
	 * Disambiguates by `extensionId` for the same reason as
	 * `getDiscoveryRootSignature`. Returns `undefined` right away when no
	 * manager here matches, so core can ask every extension host. Also
	 * returns `undefined` when no pin is set, the manager doesn't implement
	 * the method, or the manager throws.
	 */
	pinnedWorkspaceRuntime(extensionId: string, languageId: string): Promise<ILanguageRuntimeMetadata | undefined>;

	/**
	 * Register the interpreter at a path with this extension host's manager
	 * for the language. Returns `undefined` when no manager here can do so;
	 * throws when the manager rejects the interpreter.
	 */
	registerRuntimeFromPath(languageId: string, path: string): Promise<ILanguageRuntimeMetadata | undefined>;

	/**
	 * Return one entry per `LanguageRuntimeManager` registered in this
	 * extension host, with the `alwaysRediscover` flag the manager declared.
	 * The discovery-cache layer uses this to make per-`(extensionId,
	 * languageId)` decisions about whether each contribution needs a full
	 * pass on the current open, then drives `discoverAllRuntimes` with a
	 * per-language skip set.
	 */
	getHostedLanguageContributions(): Promise<IHostedLanguageContribution[]>;

	/**
	 * Re-validate runtime metadata against the live extension. Throws if the
	 * runtime is no longer valid (binary moved, version changed in a way the
	 * extension can't reconcile, etc.). Returns possibly-updated metadata
	 * (e.g. with a fresh `runtimeId` if the path was relocated).
	 */
	validateMetadata(metadata: ILanguageRuntimeMetadata): Promise<ILanguageRuntimeMetadata>;
}

export interface ILangaugeRuntimeDynState {
	/** The text the language's interpreter uses to prompt the user for input, e.g. ">" or ">>>" */
	inputPrompt: string;

	/** The text the language's interpreter uses to prompt the user for continued input, e.g. "+" or "..." */
	continuationPrompt: string;
}

/**
 * Contains information about the session's current state.
 */
export interface ILanguageRuntimeSessionState extends ILangaugeRuntimeDynState {
	/** The current working directory of the interpreter. */
	currentWorkingDirectory: string;

	/** Whether the interpreter is currently busy. */
	busy: boolean;

	/** Current notebook URI if the session is a notebook session
	 * Used to link sessions to a notebook and to display the notebook filename
	 * in the PositronVariablesView.
	 */
	currentNotebookUri?: URI;

	/** The user-facing name of this session */
	sessionName: string;
}

/**
 * A provider for local resource roots.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RuntimeResourceRootProvider = (mimeType: string, data: any) => Promise<URI[]>;

/**
 * LanguageRuntimeSessionMode is an enum representing the set of possible
 * modes for a language runtime session.
 */
export enum LanguageRuntimeSessionMode {
	/**
	 * The runtime session is bound to a Positron console. Typically,
	 * there's only one console session per language.
	 */
	Console = 'console',

	/** The runtime session backs a notebook. */
	Notebook = 'notebook',

	/** The runtime session is a background session (not attached to any UI). */
	Background = 'background',
}

/**
 * An item contributed to the runtime picker.
 */
export interface IRuntimePickerItem {
	id: string;
	label: string;
	detail?: string;
	/** Puts a divider before this item; the text itself is not shown. */
	separatorLabel?: string;
	/** List this item at the top of the Suggested section. */
	suggested?: boolean;
}

/**
 * A registered runtime picker contribution.
 */
export interface IRuntimePickerContribution {
	/** The handle for this contribution */
	handle: number;
	/** The language ID this contribution applies to */
	languageId: string;
	/** Get items to show in the picker */
	getItems(): Promise<IRuntimePickerItem[]>;
	/** Handle selection of an item; returns the runtime ID to start, or undefined */
	onSelect(itemId: string): Promise<string | undefined>;
}

/**
 * The Language Runtime Service manages the discovery and registration of
 * language runtime metadata, which can be thought of as "the interpreters made
 * available by extensions".
 */
export interface ILanguageRuntimeService {
	// Needed for service branding in dependency injector.
	readonly _serviceBrand: undefined;

	/**
	 * An event that fires when a new runtime is registered.
	 */
	readonly onDidRegisterRuntime: Event<ILanguageRuntimeMetadata>;

	/**
	 * An event that fires when a runtime is unregistered, carrying the
	 * runtimeId of the removed runtime.
	 */
	readonly onDidUnregisterRuntime: Event<string>;

	/**
	 * Event tracking the current startup phase.
	 */
	onDidChangeRuntimeStartupPhase: Event<RuntimeStartupPhase>;

	/**
	 * Gets the registered language runtimes.
	 */
	readonly registeredRuntimes: ILanguageRuntimeMetadata[];

	/**
	 * Register a new language runtime
	 *
	 * @param runtime The metadata of the language runtime to register
	 *
	 * @returns A disposable that can be used to unregister the runtime
	 */
	registerRuntime(runtime: ILanguageRuntimeMetadata): IDisposable;

	/**
	 * Get the metadata for a previously registered language runtime
	 *
	 * @param runtimeId The ID of the runtime to get
	 */
	getRegisteredRuntime(runtimeId: string): ILanguageRuntimeMetadata | undefined;

	/**
	 * Unregister a previously registered language runtime
	 *
	 * @param runtimeId The ID of the runtime to unregister
	 */
	unregisterRuntime(runtimeId: string): void;

	/**
	 * Sets the current startup phase.
	 *
	 * @param phase The new startup phase
	 */
	setStartupPhase(phase: RuntimeStartupPhase): void;

	/**
	 * Returns the current startup phase.
	 */
	get startupPhase(): RuntimeStartupPhase;

	/**
	 * Register a runtime picker contribution.
	 *
	 * @param contribution The contribution to register
	 * @returns A disposable that unregisters the contribution when disposed
	 */
	registerPickerContribution(contribution: IRuntimePickerContribution): IDisposable;

	/**
	 * Get all picker contributions for a language.
	 *
	 * @param languageId Optional language ID to filter by
	 * @returns Array of registered contributions
	 */
	getPickerContributions(languageId?: string): IRuntimePickerContribution[];
}

/**
 * UI notifications from frontend to backends.
 */
export enum UiRuntimeNotifications {
	/** Notification that the settings for rendering a plot have changed, typically because the plot area did */
	DidChangePlotsRenderSettings = 'did_change_plots_render_settings',
}
