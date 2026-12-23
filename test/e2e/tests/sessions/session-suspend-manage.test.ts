/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Locator } from '@playwright/test';
import { test, expect, tags } from '../_test.setup';
import { Application } from '../../infra';
import { ACTIVE_CONSOLE_INSTANCE } from '../../pages/console';

test.use({
	suiteId: __filename
});

/** Opens the Manage Sessions dialog and returns it. */
async function openManager(app: Application) {
	await app.workbench.quickaccess.runCommand('workbench.action.language.runtime.manageSuspendedSessions');
	const dialog = app.code.driver.currentPage.getByRole('dialog', { name: 'Manage Sessions' });
	await expect(dialog).toBeVisible();
	return dialog;
}

/** The action button of the first row that has it, which shows while the pointer is over the row. */
async function rowAction(dialog: Locator, name: RegExp) {
	await dialog.locator('.session-row').filter({ has: dialog.page().getByRole('button', { name, includeHidden: true }) }).first().hover();
	return dialog.getByRole('button', { name });
}

/** Closes the Manage Sessions dialog. */
async function closeManager(app: Application) {
	const dialog = app.code.driver.currentPage.getByRole('dialog', { name: 'Manage Sessions' });
	await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
	await expect(dialog).toHaveCount(0);
}

test.describe('Sessions: Manage Suspended Sessions', {
	tag: [tags.SESSIONS, tags.CONSOLE, tags.VARIABLES, tags.ARK]
}, () => {

	// Tests switch workspaces; go back to the first one with no sessions left.
	test.afterEach(async function ({ app, sessions }) {
		await sessions.deleteAll();
		await app.restart();
	});

	test('R - Suspend, resume and delete from the dialog', async function ({ app, sessions }) {
		const { console, variables } = app.workbench;
		const page = app.code.driver.currentPage;
		await sessions.start('r');
		await console.executeCode('R', 'x <- 42');
		await variables.expectVariableToBe('x', '42');

		const dialog = await openManager(app);
		const button = (name: RegExp) => dialog.getByRole('button', { name, includeHidden: true });

		await test.step('Suspend', async () => {
			await (await rowAction(dialog, /^Suspend /)).click();
			await expect(button(/^Resume /)).toHaveCount(1, { timeout: 60000 });
			await expect(dialog.getByRole('heading', { name: 'Active in This Workspace' })).toHaveCount(0);
		});

		await test.step('Resume', async () => {
			await (await rowAction(dialog, /^Resume /)).click();
			await expect(button(/^Suspend /)).toHaveCount(1, { timeout: 60000 });
			await closeManager(app);
			await variables.expectVariableToBe('x', '42');
		});

		await test.step('Suspend, then delete', async () => {
			await openManager(app);
			await (await rowAction(dialog, /^Suspend /)).click();
			await expect(button(/^Delete /)).toHaveCount(1, { timeout: 60000 });
			await (await rowAction(dialog, /^Delete /)).click();
			await page.getByRole('dialog').filter({ hasText: 'You can\'t undo this action.' }).getByRole('button', { name: 'Delete' }).click();
			await expect(dialog.getByText('There are no sessions.')).toBeVisible({ timeout: 30000 });
			await closeManager(app);
		});
	});

	test('R - Delete a session from another workspace, then reopen its workspace', async function ({ app, sessions, openFolder }) {
		const page = app.code.driver.currentPage;
		await openFolder('test-files/workspaces/long-running-loop');
		await sessions.start(['r', 'r'], { reuse: false });

		await test.step('Suspend both sessions and switch workspaces', async () => {
			const dialog = await openManager(app);
			for (let suspended = 1; suspended <= 2; suspended++) {
				await (await rowAction(dialog, /^Suspend /)).click();
				await expect(dialog.getByRole('button', { name: /^Resume /, includeHidden: true })).toHaveCount(suspended, { timeout: 60000 });
			}
			await closeManager(app);
			await openFolder('r-session-hooks');
		});

		await test.step('Delete one of them', async () => {
			const dialog = await openManager(app);
			await dialog.getByRole('button', { name: /^Suspended in Other Workspaces / }).click();
			const deleteButtons = dialog.getByRole('button', { name: /^Delete /, includeHidden: true });
			await expect(deleteButtons).toHaveCount(2);
			await (await rowAction(dialog, /^Delete /)).click();
			await page.getByRole('dialog').filter({ hasText: 'You can\'t undo this action.' }).getByRole('button', { name: 'Delete' }).click();
			await expect(deleteButtons).toHaveCount(1, { timeout: 30000 });
			await closeManager(app);
		});

		await test.step('Only the other one comes back', async () => {
			await openFolder('long-running-loop');
			await sessions.expectSessionCountToBe(1);
			await expect(page.getByText(/could not be (loaded|restored)/)).toHaveCount(0);
			const activeConsole = page.locator(ACTIVE_CONSOLE_INSTANCE);
			await activeConsole.getByRole('button', { name: 'Resume' }).click();
			await expect(activeConsole.getByText(/resumed\.$/)).toBeVisible({ timeout: 60000 });
		});
	});

	test('R - Open a session from another workspace here', async function ({ app, sessions, openFolder }) {
		const { console, variables } = app.workbench;
		await sessions.start('r');
		await console.executeCode('R', 'y <- 7');
		await variables.expectVariableToBe('y', '7');

		await test.step('Suspend and switch workspaces', async () => {
			const dialog = await openManager(app);
			await (await rowAction(dialog, /^Suspend /)).click();
			await expect(dialog.getByRole('button', { name: /^Resume /, includeHidden: true })).toHaveCount(1, { timeout: 60000 });
			await closeManager(app);
			await openFolder('test-files/workspaces/long-running-loop');
		});

		await test.step('Open the session here', async () => {
			const dialog = await openManager(app);
			await dialog.getByRole('button', { name: /^Suspended in Other Workspaces / }).click();
			await (await rowAction(dialog, /^Open Here /)).click();
			await expect(dialog.getByRole('heading', { name: /^test-files / })).toHaveCount(0, { timeout: 60000 });
			await expect(dialog.getByText('Idle')).not.toHaveCount(0);
			await closeManager(app);
			await variables.expectVariableToBe('y', '7');
		});
	});
});
