/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';
import { Application } from '../../infra';
import { ACTIVE_CONSOLE_INSTANCE } from '../../pages/console';

test.use({
	suiteId: __filename
});

/**
 * Suspends the foreground session.
 */
async function suspend(app: Application) {
	await test.step('Suspend', async () => {
		await app.workbench.quickaccess.runCommand('workbench.action.language.runtime.suspendActiveSession');
		await expectSuspended(app);
	});
}

/**
 * Waits for the foreground session to show as suspended. The console and
 * Variables messages change once the saved session's details load.
 */
async function expectSuspended(app: Application) {
	const page = app.code.driver.currentPage;
	await expect(page.locator(ACTIVE_CONSOLE_INSTANCE).locator('.runtime-suspend')).toContainText(/(is|was) suspended/, { timeout: 60000 });
	await expect(page.getByText(/^This session is suspended\.$|suspended objects? \(/)).toBeVisible();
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

const INACTIVE_CONSOLE_SETTING = 'kernelSupervisor.suspend.inactiveConsoleSeconds';

test.describe('Sessions: Suspend', {
	tag: [tags.SESSIONS, tags.CONSOLE, tags.VARIABLES]
}, () => {

	test.afterEach(async ({ sessions, settings }) => {
		await sessions.deleteAll();
		await settings.remove([INACTIVE_CONSOLE_SETTING]);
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
		await console.executeCode('Python', 'print("x" in globals())');
		await console.waitForConsoleContents('False');
	});

	test('Python - Objects that cannot be saved are dropped', { tag: [tags.PYTHON] }, async function ({ app, sessions }) {
		const { console, variables } = app.workbench;
		await sessions.start('python');
		await console.executeCode('Python', 'import tempfile; x = 42; f = tempfile.TemporaryFile()');
		await variables.expectVariableToBe('x', '42');

		await suspendAndResume(app);

		await variables.expectVariableToBe('x', '42');
		await variables.expectVariableToNotExist('f');
		await console.executeCode('Python', 'print("f" in globals())');
		await console.waitForConsoleContents('False');
	});

	test('Python - An inactive background console is suspended', { tag: [tags.PYTHON, tags.ARK] }, async function ({ app, sessions, settings }) {
		const { console, variables } = app.workbench;
		await settings.set({ [INACTIVE_CONSOLE_SETTING]: 2 });
		const python = await sessions.start('python');
		await console.executeCode('Python', 'x = 42');
		const r = await sessions.start('r');

		await sessions.expectStatusToBe(python.id, 'suspended', { timeout: 60000 });
		await sessions.expectStatusToBe(r.id, 'idle');

		await test.step('Resume the suspended console', async () => {
			await settings.remove([INACTIVE_CONSOLE_SETTING]);
			await sessions.select(python.id);
			await app.code.driver.currentPage.locator(ACTIVE_CONSOLE_INSTANCE).locator('.runtime-suspend').getByRole('button', { name: 'Resume' }).click();
			await sessions.expectStatusToBe(python.id, 'idle', { timeout: 60000 });
			await variables.expectVariableToBe('x', '42');
		});
	});
});
