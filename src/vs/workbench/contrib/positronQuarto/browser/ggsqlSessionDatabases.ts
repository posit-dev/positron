/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { RuntimeOnlineState, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConnectionsService } from '../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { ILanguageRuntimeSession, IRuntimeSessionService, RuntimeClientType, RuntimeStartMode } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { GGSQL_LANGUAGE, leadingConnectLine } from '../common/quartoLanguages.js';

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

	/** Lines sent through {@link GgsqlSessionDatabases.noteSent} that the kernel has not yet started to run, oldest first. */
	readonly sent: string[];

	/** The execution with a leading `@connect` line that the kernel is running, if any. */
	running: { readonly parentId: string; readonly line: string; moved: boolean } | undefined;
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
 *  - The first connection comm of a new kernel names its startup database,
 *    which a cell that names no database runs against.
 */
export class GgsqlSessionDatabases extends Disposable {
	private readonly _databases = new Map<string, SessionDatabase>();
	private readonly _listeners = this._register(new DisposableMap<string, DisposableStore>());

	constructor(
		runtimeSessionService: IRuntimeSessionService,
		private readonly _connectionsService: IPositronConnectionsService,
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

	/** The `@connect` line of the database a session's kernel started on, if known. */
	startupLine(sessionId: string): string | undefined {
		return this._databases.get(sessionId)?.startup;
	}

	/** Notes that code starting with a `@connect` line is about to be sent to a session. */
	noteSent(sessionId: string, line: string): void {
		const database = this._databases.get(sessionId);
		if (database) {
			database.expected = line;
			database.sent.push(line);
		}
	}

	private _watch(session: ILanguageRuntimeSession, starting: boolean): void {
		if (session.runtimeMetadata.languageId !== GGSQL_LANGUAGE) {
			return;
		}
		const sessionId = session.sessionId;
		const database: SessionDatabase = {
			awaitingStartup: starting,
			startup: undefined,
			expected: starting ? undefined : this._connectionsService.getSessionConnectionCode(sessionId),
			sent: [],
			running: undefined,
		};
		this._databases.set(sessionId, database);

		const store = new DisposableStore();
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
			if (database.running) {
				database.running.moved = true;
			}
			// A report with nothing sent from here still to run is where the
			// session is. Otherwise it is of an earlier move, which those lines
			// supersede.
			if (database.sent.length === 0) {
				database.expected = code;
			}
		}));
		store.add(session.onDidReceiveRuntimeMessageInput(message => {
			const line = leadingConnectLine(message.code);
			if (!line) {
				return;
			}
			database.running = { parentId: message.parent_id, line, moved: false };
			const index = database.sent.indexOf(line);
			if (index >= 0) {
				// Sent from here; any noted before it never ran.
				database.sent.splice(0, index + 1);
			} else if (database.sent.length === 0) {
				database.expected = line;
			}
		}));
		store.add(session.onDidReceiveRuntimeMessageError(message => {
			if (database.running?.parentId === message.parent_id && !database.running.moved) {
				// The connect may have failed, leaving the session where it was.
				database.expected = database.sent.at(-1);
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
			}
		}));
		store.add(session.onDidEndSession(() => resetForNewKernel(database)));
		this._listeners.set(sessionId, store);
	}
}

function resetForNewKernel(database: SessionDatabase): void {
	database.awaitingStartup = true;
	database.startup = undefined;
	database.expected = undefined;
	database.sent.length = 0;
	database.running = undefined;
}
