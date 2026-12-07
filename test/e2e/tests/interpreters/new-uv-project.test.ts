/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test as base, expect, tags } from '../_test.setup';
import * as fs from 'fs';

const test = base.extend<{}, {}>({
	beforeApp: [
		async ({ settingsFile }, use) => {
			await settingsFile.append({ 'interpreters.startupBehavior': 'auto' });
			await use();
		},
		{ scope: 'worker' }
	],
});

test.use({
	suiteId: __filename
});

test.describe('New uv Environment', {
	tag: [tags.INTERPRETER, tags.PYTHON]
}, () => {

	test.afterAll(async () => {
		const projPath = '/tmp/vscsmoke/uv-proj';
		try {
			await fs.promises.rm(projPath, { recursive: true, force: true });
			console.log(`Cleaned up test project: ${projPath}`);
		} catch (err) {
			console.warn(`Failed to delete ${projPath}:`, err);
		}
	});
	// This is skipped for windows because we can't get the text from the Terminal
	test('Python - Add new uv environment', async function ({ app, openFolder }) {

		test.skip(process.env.IS_OPENSUSE === 'true', 'Skip on openSuse');

		await app.workbench.terminal.clickTerminalTab();
		await app.workbench.terminal.createTerminal();

		// Made beside the shared test-files workspace, not in it: other specs open that
		// folder, and a .venv appearing there changes which Python they start.
		await app.workbench.terminal.runCommandInTerminal('uv init ../uv-proj');

		await app.workbench.terminal.waitForTerminalText('Initialized project');

		await app.workbench.terminal.runCommandInTerminal('cd ../uv-proj');

		await app.workbench.terminal.runCommandInTerminal('uv sync');

		await app.workbench.terminal.waitForTerminalText('Creating virtual environment');

		await openFolder('uv-proj');

		await app.workbench.console.waitForReady('>>>', 30000);

		await app.workbench.sessions.expectAllSessionsToBeReady();

		const metadata = await app.workbench.sessions.getMetadata();

		expect(metadata.source).toBe('uv');
		expect(metadata.path).toContain('uv-proj/.venv/bin/python');

	});
});
