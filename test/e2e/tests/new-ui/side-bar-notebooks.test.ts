/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { join } from 'path';
import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename,
	extraSettings: {
		'workbench.experimental.newUI': true,
		'positron.notebook.enabled': true,
		// Keeps a macOS keychain prompt from blocking local runs.
		'assistant.enabled': false,
	}
});

test.describe('New UI: Side Bar Notebooks', {
	tag: [tags.LAYOUTS, tags.POSITRON_NOTEBOOKS]
}, () => {

	test('A notebook has no kernel badge, and its side bar row picks and shuts down its kernel', { tag: [tags.PYTHON] }, async ({ app, page }) => {
		const sideBar = app.workbench.newUISideBar;
		const { notebooksPositron, quickInput } = app.workbench;
		// The version number alone: the setting can carry a source, such as '3.14.7 (uv)', that the picker rows word differently.
		const pythonVersion = process.env.POSITRON_PY_VER_SEL!.match(/\d+\.\d+\.\d+/)![0];
		// The notebook's own row, shown while it has no session. Its last word is a kernel status, not a session state.
		const notebookRow = sideBar.treeRow(/^Untitled-1\.ipynb, .*(No Kernel Selected|Kernel Exited)$/);
		const sessionRow = (state: string) => sideBar.treeRow(new RegExp(`${escapeRegExp(pythonVersion)}.*, ${state}$`));

		await test.step('A new notebook has no kernel badge and shows a row with no session', async () => {
			await notebooksPositron.newNotebook();
			await expect(page.getByTestId('notebook-kernel-status')).toHaveCount(0);
			await expect(notebookRow).toBeVisible({ timeout: 30000 });
			await expect(notebookRow).toHaveAttribute('aria-label', 'Untitled-1.ipynb, No Kernel Selected');
		});

		await test.step('Change Kernel in the row menu opens the kernel picker, and the picked kernel replaces the row with a session row', async () => {
			await notebookRow.click({ button: 'right' });
			await expect(sideBar.menuItems).toHaveText(['Change Kernel...']);
			if (process.env.NEW_UI_SHOTS) {
				await page.screenshot({ path: join(process.env.NEW_UI_SHOTS, 'side-bar-notebook-row-menu.png') });
			}
			await sideBar.menuItem('Change Kernel...').click();
			await quickInput.waitForQuickInputOpened();
			await quickInput.type(pythonVersion);
			await quickInput.selectQuickInputElementContaining(`Python ${pythonVersion}`);
			await quickInput.waitForQuickInputClosed();
			await expect(sessionRow('Idle')).toBeVisible({ timeout: 60000 });
			// The session row is named by the notebook's file.
			await expect(sessionRow('Idle')).toHaveAttribute('aria-label', new RegExp(`^Untitled-1\\.ipynb, `));
			await expect(notebookRow).toHaveCount(0);
		});

		await test.step('Shutdown Kernel in the session row menu shuts the kernel down, and the notebook row comes back with focus', async () => {
			await sessionRow('Idle').click({ button: 'right' });
			// The e2e settings turn on console.showNotebookConsoleActions, which adds Open Notebook Console.
			await expect(sideBar.menuItems).toHaveText(['Session Details', 'Interrupt', 'Restart Session', 'Change Kernel...', 'Shutdown Kernel', 'Open Notebook Console', 'Delete Session']);
			await sideBar.menuItem('Shutdown Kernel').click();
			// A shut down notebook session leaves the list, so the notebook's own row comes back.
			const exitedRow = sideBar.treeRow(new RegExp(`^Untitled-1\\.ipynb, .*${escapeRegExp(pythonVersion)}.*, Kernel Exited$`));
			await expect(exitedRow).toBeVisible({ timeout: 30000 });
			await expect(sessionRow('Idle')).toHaveCount(0);
			await expect(sideBar.focusedTreeRow).toHaveAttribute('aria-label', /^Untitled-1\.ipynb, .*Kernel Exited$/);
		});
	});
});

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
