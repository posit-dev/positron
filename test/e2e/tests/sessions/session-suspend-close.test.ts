/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { promisify } from 'util';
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

const PROMPT_TITLE = 'Save your sessions for next time?';

/**
 * Quits Positron with its keyboard shortcut; Quit is not in the command
 * palette. Does not wait for it to exit, since the first close may ask what
 * to do with the sessions.
 */
async function quit(app: Application) {
	await app.code.driver.currentPage.keyboard.press(process.platform === 'darwin' ? 'Meta+Q' : 'Control+Q');
}

/** Closes the window with its keyboard shortcut. The supervisor suspends the sessions once no window uses it. */
async function closeWindow(app: Application) {
	await app.code.driver.currentPage.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+W' : 'Control+Shift+W');
}

/**
 * Waits for the window to close and the supervisors Positron started to exit.
 * Supervisors suspend their sessions once no window uses them, then exit.
 */
async function waitForExit(app: Application, userDataDir: string) {
	await test.step('Wait for the window to close and its supervisors to exit', async () => {
		const page = app.code.driver.currentPage;
		await expect.poll(() => page.isClosed(), { timeout: 30000 }).toBe(true);
		await expect.poll(async () => {
			const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'command=']);
			return stdout.split('\n').filter(line => line.includes('kcserver') && line.includes(userDataDir)).length;
		}, { timeout: 120000 }).toBe(0);
	});
}

/** The `kernelSupervisor.shutdownAction` user setting. */
async function shutdownAction(app: Application) {
	return (await app.workbench.userSettings.getSettings())['kernelSupervisor.shutdownAction'];
}

test.describe('Sessions: Suspend on close', {
	tag: [tags.SESSIONS, tags.CONSOLE]
}, () => {
	test.skip(process.platform === 'win32', 'Waits for supervisors with ps');

	// Tests restart Positron, which replaces the page objects that worker fixtures hold.
	test.afterEach(async ({ app }) => {
		await app.workbench.sessions.deleteAll();
	});

	test('R - Quit does not ask when no code has run', { tag: [tags.ARK] }, async function ({ app, sessions, userDataDir }) {
		await app.workbench.userSettings.set({ 'kernelSupervisor.shutdownAction': 'ask' }, { keepOpen: false });
		await sessions.start('r');

		await quit(app);
		await waitForExit(app, userDataDir);

		expect(await shutdownAction(app)).toBe('ask');
		await app.restart();
	});

	test('R - Cancel keeps Positron open and asks again next time', { tag: [tags.ARK] }, async function ({ app, sessions }) {
		const { console, dynamicModals } = app.workbench;
		await app.workbench.userSettings.set({ 'kernelSupervisor.shutdownAction': 'ask' }, { keepOpen: false });
		await sessions.start('r');
		await console.executeCode('R', 'x <- 42');

		await quit(app);
		await dynamicModals.expectToBeVisible(PROMPT_TITLE);
		await dynamicModals.clickButton('Cancel');

		await dynamicModals.expectNotToBeVisible();
		expect(await shutdownAction(app)).toBe('ask');
	});

	test('R - Don\'t Save ends the sessions', { tag: [tags.ARK] }, async function ({ app, sessions, userDataDir }) {
		const { console, dynamicModals } = app.workbench;
		await app.workbench.userSettings.set({ 'kernelSupervisor.shutdownAction': 'ask' }, { keepOpen: false });
		await sessions.start('r');
		await console.executeCode('R', 'x <- 42');

		await quit(app);
		await dynamicModals.expectToBeVisible(PROMPT_TITLE);
		await dynamicModals.clickButton('Don\'t Save');
		await waitForExit(app, userDataDir);

		expect(await shutdownAction(app)).toBe('exit');
		await app.restart();
	});

	for (const { how, close } of [{ how: 'Quit', close: quit }, { how: 'Close Window', close: closeWindow }]) {
		test(`R - Save Sessions on ${how} resumes the session when Positron opens again`, { tag: [tags.ARK, tags.VARIABLES] }, async function ({ app, sessions, userDataDir }) {
			const { console, dynamicModals } = app.workbench;
			await app.workbench.userSettings.set({ 'kernelSupervisor.shutdownAction': 'ask' }, { keepOpen: false });
			await sessions.start('r');
			await console.executeCode('R', 'x <- 42');

			await close(app);
			await dynamicModals.expectToBeVisible(PROMPT_TITLE);
			await dynamicModals.clickButton('Save Sessions');
			await waitForExit(app, userDataDir);
			expect(await shutdownAction(app)).toBe('suspend');

			await app.restart();
			const { variables } = app.workbench;

			await expect(app.code.driver.currentPage.locator(ACTIVE_CONSOLE_INSTANCE).getByText(/resumed\.$/)).toBeVisible({ timeout: 60000 });
			await variables.expectVariableToBe('x', '42');
			await app.workbench.console.executeCode('R', 'cat(x + 1)');
			await app.workbench.console.waitForConsoleContents('43');
		});
	}

	test('Python - Quit and reopen resumes the session', { tag: [tags.PYTHON, tags.VARIABLES] }, async function ({ app, sessions, userDataDir }) {
		await app.workbench.userSettings.set({ 'kernelSupervisor.shutdownAction': 'suspend' }, { keepOpen: false });
		await sessions.start('python');
		await app.workbench.console.executeCode('Python', 'x = 42');

		await quit(app);
		await waitForExit(app, userDataDir);
		await app.restart();
		const { console, variables } = app.workbench;

		await expect(app.code.driver.currentPage.locator(ACTIVE_CONSOLE_INSTANCE).getByText(/resumed\.$/)).toBeVisible({ timeout: 60000 });
		await variables.expectVariableToBe('x', '42');
		await console.executeCode('Python', 'print(x + 1)');
		await console.waitForConsoleContents('43');
	});
});
