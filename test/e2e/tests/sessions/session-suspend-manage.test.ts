/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Locator } from '@playwright/test';
import { test, expect, tags } from '../_test.setup';
import { Application } from '../../infra';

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

/** A row's action button, which shows while the pointer is over the row. */
async function rowAction(dialog: Locator, name: RegExp) {
	await dialog.locator('.session-row').filter({ has: dialog.page().getByRole('button', { name, includeHidden: true }) }).hover();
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
