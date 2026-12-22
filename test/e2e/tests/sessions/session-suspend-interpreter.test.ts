/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { test, expect, tags } from '../_test.setup';
import { ACTIVE_CONSOLE_INSTANCE } from '../../pages/console';

const execFileAsync = promisify(execFile);

test.use({
	suiteId: __filename
});

test.describe('Sessions: Resume with another interpreter', {
	tag: [tags.SESSIONS, tags.CONSOLE, tags.VARIABLES, tags.INTERPRETER, tags.PYTHON]
}, () => {

	test.afterEach(async ({ sessions }) => {
		await sessions.deleteAll();
	});

	test('Python - Resume with another interpreter after its venv is deleted', async function ({ app, openFolder, sessions }) {
		const { console, variables } = app.workbench;
		const page = app.code.driver.currentPage;
		const suspendItem = page.locator(ACTIVE_CONSOLE_INSTANCE).locator('.runtime-suspend');
		// Kept outside the shared test-files workspace, where a .venv changes which Python other specs start.
		const workspace = path.join(os.tmpdir(), 'vscsmoke', 'suspend-venv-test');
		const venvPath = path.join(workspace, '.venv');
		await fs.promises.mkdir(workspace, { recursive: true });
		await execFileAsync('python3', ['-m', 'venv', '--without-pip', venvPath]);
		const { stdout } = await execFileAsync('python3', ['-c', 'import platform; print(platform.python_version())']);

		try {
			await openFolder('suspend-venv-test');
			await sessions.expectNoStartUpMessaging();
			const id = await sessions.startAndSkipMetadata({ language: 'Python', version: `${stdout.trim()} (Venv)` });
			await console.executeCode('Python', 'x = 42');
			await variables.expectVariableToBe('x', '42');

			await app.workbench.quickaccess.runCommand('workbench.action.language.runtime.suspendActiveSession');
			await expect(suspendItem).toContainText(/(is|was) suspended/, { timeout: 60000 });
			await fs.promises.rm(venvPath, { recursive: true, force: true });

			await test.step('Resume with the recommended interpreter', async () => {
				await suspendItem.getByRole('button', { name: 'Resume' }).click();
				await page.getByRole('dialog', { name: 'Interpreter Not Found' }).getByRole('button', { name: 'Resume', exact: true }).click();
				await sessions.expectStatusToBe(id, 'idle', { timeout: 60000 });
			});

			await variables.expectVariableToBe('x', '42');
			await expect(page.getByTestId(`variables-${id}`).getByText('This session is suspended.')).toHaveCount(0);
			await console.executeCode('Python', 'import sys; print(x + 1, ".venv" in sys.prefix)');
			await console.waitForConsoleContents('43 False');
		} finally {
			await fs.promises.rm(workspace, { recursive: true, force: true }).catch(() => { });
		}
	});
});
