/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { sqlDocument } from './support';

/**
 * The run command itself, end to end as far as the first question it asks.
 *
 * A run holds a guard against a second run while it awaits that question, so a question that never
 * settles is a run that never ends, and every Cmd+Enter after it silently does nothing. With no data
 * connection open, the question is a notification -- and a notification the user never answers,
 * which is what one that hid itself is, never settles.
 */
suite('sql.runStatement', () => {

	const showInformationMessage = vscode.window.showInformationMessage;
	let shownMessages: string[];

	suiteSetup(async () => {
		// The command is registered once the extension is active, `sql.enabled` being on by default.
		await vscode.extensions.getExtension('positron.positron-sql')!.activate();
	});

	setup(() => {
		shownMessages = [];
		(vscode.window as { showInformationMessage: unknown }).showInformationMessage = (message: string) => {
			shownMessages.push(message);
			return new Promise<undefined>(() => { });
		};
	});

	teardown(async () => {
		(vscode.window as { showInformationMessage: unknown }).showInformationMessage = showInformationMessage;
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('an unanswered notification does not stop the next run', async () => {
		await vscode.window.showTextDocument(await sqlDocument('SELECT 1;'));

		const first = await settlesWithin(vscode.commands.executeCommand('sql.runStatement'));
		const second = await settlesWithin(vscode.commands.executeCommand('sql.runStatement'));

		assert.deepStrictEqual(
			{ first, second, notifications: shownMessages.length },
			// The second press asked again, rather than returning early on the first's guard.
			{ first: true, second: true, notifications: 2 },
		);
	});

	test('sql.enabled switched off and back on: the command does nothing while off, then reaches the new session', async () => {
		// The command is registered once, at activation, and outlives the session it passes to.
		await vscode.window.showTextDocument(await sqlDocument('SELECT 1;'));
		const configuration = vscode.workspace.getConfiguration('sql');
		try {
			await configuration.update('enabled', false, vscode.ConfigurationTarget.Global);
			const offSettled = await settlesWithin(vscode.commands.executeCommand('sql.runStatement'));
			const off = { settled: offSettled, notifications: shownMessages.length };
			await configuration.update('enabled', undefined, vscode.ConfigurationTarget.Global);
			const onSettled = await settlesWithin(vscode.commands.executeCommand('sql.runStatement'));
			const on = { settled: onSettled, notifications: shownMessages.length };

			assert.deepStrictEqual({ off, on }, { off: { settled: true, notifications: 0 }, on: { settled: true, notifications: 1 } });
		} finally {
			await configuration.update('enabled', undefined, vscode.ConfigurationTarget.Global);
		}
	});

	for (const command of ['sql.runStatementWithoutAdvancing', 'sql.runToCurrentLine', 'sql.runFromCurrentLine']) {
		test(`${command} finds a statement and asks for a connection, as sql.runStatement does`, async () => {
			await vscode.window.showTextDocument(await sqlDocument('SELECT 1;'));

			const settled = await settlesWithin(vscode.commands.executeCommand(command));

			assert.deepStrictEqual({ settled, notifications: shownMessages.length }, { settled: true, notifications: 1 });
		});
	}

	for (const [command, line, message] of [
		['sql.runToCurrentLine', 0, 'No SQL statements found up to the current line.'],
		['sql.runFromCurrentLine', 2, 'No SQL statements found from the current line.'],
	] as const) {
		test(`${command} says so when there is no statement on that side of the cursor`, async () => {
			// Lines 0 and 2 are blank, above and below the statement.
			const editor = await vscode.window.showTextDocument(await sqlDocument('\nSELECT 1;\n\n'));
			editor.selection = new vscode.Selection(line, 0, line, 0);

			await vscode.commands.executeCommand(command);

			assert.deepStrictEqual(shownMessages, [message]);
		});
	}
});

/** Whether a promise settles within a second; far longer than a run that asks nothing takes. */
async function settlesWithin(promise: Thenable<unknown>): Promise<boolean> {
	const timedOut = Symbol('timed out');
	const result = await Promise.race([
		Promise.resolve(promise).then(() => true),
		new Promise<typeof timedOut>(resolve => setTimeout(() => resolve(timedOut), 1000)),
	]);
	return result !== timedOut;
}
