/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as positron from 'positron';
import * as vscode from 'vscode';
import assert from 'assert';
import { assertNoRpcFromEntry } from '../../utils.js';

// The live path (an editor that shows the document redraws) needs the Quarto extension, which these
// tests run without, so it is covered by the Vitest tests of QuartoOutputContribution instead.
suite('positron API - notebook output cache', () => {

	// The only cell of simple.qmd holds `test code`. Its content hash is the first 16 hex characters
	// of the SHA-1 of that text.
	const SIMPLE_CELL = { id: '0-8f48d36e-unlabeled', hash: '8f48d36ea36b1c42' };

	let workspaceFolder: vscode.Uri;
	let outputsFile: vscode.Uri;

	/** Writes a file in the output cache format with one cell holding `text` as stdout. */
	async function writeOutputsFile(cell: { id: string; hash: string }, text: string, schema = 1): Promise<void> {
		const notebook = {
			nbformat: 4,
			nbformat_minor: 5,
			metadata: { quarto_cache_version: schema },
			cells: [{
				cell_type: 'code',
				execution_count: null,
				metadata: { quarto_cell_id: cell.id, quarto_content_hash: cell.hash },
				source: [],
				outputs: [{ output_type: 'stream', name: 'stdout', text: [text] }],
			}],
		};
		await vscode.workspace.fs.writeFile(outputsFile, new TextEncoder().encode(JSON.stringify(notebook)));
	}

	suiteSetup(async () => {
		await vscode.extensions.getExtension('vscode.vscode-api-tests')?.activate();
		const context = global.testExtensionContext;
		outputsFile = vscode.Uri.joinPath(context.globalStorageUri, 'notebook-output-cache-test.ipynb');
		await vscode.workspace.fs.createDirectory(context.globalStorageUri);
		const folders = vscode.workspace.workspaceFolders;
		assert.ok(folders && folders.length > 0, 'Should have a workspace folder');
		workspaceFolder = folders[0].uri;
	});

	teardown(() => {
		assertNoRpcFromEntry([positron, 'positron']);
	});

	test('getOutputCache returns a readable cache directory and the layout version', async () => {
		const cache = await positron.notebooks.getOutputCache();

		assert.ok(cache, 'The output cache should be defined');
		// A local desktop extension host reads the directory by path. Elsewhere the scheme depends on
		// where the client keeps user data.
		const local = vscode.env.uiKind === vscode.UIKind.Desktop && vscode.env.remoteName === undefined;
		const schemes = local ? ['file'] : ['file', 'vscode-userdata'];
		assert.ok(schemes.includes(cache.uri.scheme), `Unexpected cache scheme: ${cache.uri.scheme}`);
		assert.ok(cache.uri.path.endsWith('/quarto-inline-outputs'), `Unexpected cache directory: ${cache.uri.toString()}`);
		assert.strictEqual(cache.schema, 1);
	});

	test('loadOutputsFromFile saves to the cache for a document that no editor shows', async () => {
		// Nothing shows this document (it does not exist), so only the cache changes.
		const document = vscode.Uri.joinPath(workspaceFolder, 'not-open.qmd');
		await writeOutputsFile(SIMPLE_CELL, 'cached output\n');

		const result = await positron.notebooks.loadOutputsFromFile(document, outputsFile);

		assert.deepStrictEqual(result, { matched: 1, skipped: 0, live: false });
	});

	test('loadOutputsFromFile rejects a document that is not Quarto or R Markdown', async () => {
		await writeOutputsFile(SIMPLE_CELL, 'output\n');

		await assert.rejects(
			Promise.resolve(positron.notebooks.loadOutputsFromFile(vscode.Uri.joinPath(workspaceFolder, 'simple.txt'), outputsFile)),
			/not a Quarto or R Markdown document/,
		);
	});

	test('loadOutputsFromFile rejects a file with another cache version', async () => {
		await writeOutputsFile(SIMPLE_CELL, 'output\n', 99);

		await assert.rejects(
			Promise.resolve(positron.notebooks.loadOutputsFromFile(vscode.Uri.joinPath(workspaceFolder, 'not-open.qmd'), outputsFile)),
			/quarto_cache_version 99/,
		);
	});
});
