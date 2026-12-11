/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test as base, expect, tags } from '../_test.setup';
import { Application } from '../../infra';

const test = base.extend<{}, {}>({
	beforeApp: [
		async ({ settingsFile }, use) => {
			// Read when the supervisor server starts. Exiting on close keeps the
			// Save Sessions prompt from blocking teardown.
			await settingsFile.append({ 'kernelSupervisor.suspend.enabled': true, 'kernelSupervisor.shutdownAction': 'exit' });
			await use();
		},
		{ scope: 'worker' }
	],
});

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
		const active = dialog.getByRole('region', { name: 'Active in This Workspace' });
		const suspended = dialog.getByRole('region', { name: 'Suspended in This Workspace' });

		await test.step('Suspend', async () => {
			await active.getByRole('button', { name: /^Suspend / }).click();
			await expect(suspended.getByRole('listitem')).toContainText('Suspended', { timeout: 60000 });
			await expect(active).toHaveCount(0);
		});

		await test.step('Resume', async () => {
			await suspended.getByRole('button', { name: /^Resume / }).click();
			await expect(active.getByRole('listitem')).toContainText('Idle', { timeout: 60000 });
			await closeManager(app);
			await variables.expectVariableToBe('x', '42');
		});

		await test.step('Suspend, then delete', async () => {
			await openManager(app);
			await active.getByRole('button', { name: /^Suspend / }).click();
			await suspended.getByRole('button', { name: /^Delete / }).click({ timeout: 60000 });
			await page.getByRole('dialog').filter({ hasText: 'Its saved data will be deleted.' }).getByRole('button', { name: 'Delete' }).click();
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
			const suspended = dialog.getByRole('region', { name: 'Suspended in This Workspace' });
			await dialog.getByRole('button', { name: /^Suspend / }).click();
			await expect(suspended.getByRole('listitem')).toContainText('Suspended', { timeout: 60000 });
			await closeManager(app);
			await openFolder('test-files/workspaces/long-running-loop');
		});

		await test.step('Open the session here', async () => {
			const dialog = await openManager(app);
			const other = dialog.getByRole('region', { name: 'Suspended in test-files' });
			await other.getByRole('button', { name: /^Open Here / }).click();
			await expect(dialog.getByRole('region', { name: 'Active in This Workspace' }).getByRole('listitem').filter({ hasText: 'Idle' }))
				.not.toHaveCount(0, { timeout: 60000 });
			await expect(other).toHaveCount(0);
			await closeManager(app);
			await variables.expectVariableToBe('y', '7');
		});
	});
});
