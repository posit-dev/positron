/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ItemType, TestingTools } from './util-testing';
import { discoverTestFiles, loadTestsFromFile } from './loader';
import { createTestthatWatchers } from './watcher';
import { runHandler } from './runner';
import { killActiveTestRuns } from './runner-testthat';
import { LOGGER } from '../extension';
import { detectRPackage, getRPackageName } from '../contexts';
import { getRConfig } from '../r-config';

let controller: vscode.TestController | undefined;

const _onDidDiscoverTestFiles = new vscode.EventEmitter<void>();

/**
 * An event that fires after the test files are discovered.
 */
export const onDidDiscoverTestFiles = _onDidDiscoverTestFiles.event;


export async function setupTestExplorer(context: vscode.ExtensionContext) {
	context.workspaceState.update('positron.r.testExplorerSetUp', false);
	const enabled = testExplorerEnabled();
	setTestingEnabledContext(enabled);
	if (enabled) {
		return discoverTests(context);
	}
}

export function refreshTestExplorer(context: vscode.ExtensionContext) {
	const enabled = testExplorerEnabled();
	setTestingEnabledContext(enabled);
	const inPlace = hasTestingController();

	if ((enabled && inPlace) || (!enabled && !inPlace)) {
		return;
	}

	if (enabled) {
		return discoverTests(context);
	}

	controller?.dispose();
	controller = undefined;
}

function testExplorerEnabled(): boolean {
	const testingEnabled = getRConfig<boolean>('testing');

	return testingEnabled === true;
}

/**
 * Sets the `r.testingEnabled` context key, which the Testing view's welcome
 * content uses. A `config.r.testing` clause would miss a value that is set only
 * with the deprecated `positron.r.testing` key.
 */
function setTestingEnabledContext(enabled: boolean): void {
	vscode.commands.executeCommand('setContext', 'r.testingEnabled', enabled);
}

function hasTestingController(): boolean {
	return controller !== undefined;
}

export async function discoverTests(context: vscode.ExtensionContext) {
	// Incremental progress re: vetting the workspace folder(s) and R package-hood
	const inRPackage = await detectRPackage();
	if (!inRPackage) {
		return;
	}
	const packageRoot = await getFirstWorkspaceFolder();
	// we know packageRoot can't be null, but typescript doesn't know that, so check again
	if (!packageRoot) {
		return;
	}
	const packageName = await getRPackageName();

	controller = vscode.tests.createTestController(
		'rPackageTests',
		'R Package Test Explorer'
	);
	context.subscriptions.push(controller);
	context.subscriptions.push(_onDidDiscoverTestFiles);
	// If the extension host is torn down (window close / reload) mid-run, the spawned
	// R process won't be reaped automatically, so kill any survivors.
	context.subscriptions.push({ dispose: killActiveTestRuns });

	const testItemData = new WeakMap<vscode.TestItem, ItemType>();
	const testingTools: TestingTools = {
		packageRoot,
		packageName,
		controller,
		testItemData,
	};
	LOGGER.info(`Testthat test explorer enabled for '${packageName}' at '${packageRoot.fsPath}'`);

	// The first time this is called, `test` is undefined, therefore we do full file discovery and
	// set up file watchers for the future.
	// In subsequent calls, `test` will refer to a test file.
	controller.resolveHandler = async (test) => {
		if (test) {
			await loadTestsFromFile(testingTools, test);
		} else {
			await discoverTestFiles(testingTools);
			const watchers = await createTestthatWatchers(testingTools);
			for (const watcher of watchers) {
				context.subscriptions.push(watcher);
			}
			_onDidDiscoverTestFiles.fire();
			context.workspaceState.update('positron.r.testExplorerSetUp', true);
			LOGGER.info('Testthat file watchers are in place.');
		}
	};

	// We'll create the "run" type profile here, and give it the function to call.
	// You can also create debug and coverage profile types. The last `true` argument
	// indicates that this should by the default "run" profile, in case there were
	// multiple run profiles.
	controller.createRunProfile(
		'Run',
		vscode.TestRunProfileKind.Run,
		(request, token) => runHandler(testingTools, request, token),
		true
	);
}

// Temporarily making it explicit here that we only support this scenario:
// first workspace folder is the root directory of a source R package
export async function getFirstWorkspaceFolder(): Promise<vscode.Uri | null> {
	const workspaceFolders = vscode.workspace.workspaceFolders;
	if (!workspaceFolders) {
		return null;
	}

	if (workspaceFolders.length > 1) {
		LOGGER.info('Test explorer does not support multi-root workspaces. Consulting first workspace folder only.');
	}

	return workspaceFolders[0].uri;
}
