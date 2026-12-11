/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test as base, expect, tags } from '../_test.setup';
import { Application } from '../../infra';
import { ACTIVE_CONSOLE_INSTANCE } from '../../pages/console';

const test = base.extend<{}, {}>({
	beforeApp: [
		async ({ settingsFile }, use) => {
			// Read when the supervisor server starts.
			await settingsFile.append({ 'kernelSupervisor.suspend.enabled': true });
			await use();
		},
		{ scope: 'worker' }
	],
});

test.use({
	suiteId: __filename
});

/**
 * Suspends the foreground session.
 */
async function suspend(app: Application) {
	await test.step('Suspend', async () => {
		const page = app.code.driver.currentPage;
		await app.workbench.quickaccess.runCommand('workbench.action.language.runtime.suspendActiveSession');
		await expect(page.locator(ACTIVE_CONSOLE_INSTANCE).locator('.runtime-suspend')).toContainText('is suspended', { timeout: 60000 });
		await expect(page.getByText('This session is suspended.')).toBeVisible();
	});
}

/**
 * Suspends the foreground session and resumes it with the console's Resume button.
 */
async function suspendAndResume(app: Application) {
	const page = app.code.driver.currentPage;
	const activeConsole = page.locator(ACTIVE_CONSOLE_INSTANCE);
	const suspendItem = activeConsole.locator('.runtime-suspend');

	await suspend(app);

	await test.step('Resume', async () => {
		await suspendItem.getByRole('button', { name: 'Resume' }).click();
		await expect(activeConsole.getByText(/resumed\.$/)).toBeVisible({ timeout: 60000 });
	});
}

test.describe('Sessions: Suspend', {
	tag: [tags.SESSIONS, tags.CONSOLE, tags.VARIABLES]
}, () => {

	test.afterEach(async ({ sessions }) => {
		await sessions.deleteAll();
	});

	test('R - Suspend and resume keeps variables', { tag: [tags.ARK] }, async function ({ app, sessions }) {
		const { console, variables } = app.workbench;
		await sessions.start('r');
		await console.executeCode('R', 'x <- 42; big <- runif(1e6)');
		await variables.expectVariableToBe('x', '42');

		await suspendAndResume(app);

		await variables.expectVariableToBe('x', '42');
		await console.executeCode('R', 'cat(length(big))');
		await console.waitForConsoleContents('1000000');
	});

	test('Python - Suspend and resume keeps variables', { tag: [tags.PYTHON] }, async function ({ app, sessions }) {
		const { console, variables } = app.workbench;
		await sessions.start('python');
		await console.executeCode('Python', 'x = 42; big = list(range(1_000_000))');
		await variables.expectVariableToBe('x', '42');

		await suspendAndResume(app);

		await variables.expectVariableToBe('x', '42');
		await console.executeCode('Python', 'print(len(big))');
		await console.waitForConsoleContents('1000000');
	});

	test('R - Restart while suspended starts fresh', { tag: [tags.ARK] }, async function ({ app, sessions }) {
		const { console, variables } = app.workbench;
		const session = await sessions.start('r');
		await console.executeCode('R', 'x <- 42');
		await variables.expectVariableToBe('x', '42');

		await suspend(app);
		await sessions.restart(session.id);

		await variables.expectVariableToNotExist('x');
		await console.executeCode('R', 'cat(exists("x"))');
		await console.waitForConsoleContents('FALSE');
	});

	test('Python - Restart while suspended starts fresh', { tag: [tags.PYTHON] }, async function ({ app, sessions }) {
		const { console, variables } = app.workbench;
		const session = await sessions.start('python');
		await console.executeCode('Python', 'x = 42');
		await variables.expectVariableToBe('x', '42');

		await suspend(app);
		await sessions.restart(session.id);

		await variables.expectVariableToNotExist('x');
		await console.executeCode('Python', "print('x' in globals())");
		await console.waitForConsoleContents('False');
	});
});
