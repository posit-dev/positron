/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator } from '@playwright/test';
import { Code } from '../infra/code';
import { QuickInput } from './quickInput';
import { HotKeys } from './hotKeys';
import { availableRuntimes, SessionRuntimes } from './sessions';
import { ContextMenu, MenuItemState } from './dialog-contextMenu';

const CONSOLE_INPUT = '.console-input';
export const ACTIVE_CONSOLE_INSTANCE = '.console-instance[style*="z-index: auto"]';
const MAXIMIZE_CONSOLE = '.bottom .codicon-positron-maximize-panel';
const HISTORY_COMPLETION_ITEM = '.history-completion-item';
const EMPTY_CONSOLE = '.positron-console .empty-console';
const INTERRUPT_RUNTIME = 'div.action-bar-button-face .codicon-positron-interrupt-runtime';
const SUGGESTION_LIST = '.suggest-widget .monaco-list-row';
const CONSOLE_LINES = `${ACTIVE_CONSOLE_INSTANCE} div span`;
const WORKING_DIRECTORY_LABEL = '.current-working-directory-label .label';
const ERROR = '.activity-error-message';

/*
 *  Reuseable Positron console functionality for tests to leverage.  Includes the ability to select an interpreter and execute code which
 *  aren't directly console functions, but rather features needed to support console testing.
 */
export class Console {
	restartButton: Locator;
	clearButton: Locator;
	trashButton: Locator;
	activeConsole: Locator;
	suggestionList: Locator;
	addSessionDuplicateButton: Locator;
	addSessionExpandMenuButton: Locator;
	consoleTab: Locator;
	private error: Locator;

	get emptyConsole() {
		return this.code.driver.currentPage.locator(EMPTY_CONSOLE).getByText('There is no session running');
	}

	constructor(private code: Code, private quickinput: QuickInput, private hotKeys: HotKeys, private contextMenu: ContextMenu) {
		// Standard Console Button Locators
		this.restartButton = this.code.driver.currentPage.getByTestId('restart-session');
		this.clearButton = this.code.driver.currentPage.getByRole('button', { name: 'Clear Console' });
		this.trashButton = this.code.driver.currentPage.getByTestId('trash-session');

		// `+` Add Session Split Button Locators
		this.addSessionDuplicateButton = this.code.driver.currentPage.getByLabel('Duplicate Active Console Session');
		this.addSessionExpandMenuButton = this.code.driver.currentPage.getByLabel('Quick Launch Session...');

		// Misc
		this.activeConsole = this.code.driver.currentPage.locator(ACTIVE_CONSOLE_INSTANCE);
		this.suggestionList = this.code.driver.currentPage.locator(SUGGESTION_LIST);
		this.consoleTab = this.code.driver.currentPage.getByRole('tab', { name: 'Console', exact: true });
		this.error = this.code.driver.currentPage.locator(ERROR);
	}

	/**
	 * Action: Start a new session via the `+ v` button in the console.
	 *
	 * @param contextMenu
	 * @param runtime provided when option is 'Start New' to specify the runtime for the new session.
	 */
	async clickStartAnotherSessionButton(runtime: SessionRuntimes) {
		await test.step(`Expand \`+\` session button to start new session: ${runtime}`, async () => {

			await this.contextMenu.triggerAndClick({
				menuTrigger: this.addSessionExpandMenuButton,
				menuItemLabel: 'Start Another...'
			});

			await this.quickinput.waitForQuickInputOpened();
			await this.quickinput.type(availableRuntimes[runtime].name);
			await this.code.driver.currentPage.keyboard.press('Enter');
			await this.quickinput.waitForQuickInputClosed();
		});
	}

	/**
	 * Action: Duplicate the active session via the `+` button in the console.
	 */
	async clickDuplicateSessionButton() {
		await test.step(`Click \`+\` to duplicate session`, async () => {
			this.addSessionDuplicateButton.click();
		});
	}

	/**
	 * Action: Create a single file via console
	 */
	async createFile(
		runtime: 'Python' | 'R',
		fileName: string
	) {
		await test.step(`Create file via ${runtime}`, async () => {
			await this.focus();
			const code = runtime === 'Python'
				? `open('${fileName}', 'w').write('hello')`
				: `file.create('${fileName}')`;

			await this.pasteCodeToConsole(code, true);
		});
	}

	/**
	 * Verify: The session context menu contains the expected runtimes.
	 *
	 * @param contextMenu the context menu instance to use for interaction
	 * @param runtimes the runtime names to expect in the context menu
	 */
	async expectSessionContextMenuToContain(runtimes: MenuItemState[]) {
		await test.step('Verify `+` menu contains runtime(s)', async () => {
			await this.contextMenu.triggerAndVerifyMenuItems({
				menuTrigger: this.addSessionExpandMenuButton,
				menuItemStates: runtimes
			});
		});
	}

	async executeCode(languageName: 'Python' | 'R', code: string, options?: { timeout?: number; waitForReady?: boolean; maximizeConsole?: boolean }): Promise<void> {
		return test.step(`Execute ${languageName} code in console: ${code}`, async () => {
			const timeout = options?.timeout ?? 30000;
			const waitForReady = options?.waitForReady ?? true;
			const maximizeConsole = options?.maximizeConsole ?? true;

			// Short action timeout so a stuck attempt retries in seconds instead of
			// burning the 30s default (seen in CI on the astropy screenshot test).
			const attemptTimeout = 3000;
			await expect(async () => {
				await this.hotKeys.executeCodeInConsole();
				await this.quickinput.waitForQuickInputOpened();
				await this.quickinput.type(languageName, { timeout: attemptTimeout });
				await this.quickinput.waitForQuickInputElements(e => e.length === 1 && e[0] === languageName);
				await this.code.driver.currentPage.keyboard.press('Enter');

				await this.quickinput.waitForQuickInputOpened();
				const unescapedCode = code
					.replace(/\n/g, '\\n')
					.replace(/\r/g, '\\r');
				await this.quickinput.type(unescapedCode, { timeout: attemptTimeout });
				await this.code.driver.currentPage.keyboard.press('Enter');
				await this.quickinput.waitForQuickInputClosed();
			}).toPass();

			if (waitForReady) {
				await this.waitForReady(languageName === 'Python' ? '>>>' : '>', timeout);
			}
			if (maximizeConsole) {
				await this.maximizeConsole();
			}
		});
	}

	async logConsoleContents() {
		await test.step('Log console contents', async () => {
			this.code.logger.log('---- START: Console Contents ----');
			const contents = await this.code.driver.currentPage.locator(CONSOLE_LINES).allTextContents();
			contents.forEach(line => this.code.logger.log(line));
			this.code.logger.log('---- END: Console Contents ----');
		});
	}

	async typeToConsole(text: string, pressEnter = false, delay = 10) {
		await test.step(`Type to console: ${text}`, async () => {
			await this.code.driver.currentPage.waitForTimeout(500);
			await this.activeConsole.click();
			await this.expectFocusInsideActiveConsole();
			await this.code.driver.currentPage.keyboard.type(text, { delay });

			if (pressEnter) {
				await this.code.driver.currentPage.waitForTimeout(1000);
				await this.code.driver.currentPage.keyboard.press('Enter');
			}
		});
	}

	async clearInput() {
		await test.step('Clear console input', async () => {
			await this.focus();
			// Select-all on an empty input selects the console output instead, and that
			// DOM selection makes the next click on the console drop input focus.
			const text = await this.activeConsole.locator(`${CONSOLE_INPUT} .view-line`).allTextContents();
			if (!text.join('').trim()) {
				return;
			}
			await this.hotKeys.selectAll();
			await this.code.driver.currentPage.keyboard.press('Backspace');
		});
	}

	// Keys typed before focus lands inside the active console are dropped silently.
	private async expectFocusInsideActiveConsole() {
		await expect.poll(
			() => this.code.driver.currentPage.evaluate(
				selector => !!document.activeElement?.closest(selector),
				ACTIVE_CONSOLE_INSTANCE
			),
			{ message: 'focus is not inside the active console' }
		).toBe(true);
	}

	async sendEnterKey() {
		await test.step('Send Enter key to console', async () => {
			await this.focus();
			await this.code.driver.currentPage.waitForTimeout(500);
			await this.code.driver.currentPage.keyboard.press('Enter');
		});
	}

	async waitForReady(prompt: string, timeout = 30000): Promise<void> {
		// Retry the focus + check together in case another panel (e.g. Terminal) steals
		// focus after the console is focused but before the assertion completes.
		await expect(async () => {
			await this.focus();
			const activeLine = this.code.driver.currentPage.locator(`${ACTIVE_CONSOLE_INSTANCE} .active-line-number`);
			await expect(activeLine).toHaveText(prompt, { timeout: 5000 });
		}).toPass({ timeout });
	}

	/**
	 * Checks whether the prompt is ready without moving focus.
	 *
	 * Use in timed paths. `waitForReady()` sends the `Cmd+K F` chord through CDP,
	 * whose keypresses must stay outside the measurement.
	 */
	async expectPromptReady(prompt: string, timeout = 30000): Promise<void> {
		const activeLine = this.code.driver.currentPage.locator(`${ACTIVE_CONSOLE_INSTANCE} .active-line-number`);
		await expect(activeLine).toHaveText(prompt, { timeout });
	}

	async waitForReadyAndStarted(prompt: string, timeout = 30000, expectedCount = 1): Promise<void> {
		await test.step('Wait for console to be ready and started', async () => {
			// Only click the console tab if it's visible
			if (await this.consoleTab.isVisible()) {
				await this.consoleTab.click();
			}
			await this.waitForReady(prompt, timeout);
			await this.waitForConsoleContents('started', { timeout, expectedCount });
		});
	}

	/**
	 * Wait until the console action bar reports a working directory for the
	 * active session.
	 *
	 * A session's working directory arrives asynchronously, over the UI comm,
	 * after the "started" banner. Until it lands, anything deriving a
	 * session-relative path gets an absolute one instead.
	 */
	async waitForWorkingDirectory(timeout = 30000): Promise<void> {
		await test.step('Wait for console working directory to be reported', async () => {
			await expect(
				this.code.driver.currentPage.locator(WORKING_DIRECTORY_LABEL)
			).not.toBeEmpty({ timeout });
		});
	}

	async doubleClickConsoleText(text: string) {
		await this.code.driver.currentPage.locator(CONSOLE_LINES).getByText(text).dblclick();
	}

	async waitForConsoleContents(
		consoleTextOrRegex: string | RegExp,
		options: {
			timeout?: number;
			expectedCount?: number;
			exact?: boolean;
		} = {}
	): Promise<string[]> {
		return await test.step(`Verify console contains: ${consoleTextOrRegex}`, async () => {
			const { timeout = 15000, expectedCount = 1, exact = false } = options;

			if (expectedCount === 0) {
				const startTime = Date.now();
				while (Date.now() - startTime < timeout) {
					const errorMessage = `Expected text "${consoleTextOrRegex}" to not appear, but it did.`;

					try {
						const matchingLines = this.code.driver.currentPage.locator(CONSOLE_LINES).getByText(consoleTextOrRegex);
						const count = await matchingLines.count();

						if (count > 0) {
							throw new Error(errorMessage); // Fail the test immediately
						}
					} catch (error) {
						if (error instanceof Error && error.message.includes(errorMessage)) {
							throw error;
						}
					}

					await new Promise(resolve => setTimeout(resolve, 1000));
				}
				return [];
			}

			// Normal case: waiting for `expectedCount` occurrences
			const matchingLines = this.code.driver.currentPage.locator(CONSOLE_LINES).getByText(consoleTextOrRegex, { exact });

			await expect(matchingLines).toHaveCount(expectedCount, { timeout });
			return expectedCount ? matchingLines.allTextContents() : [];
		});
	}


	async waitForCurrentConsoleLineContents(expectedText: string, timeout = 30000): Promise<string> {
		const locator = this.code.driver.currentPage.locator(`${ACTIVE_CONSOLE_INSTANCE} .view-line`);
		await expect(locator).toContainText(expectedText, { timeout });
		return await locator.textContent() ?? '';
	}

	async waitForConsoleExecution({ timeout = 20000 }: { timeout?: number } = {}): Promise<void> {
		await expect(this.code.driver.currentPage.getByLabel('Interrupt execution')).not.toBeVisible({ timeout });
	}

	async waitForHistoryContents(expectedText: string, count = 1, timeout = 30000): Promise<string[]> {
		const historyItem = this.code.driver.currentPage.locator(HISTORY_COMPLETION_ITEM);
		await expect(historyItem.filter({ hasText: expectedText })).toHaveCount(count, { timeout });
		return await historyItem.allTextContents();
	}

	async maximizeConsole() {
		await this.code.driver.currentPage.locator(MAXIMIZE_CONSOLE).click();
	}

	async sendInterrupt() {
		await this.hotKeys.sendInterrupt();
	}

	async pasteCodeToConsole(code: string, sendEnterKey = false) {
		await test.step(`Paste code to console: ${code}`, async () => {
			const consoleInput = this.activeConsole.locator(CONSOLE_INPUT);
			await this.pasteInMonaco(consoleInput!, code);

			if (sendEnterKey) {
				await expect(this.code.driver.currentPage.getByLabel('Interrupt execution')).not.toBeVisible();
				await this.sendEnterKey();
			}
		});
	}

	async pasteInMonaco(
		locator: Locator,
		text: string,
		maxRetries = 3
	): Promise<void> {
		const editContext = locator.locator('.native-edit-context');

		for (let attempt = 1; attempt <= maxRetries; attempt++) {
			// Attempt paste
			await editContext.evaluate(async (element, evalText) => {
				const clipboardData = new DataTransfer();
				clipboardData.setData('text/plain', evalText);
				const clipboardEvent = new ClipboardEvent('paste', {
					clipboardData,
				});
				element.dispatchEvent(clipboardEvent);
			}, text);

			// Allow time for paste to register
			await locator.page().waitForTimeout(100);

			function normalize(text: string): string {
				return text
					.normalize('NFKC') // Normalize Unicode (optional but good when working with special chars)
					.replace(/\s+/g, '') // Remove all whitespace
					.replace(/\u00a0/g, '') // Remove non-breaking spaces
					.replace(/[^\x20-\x7E]/g, '') // Remove not printable ASCII
					.trim();
			}

			const visibleText = await locator.evaluate(el => el.textContent || '');

			if (normalize(visibleText).includes(normalize(text))) {
				return; // Paste succeeded
			}

			if (attempt < maxRetries) {
				await locator.page().waitForTimeout(100);
			} else {
				throw new Error('Paste failed after multiple retries');
			}
		}
	}



	getLastClickableLink() {
		return this.activeConsole.locator('.output-run-hyperlink').last();
	}

	async waitForExecutionStarted(timeout = 30000): Promise<void> {
		await expect(this.code.driver.currentPage.locator(INTERRUPT_RUNTIME)).toBeVisible({ timeout });
	}

	async waitForExecutionComplete(timeout = 30000): Promise<void> {
		await expect(this.code.driver.currentPage.locator(INTERRUPT_RUNTIME)).toBeHidden({ timeout });
	}

	async focus() {
		await this.hotKeys.focusConsole();
	}

	async clickConsoleTab() {
		// sometimes the click doesn't work (or happens too fast), so adding a retry
		await expect(async () => {
			const consoleInput = this.code.driver.currentPage.locator('div.console-input').first();

			if (!await consoleInput.isVisible()) {
				await this.consoleTab.click();
			}

			expect(await consoleInput.count()).toBeGreaterThan(0);
		}).toPass({ timeout: 10000 });
	}

	/**
	 * Focuses the console by clicking its panel label, bypassing the `Cmd+K F`
	 * chord that {@link focus} relies on. That chord silently leaks `F` into the
	 * terminal when the terminal holds focus (e.g. after a terminal-based package
	 * install/uninstall), so use this to take focus off the terminal deterministically.
	 * Clicks unconditionally, unlike {@link clickConsoleTab} which only clicks when
	 * the console input is hidden.
	 */
	async clickConsoleLabel() {
		await this.code.driver.currentPage
			.locator('a.action-label[aria-label="Console"]')
			.first()
			.click();
	}

	async interruptExecution() {
		await this.code.driver.currentPage.getByLabel('Interrupt execution').click();
	}

	async interruptIfBusy() {
		// Scoped to the console: the Viewer action bar can show a button with the same label.
		const interruptButton = this.code.driver.currentPage.locator('.positron-console').getByLabel('Interrupt execution');
		if (await interruptButton.isVisible()) {
			await interruptButton.click();
		}
	}

	async expectSuggestionListCount(count: number): Promise<void> {
		await test.step(`Expect console suggestion list count to be ${count}`, async () => {
			await expect(this.suggestionList).toHaveCount(count, { timeout: 15000 });
		});
	}

	async expectSuggestionListToContain(label: string): Promise<void> {
		await test.step(`Expect console suggestion list to contain: ${label}`, async () => {
			await this.code.driver.currentPage.locator('.suggest-widget').getByLabel(label).isVisible();
		});
	}

	async expectConsoleToContainError(error: string): Promise<void> {
		await test.step(`Expect console to contain error: ${error}`, async () => {
			await expect(this.error).toContainText(error);
		});
	}
}
