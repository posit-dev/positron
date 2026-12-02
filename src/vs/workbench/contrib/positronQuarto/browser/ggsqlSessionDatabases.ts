/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { RuntimeOnlineState, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IPositronConnectionsService } from '../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { ILanguageRuntimeSession, IRuntimeSessionService, RuntimeClientType, RuntimeStartMode } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { connectLine, GGSQL_LANGUAGE, leadingConnectLine } from '../common/quartoLanguages.js';

/**
 * The database a ggsql kernel starts on when it is not told one: the default
 * of `--reader` in ggsql-jupyter (`src/main.rs`). The ggsql extension never
 * passes `--reader` when it creates a Positron session (`createSession` in
 * ggsql-vscode's `src/manager.ts`), so every ggsql console starts here.
 */
const DEFAULT_STARTUP_LINE = connectLine('duckdb://memory');

/** What is known of one ggsql session's database. */
interface SessionDatabase {
	/** Whether the next connection comm is the one a new kernel opens on its startup database. */
	awaitingStartup: boolean;

	/** The `@connect` line of the database the kernel started on, if known. */
	startup: string | undefined;

	/**
	 * The `@connect` line of the database the session will be on once the code
	 * already sent to it has run, or undefined if that is unknown.
	 */
	expected: string | undefined;

	/**
	 * The `@connect` line of the database the kernel itself is on, as far as
	 * its echoes and reports show, ignoring lines still to run; undefined if
	 * unknown.
	 */
	current: string | undefined;

	/** Lines sent through {@link GgsqlSessionDatabases.noteSent} that the kernel has not yet started to run, oldest first. */
	readonly sent: string[];

	/**
	 * The execution with a leading `@connect` line that the kernel is running,
	 * if any: its line, the database the kernel was on before it, and whether
	 * ggsql has reported a move since it started.
	 */
	running: { readonly parentId: string; readonly line: string; readonly before: string | undefined; moved: boolean } | undefined;
}

/**
 * Keeps track of the database each ggsql session is on, or will be on once the
 * code already sent to it has run.
 *
 * ggsql reconnects on every `-- @connect:` line, even to the database it is
 * already on, and that drops the session's temporary tables. So a line is
 * sent only when the session is not already headed for that database. Waiting
 * for ggsql to report each move would be too late: a statement run straight
 * after another is decided before the first one has even started.
 *
 * Instead:
 *  - A line sent from here is noted when it is decided on.
 *  - The kernel echoes each execution as it starts to run it, in the order it
 *    runs them. A leading `@connect` line in an echo that was not sent from
 *    here (one typed in the console, say) moves the session, unless lines sent
 *    from here are still to run after it.
 *  - An execution that fails before ggsql reports a move may not have moved,
 *    so the database is unknown again.
 *  - A line noted but then dropped before it ran (an interrupt clears the
 *    console's pending code; a cell run can be cancelled) would leave the
 *    record pointing at a database the session never went to, so both make
 *    the database unknown too. Unknown costs at most one reconnect.
 *  - The first connection comm of a new kernel names its startup database,
 *    which a cell that names no database runs against. ggsql opens it before
 *    Positron listens for new comms, so it usually arrives through Positron's
 *    listing of the comms already open, which the connections service reports.
 *    Once a `@connect` line has started to run, a comm is a move instead.
 *    That listing runs once per session, so a kernel that replaces one that
 *    exited never reports its startup database; ggsql's default stands in.
 */
export class GgsqlSessionDatabases extends Disposable {
	private readonly _databases = new Map<string, SessionDatabase>();
	private readonly _listeners = this._register(new DisposableMap<string, DisposableStore>());

	constructor(
		runtimeSessionService: IRuntimeSessionService,
		private readonly _connectionsService: IPositronConnectionsService,
		private readonly _logService: ILogService,
	) {
		super();
		// Sessions already running were not seen starting, so their startup
		// database is unknown.
		for (const session of runtimeSessionService.activeSessions) {
			this._watch(session, false);
		}
		this._register(runtimeSessionService.onWillStartSession(e => {
			this._watch(e.session, e.startMode !== RuntimeStartMode.Reconnecting);
		}));
		this._register(runtimeSessionService.onDidDeleteRuntimeSession(sessionId => {
			this._databases.delete(sessionId);
			this._listeners.deleteAndDispose(sessionId);
		}));
	}

	/**
	 * The `@connect` line of the database a session will be on once the code
	 * already sent to it has run, or undefined if that is unknown.
	 */
	expectedLine(sessionId: string): string | undefined {
		const database = this._databases.get(sessionId);
		return database ? database.expected : this._connectionsService.getSessionConnectionCode(sessionId);
	}

	/**
	 * The `@connect` line of the database a session's kernel started on: the
	 * one its startup comm named, or else ggsql's default. The startup comm is
	 * missed for a kernel that replaced one that exited (Positron lists the
	 * comms already open only once per session) and for a session that was
	 * already running when this started watching.
	 */
	startupLine(sessionId: string): string {
		return this._databases.get(sessionId)?.startup ?? DEFAULT_STARTUP_LINE;
	}

	/** Notes that code starting with a `@connect` line is about to be sent to a session. */
	noteSent(sessionId: string, line: string): void {
		const database = this._databases.get(sessionId);
		if (database) {
			database.expected = line;
			database.sent.push(line);
		}
		this._trace(sessionId, `noted ${line}`, database);
	}

	/**
	 * Forgets where a session is headed, after code that may have carried a
	 * noted line was cancelled before it ran. The next line is then sent.
	 */
	forget(sessionId: string): void {
		const database = this._databases.get(sessionId);
		if (database) {
			forgetExpected(database);
		}
	}

	private _watch(session: ILanguageRuntimeSession, starting: boolean): void {
		if (session.runtimeMetadata.languageId !== GGSQL_LANGUAGE) {
			return;
		}
		const sessionId = session.sessionId;
		this._logService.trace(`[GgsqlSessionDatabases] watching ${sessionId} (${starting ? 'starting' : 'already running'})`);
		const database: SessionDatabase = {
			awaitingStartup: starting,
			startup: undefined,
			expected: starting ? undefined : this._connectionsService.getSessionConnectionCode(sessionId),
			current: starting ? undefined : this._connectionsService.getSessionConnectionCode(sessionId),
			sent: [],
			running: undefined,
		};
		this._databases.set(sessionId, database);

		const store = new DisposableStore();
		this._listeners.set(sessionId, store);
		store.add(session.onDidCreateClientInstance(({ message, client }) => {
			if (client.getClientType() !== RuntimeClientType.Connection) {
				return;
			}
			const code = (message.data as { code?: unknown } | undefined)?.code;
			if (typeof code !== 'string') {
				return;
			}
			if (database.awaitingStartup) {
				database.awaitingStartup = false;
				database.startup = code;
			}
			database.current = code;
			if (database.running) {
				database.running.moved = true;
			}
			// A report with nothing sent from here still to run is where the
			// session is. Otherwise it is of an earlier move, which those lines
			// supersede.
			if (database.sent.length === 0) {
				database.expected = code;
			}
			this._trace(sessionId, `reported ${code}`, database);
		}));
		store.add(session.onDidReceiveRuntimeMessageInput(message => {
			const line = leadingConnectLine(message.code);
			if (!line) {
				return;
			}
			// Any comm from here on reports this move, not the startup database.
			database.awaitingStartup = false;
			database.running = { parentId: message.parent_id, line, before: database.current, moved: false };
			database.current = line;
			const index = database.sent.indexOf(line);
			if (index >= 0) {
				// Sent from here; any noted before it never ran.
				database.sent.splice(0, index + 1);
			} else if (database.sent.length === 0) {
				database.expected = line;
			}
			this._trace(sessionId, `started running ${line}`, database);
		}));
		store.add(this._connectionsService.onDidChangeSessionConnectionCode(e => {
			if (e.sessionId !== sessionId || e.code === undefined || !database.awaitingStartup) {
				return;
			}
			// The startup comm, found among those open when Positron connected.
			// Moves are followed above, from the comms as they open.
			database.awaitingStartup = false;
			database.startup = e.code;
			if (database.current === undefined && database.sent.length === 0) {
				database.current = e.code;
				database.expected = e.code;
			}
			this._trace(sessionId, `found startup ${e.code}`, database);
		}));
		store.add(session.onDidReceiveRuntimeMessageError(message => {
			const running = database.running;
			// A connect to where the session already was leaves it there either
			// way; ggsql reports no move for it.
			if (running?.parentId === message.parent_id && !running.moved && running.line !== running.before) {
				// The connect may have failed, leaving the session where it was.
				database.current = undefined;
				database.expected = database.sent.at(-1);
				this._trace(sessionId, 'connect may have failed', database);
			}
		}));
		store.add(session.onDidReceiveRuntimeMessageState(message => {
			if (message.state === RuntimeOnlineState.Idle && database.running?.parentId === message.parent_id) {
				database.running = undefined;
			}
		}));
		// A kernel started in place of one that ended begins on its startup database.
		store.add(session.onDidChangeRuntimeState(state => {
			if (state === RuntimeState.Exited) {
				resetForNewKernel(database);
			} else if (state === RuntimeState.Interrupting) {
				// The console drops its pending code on an interrupt, noted lines included.
				forgetExpected(database);
			}
		}));
		store.add(session.onDidEndSession(() => resetForNewKernel(database)));
	}

	private _trace(sessionId: string, event: string, database: SessionDatabase | undefined): void {
		this._logService.trace(`[GgsqlSessionDatabases] ${sessionId}: ${event}; startup=${database?.startup}, expected=${database?.expected}, current=${database?.current}, sent=${database?.sent.length}`);
	}
}

/**
 * Makes the database unknown if lines noted from here have yet to run, since
 * they may now never run. With none outstanding, the record still holds.
 */
function forgetExpected(database: SessionDatabase): void {
	if (database.sent.length > 0) {
		database.expected = undefined;
		database.sent.length = 0;
	}
}

function resetForNewKernel(database: SessionDatabase): void {
	database.awaitingStartup = true;
	database.startup = undefined;
	database.expected = undefined;
	database.current = undefined;
	database.sent.length = 0;
	database.running = undefined;
}
