/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
// The notebooks fixture closes editors with page objects from before the
// restart, so this suite uses the base fixture.
import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename,
	// Read when the supervisor server starts.
	extraSettings: { 'kernelSupervisor.suspend.enabled': true },
});

test.describe('Positron Notebooks: Suspend on close', {
	tag: [tags.POSITRON_NOTEBOOKS, tags.SESSIONS]
}, () => {
	test.skip(process.platform === 'win32', 'Waits for supervisors with ps');

	let notebookPath: string | undefined;

	test.afterEach(async ({ app }) => {
		await app.workbench.hotKeys.closeAllEditors();
		if (notebookPath && fs.existsSync(notebookPath)) {
			fs.unlinkSync(notebookPath);
		}
	});

	test('Python - Quit and reopen resumes the notebook session', { tag: [tags.PYTHON] }, async function ({ app, saveFileAs, userDataDir }) {
		notebookPath = path.join(app.workspacePathOrFolder, `suspend-close-${Math.random().toString(36).substring(7)}.ipynb`);
		await app.workbench.userSettings.set({ 'kernelSupervisor.shutdownAction': 'suspend' }, { keepOpen: false });

		const { notebooksPositron, hotKeys } = app.workbench;
		await notebooksPositron.newNotebook();
		await saveFileAs(notebookPath);
		await notebooksPositron.kernel.select('Python');
		await notebooksPositron.addCodeToCell(0, 'x = 42; x', { run: true });
		await notebooksPositron.expectOutputAtIndex(0, ['42']);
		await hotKeys.save();

		await test.step('Quit and wait for the supervisor to suspend and exit', async () => {
			const page = app.code.driver.currentPage;
			await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Q' : 'Control+Q');
			await expect.poll(() => page.isClosed(), { timeout: 30000 }).toBe(true);
			await expect.poll(async () => {
				const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'command=']);
				return stdout.split('\n').filter(line => line.includes('kcserver') && line.includes(userDataDir)).length;
			}, { timeout: 120000 }).toBe(0);
		});

		await app.restart();
		const notebooks = app.workbench.notebooksPositron;
		await notebooks.openNotebook(notebookPath);
		await notebooks.addCodeToCell(1, 'x + 1', { run: true });
		await notebooks.expectOutputAtIndex(1, ['43']);
	});
});
