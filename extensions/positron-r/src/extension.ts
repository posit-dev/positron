/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as positron from 'positron';

import { registerCommands } from './commands';
import { providePackageTasks } from './tasks';
import { setContexts } from './contexts';
import { setupTestExplorer, refreshTestExplorer } from './testing/testing';
import { affectsRConfig } from './r-config';
import { RRuntimeManager } from './runtime-manager';
import { RigProjectSync } from './rig-sync';
import { RSessionManager } from './session-manager';
import { registerUriHandler } from './uri-handler';
import { registerFileAssociations } from './file-associations.js';
import { PositronSupervisorApi } from './positron-supervisor';
import { registerRFilePasteAndDropProvider } from './languageFeatures/rFilePasteAndDropProvider.js';
import { RDataEditorProvider, RdsEditorProvider } from './rdata-editor.js';
import { registerRDataImporter } from './data-import';

export const LOGGER = vscode.window.createOutputChannel('R Language Pack', { log: true });

// Export the runtime manager so other modules can access discovery state
export let runtimeManager: RRuntimeManager;

export function activate(context: vscode.ExtensionContext) {
	const onDidChangeLogLevel = (logLevel: vscode.LogLevel) => {
		LOGGER.appendLine(vscode.l10n.t('Log level: {0}', vscode.LogLevel[logLevel]));
	};
	context.subscriptions.push(LOGGER.onDidChangeLogLevel(onDidChangeLogLevel));
	onDidChangeLogLevel(LOGGER.logLevel);

	// Initialize the session manager with the extension context before registering
	// the runtime manager. This ensures that the session manager has access to
	// persistent state (workspaceState) for tracking the last foreground session,
	// which is needed to properly restore the LSP after extension host restarts.
	RSessionManager.initialize(context);

	runtimeManager = new RRuntimeManager(context);
	positron.runtime.registerLanguageRuntimeManager('r', runtimeManager);

	// Register Pixi R runtimes, which a warm discovery cache would skip, now
	// and whenever workspace folders are added. Like the Python extension's
	// eager refresh for workspace venvs, this runs on every activation without
	// blocking it, and it's a no-op unless `interpreters.pixiDiscovery` is on.
	void runtimeManager.registerPixiRuntimes();
	context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(event => {
		if (event.added.length > 0) {
			void runtimeManager.registerPixiRuntimes();
		}
	}));

	// Set contexts.
	setContexts(context);

	// Set up rig projects: offer to sync one that isn't, and start the
	// project's R once it is.
	const rigSync = new RigProjectSync(runtimeManager);
	context.subscriptions.push(rigSync);
	void rigSync.promptToSync();

	// Register commands.
	registerCommands(context, runtimeManager, rigSync);

	// Provide tasks.
	providePackageTasks(context);

	// Register file associations.
	registerFileAssociations();

	// Register the readr data importer for the Import Data dialog.
	registerRDataImporter(context);

	// Register custom editors for R data files.
	context.subscriptions.push(RDataEditorProvider.register(context));
	context.subscriptions.push(RdsEditorProvider.register(context));

	// Register R file paste and drop provider.
	registerRFilePasteAndDropProvider(context);

	// Prepare to handle cli-produced hyperlinks that target the positron-r extension.
	registerUriHandler();

	// Setup testthat test explorer.
	setupTestExplorer(context);
	vscode.workspace.onDidChangeConfiguration(async event => {
		if (affectsRConfig(event, 'testing')) {
			refreshTestExplorer(context);
		}
	});
}

export async function supervisorApi(): Promise<PositronSupervisorApi> {
	const ext = vscode.extensions.getExtension('positron.positron-supervisor');
	if (!ext) {
		throw new Error('Positron Supervisor extension not found');
	}

	if (!ext.isActive) {
		await ext.activate();
	}

	return ext?.exports as PositronSupervisorApi;
}
