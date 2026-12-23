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
	await expect(page.getByText(/^This session is suspended\.$|suspended objects? \(/).first()).toBeVisible();
}

/**
 * Resumes the suspended foreground session with the console's Resume button.
 */
async function resume(app: Application) {
	await test.step('Resume', async () => {
		const activeConsole = app.code.driver.currentPage.locator(ACTIVE_CONSOLE_INSTANCE);
		await activeConsole.locator('.runtime-suspend').getByRole('button', { name: 'Resume' }).click();
		await expect(activeConsole.getByText(/resumed\./)).toBeVisible({ timeout: 60000 });
	});
}

/**
 * Restarts the suspended foreground session from the menu beside the console's Resume button.
 */
async function restartSuspended(app: Application, sessionId: string) {
	await test.step('Restart', async () => {
		const page = app.code.driver.currentPage;
		await page.getByRole('button', { name: 'More Session Actions' }).click();
		await page.locator('button.custom-context-menu-item', { hasText: 'Restart' }).click();
		await expect(page.locator(ACTIVE_CONSOLE_INSTANCE).getByText('restarted.')).toBeVisible({ timeout: 90000 });
		await app.workbench.sessions.expectStatusToBe(sessionId, 'idle');
	});
}

async function suspendAndResume(app: Application) {
	await suspend(app);
	await resume(app);
}

/**
 * Sorts the open Data Explorer of a 3-row `df`, then expects it to show the same rows after a
 * suspend and resume.
 */
async function expectDataExplorerToSurviveSuspend(app: Application) {
	const { dataExplorer, editors } = app.workbench;
	const rows = [{ a: '3' }, { a: '2' }, { a: '1' }];
	const connectionClosed = app.code.driver.currentPage.getByText('Connection Closed');
	await dataExplorer.grid.sortColumnBy(1, 'Sort Descending');
	await dataExplorer.grid.verifyTableData(rows);

	await suspend(app);
	await expect(connectionClosed).toBeVisible();
	await resume(app);

	await expect(connectionClosed).not.toBeVisible();
	await dataExplorer.grid.verifyTableData(rows);
	await editors.verifyTab('Data: df', { isVisible: true, isSelected: true });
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

	test('Python - Suspend and resume keeps plots', { tag: [tags.PYTHON, tags.PLOTS] }, async function ({ app, sessions }) {
		const { console, plots } = app.workbench;
		await sessions.start('python');
		await console.executeCode('Python', 'import matplotlib.pyplot as plt; plt.plot([1, 3, 2]); plt.show()');
		await plots.waitForCurrentPlot();

		await suspend(app);
		await plots.waitForNoPlots();
		await resume(app);

		await plots.waitForCurrentPlot();
	});

	test('Python - Suspend and resume keeps the Data Explorer', { tag: [tags.PYTHON, tags.DATA_EXPLORER] }, async function ({ app, sessions }) {
		const { console } = app.workbench;
		await sessions.start('python');
		await console.executeCode('Python', 'import pandas as pd; df = pd.DataFrame({"a": [1, 2, 3]})');
		await console.executeCode('Python', '%view df');

		await expectDataExplorerToSurviveSuspend(app);
	});

	test('R - Suspend and resume keeps the Data Explorer', { tag: [tags.ARK, tags.DATA_EXPLORER] }, async function ({ app, sessions }) {
		const { console } = app.workbench;
		await sessions.start('r');
		await console.executeCode('R', 'df <- data.frame(a = 1:3); View(df)');

		await expectDataExplorerToSurviveSuspend(app);
	});

	test('R - Restart while suspended starts fresh', { tag: [tags.ARK] }, async function ({ app, sessions }) {
		const { console, variables } = app.workbench;
		const session = await sessions.start('r');
		await console.executeCode('R', 'x <- 42');
		await variables.expectVariableToBe('x', '42');

		await suspend(app);
		await restartSuspended(app, session.id);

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
		await restartSuspended(app, session.id);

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
