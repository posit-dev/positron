/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionLocation, LanguageRuntimeSessionMode, LanguageRuntimeStartupBehavior, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { TestRuntimeClientInstance } from '../../../../services/languageRuntime/test/common/testRuntimeClientInstance.js';
import { IPositronConnectionsService, ISessionConnectionCodeChangeEvent } from '../../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { IRuntimeSessionService, IRuntimeSessionWillStartEvent, RuntimeClientType, RuntimeStartMode } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { TestLanguageRuntimeSession } from '../../../../services/runtimeSession/test/common/testLanguageRuntimeSession.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { GgsqlSessionDatabases } from '../../browser/ggsqlSessionDatabases.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';

const GGSQL_RUNTIME: ILanguageRuntimeMetadata = {
	base64EncodedIconSvg: '',
	extensionId: new ExtensionIdentifier('test.ggsql'),
	extraRuntimeData: {},
	languageId: 'ggsql',
	runtimeId: 'test.ggsql',
	runtimeName: 'ggsql',
	languageName: 'ggsql',
	languageVersion: '0.5.2',
	runtimePath: '/path/to/ggsql',
	runtimeShortName: 'ggsql',
	runtimeSource: 'test',
	runtimeVersion: '0.5.2',
	sessionLocation: LanguageRuntimeSessionLocation.Machine,
	startupBehavior: LanguageRuntimeStartupBehavior.Explicit,
};

const MEMORY = '-- @connect: duckdb://memory';
const A = '-- @connect: duckdb://a.db';
const B = '-- @connect: duckdb://b.db';

describe('GgsqlSessionDatabases', () => {
	const disposables = ensureNoLeakedDisposables();

	/** Connection codes Positron recorded for sessions this did not see start. */
	let reported: Map<string, string>;
	let willStart: Emitter<IRuntimeSessionWillStartEvent>;
	/** Positron's report of a session's connection code, as its listing of open comms finds it. */
	let listed: Emitter<ISessionConnectionCodeChangeEvent>;
	let databases: GgsqlSessionDatabases;
	let session: TestLanguageRuntimeSession;

	function startSession(startMode = RuntimeStartMode.Starting): TestLanguageRuntimeSession {
		const started = disposables.add(new TestLanguageRuntimeSession({
			sessionId: 'g',
			createdTimestamp: 0,
			sessionMode: LanguageRuntimeSessionMode.Console,
			notebookUri: undefined,
			startReason: 'test',
			owner: 'user',
		}, GGSQL_RUNTIME));
		willStart.fire({ session: started, startMode, activate: false, hasConsole: true });
		return started;
	}

	/** ggsql reporting the database the session is now on, as it does on startup and on every move. */
	function report(code: string, on = session): void {
		on.receiveClientCreatedMessage(new TestRuntimeClientInstance(`comm-${code}`, RuntimeClientType.Connection), { data: { code } });
	}

	/** The kernel starting to run an execution. */
	function echo(parentId: string, code: string): void {
		session.receiveInputMessage({ parent_id: parentId, code });
	}

	beforeEach(() => {
		reported = new Map();
		willStart = disposables.add(new Emitter<IRuntimeSessionWillStartEvent>());
		listed = disposables.add(new Emitter<ISessionConnectionCodeChangeEvent>());
		databases = disposables.add(new GgsqlSessionDatabases(
			stubInterface<IRuntimeSessionService>({
				activeSessions: [],
				onWillStartSession: willStart.event,
				onDidDeleteRuntimeSession: Event.None,
			}),
			stubInterface<IPositronConnectionsService>({
				getSessionConnectionCode: (sessionId: string) => reported.get(sessionId),
				onDidChangeSessionConnectionCode: listed.event,
			}),
			new NullLogService(),
		));
		session = startSession();
		report(MEMORY);
	});

	it('knows where a session is headed as soon as a line is sent, before ggsql reports it', () => {
		databases.noteSent('g', A);

		expect([databases.startupLine('g'), databases.expectedLine('g')]).toEqual([MEMORY, A]);
	});

	it('follows a line run from elsewhere, unless lines sent from here run after it', () => {
		echo('typed-1', `${B}\nSELECT 1`);
		const afterTyped = databases.expectedLine('g');

		databases.noteSent('g', A);
		echo('typed-2', `${B}\nSELECT 2`);   // typed before the sent line reached the kernel
		const afterQueued = databases.expectedLine('g');
		echo('sent-1', `${A}\nSELECT 3`);

		expect([afterTyped, afterQueued, databases.expectedLine('g')]).toEqual([B, A, A]);
	});

	it('forgets a line whose execution failed before ggsql reported the move', () => {
		databases.noteSent('g', A);
		echo('failed', `${A}\nSELECT 1`);
		session.receiveErrorMessage({ parent_id: 'failed' });
		const afterFailedConnect = databases.expectedLine('g');

		databases.noteSent('g', B);
		echo('query-failed', `${B}\nSELEC 1`);
		report(B);
		session.receiveErrorMessage({ parent_id: 'query-failed' });

		expect([afterFailedConnect, databases.expectedLine('g')]).toEqual([undefined, B]);
	});

	it('keeps a database the session reconnected to and never left, when the run then fails', () => {
		echo('typed', `${A}\nSELECT 1`);
		report(A);
		databases.noteSent('g', A);   // e.g. a cell's own line, while already on A
		echo('same', `${A}\nSELEC 1`);   // ggsql reports no move: the URI didn't change
		session.receiveErrorMessage({ parent_id: 'same' });

		expect(databases.expectedLine('g')).toBe(A);
	});

	it('forgets lines that an interrupt or a cancel dropped before they ran, and only those', () => {
		session.setRuntimeState(RuntimeState.Interrupting);   // nothing outstanding
		const afterIdleInterrupt = databases.expectedLine('g');

		databases.noteSent('g', A);   // queued behind a long query
		session.setRuntimeState(RuntimeState.Interrupting);
		const afterInterrupt = databases.expectedLine('g');

		databases.noteSent('g', B);
		databases.forget('g');   // a cell run cancelled before it ran

		expect([afterIdleInterrupt, afterInterrupt, databases.expectedLine('g')]).toEqual([MEMORY, undefined, undefined]);
	});

	it('takes the startup database from Positron\'s listing of open comms, and a later comm as a move', () => {
		session = startSession();
		listed.fire({ sessionId: 'g', code: B });   // the startup comm, found by listing
		databases.noteSent('g', A);
		echo('connect', `${A}\nSELECT 1`);
		report(A);
		listed.fire({ sessionId: 'g', code: A });   // the connections service reporting the move

		expect([databases.startupLine('g'), databases.expectedLine('g')]).toEqual([B, A]);
	});

	it('falls back to ggsql\'s default startup database, not a move, when the startup comm was missed', () => {
		session = startSession();
		databases.noteSent('g', A);
		echo('connect', `${A}\nSELECT 1`);
		report(A);

		expect([databases.startupLine('g'), databases.expectedLine('g')]).toEqual([MEMORY, A]);
	});

	it('falls back to ggsql\'s default startup database for a kernel that replaces one that exited', () => {
		listed.fire({ sessionId: 'g', code: B });   // the first kernel's startup comm
		databases.noteSent('g', A);
		echo('connect', `${A}\nSELECT 1`);
		report(A);
		session.setRuntimeState(RuntimeState.Exited);
		const afterExit = [databases.startupLine('g'), databases.expectedLine('g')];

		// The new kernel's startup comm opens before Positron listens and is
		// never listed again, so the first report is of the cell's move.
		databases.noteSent('g', A);
		echo('reconnect', `${A}\nSELECT 1`);
		report(A);

		expect([afterExit, [databases.startupLine('g'), databases.expectedLine('g')]]).toEqual([
			[MEMORY, undefined],
			[MEMORY, A],
		]);
	});

	it('does not take a reconnected session\'s first report as its startup database, only as where it is', () => {
		reported.set('g', A);
		session = startSession(RuntimeStartMode.Reconnecting);
		const before = [databases.startupLine('g'), databases.expectedLine('g')];
		report(B);

		expect([before, [databases.startupLine('g'), databases.expectedLine('g')]]).toEqual([[MEMORY, A], [MEMORY, B]]);
	});
});
