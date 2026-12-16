/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as positron from 'positron';
import * as vscode from 'vscode';
import { SqlLog } from './log';
import { ConnectionRef } from './schema';

/**
 * Running a SQL statement against the data connection its file is written against.
 *
 * Statements run in a ggsql console. ggsql is a SQL runtime in its own right -- a kernel and a
 * console that run SQL as written -- so there is no R or Python to generate around the statement:
 * what the user wrote is the code that runs, and it lands in a console they can scroll back
 * through.
 *
 * What it runs against is the one thing to arrange. A ggsql session holds one database at a time.
 * It starts on an in-memory DuckDB and moves when it executes `-- @connect: <uri>`, and the file's
 * completions and diagnostics are scoped to the file's connection, so the statement has to reach
 * that same database. Three facts decide how:
 *
 *   - The data connection's driver writes the `@connect` line. It owns the connection's
 *     parameters, and the DuckDB and SQLite drivers already generate it as their ggsql connection
 *     code. Drivers that do not are drivers ggsql cannot reach yet.
 *   - Positron reports the `@connect` line for the database each ggsql session is on (see
 *     `positron.dataConnections.getSessionConnectionCode`), in the same form, so the two compare
 *     directly.
 *   - Connecting always reconnects, even to the database the session is already on, and that wipes
 *     an in-memory database. So a session is never sent `@connect` for where it already is, and
 *     never re-pointed away from a database the user may be working in.
 *
 * Which gives one session per connection: a ggsql console already on the file's database takes the
 * statement; otherwise a new one is started, connected, and confirmed connected before the
 * statement follows. A console started that way whose `@connect` line failed is connected again
 * on the next run if nothing else has run in it, so retries do not usually leave a trail of
 * consoles.
 */

/** The language id ggsql registers its runtime under. */
export const GGSQL_LANGUAGE_ID = 'ggsql';

/** The extension that provides the ggsql runtime, as published to the extension gallery. */
export const GGSQL_EXTENSION_ID = 'ggsql.ggsql';

/**
 * How long a finished `@connect` line waits for Positron's report of the move. The report follows
 * the line within milliseconds; this only bounds a connect that finished without moving.
 */
const CONNECT_REPORT_TIMEOUT_MS = 5000;

/**
 * The part of Positron this module drives.
 *
 * Injected rather than imported so the flow above can be tested without ggsql installed: every
 * branch of it is a decision about what the user has running, and those are worth pinning down.
 */
export interface ExecutionApi {
	/** The ggsql connection code for a connection, or why there is none. */
	getConnectCode(profileId: string): Thenable<ConnectCode>;

	/** The `@connect` line for the database a session is on, or undefined if unknown. */
	getSessionConnectionCode(sessionId: string): Thenable<string | undefined>;
	readonly onDidChangeSessionConnectionCode: vscode.Event<positron.SessionConnectionCodeChangeEvent>;

	/**
	 * The code of a console's most recent finished executions, oldest first, from whatever ran it.
	 * Rejects when the user has turned console history off for extensions.
	 */
	getConsoleInputs(sessionId: string, count: number): Thenable<readonly string[]>;

	/** Whether a session's runtime state is idle. */
	isIdle(sessionId: string): Thenable<boolean>;

	/** Calls back once a session has exited, or soon after if it has already. */
	onDidEndSession(sessionId: string, listener: () => void): vscode.Disposable;

	getForegroundSession(): Thenable<positron.BaseLanguageRuntimeSession | undefined>;
	getActiveSessions(): Thenable<positron.BaseLanguageRuntimeSession[]>;
	getPreferredRuntime(languageId: string): Thenable<positron.LanguageRuntimeMetadata | undefined>;

	/** Starts a new console session for a runtime, resolving to its id. */
	startSession(runtime: positron.LanguageRuntimeMetadata): Thenable<string>;

	/**
	 * Executes code in a ggsql session, resolving once it has run.
	 *
	 * @param documentUri The file the code came from, if it came from one.
	 */
	executeCode(code: string, sessionId: string, documentUri?: vscode.Uri): Thenable<unknown>;
}

/** What the Data Connections pane's getConnectionCode command answers with. */
interface ConnectionCodeResult {
	readonly languages?: Record<string, { readonly code: string } | undefined>;
	readonly reason?: string;
}

/** The ggsql connection code for a connection, or why there is none. */
export type ConnectCode =
	| { readonly kind: 'code'; readonly code: string }
	/** The connection is gone. */
	| { readonly kind: 'no-connection' }
	/** Its driver writes no ggsql code: ggsql cannot reach this kind of database yet. */
	| { readonly kind: 'unsupported' }
	/** Data Connections is off, or the driver's extension is not running. */
	| { readonly kind: 'unavailable'; readonly reason: string };

/** The Positron API itself, in the shape {@link ExecutionApi} asks for. */
export function positronExecutionApi(): ExecutionApi {
	return {
		getConnectCode: async profileId => {
			const result = await vscode.commands.executeCommand<ConnectionCodeResult | undefined>(
				'positronDataConnections.getConnectionCode',
				{ profileId, languageId: GGSQL_LANGUAGE_ID },
			);
			const code = result?.languages?.[GGSQL_LANGUAGE_ID]?.code;
			if (code) {
				return { kind: 'code', code };
			}
			switch (result?.reason) {
				case 'not-found':
					return { kind: 'no-connection' };
				case 'no-code':
					return { kind: 'unsupported' };
				case 'no-driver':
					return { kind: 'unavailable', reason: vscode.l10n.t("its driver is not available") };
				default:
					return { kind: 'unavailable', reason: vscode.l10n.t("Data Connections is turned off") };
			}
		},
		getSessionConnectionCode: sessionId => positron.dataConnections.getSessionConnectionCode(sessionId),
		onDidChangeSessionConnectionCode: positron.dataConnections.onDidChangeSessionConnectionCode,
		getConsoleInputs: async (sessionId, count) =>
			(await positron.runtime.getConsoleHistory(sessionId, count)).map(entry => entry.input),
		isIdle: async sessionId =>
			(await positron.runtime.getSession(sessionId))?.getRuntimeState?.() === positron.RuntimeState.Idle,
		onDidEndSession: (sessionId, listener) => {
			let subscription: vscode.Disposable | undefined;
			let disposed = false;
			positron.runtime.getSession(sessionId).then(session => {
				if (disposed) {
					return;
				}
				if (!session || session.getRuntimeState?.() === positron.RuntimeState.Exited) {
					listener();
					return;
				}
				subscription = session.onDidChangeRuntimeState?.(state => {
					if (state === positron.RuntimeState.Exited) {
						listener();
					}
				});
			}, () => {
				if (!disposed) {
					listener();
				}
			});
			return new vscode.Disposable(() => {
				disposed = true;
				subscription?.dispose();
			});
		},
		getForegroundSession: () => positron.runtime.getForegroundSession(),
		getActiveSessions: () => positron.runtime.getActiveSessions(),
		getPreferredRuntime: languageId => positron.runtime.getPreferredRuntime(languageId),
		startSession: async runtime =>
			(await positron.runtime.startLanguageRuntime(runtime.runtimeId, runtime.runtimeName)).metadata.sessionId,
		executeCode: (code, sessionId, documentUri) => positron.runtime.executeCode(
			GGSQL_LANGUAGE_ID,
			code,
			// Not focused: the user is typing in the editor, and taking focus to the console on
			// every run would put their next keystroke somewhere they were not looking.
			false,
			// A statement as the user wrote it, which the console runs whole.
			false,
			undefined /* mode */,
			undefined /* errorBehavior */,
			undefined /* observer */,
			sessionId,
			documentUri,
		),
	};
}

/**
 * How a run ended, in the caller's terms rather than the API's.
 *
 * Every case other than `executed` is something the user needs told, and each is told differently.
 */
export type ExecutionOutcome =
	/**
	 * Sent to a session on the file's database. Its result, or its error, is the console's to show,
	 * like anything else run there.
	 */
	| { readonly kind: 'executed'; readonly sessionId: string }
	| { readonly kind: 'no-connection' }
	| { readonly kind: 'unsupported' }
	| { readonly kind: 'unavailable'; readonly reason: string }
	/**
	 * No ggsql runtime is registered: the ggsql extension is not installed, or is installed
	 * without a kernel (the universal VSIX ships none).
	 */
	| { readonly kind: 'no-runtime' }
	/** A ggsql session was asked for and did not start. */
	| { readonly kind: 'not-started'; readonly reason: string }
	/**
	 * The new session did not move to the file's database; it is still where it started.
	 *
	 * `lock` is set when the reason was DuckDB refusing the file's lock, which is the one failure
	 * worth explaining beyond ggsql's own error: see {@link duckdbLockConflict}.
	 */
	| { readonly kind: 'connect-failed'; readonly lock?: DuckDBLockConflict }
	/** The new session exited before it connected. */
	| { readonly kind: 'exited' };

/**
 * How ggsql opened a DuckDB file it could not lock, read from the `@connect` line that failed:
 * read-only (another session has the file open read-write) or read-write (another session has it
 * open at all).
 */
export type DuckDBLockConflict = 'read-only' | 'read-write';

/**
 * Matches the error DuckDB raises when another process holds the file's lock. On Windows that is a
 * sharing violation rather than a lock error; the OS text is localized, so match DuckDB's own
 * "File is already open in <process>" suffix instead.
 *
 * A copy of `LOCK_CONFLICT_PATTERN` in the DuckDB driver's `duckdbConnection.ts`, which explains
 * the conflict from the Data Connections pane's side. Change both together.
 */
const DUCKDB_LOCK_CONFLICT = /could not set lock|conflicting lock|file is already open in/i;

/**
 * Whether a failed `@connect` line failed on DuckDB's file lock, and if so how ggsql tried to open
 * the file.
 *
 * DuckDB lets several processes open a file only when every one of them opens it read-only. The
 * line says which way ggsql tried: the DuckDB driver adds `access_mode=read_only` for a read-only
 * connection, when the preferred ggsql kernel honors it. Without it, ggsql opened the file
 * read-write, whether because the connection is read-write or because the kernel is too old.
 *
 * @param error ggsql's error from the line, if it raised one.
 * @param connectCode The `@connect` line that failed.
 */
export function duckdbLockConflict(error: string | undefined, connectCode: string): DuckDBLockConflict | undefined {
	if (!error || !DUCKDB_LOCK_CONFLICT.test(error)) {
		return undefined;
	}
	return /[?&]access_mode=read_only\b/i.test(connectCode) ? 'read-only' : 'read-write';
}

/**
 * The ggsql console session on a database, or undefined if none is.
 *
 * The foreground session when it is one, so a run lands in the console the user is looking at.
 * Notebook sessions are passed over: their output would appear in a cell of a notebook the user is
 * not editing.
 *
 * Pure, so the choice can be pinned down without a session behind it.
 *
 * @param connectCode The `@connect` line for the file's database.
 * @param foreground The session in front of the user, if there is one.
 * @param candidates Each ggsql console session, with the `@connect` line for where it is, if known.
 */
export function sessionOn(
	connectCode: string,
	foreground: positron.BaseLanguageRuntimeSession | undefined,
	candidates: readonly { readonly sessionId: string; readonly code: string | undefined }[],
): string | undefined {
	const on = candidates.filter(candidate => candidate.code === connectCode);
	return on.find(candidate => candidate.sessionId === foreground?.metadata.sessionId)?.sessionId
		?? on[0]?.sessionId;
}

/**
 * Runs one SQL statement against the connection its file is written against.
 *
 * See the note at the top of this file for the shape of it.
 */
export class StatementRunner {

	/**
	 * @param _reportTimeoutMs How long a finished `@connect` line waits for Positron to report the
	 *   session on the database before the connect counts as failed.
	 */
	constructor(
		private readonly _api: ExecutionApi,
		private readonly _log: SqlLog,
		private readonly _reportTimeoutMs = CONNECT_REPORT_TIMEOUT_MS,
	) { }

	/**
	 * @param document The file the statement came from, so the execution is attributed to it.
	 * @param connection The connection the file is written against.
	 * @param queries The statements to run, in order, as the user wrote them.
	 */
	public async run(
		document: vscode.TextDocument,
		connection: ConnectionRef,
		queries: readonly string[],
	): Promise<ExecutionOutcome> {
		const connect = await this._api.getConnectCode(connection.profileId);
		if (connect.kind !== 'code') {
			this._log.warn(`No ggsql connection code for ${connection.name}: ${connect.kind}.`);
			return connect;
		}

		let sessionId = await this._sessionOn(connect.code);
		if (!sessionId) {
			const started = await this._startOn(connection, connect.code);
			if (started.kind !== 'connected') {
				return started;
			}
			sessionId = started.sessionId;
		}

		const uri = document.uri;
		this._log.info(`Running ${queries.length} statement(s) from ${uri.toString(true)}`
			+ ` against ${connection.name} in ggsql session ${sessionId}.`);
		// Not awaited. The statements are the user's and may take as long as they take; the console
		// shows each result or error. A later run in the same session waits only until this one has
		// sent its last statement, so it lands behind all of them in the console's queue rather
		// than between them.
		//
		// While it waits it is held here rather than in the console's queue, which an interrupt
		// clears. So a run held behind one that was interrupted is dropped too, as the console
		// would have dropped it; and so is one held behind a session that exited, since whatever
		// state it was written against went with the session.
		const id = sessionId;
		const sent = (this._sending.get(id) ?? Promise.resolve<SendEnd>('sent')).then((before): Promise<SendEnd> | SendEnd => {
			if (before === 'stopped') {
				this._log.info(`Not running ${queries.length} statement(s) from ${uri.toString(true)}:`
					+ ` the run before them in ggsql session ${id} was interrupted, or the session exited.`);
				return 'stopped';
			}
			return this._send(queries, id, uri);
		}).then(undefined, (error): SendEnd => {
			this._log.error(`Could not run statements in ggsql session ${id}: ${errorMessage(error)}`);
			return 'failed';
		});
		this._sending.set(id, sent);
		void sent.then(() => {
			if (this._sending.get(id) === sent) {
				this._sending.delete(id);
			}
		});
		return { kind: 'executed', sessionId };
	}

	/**
	 * Consoles {@link _startOn} started that did not connect: each with the `@connect` line for its
	 * startup database if Positron has reported one, the runtime it runs, and every `@connect` line
	 * sent to it, which should be all its console history holds.
	 */
	private readonly _unconnected = new Map<string, UnconnectedConsole>();

	/**
	 * Per session, the latest run that is still sending statements: it settles once that run has
	 * sent its last one, or stopped, with how it ended. Never rejects.
	 */
	private readonly _sending = new Map<string, Promise<SendEnd>>();

	/**
	 * Sends statements to a session one at a time, each once the one before it has run, resolving
	 * once the last has been sent (not run), or with why the rest were not.
	 *
	 * One execution each, rather than the lot as one block, so the console shows each statement
	 * with its own result. A statement that fails stops the rest, since they may depend on it.
	 */
	private async _send(queries: readonly string[], sessionId: string, documentUri: vscode.Uri): Promise<SendEnd> {
		const failed = (error: unknown, skipped = 0) => this._log.warn(
			`A statement from ${documentUri.toString(true)} failed in ggsql session ${sessionId}:`
			+ ` ${errorMessage(error)}` + (skipped ? `; ${skipped} statement(s) after it were not run.` : ''));
		const last = queries.length - 1;
		for (let index = 0; index < last; index++) {
			try {
				await this._api.executeCode(queries[index], sessionId, documentUri);
			} catch (error) {
				failed(error, last - index);
				return isInterrupted(error) ? 'stopped' : 'failed';
			}
		}
		// Nothing waits on the last one: the console queues whatever is sent after it, and clears
		// that queue itself on an interrupt.
		this._api.executeCode(queries[last], sessionId, documentUri).then(undefined, error => failed(error));
		return 'sent';
	}

	/** The ggsql console already on the database, if there is one. */
	private async _sessionOn(connectCode: string): Promise<string | undefined> {
		const [foreground, active] = await Promise.all([
			this._api.getForegroundSession(),
			this._api.getActiveSessions(),
		]);
		const consoles = active.filter(session =>
			session.runtimeMetadata.languageId === GGSQL_LANGUAGE_ID
			&& session.metadata.sessionMode === positron.LanguageRuntimeSessionMode.Console);
		const candidates = await Promise.all(consoles.map(async session => ({
			sessionId: session.metadata.sessionId,
			code: await this._api.getSessionConnectionCode(session.metadata.sessionId),
		})));
		return sessionOn(connectCode, foreground, candidates);
	}

	/**
	 * Starts a ggsql console and moves it to the database.
	 *
	 * A new session rather than one already open, even when one is: a session on another database,
	 * or on one Positron cannot see, may be one the user is working in, and connecting it elsewhere
	 * would take that database away from them -- for good, if it was in memory.
	 *
	 * The exception is a console this started whose `@connect` line failed, and that has run
	 * nothing else since. The user did not start it, so it is connected again rather than left
	 * running beside a new one. Stopping it instead would lose ggsql's error from the failed line,
	 * which the failed run's warning sends the user to the console to read.
	 */
	private async _startOn(connection: ConnectionRef, connectCode: string): Promise<StartOutcome> {
		const runtime = await this._api.getPreferredRuntime(GGSQL_LANGUAGE_ID).then(undefined, () => undefined);
		if (!runtime) {
			this._log.warn('No ggsql runtime is registered, so there is nothing to run SQL in.');
			return { kind: 'no-runtime' };
		}

		const reused = await this._takeUnconnected(runtime.runtimeId);
		let sessionId = reused?.sessionId;
		if (sessionId) {
			this._log.info(`Connecting ggsql session ${sessionId}, which did not connect before, to ${connection.name}.`);
		} else {
			try {
				sessionId = await this._api.startSession(runtime);
			} catch (error) {
				this._log.warn(`Could not start ${runtime.runtimeName}: ${errorMessage(error)}`);
				return { kind: 'not-started', reason: errorMessage(error) };
			}
			this._log.info(`Connecting ggsql session ${sessionId} to ${connection.name}.`);
		}

		const connected = await this._connect(sessionId, connectCode);
		switch (connected.kind) {
			case 'connected':
				return { kind: 'connected', sessionId };
			case 'exited':
				this._log.warn(`ggsql session ${sessionId} exited before it connected to ${connection.name}.`);
				return { kind: 'exited' };
			case 'failed': {
				this._log.warn(`ggsql session ${sessionId} did not connect to ${connection.name}.`);
				const failedOn = await Promise.resolve(this._api.getSessionConnectionCode(sessionId)).catch(() => undefined);
				// On the file's database after all, when Positron's report came after the wait for it.
				if (failedOn !== connectCode) {
					this._unconnected.set(sessionId, {
						failedOn,
						runtimeId: runtime.runtimeId,
						sent: [...reused?.sent ?? [], connectCode],
					});
				}
				const lock = duckdbLockConflict(connected.error, connectCode);
				return lock ? { kind: 'connect-failed', lock } : { kind: 'connect-failed' };
			}
		}
	}

	/**
	 * Takes a console from {@link _unconnected} to connect again, or undefined if there is none.
	 *
	 * Each one looked at is taken off the list, whether it is used or not. It is used only if it
	 * is still nothing but a console this started, so connecting it does not wipe anyone's work:
	 *
	 *   - On the preferred ggsql runtime. The DuckDB driver writes the `@connect` line for the
	 *     preferred kernel, and another may misread it.
	 *   - Still on its startup database. Otherwise it has been moved.
	 *   - Idle, so it has not exited and nothing is running that the `@connect` line would land
	 *     behind.
	 *   - Not waiting for statements that a SQL file run holds back until the one before them
	 *     finishes. These show in neither its state nor its history.
	 *   - With nothing in its console history but the `@connect` lines sent to it. The history
	 *     holds whatever ran there: typed, pasted, or sent by an extension, an assistant or a SQL
	 *     file. It cannot see a silent evaluation, so one that changed the database is lost; that
	 *     risk is accepted, as nothing else shows such an evaluation ran.
	 *
	 * Anything that cannot be read counts against it, such as console history turned off.
	 *
	 * @param runtimeId The preferred ggsql runtime, which a new console would be started on.
	 */
	private async _takeUnconnected(runtimeId: string): Promise<{ readonly sessionId: string; readonly sent: readonly string[] } | undefined> {
		for (const [sessionId, recorded] of [...this._unconnected]) {
			// Already taken by another run while this one checked the one before.
			if (!this._unconnected.delete(sessionId)) {
				continue;
			}
			const why = await this._whyNotConnectAgain(sessionId, recorded, runtimeId);
			if (why === undefined) {
				return { sessionId, sent: recorded.sent };
			}
			this._log.info(`Not connecting ggsql session ${sessionId} again: ${why}.`);
		}
		return undefined;
	}

	/** Why {@link _takeUnconnected} cannot use a console, or undefined if it can. */
	private async _whyNotConnectAgain(sessionId: string, recorded: UnconnectedConsole, runtimeId: string): Promise<string | undefined> {
		if (recorded.runtimeId !== runtimeId) {
			return 'it runs another ggsql than the preferred one';
		}
		try {
			const [code, idle, inputs] = await Promise.all([
				this._api.getSessionConnectionCode(sessionId),
				this._api.isIdle(sessionId),
				// One more than was sent, so that anything else shows.
				this._api.getConsoleInputs(sessionId, recorded.sent.length + 1),
			]);
			if (!idle) {
				return 'it is running something or has exited';
			}
			if (code !== recorded.failedOn) {
				return 'it is on another database';
			}
			if (!sameLines(inputs, recorded.sent)) {
				return 'other code has run in it';
			}
		} catch (error) {
			return errorMessage(error);
		}
		// Checked last, as a run can start sending to it while the rest is read.
		if (this._sending.has(sessionId)) {
			return 'a SQL file is sending statements to it';
		}
		return undefined;
	}

	/**
	 * Sends the `@connect` line and resolves to how that went.
	 *
	 * Connected once Positron reports the session on the database. Failed if the line fails -- the
	 * session is still where it was, and ggsql's error in the console says why -- or if it finishes
	 * and no report follows within a few seconds. Exited if the session exits first, which is
	 * watched for because an execution in a session that exits never finishes.
	 *
	 * The report is what counts, not the line finishing: it travels apart from the line's result
	 * and can land on either side of it, and until it lands the session does not read as on the
	 * database, so the next run would start another one.
	 */
	private async _connect(sessionId: string, connectCode: string): Promise<ConnectResult> {
		const store: vscode.Disposable[] = [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await new Promise<ConnectResult>(resolve => {
				store.push(this._api.onDidChangeSessionConnectionCode(e => {
					// The startup connection can arrive after this is listening, and is not the
					// answer being waited for.
					if (e.sessionId === sessionId && e.code === connectCode) {
						resolve({ kind: 'connected' });
					}
				}));
				store.push(this._api.onDidEndSession(sessionId, () => resolve({ kind: 'exited' })));
				// Not attributed to the file: the line is Positron's doing, not a statement the
				// user ran from it.
				this._api.executeCode(connectCode, sessionId).then(() => {
					timer = setTimeout(() => {
						this._log.warn(`Connecting ggsql session ${sessionId} finished, but Positron did`
							+ ` not report it on the database within ${this._reportTimeoutMs} ms.`);
						resolve({ kind: 'failed' });
					}, this._reportTimeoutMs);
				}, error => {
					this._log.warn(`Connecting ggsql session ${sessionId} failed: ${errorMessage(error)}`);
					resolve({ kind: 'failed', error: errorMessage(error) });
				});
			});
		} finally {
			clearTimeout(timer);
			store.forEach(disposable => disposable.dispose());
		}
	}
}

/**
 * How a run's sending ended: its last statement was sent, a statement failed, or a statement was
 * interrupted or its session exited.
 */
type SendEnd = 'sent' | 'failed' | 'stopped';

/**
 * Whether an execution ended because the user interrupted it or its session exited, rather than
 * because the statement itself failed. The runtime API ends both kinds with an `Interrupted` error.
 */
function isInterrupted(error: unknown): boolean {
	return (error as { readonly name?: unknown } | null | undefined)?.name === 'Interrupted';
}

/** A console in {@link StatementRunner._unconnected}. */
interface UnconnectedConsole {
	readonly failedOn: string | undefined;
	readonly runtimeId: string;
	readonly sent: readonly string[];
}

/**
 * Whether a console's history is exactly the lines sent to it. Compared trimmed, as a kernel may
 * echo the code with its trailing newline changed.
 */
function sameLines(inputs: readonly string[], sent: readonly string[]): boolean {
	return inputs.length === sent.length && inputs.every((input, index) => input.trim() === sent[index].trim());
}

/** How {@link StatementRunner._connect} went, with ggsql's error when the line raised one. */
type ConnectResult =
	| { readonly kind: 'connected' }
	| { readonly kind: 'exited' }
	| { readonly kind: 'failed'; readonly error?: string };

/** What {@link StatementRunner._startOn} settled on, or why it did not. */
type StartOutcome =
	| { readonly kind: 'connected'; readonly sessionId: string }
	| Extract<ExecutionOutcome, { kind: 'no-runtime' | 'not-started' | 'connect-failed' | 'exited' }>;

/**
 * What a rejection says, for the log.
 *
 * A runtime error arrives as a plain object with a message rather than as an Error, and would
 * otherwise be logged as `[object Object]`.
 */
export function errorMessage(error: unknown): string {
	if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
		return error.message;
	}
	return String(error);
}
