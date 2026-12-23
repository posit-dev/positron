/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'fs';
import path from 'path';
import { expect, tags } from '../_test.setup';
import { test } from './_test.setup.js';
import { Application } from '../../infra';

test.use({
	suiteId: __filename,
});

/**
 * Suspends the notebook's kernel from the kernel menu.
 */
async function suspendKernel(app: Application) {
	const { contextMenu, notebooksPositron } = app.workbench;
	await test.step('Suspend kernel', async () => {
		await expect(async () => {
			await contextMenu.triggerAndClick({
				menuTrigger: notebooksPositron.kernel.statusBadge,
				menuItemLabel: /Suspend Kernel/
			});
		}).toPass({ timeout: 30000 });
		await expect(notebooksPositron.kernel.statusBadge.locator('.codicon-positron-runtime-status-suspended'))
			.toBeVisible({ timeout: 60000 });
	});
}

const languages = [
	{ name: 'R' as const, tag: tags.ARK, assign: 'x <- 42', hasX: 'exists("x")', no: 'FALSE' },
	{ name: 'Python' as const, tag: tags.PYTHON, assign: 'x = 42', hasX: '"x" in dir()', no: 'False' },
];

test.describe('Positron Notebooks: Suspend', {
	tag: [tags.POSITRON_NOTEBOOKS, tags.SESSIONS]
}, () => {
	let notebookPath: string | undefined;

	test.afterEach(() => {
		if (notebookPath && fs.existsSync(notebookPath)) {
			fs.unlinkSync(notebookPath);
		}
	});

	for (const language of languages) {
		test(`${language.name} - Running a cell resumes a suspended kernel`, { tag: [language.tag] }, async function ({ app, hotKeys, saveFileAs, sessions }) {
			const { notebooksPositron } = app.workbench;
			notebookPath = path.join(app.workspacePathOrFolder, `suspend-${Math.random().toString(36).substring(7)}.ipynb`);

			await notebooksPositron.newNotebook();
			await saveFileAs(notebookPath);
			await notebooksPositron.kernel.select(language.name);
			await notebooksPositron.addCodeToCell(0, `${language.assign}; x`, { run: true });
			await notebooksPositron.expectOutputAtIndex(0, ['42']);

			await suspendKernel(app);
			await notebooksPositron.addCodeToCell(1, 'x + 1', { run: true });
			await notebooksPositron.expectOutputAtIndex(1, ['43']);

			await test.step('Reopening the notebook resumes its kernel', async () => {
				// Leave the notebook's tab and return to it before the suspend.
				await hotKeys.save();
				await app.workbench.editors.newUntitledFile();
				await app.workbench.editors.clickTab(path.basename(notebookPath!));
				await suspendKernel(app);
				await hotKeys.save();
				await hotKeys.closeAllEditors();
				await notebooksPositron.openNotebook(notebookPath!);
				await notebooksPositron.kernel.expectStatusToBe('idle', 60000);
				await notebooksPositron.addCodeToCell(2, 'x + 2', { run: true });
				await notebooksPositron.expectOutputAtIndex(2, ['44']);
			});

			await test.step('Restarting a suspended kernel starts it fresh in the same session', async () => {
				await suspendKernel(app);
				const sessionId = await sessions.getForegroundSessionId();
				await notebooksPositron.kernel.restart();
				await notebooksPositron.addCodeToCell(3, language.hasX, { run: true });
				await notebooksPositron.expectOutputAtIndex(3, [language.no]);
				expect(await sessions.getForegroundSessionId()).toBe(sessionId);
			});
		});
	}
});
