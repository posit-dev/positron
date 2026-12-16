/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as positron from 'positron';
import * as vscode from 'vscode';
import { ConnectCode, duckdbLockConflict, ExecutionApi, GGSQL_LANGUAGE_ID, sessionOn, StatementRunner } from '../execution';
import { ConnectionRef } from '../schema';
import { sqlDocument, testLog, TEST_CONNECTION, TEST_DRIVER, TEST_PROFILE } from './support';

const CONNECTION: ConnectionRef = {
	profileId: TEST_PROFILE,
	name: TEST_CONNECTION,
	driverId: TEST_DRIVER,
};

const SHOP = '-- @connect: duckdb:///data/shop.duckdb';
const MEMORY = '-- @connect: duckdb://memory';

suite('sessionOn', () => {

	test('a console already on the database takes the statement', () => {
		assert.strictEqual(
			sessionOn(SHOP, undefined, [{ sessionId: 'a', code: MEMORY }, { sessionId: 'b', code: SHOP }]),
			'b',
		);
	});

	test('the one in front of the user, when several are', () => {
		assert.strictEqual(
			sessionOn(SHOP, session('b'), [{ sessionId: 'a', code: SHOP }, { sessionId: 'b', code: SHOP }]),
			'b',
		);
	});

	test('a console in front of the user on another database is not used', () => {
		// Connecting it to this one would take its database away from whoever is working in it.
		assert.strictEqual(sessionOn(SHOP, session('a'), [{ sessionId: 'a', code: MEMORY }]), undefined);
	});

	test('a console whose database is unknown is not used', () => {
		// Reconnected after a reload, say: it may be on the file's database, and it may not.
		assert.strictEqual(sessionOn(SHOP, session('a'), [{ sessionId: 'a', code: undefined }]), undefined);
	});
});

suite('duckdbLockConflict', () => {

	const LOCK = 'IO Error: Could not set lock on file "/data/shop.duckdb": Conflicting lock is held in Positron (PID 4242).';

	test('a read-write open that hit the lock', () => {
		assert.strictEqual(duckdbLockConflict(LOCK, SHOP), 'read-write');
	});

	test('a read-only open that hit the lock', () => {
		// Another session has the file open read-write.
		assert.strictEqual(duckdbLockConflict(LOCK, `${SHOP}?access_mode=read_only`), 'read-only');
	});

	test('the Windows sharing violation counts as the lock', () => {
		const error = 'IO Error: Cannot open file "C:\\data\\shop.duckdb": The process cannot access the file because it is being used by another process. File is already open in Positron';
		assert.strictEqual(duckdbLockConflict(error, SHOP), 'read-write');
	});

	test('any other failure is not a lock conflict', () => {
		assert.strictEqual(duckdbLockConflict('Catalog Error: Table with name shop does not exist!', SHOP), undefined);
		assert.strictEqual(duckdbLockConflict(undefined, SHOP), undefined);
	});
});

suite('StatementRunner', () => {

	test('runs the statement as written in a console already on the database', async () => {
		const api = new FakeApi();
		api.addSession('gg', SHOP);

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(
			{ outcome, executed: api.executed },
			{ outcome: { kind: 'executed', sessionId: 'gg' }, executed: [['gg', 'SELECT 1']] },
		);
	});

	test('starts a console, connects it, then runs the statement, when none is on the database', async () => {
		// The open console is on another database, and is left there.
		const api = new FakeApi();
		api.addSession('gg', MEMORY);

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(
			{ outcome, executed: api.executed, started: api.started },
			{
				outcome: { kind: 'executed', sessionId: 'new-1' },
				executed: [['new-1', SHOP], ['new-1', 'SELECT 1']],
				started: 1,
			},
		);
	});

	test('a second statement reuses the console the first one started', async () => {
		const api = new FakeApi();
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		await run.run(await document(), CONNECTION, ['SELECT 2']);

		assert.deepStrictEqual(
			{ started: api.started, executed: api.executed },
			{ started: 1, executed: [['new-1', SHOP], ['new-1', 'SELECT 1'], ['new-1', 'SELECT 2']] },
		);
	});

	test('several statements run one at a time, in order', async () => {
		const api = new FakeApi();
		api.addSession('gg', SHOP);

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1', 'SELECT 2', 'SELECT 3']);
		await turns();

		assert.deepStrictEqual(
			{ outcome, executed: api.executed },
			{
				outcome: { kind: 'executed', sessionId: 'gg' },
				executed: [['gg', 'SELECT 1'], ['gg', 'SELECT 2'], ['gg', 'SELECT 3']],
			},
		);
	});

	test('the next statement waits for the one before it to finish', async () => {
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		api.statementsSettle = false;

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1', 'SELECT 2']);
		await turns();

		// The run itself does not wait: a long first statement does not hold up the command.
		assert.deepStrictEqual(
			{ outcome, executed: api.executed },
			{ outcome: { kind: 'executed', sessionId: 'gg' }, executed: [['gg', 'SELECT 1']] },
		);
	});

	test('a later run waits for an earlier one to send all its statements', async () => {
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		const finishFirst = api.holdStatement('SELECT 1');
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1', 'SELECT 2', 'SELECT 3']);
		await run.run(await document(), CONNECTION, ['SELECT 9']);
		await turns();
		// Not sent between the first run's statements while the first of them is still running.
		assert.deepStrictEqual(api.executed, [['gg', 'SELECT 1']]);

		finishFirst();
		await turns();
		assert.deepStrictEqual(
			api.executed,
			[['gg', 'SELECT 1'], ['gg', 'SELECT 2'], ['gg', 'SELECT 3'], ['gg', 'SELECT 9']],
		);
	});

	test('an interrupt drops the runs waiting behind the interrupted one', async () => {
		// As an interrupt clears the console's queue of what is waiting to run there.
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		const stopFirst = api.holdStatement('SELECT 1');
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1', 'SELECT 2']);
		await run.run(await document(), CONNECTION, ['DELETE FROM t']);
		await run.run(await document(), CONNECTION, ['SELECT 9']);
		await turns();
		stopFirst(INTERRUPTED);
		await turns();

		assert.deepStrictEqual(api.executed, [['gg', 'SELECT 1']]);
	});

	test('a session that exits drops the runs waiting behind the one it was running', async () => {
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		const stopFirst = api.holdStatement('SELECT 1');
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1', 'SELECT 2']);
		await run.run(await document(), CONNECTION, ['DELETE FROM t']);
		await turns();
		stopFirst(EXITED);
		await turns();

		assert.deepStrictEqual(api.executed, [['gg', 'SELECT 1']]);
	});

	test('the next run after an interrupt is sent', async () => {
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		const stopFirst = api.holdStatement('SELECT 1');
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1', 'SELECT 2']);
		await turns();
		stopFirst(INTERRUPTED);
		await turns();
		await run.run(await document(), CONNECTION, ['SELECT 9']);
		await turns();

		assert.deepStrictEqual(api.executed, [['gg', 'SELECT 1'], ['gg', 'SELECT 9']]);
	});

	test('a statement that fails does not drop the run waiting behind it', async () => {
		// The user asked for that run separately; only the failing run's own statements depend on it.
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		api.failingStatement = 'SELECT * FROM missing';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT * FROM missing', 'SELECT 2']);
		await run.run(await document(), CONNECTION, ['SELECT 9']);
		await turns();

		assert.deepStrictEqual(api.executed, [['gg', 'SELECT * FROM missing'], ['gg', 'SELECT 9']]);
	});

	test('a single statement does not wait for the one before it to finish', async () => {
		// The console queues it; only a run with more statements still to send holds the next back.
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		api.statementsSettle = false;
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		await run.run(await document(), CONNECTION, ['SELECT 2']);
		await turns();

		assert.deepStrictEqual(api.executed, [['gg', 'SELECT 1'], ['gg', 'SELECT 2']]);
	});

	test('a statement that fails stops the ones after it', async () => {
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		api.failingStatement = 'SELECT * FROM missing';

		await runner(api).run(await document(), CONNECTION, ['SELECT 1', 'SELECT * FROM missing', 'SELECT 3']);
		await turns();

		assert.deepStrictEqual(api.executed, [['gg', 'SELECT 1'], ['gg', 'SELECT * FROM missing']]);
	});

	test('a notebook session on the database is passed over', async () => {
		const api = new FakeApi();
		api.addSession('nb', SHOP, positron.LanguageRuntimeSessionMode.Notebook);

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'executed', sessionId: 'new-1' });
	});

	test('a failed connect stops the statement, and says so', async () => {
		const api = new FakeApi();
		api.onConnect = 'fail';

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(
			{ outcome, executed: api.executed },
			{ outcome: { kind: 'connect-failed' }, executed: [['new-1', SHOP]] },
		);
	});

	test('the next run connects the console a failed connect left, rather than starting another', async () => {
		// The console keeps ggsql's error from the failed line, which the warning points the user to.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(
			{ outcome, started: api.started, executed: api.executed },
			{
				outcome: { kind: 'executed', sessionId: 'new-1' },
				started: 1,
				executed: [['new-1', SHOP], ['new-1', SHOP], ['new-1', SHOP], ['new-1', 'SELECT 1']],
			},
		);
	});

	test('a console a failed connect left is not connected again once it has exited', async () => {
		// Positron keeps an exited session listed until it is deleted.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.endSession('new-1');
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a console a failed connect left is not connected again once it has moved', async () => {
		// The user connected it somewhere else, so it may now hold a database they are working in.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.moveSession('new-1', '-- @connect: duckdb:///data/other.duckdb');
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a console a failed connect left is not connected again once someone runs code in it', async () => {
		// The warning sends the user to that console, and connecting it would wipe what they make
		// in its in-memory database. Typed, pasted, or sent by an assistant: the history has it.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.runIn('new-1', 'CREATE TABLE scratch AS SELECT 1');
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(
			{ outcome, started: api.started, executed: api.executed },
			{
				outcome: { kind: 'executed', sessionId: 'new-2' },
				started: 2,
				executed: [['new-1', SHOP], ['new-2', SHOP], ['new-2', 'SELECT 1']],
			},
		);
	});

	test('a console a failed connect left is not connected again once a SQL file runs statements in it', async () => {
		// A file on the console's startup database finds it there, and its statements are the user's.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.connectCode = { kind: 'code', code: MEMORY };
		await run.run(await document(), CONNECTION, ['CREATE TABLE scratch AS SELECT 1']);
		await turns();
		api.connectCode = { kind: 'code', code: SHOP };
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a console a failed connect left is not connected again while a SQL file is sending statements to it', async () => {
		// A statement waiting behind another shows in neither the console's state nor its history.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.connectCode = { kind: 'code', code: MEMORY };
		const finishFirst = api.holdStatement('CREATE TABLE a AS SELECT 1');
		await run.run(await document(), CONNECTION, ['CREATE TABLE a AS SELECT 1', 'CREATE TABLE b AS SELECT 2']);
		await turns();
		api.connectCode = { kind: 'code', code: SHOP };
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);
		finishFirst();

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('two runs at once do not both connect the same console a failed connect left', async () => {
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		const [first, second] = [await document(), await document()];
		await Promise.all([run.run(first, CONNECTION, ['SELECT 1']), run.run(second, CONNECTION, ['SELECT 1'])]);
		// The first run takes new-1 and finds it busy. Meanwhile the second run takes new-2, so the
		// first must pass new-2 over rather than connect it too.
		api.busy.add('new-1');
		api.onConnect = 'connect';
		const outcomes = await Promise.all([run.run(first, CONNECTION, ['SELECT 1']), run.run(second, CONNECTION, ['SELECT 1'])]);

		assert.deepStrictEqual(
			{ sessions: outcomes.map(outcome => outcome.kind === 'executed' && outcome.sessionId).sort(), started: api.started },
			{ sessions: ['new-2', 'new-3'], started: 3 },
		);
	});

	test('code run in a console while its connect is in flight keeps it from being connected again', async () => {
		const api = new FakeApi();
		api.onConnect = 'fail';
		api.whileConnecting = sessionId => api.runIn(sessionId, 'CREATE TABLE scratch AS SELECT 1');
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.whileConnecting = undefined;
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a console a failed connect left is not connected again while it is running something', async () => {
		// The `@connect` line would queue behind it and wipe whatever it makes.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.busy.add('new-1');
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a console a failed connect left is not connected again when its history cannot be read', async () => {
		// The user can turn console history off for extensions; without it nothing says the
		// console is untouched.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.historyOff = true;
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a connect reported after the wait for it is not counted as a console that did not connect', async () => {
		// It is on the file's database, so a run for another one must not move it.
		const api = new FakeApi();
		api.onConnect = 'unreported';
		api.whileConnecting = sessionId => api.reportAfterWait(sessionId, SHOP);
		const run = runner(api, 10);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.whileConnecting = undefined;
		api.onConnect = 'connect';
		api.connectCode = { kind: 'code', code: '-- @connect: duckdb:///data/other.duckdb' };
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a console a failed connect left is not connected again on another ggsql than the preferred one', async () => {
		// The `@connect` line is written for the preferred kernel; an older one may misread it.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.runtime = { runtimeId: 'ggsql-newer', runtimeName: 'ggsql' } as positron.LanguageRuntimeMetadata;
		api.onConnect = 'connect';
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a console a failed connect left is not connected again once that has worked', async () => {
		// Once connected, it is like any console on a database, which is never moved to another.
		const api = new FakeApi();
		api.onConnect = 'fail';
		const run = runner(api);

		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.onConnect = 'connect';
		await run.run(await document(), CONNECTION, ['SELECT 1']);
		api.connectCode = { kind: 'code', code: '-- @connect: duckdb:///data/other.duckdb' };
		const outcome = await run.run(await document(), CONNECTION, ['SELECT 2']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-2' }, started: 2 });
	});

	test('a connect that fails on DuckDB\'s file lock says how ggsql tried to open the file', async () => {
		// Explained beyond ggsql's own error, which names a process id rather than what to do.
		const api = new FakeApi();
		api.onConnect = 'fail';
		api.connectError = 'IO Error: Could not set lock on file "/data/shop.duckdb": Conflicting lock is held in Positron (PID 4242).';

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'connect-failed', lock: 'read-write' });
	});

	test('a connect that succeeds counts, even when Positron reports the move after it', async () => {
		// The report travels apart from the line's result, so reading where the session is once
		// the line finishes would find it still on its startup database.
		const api = new FakeApi();
		api.onConnect = 'connect-reported-late';

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'executed', sessionId: 'new-1' });
	});

	test('the next run reuses a session whose move was reported late', async () => {
		// The run waits for the report, so the session reads as on the database by the time the
		// next one looks, and no second session is started.
		const api = new FakeApi();
		api.onConnect = 'connect-reported-late';

		await runner(api).run(await document(), CONNECTION, ['SELECT 1']);
		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 2']);

		assert.deepStrictEqual({ outcome, started: api.started }, { outcome: { kind: 'executed', sessionId: 'new-1' }, started: 1 });
	});

	test('a connect line that finishes without Positron reporting the move counts as failed', async () => {
		// The statement would otherwise run against the in-memory database the session started on.
		const api = new FakeApi();
		api.onConnect = 'unreported';

		const outcome = await runner(api, 10).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(
			{ outcome, executed: api.executed },
			{ outcome: { kind: 'connect-failed' }, executed: [['new-1', SHOP]] },
		);
	});

	test('a failed connect is reported as such before the startup database is known', async () => {
		// Not as an exit: the session is still running.
		const api = new FakeApi();
		api.startCode = undefined;
		api.onConnect = 'fail';

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'connect-failed' });
	});

	test('a session that exits while connecting does not hold the run up', async () => {
		// An execution in a session that has exited never finishes, so the exit is what ends the
		// wait. Without it, the run guard would stay set and every later Cmd+Enter would do nothing.
		const api = new FakeApi();
		api.onConnect = 'exit';

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'exited' });
	});

	test('a statement that never finishes does not hold the run up', async () => {
		// The user's query may take as long as it takes; the console queues the next one behind it.
		const api = new FakeApi();
		api.addSession('gg', SHOP);
		api.statementsSettle = false;

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'executed', sessionId: 'gg' });
	});

	test('a connection ggsql cannot reach is not sent anywhere', async () => {
		const api = new FakeApi();
		api.connectCode = { kind: 'unsupported' };

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(
			{ outcome, started: api.started, executed: api.executed },
			{ outcome: { kind: 'unsupported' }, started: 0, executed: [] },
		);
	});

	test('no ggsql runtime is reported as such, rather than as a failed start', async () => {
		const api = new FakeApi();
		api.runtime = undefined;

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'no-runtime' });
	});

	test('a ggsql that will not start says why', async () => {
		const api = new FakeApi();
		api.startError = new Error('kernel died');

		const outcome = await runner(api).run(await document(), CONNECTION, ['SELECT 1']);

		assert.deepStrictEqual(outcome, { kind: 'not-started', reason: 'kernel died' });
	});
});

/** How the runtime API ends an execution the user interrupted. */
const INTERRUPTED = { name: 'Interrupted', message: 'The user interrupted the code execution.' };

/** How the runtime API ends an execution in a session that exited. */
const EXITED = { name: 'Interrupted', message: 'The session exited unexpectedly.' };

function runner(api: ExecutionApi, reportTimeoutMs?: number): StatementRunner {
	return new StatementRunner(api, testLog().log, reportTimeoutMs);
}

/** Lets statements the runner sends without waiting go out. */
function turns(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}

function document(): Thenable<vscode.TextDocument> {
	return sqlDocument('SELECT 1');
}

/** A running session, as the runtime API reports one. Only the fields this module reads. */
function session(
	sessionId: string,
	sessionMode = positron.LanguageRuntimeSessionMode.Console,
	runtimeId = 'ggsql',
): positron.BaseLanguageRuntimeSession {
	return {
		metadata: { sessionId, sessionMode },
		runtimeMetadata: { languageId: GGSQL_LANGUAGE_ID, runtimeId },
	} as positron.BaseLanguageRuntimeSession;
}

/**
 * Positron and ggsql as far as the runner can see them: the sessions running, which database each
 * is on, and what happens when one is told to connect.
 */
class FakeApi implements ExecutionApi {
	public connectCode: ConnectCode = { kind: 'code', code: SHOP };
	public runtime: positron.LanguageRuntimeMetadata | undefined =
		{ runtimeId: 'ggsql', runtimeName: 'ggsql' } as positron.LanguageRuntimeMetadata;
	public startError: Error | undefined;

	/**
	 * What a session does with an `@connect` line: move, move with Positron's report of it
	 * landing after the line finishes, finish without Positron ever reporting a move, report an
	 * error, or exit.
	 */
	public onConnect: 'connect' | 'connect-reported-late' | 'unreported' | 'fail' | 'exit' = 'connect';

	/** ggsql's error for an `@connect` line that fails. */
	public connectError = 'Catalog Error: Table with name shop does not exist!';

	/** Where a new session starts, as far as Positron has heard by the time it is connected. */
	public startCode: string | undefined = MEMORY;

	/** Whether the user's statements finish. */
	public statementsSettle = true;

	/** A statement that fails when it runs, as one with an error in it does. */
	public failingStatement: string | undefined;

	private readonly _held = new Map<string, Promise<void>>();

	/**
	 * Makes a statement run until the returned function is called, as a long query does. Called
	 * with an error, the statement ends with it, as an interrupted one does.
	 */
	public holdStatement(code: string): (error?: unknown) => void {
		let finish!: () => void;
		let fail!: (error: unknown) => void;
		this._held.set(code, new Promise<void>((resolve, reject) => {
			finish = resolve;
			fail = reject;
		}));
		return error => error === undefined ? finish() : fail(error);
	}

	public readonly executed: [string, string][] = [];
	public started = 0;

	private readonly _sessions: positron.BaseLanguageRuntimeSession[] = [];
	private readonly _codes = new Map<string, string>();
	private readonly _onDidChange = new vscode.EventEmitter<positron.SessionConnectionCodeChangeEvent>();
	public readonly onDidChangeSessionConnectionCode = this._onDidChange.event;
	private readonly _onDidEnd = new vscode.EventEmitter<string>();

	/** Each session's console history: the code of what ran there, oldest first. */
	private readonly _history = new Map<string, string[]>();
	private readonly _ended = new Set<string>();

	/** Sessions running something. */
	public readonly busy = new Set<string>();

	/** Whether the user has turned console history off for extensions. */
	public historyOff = false;

	public addSession(
		sessionId: string,
		code: string | undefined,
		mode = positron.LanguageRuntimeSessionMode.Console,
		runtimeId = 'ggsql',
	): void {
		this._sessions.push(session(sessionId, mode, runtimeId));
		if (code !== undefined) {
			this._codes.set(sessionId, code);
		}
	}

	/**
	 * Ends a session, as its kernel exiting does. As in Positron, the session stays listed until it
	 * is deleted, with no database known for it.
	 */
	public endSession(sessionId: string): void {
		this._codes.delete(sessionId);
		this._ended.add(sessionId);
		this._onDidEnd.fire(sessionId);
	}

	/** Runs code in a session from somewhere other than the runner, as the user typing it does. */
	public runIn(sessionId: string, code: string): void {
		this._ran(sessionId, code);
	}

	/** Called as an `@connect` line is sent, before it settles. */
	public whileConnecting: ((sessionId: string) => void) | undefined;

	/** Puts a session on a database without the report the runner waits for, as a late one does. */
	public reportAfterWait(sessionId: string, code: string): void {
		this._codes.set(sessionId, code);
	}

	private _ran(sessionId: string, code: string): void {
		const history = this._history.get(sessionId) ?? [];
		history.push(code);
		this._history.set(sessionId, history);
	}

	/** Moves a session to another database, as the user running an `@connect` line in it does. */
	public moveSession(sessionId: string, code: string): void {
		this._codes.set(sessionId, code);
		this._onDidChange.fire({ sessionId, code });
	}

	onDidEndSession(sessionId: string, listener: () => void): vscode.Disposable {
		return this._onDidEnd.event(ended => {
			if (ended === sessionId) {
				listener();
			}
		});
	}

	async getConnectCode(): Promise<ConnectCode> {
		return this.connectCode;
	}

	async getSessionConnectionCode(sessionId: string): Promise<string | undefined> {
		return this._codes.get(sessionId);
	}

	async getConsoleInputs(sessionId: string, count: number): Promise<readonly string[]> {
		if (this.historyOff) {
			throw new Error('Console history is unavailable because the "console.historyApiEnabled" setting is disabled.');
		}
		return (this._history.get(sessionId) ?? []).slice(-count);
	}

	async isIdle(sessionId: string): Promise<boolean> {
		return !this.busy.has(sessionId) && !this._ended.has(sessionId);
	}

	async getForegroundSession(): Promise<positron.BaseLanguageRuntimeSession | undefined> {
		return this._sessions[0];
	}

	async getActiveSessions(): Promise<positron.BaseLanguageRuntimeSession[]> {
		return [...this._sessions];
	}

	async getPreferredRuntime(): Promise<positron.LanguageRuntimeMetadata | undefined> {
		return this.runtime;
	}

	async startSession(): Promise<string> {
		if (this.startError) {
			throw this.startError;
		}
		this.started += 1;
		const sessionId = `new-${this.started}`;
		// A new ggsql session starts on an in-memory database.
		this.addSession(sessionId, this.startCode, positron.LanguageRuntimeSessionMode.Console, this.runtime?.runtimeId);
		return sessionId;
	}

	executeCode(code: string, sessionId: string): Thenable<unknown> {
		this.executed.push([sessionId, code]);
		if (!code.startsWith('-- @connect: ')) {
			// As in Positron, console history has a statement once it has run, failed or not.
			const ran = (): void => this._ran(sessionId, code);
			if (code === this.failingStatement) {
				ran();
				return Promise.reject(new Error('Catalog Error: no such table'));
			}
			const held = this._held.get(code);
			if (held) {
				return held.finally(ran);
			}
			if (!this.statementsSettle) {
				return new Promise(() => { });
			}
			ran();
			return Promise.resolve();
		}
		this._ran(sessionId, code);
		this.whileConnecting?.(sessionId);
		switch (this.onConnect) {
			case 'connect':
				this._codes.set(sessionId, code);
				this._onDidChange.fire({ sessionId, code });
				return Promise.resolve();
			case 'connect-reported-late':
				return Promise.resolve().then(() => {
					// After the runner has had the chance to act on the line's result.
					setTimeout(() => {
						this._codes.set(sessionId, code);
						this._onDidChange.fire({ sessionId, code });
					}, 0);
				});
			case 'unreported':
				return Promise.resolve();
			case 'fail':
				return Promise.reject({ message: this.connectError });
			case 'exit':
				this._codes.delete(sessionId);
				this._onDidChange.fire({ sessionId, code: undefined });
				this._onDidEnd.fire(sessionId);
				return new Promise(() => { });
		}
	}
}
