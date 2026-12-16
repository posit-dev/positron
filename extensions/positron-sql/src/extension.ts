/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { CONFIGURATION_SECTION, ENABLED_SETTING, SELECT_CONNECTION_COMMAND, SqlSession } from './session';

/**
 * The command behind File > New File... > SQL File, which opens an untitled SQL document. It does
 * not need the session: the document gets the SQL features once the session sees it.
 */
const NEW_FILE_COMMAND = 'sql.createNewFile';

/** The command that re-reads the tables and columns of the user's data connections. */
const REFRESH_SCHEMA_COMMAND = 'sql.refreshDatabaseSchema';

/**
 * The command bound to cmd/ctrl+enter in a SQL editor, which runs one statement.
 *
 * It takes the binding over the Console's own Execute Code, which cannot serve a SQL file: that
 * command resolves a console from the document's language id, and there is no runtime for `sql`.
 * The statement runs in a ggsql console instead; see `execution.ts`.
 */
const RUN_STATEMENT_COMMAND = 'sql.runStatement';

/**
 * The SQL counterparts of the Console's other run commands, on the same keys in a SQL editor:
 * Execute Code Without Advancing, and Execute Code From Beginning To Current Line and From Current
 * Line To End. They take those keys over for the same reason {@link RUN_STATEMENT_COMMAND} takes
 * cmd/ctrl+enter.
 */
const RUN_STATEMENT_WITHOUT_ADVANCING_COMMAND = 'sql.runStatementWithoutAdvancing';
const RUN_TO_CURRENT_LINE_COMMAND = 'sql.runToCurrentLine';
const RUN_FROM_CURRENT_LINE_COMMAND = 'sql.runFromCurrentLine';

/**
 * Activation only watches `sql.enabled`, and registers the commands, which pass to the session
 * while there is one and do nothing otherwise. With the setting off, the manifest hides and
 * disables them in the UI, and a call from code does nothing.
 * Everything else -- the output channel, the providers, the analyzer -- is created when the setting
 * is turned on and torn down when it is turned off, so with the setting off the extension loads
 * nothing. No reload is needed either way.
 */
export function activate(context: vscode.ExtensionContext): void {
	let log: vscode.LogOutputChannel | undefined;
	let session: SqlSession | undefined;

	const update = () => {
		const enabled = vscode.workspace.getConfiguration(CONFIGURATION_SECTION)
			.get<boolean>(ENABLED_SETTING) === true;
		if (enabled && !session) {
			if (!log) {
				log = vscode.window.createOutputChannel('SQL', { log: true });
				context.subscriptions.push(log);
			}
			session = new SqlSession(context, log);
			session.start();
		} else if (!enabled && session) {
			session.dispose();
			session = undefined;
		}
	};

	context.subscriptions.push(
		vscode.commands.registerCommand(NEW_FILE_COMMAND, async () => {
			const document = await vscode.workspace.openTextDocument({ language: 'sql' });
			await vscode.window.showTextDocument(document);
		}),
		vscode.commands.registerCommand(REFRESH_SCHEMA_COMMAND, () => session?.refreshSchemaByHand()),
		vscode.commands.registerCommand(SELECT_CONNECTION_COMMAND, () => session?.selectConnection()),
		vscode.commands.registerCommand(RUN_STATEMENT_COMMAND, () => session?.runStatement(true)),
		vscode.commands.registerCommand(RUN_STATEMENT_WITHOUT_ADVANCING_COMMAND, () => session?.runStatement(false)),
		vscode.commands.registerCommand(RUN_TO_CURRENT_LINE_COMMAND, () => session?.runByLine('to')),
		vscode.commands.registerCommand(RUN_FROM_CURRENT_LINE_COMMAND, () => session?.runByLine('from')),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.${ENABLED_SETTING}`)) {
				update();
			}
		}),
		{ dispose: () => session?.dispose() },
	);
	update();
}

export function deactivate(): void { }
