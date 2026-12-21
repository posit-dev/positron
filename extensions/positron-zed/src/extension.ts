/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as positron from 'positron';
import { ZedRuntimeManager } from './manager';
import { registerCommands } from './commands';
import { findFileLocations } from './consoleLinks';

export const LOGGER = vscode.window.createOutputChannel('Zed Language Pack', { log: true });

/**
 * Activates the extension.
 * @param context An ExtensionContext that contains the extension context.
 */
export function activate(context: vscode.ExtensionContext) {
	// Register the Zed runtime manager with the Positron runtime.
	positron.runtime.registerLanguageRuntimeManager('zed', new ZedRuntimeManager(context));

	// Register some dummy commands.
	registerCommands(context);

	// Link absolute `path:line[:column]` text in Zed console output. Try it with the `links` command.
	context.subscriptions.push(positron.window.registerConsoleLinkProvider('zed', {
		provideConsoleLinks: consoleLinkContext => findFileLocations(consoleLinkContext.line).map(location => ({
			startIndex: location.startIndex,
			length: location.length,
			target: vscode.Uri.file(location.path),
			line: location.line,
			column: location.column,
			tooltip: `Open ${location.path} (Zed console link provider)`,
		})),
	}));
}
