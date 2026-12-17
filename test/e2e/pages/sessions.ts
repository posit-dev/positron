/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator, Page } from '@playwright/test';
import { Code, QuickAccess, Console, ContextMenu, Modals } from '../infra';
import { OnlyDeprioritizedRowsError, QuickInput } from './quickInput';
import { STARTUP_MESSAGING_SELECTOR, STARTUP_MESSAGING_TIMEOUT } from './utils/startupMessaging.js';
import { BasePythonVersions } from '../utils/basePythonVersions';

// Lazy getters for environment variables - these will be evaluated when accessed, not at module load time
const getDesiredPython = () => process.env.POSITRON_PY_VER_SEL;
const getDesiredR = () => process.env.POSITRON_R_VER_SEL;
const getAlternatePython = () => process.env.POSITRON_PY_ALT_VER_SEL;
const getAlternateR = () => process.env.POSITRON_R_ALT_VER_SEL;
const getHiddenPython = () => process.env.POSITRON_HIDDEN_PY;
const getHiddenR = () => process.env.POSITRON_HIDDEN_R;

/**
 * Splits a version that names its source, as "3.12.10 (Conda)" or
 * "3.12.10 Module", into the version and the source. A bare version has no source.
 */
function splitVersionSource(version: string): { version: string; source?: string } {
	const match = /^(?<version>\S+)\s+\(?(?<source>[^()]+)\)?$/.exec(version.trim());
	return match?.groups ? { version: match.groups.version, source: match.groups.source } : { version };
}

export const ACTIVE_STATUS_ICON = '.codicon-positron-runtime-status-active';
export const IDLE_STATUS_ICON = '.codicon-positron-runtime-status-idle';
export const DISCONNECTED_STATUS_ICON = '.codicon-positron-runtime-status-disconnected';

// Python interpreter source markers to deprioritize when selecting an interpreter
// by version. Several interpreters can share a version (e.g. a project venv and a
// base pyenv both shown as "Python 3.10.12"); when that happens we want the real
// environment, not the base install. They match the row's aria-label.
export const DEPRIORITIZED_PYTHON_SOURCES: (string | RegExp)[] = [
	// Notebook kernel pickers label rows with runtimeName ("Python 3.10.12 (Pyenv)").
	'(Pyenv', '(Global', '(System', '(Unknown',
	// The session picker's aria-label is "<label>, <gray text>, <path>". A base install's
	// label is just its tool; an environment's adds its name ("uv: .venv").
	/^(pyenv|uv|Homebrew|Xcode|Command Line Tools|python\.org), /,
	// A base install with no known tool has no gray text: the label runs into the path.
	/^Python [^,]*, (\/|[A-Za-z]:\\)/,
];

// Quickpick labels - keep in sync with languageRuntimeActions.ts
const INTERPRETER_SESSIONS_LABEL = 'Interpreter Sessions';
const START_NEW_CONSOLE_SESSION_LABEL = 'Start New Console Session';
const NEW_CONSOLE_SESSION_ITEM_LABEL = 'New Console Session...';

// Quickpick label regex patterns used in SessionQuickPick
const SESSION_QUICK_MENU_PATTERN = new RegExp(`(${INTERPRETER_SESSIONS_LABEL})|(${START_NEW_CONSOLE_SESSION_LABEL})`);
const START_NEW_CONSOLE_SESSION_PATTERN = new RegExp(START_NEW_CONSOLE_SESSION_LABEL);

/**
 * Class to manage console sessions
 */
export class Sessions {
	private get page(): Page { return this.code.driver.currentPage; }

	// Session management and UI elements
	private get quickPick(): SessionQuickPick { return new SessionQuickPick(this.code, this); }
	private readonly pythonVersionsWithEnvironment = new Set<string>();
	private readonly basePythonVersions = new BasePythonVersions();
	get sessions() { return this.page.getByTestId(/console-(?!tab-)[a-zA-Z0-9-]+/); }
	get sessionTabs() { return this.page.getByTestId(/console-tab/); }
	get currentSessionTab() { return this.page.locator('.tab-button--active'); }
	// The picker in the top action bar. The New UI has no top action bar and no picker: use openSessionPicker().
	get sessionPicker() { return this.page.locator('[id="workbench.parts.positron-top-action-bar"] .action-bar-region-right').locator('visible=true').getByRole('button').first(); }
	private get renameMenuItem() { return this.page.getByRole('menuitem', { name: 'Rename...' }); }
	get deleteMenuItem() { return this.page.getByRole('menuitem', { name: 'Delete' }); }
	get switchConsoleDropdown() { return this.page.getByRole('combobox', { name: 'Open Consoles.' }); }

	// Session status indicators
	private activeStatus = (session: Locator) => session.locator(ACTIVE_STATUS_ICON);
	private idleStatus = (session: Locator) => session.locator(IDLE_STATUS_ICON);
	private disconnectedStatus = (session: Locator) => session.locator(DISCONNECTED_STATUS_ICON);
	private get activeStatusIcon() { return this.page.locator(ACTIVE_STATUS_ICON); }

	// Session Metadata
	private get metadataButton() { return this.page.getByRole('button', { name: 'Console information' }); }
	private get metadataDialog() { return this.page.getByRole('dialog').locator('.console-instance-info').first(); }
	private consoleInstance = (sessionId: string) => this.page.getByTestId(`console-${sessionId}`);
	private get outputChannel() { return this.page.getByRole('combobox'); }

	constructor(private code: Code, private quickaccess: QuickAccess, private quickinput: QuickInput, private console: Console, private contextMenu: ContextMenu, private modals: Modals) { }

	// -- Actions --

	/**
	 * Action: Starts one or more sessions
	 * Note: If you are seeking to start a session and NOT wait for ready, use `startAndSkipMetadata()`
	 *
	 * @param sessions - The session runtime(s) to start: 'python', 'pythonAlt', 'pythonHidden', 'r', 'rAlt'
	 * @param options - Configuration options for session startup
	 * @param options.triggerMode - How the session should be triggered: session-picker, quickaccess, hotkey, or console (default: hotkey)
	 * @param options.reuse - Whether to reuse existing idle sessions if available (default: true)
	 * @param options.acceptBaseInstall - Take a Python base install with no rescan for an environment; for a test that times the start (default: false)
	 *
	 * @example - start a single session
	 * const pythonSession = await sessions.start('python');
	 *
	 * @example - start multiple sessions with custom options
	 * const [pySession1, pySession2, rSession, rSessionAlt] = await sessions.start(['python', 'python', 'r', 'rAlt'], {
	 *   triggerMode: 'quickaccess',
	 *   reuse: false,
	 * });
	 *
	 * @returns returns the SessionInfo for the session(s)
	 */
	async start<T extends SessionRuntimes | SessionRuntimes[]>(
		sessions: T,
		options?: {
			triggerMode?: SessionTrigger;
			reuse?: boolean;
			acceptBaseInstall?: boolean;
		}
	): Promise<T extends SessionRuntimes ? SessionMetaData : { [K in keyof T]: SessionMetaData }> {
		const {
			triggerMode = 'hotkey',
			reuse = true,
			acceptBaseInstall = false,
		} = options || {};

		// convert input to array for unified processing
		const sessionsToCreate = (Array.isArray(sessions) ? sessions : [sessions]) as SessionRuntimes[];
		const results: SessionMetaData[] = [];

		// Helper to create a new session and fetch metadata
		const createSession = async (session: SessionRuntimes): Promise<SessionMetaData> => {
			// Get a fresh session object with current environment values
			const sessionTemplate = availableRuntimes[session];
			const newSession = {
				...sessionTemplate,
				waitForReady: true,
				triggerMode,
				acceptBaseInstall,
				// Ensure we get fresh environment values
				name: sessionTemplate.name, // This will call the getter again
				version: sessionTemplate.version, // This will call the getter again
			};
			newSession.id = await this.startAndSkipMetadata(newSession);
			return await this.getMetadata(newSession.id);
		};

		if (reuse) {
			// retrieve the list of active sessions from the session quick pick menu
			// filter the console tabs to include only those sessions that are currently active
			await this.console.focus();
			const quickPickActiveSessionNames = new Set((await this.quickPick.getActiveSessions()).map(s => s.name));
			const consoleTabActiveSessions = (await this.getAllSessionIdsAndNames())
				.filter(session => quickPickActiveSessionNames.has(session.name));

			for (const session of sessionsToCreate) {
				const sessionName = availableRuntimes[session].name;
				const existingSessionIndex = consoleTabActiveSessions.findIndex(currentSession => currentSession.name.includes(sessionName));

				if (existingSessionIndex === -1) {
					// session not found in active sessions, create it
					results.push(await createSession(session));
				} else {
					// session found, retrieve metadata
					const foundSession = consoleTabActiveSessions[existingSessionIndex];

					// When more than one session is open, bring the reused session to the
					// foreground before returning. This used to happen as a side effect of
					// getMetadata() clicking the session tab; now that getMetadata() reads via
					// an internal command with no UI, foreground selection must be explicit so
					// callers that type into the console target this session. First wait for
					// the session to actually reattach -- a session still reconnecting (e.g.
					// right after another test's window reload reset every session's websocket)
					// may not accept the tab activation. A lone session is already in the
					// foreground, so there is nothing to select.
					if (await this.getSessionCount() > 1) {
						await expect(async () => {
							const status = await this.getIconStatus(foundSession.id);
							expect(status).not.toBe('disconnected');
							expect(status).not.toBe('unknown');
						}, `Wait for reused session to reattach: ${foundSession.id}`).toPass({ timeout: 30000 });

						const targetTab = this.getSessionTab(foundSession.id);

						await expect(async () => {
							// Toasts render over the session tab bar, and their auto-dismiss timer
							// is held open while the pointer sits on them -- keep the mouse clear.
							await this.page.mouse.move(0, 0);

							// No force: let Playwright wait until the tab itself receives the
							// click, rather than dispatching it into whatever is on top. Inner
							// timeouts stay well under the outer budget, otherwise the first
							// attempt consumes it and this never retries.
							await targetTab.click({ timeout: 5000 });
							await expect(targetTab).toHaveClass(/tab-button--active/, { timeout: 2000 });
						}, `Select session tab: ${foundSession.id}`).toPass({ timeout: 30000 });
					}

					results.push(await this.getMetadata(foundSession.id));

					// remove the found session from the list to avoid duplicates
					consoleTabActiveSessions.splice(existingSessionIndex, 1);
				}
			}
		} else {
			// no reuse, create all sessions
			for (const session of sessionsToCreate) {
				results.push(await createSession(session));
			}
		}

		// Park the mouse in a neutral corner before returning so a lingering
		// session-picker tooltip can't intercept a later console click (e.g.
		// maximizeConsole). The reuse scan above opens the session quick pick,
		// which leaves the pointer over the picker button; getMetadata() used to
		// move it away as a side effect of its dialog interaction, but the
		// command-based read no longer touches the UI. Mirrors the same
		// mouse.move(0, 0) that startAndSkipMetadata() does for this reason.
		await this.page.mouse.move(0, 0);

		// return single result or array based on input type
		return (Array.isArray(sessions) ? results : results[0]) as any;
	}

	/**
	 * Action: Delete the session via trash button
	 *
	 * @param sessionId - the id of the session
	 */
	async delete(sessionId: string): Promise<void> {
		await test.step(`Delete session: ${sessionId}`, async () => {
			await expect(async () => {
				await this.console.focus();

				if (await this.getSessionCount() === 1) {
					// Only one session: Use the delete button in the action bar
					const currentSessionId = await this.getCurrentSessionId();
					if (currentSessionId === sessionId) {
						await this.page.getByTestId('trash-session').click();
					} else if (/(8080|8787)/.test(this.code.driver.currentPage.url())) {
						return; // workaround for server/workbench: session is already gone
					} else {
						throw new Error(`Cannot delete session ${sessionId} because it does not exist`);
					}
				} else {
					// More that one session: Delete via the context menu. (The trash icon
					// is not visible if the tab list is too narrow.)
					await this.deleteViaUI(sessionId);
				}

				// Wait for the session to actually shut down before returning. Skipping
				// this (e.g. an early return after the trash click) lets delete() return
				// while the instance is still visible; deleteAll()'s detach guard then
				// passes instantly and the dying session races the next test's reuse scan.
				await expect(this.page.getByText('Shutting down')).not.toBeVisible();
				await expect(this.consoleInstance(sessionId)).not.toBeVisible();
			}, `Delete session: ${sessionId}`).toPass();
		});
	}

	/**
	 * Action: Restart the session
	 *
	 * @param sessionIdOrName - the id or name of the session
	 * @param options - Configuration options for the restart
	 * @param options.waitForIdle - wait for the session to display as "idle" (ready)
	 * @param options.clearConsole - clear the console before restarting
	 */
	async restart(sessionIdOrName: string, options?: { waitForIdle?: boolean; clearConsole?: boolean; clickModalButton?: string }): Promise<void> {
		const { waitForIdle = true, clearConsole = true, clickModalButton = '' } = options || {};

		await test.step(`Restart session: ${sessionIdOrName}`, async () => {
			await this.console.focus();

			if (await this.getSessionCount() > 1) {
				await this.getSessionTab(sessionIdOrName).click();
			}

			if (clearConsole) {
				await this.page.getByLabel('Clear console').click();
			}

			await this.console.restartButton.click();
			await this.page.mouse.move(0, 0);

			if (clickModalButton) {
				await this.modals.clickButton(clickModalButton);
			}

			if (waitForIdle) {
				await expect(this.page.getByText('restarting.')).not.toBeVisible({ timeout: 90000 });
				await expect(this.page.locator('.console-instance[style*="z-index: auto"]').getByText('restarted.')).toBeVisible({ timeout: 90000 });
				await this.expectStatusToBe(sessionIdOrName, 'idle');
			}
		});
	}

	/**
	 * Action: Open the metadata dialog and select the desired menu item
	 *
	 * @param menuItem - the menu item to click on the metadata dialog
	 */
	async selectMetadataOption(menuItem: 'Show Kernel Output Channel' | 'Show Supervisor Output Channel' | 'Show LSP Output Channel') {
		await this.console.focus();
		// Use openMetadataDialog() instead of a raw button click: the button's
		// click handler reads the active console session from React context,
		// which can lag a just-fired focus change and silently no-op.
		await this.openMetadataDialog();
		await this.metadataDialog.getByText(menuItem).click();

		await expect(this.page.getByRole('tab', { name: 'Output' })).toHaveClass(/.*checked.*/);
	}

	/**
	 * Action: Delete all disconnected sessions
	 */
	async deleteDisconnectedSessions() {
		await test.step('Delete all disconnected sessions', async () => {
			const sessionIds = await this.getAllSessionIds();
			const disconnectedSessions: string[] = [];

			// Collect all disconnected session IDs
			for (const sessionId of sessionIds) {
				const status = await this.getIconStatus(sessionId);
				if (status === 'disconnected' || status === 'exited') {
					disconnectedSessions.push(sessionId);
				}
			}

			if (disconnectedSessions.length === 0) { return; } // Nothing to delete

			// Delete all but the last one
			for (let i = 0; i < disconnectedSessions.length; i++) {
				await this.delete(disconnectedSessions[i]);
			}
		});
	}

	/**
	 * Action: Delete all sessions
	 */
	async deleteAll() {
		await test.step('Delete all sessions', async () => {
			const sessionIds = await this.getAllSessionIds();

			// Delete all sessions
			for (let i = 0; i < sessionIds.length; i++) {
				await this.delete(sessionIds[i]);
			}

			try { await this.page.getByRole('button', { name: 'Delete Session' }).click({ timeout: 1000 }); } catch (error) { }

			// Deleted sessions stay attached (hidden) in the DOM until the runtime
			// finishes shutting down, and getSessionCount() counts attached nodes.
			// Wait for the deleted instances to fully detach so the next test's
			// session-reuse check doesn't race them. A session intentionally left
			// behind on server/workbench (see delete() workaround) stays visible,
			// so it does not block this wait.
			await expect(this.sessions.filter({ visible: false })).toHaveCount(0, { timeout: 15000 });

			// The detach wait above only tracks hidden instances; it can pass while a
			// session is still visibly tearing down, letting the next test's fresh
			// kernel start race that teardown (session comes up "not active"). On
			// desktop, also wait for the console to reach its empty state (no tabs, no
			// metadata button). Server/workbench intentionally leaves a session behind
			// (see delete() workaround), so skip this stricter wait there.
			const isServedSession = /(8080|8787)/.test(this.code.driver.currentPage.url());
			if (!isServedSession) {
				await this.expectSessionCountToBe(0);
			}
		});
	}

	/**
	 * Action: Clear the Console for all active Sessions
	 */
	async clearConsoleAllSessions() {
		await test.step('Clear all sessions', async () => {
			const sessionIds = await this.getAllSessionIds();

			if (sessionIds.length === 1) {
				await this.page.getByRole('button', { name: 'Clear console' }).click();
			} else if (sessionIds.length > 1) {
				for (let i = 0; i < sessionIds.length; i++) {
					await this.select(sessionIds[i]);
					await this.page.getByRole('button', { name: 'Clear console' }).click();
				}

				await this.select(sessionIds[0]);
			}
		});
	}

	/**
	 * Action: Move the session tab list divider to a specific position from the bottom of the window.
	 * Positions the divider `distanceFromBottom` pixels above the bottom of the window.
	 *
	 * @param distanceFromBottom - Number of pixels above the bottom of the window.
	 */
	async setSessionDividerAboveBottom(distanceFromBottom: number = 100) {
		const windowHeight = await this.page.evaluate(() => window.innerHeight);

		const verticalSash = this.page.locator('.split-view-container > div:nth-child(3) > div > div > div > .monaco-sash');
		const box = await verticalSash.boundingBox();

		if (box) {
			const targetY = windowHeight - distanceFromBottom;
			const currentY = box.y + box.height / 2;
			const offsetY = targetY - currentY;

			await this.resizeSessionList({ y: offsetY });
		}
	}

	/**
	 * Action: Resize the session tab list by dragging a sash.
	 * - If `x` is provided, it adjusts width (horizontal sash).
	 * - If `y` is provided, it adjusts height (vertical sash).
	 * - If both `x` and `y` are provided, it adjusts width first, then height.
	 *
	 * @param options - An object with `x` (horizontal offset) and/or `y` (vertical offset).
	 */
	async resizeSessionList(options: { x?: number; y?: number }) {
		await test.step(`Resize session list: ${options}`, async () => {
			const { x, y } = options;

			// Adjust width if x is provided. Scope the sash to the bottom panel
			// so we don't pick up the editor/aux-bar split sashes, and assert
			// uniqueness so a layout change that adds another sash there fails
			// loudly instead of silently dragging the wrong divider.
			if (x !== undefined) {
				const horizontalSash = this.page.locator('[id="workbench.parts.panel"] .sash');
				await expect(horizontalSash).toHaveCount(1);
				const box = await horizontalSash.boundingBox();
				if (!box) {
					throw new Error('Session list sash not measurable');
				}
				await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
				await this.page.mouse.down();
				await this.page.mouse.move(box.x + box.width / 2 + x, box.y + box.height / 2);
				await this.page.mouse.up();
			}

			// Adjust height if y is provided
			if (y !== undefined) {
				const verticalSash = this.page.locator('.split-view-container > div:nth-child(3) > div > div > div > .monaco-sash');
				const box = await verticalSash.boundingBox();
				if (box) {
					await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
					await this.page.mouse.down();
					await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + y);
					await this.page.mouse.up();
				}
			}
		});
	}

	/**
	 * Action: Select the session
	 * @param sessionIdOrName - the id or name of the session
	 */
	async select(sessionIdOrName: string, waitForSessionIdle = false): Promise<void> {
		await test.step(`Select session: ${sessionIdOrName}`, async () => {
			await this.console.focus();
			const sessionTab = this.getSessionTab(sessionIdOrName);

			if (waitForSessionIdle) {
				await expect(this.idleStatus(sessionTab)).toBeVisible();
			}

			await sessionTab.click();
		});
	}

	// -- Helpers --

	/**
	 * Helper: Get the number of sessions in the console
	 */
	async getSessionCount(): Promise<number> {
		return await test.step('Get console session count', async () => {
			await this.console.focus();
			const count = (await this.sessions.all()).length;
			return count;
		});
	}

	/**
	 * Helper: Get the locator for the session tab based on the session ID or name
	 *
	 * @param sessionIdOrName - id or name of the session
	 * @returns locator for the session tab
	 */
	private getSessionTab(sessionIdOrName: string): Locator {
		// Notebook sessions are `<language>-notebook-<hex>`, so the optional
		// `-notebook` segment is what keeps their ids out of the name branch
		// below. Mirrors the pattern openMetadataDialog() uses for `info-` ids.
		const sessionIdPattern = /^(python|r)(-notebook)?-[a-zA-Z0-9]+$/i;

		// Match by name on the tab's aria-label, not its rendered text: the tab
		// ellipsizes the session name to fit the space it has, so "Python
		// (reticulate)" can render as "Python (retic...". The aria-label always
		// carries the full name.
		return sessionIdPattern.test(sessionIdOrName)
			? this.page.getByTestId(`console-tab-${sessionIdOrName}`)
			: this.sessionTabs.and(this.page.getByLabel(sessionIdOrName));
	}

	/**
	 * Helpers: Start a new session via the session picker button, quickaccess, or console session button.
	 *
	 * @param options - Configuration options for selecting the runtime session.
	 * @param options.language - the runtime language to select (e.g., "Python" or "R").
	 * @param options.version - the specific version of runtime to select (e.g., "3.10.15").
	 * @param options.triggerMode - the method used to trigger the selection: session-picker, quickaccess, hotkey.
	 * @param options.waitForReady - whether to wait for the console to be ready after selecting the runtime.
	 * @param options.acceptBaseInstall - take a Python base install with no rescan for an environment. For a test that times the start.
	 */
	async startAndSkipMetadata(options: {
		language: 'Python' | 'R';
		version?: string;
		disambiguator?: string; // additional string to differentiate in picker
		triggerMode?: 'session-picker' | 'quickaccess' | 'hotkey';
		waitForReady?: boolean;
		acceptBaseInstall?: boolean;
	}): Promise<string> {

		if (!getDesiredPython() || !getDesiredR()) {
			throw new Error('Please set env vars: POSITRON_PY_VER_SEL, POSITRON_R_VER_SEL');
		}

		if (!getAlternatePython() || !getAlternateR()) {
			throw new Error('Please set env vars: POSITRON_PY_ALT_VER_SEL, POSITRON_R_ALT_VER_SEL');
		}

		const {
			language,
			version = language === 'Python' ? getDesiredPython() : getDesiredR(),
			waitForReady = true,
			triggerMode = 'hotkey',
		} = options;

		return await test.step(`Start session via ${triggerMode}: ${language} ${version} ${options.disambiguator}`, async () => {

			// Don't try to start a new runtime if one is currently starting up
			await this.expectAllSessionsToBeReady();

			let environmentDeadline: number | undefined;

			// Retry the quick pick interaction to handle race conditions where the
			// picker may not open or populate correctly on the first attempt.
			await expect(async () => {
				// Dismiss any stale quick input from a previous attempt
				await this.quickinput.closeQuickInput().catch(() => { });

				// Start the runtime via the session picker button, quickaccess or console session button
				if (triggerMode === 'quickaccess') {
					const command = language === 'Python' ? 'python.setInterpreter' : 'r.selectInterpreter';
					await this.quickaccess.runCommand(command, { keepOpen: true });
				} else if (triggerMode === 'session-picker') {
					await this.quickPick.openSessionQuickPickMenu();
				} else {
					await this.page.keyboard.press('Control+Shift+/');
				}

				// Wait for interpreter discovery to finish before filtering/selecting.
				// Opening the picker right after a workspace load (e.g. openFolder)
				// lands mid-discovery, when only fast-discovered sources are listed;
				// a bare version-string match can then pick the wrong source (e.g. a
				// uv base install) over the intended interpreter of the same version.
				await this.quickinput.waitForInterpreterDiscoveryToComplete();

				// The interpreter picker labels a row with its source (e.g. "conda: myenv")
				// and shows the version as gray text, and its search matches one field at
				// a time, so type the bare version and match the source in the row's aria-label.
				// python.setInterpreter's picker still labels rows "Python 3.12.10 (Conda)".
				const sourced = version && triggerMode !== 'quickaccess' ? splitVersionSource(version) : undefined;
				let input = language;
				if (version) {
					input += ` ${sourced?.source ? sourced.version : version}`;
				}
				if (options.disambiguator) {
					input += ` ${options.disambiguator}`;
				}

				await this.quickinput.type(input);

				// Wait until the desired runtime appears in the list and select it.
				// We need to click instead of using 'enter' because the Python select interpreter command
				// may include additional items above the desired interpreter string.
				try {
					const rowText = sourced?.source
						? [`${language} ${sourced.version}`, sourced.source]
						: `${language} ${version}`;
					// After a reload the picker can show a cached list that lacks the
					// environments (#16455). Do not settle for a base install before a rescan.
					const versionKey = version ?? '';
					const requirePreferred = language === 'Python' && !sourced?.source && !options.disambiguator && !options.acceptBaseInstall
						&& (environmentDeadline === undefined
							? this.pythonVersionsWithEnvironment.has(versionKey) || !this.basePythonVersions.has(versionKey)
							: Date.now() < environmentDeadline);
					await this.quickinput.selectQuickInputElementContaining(rowText, {
						timeout: 2000,
						ignoreCase: !!sourced?.source,
						deprioritize: language === 'Python' ? DEPRIORITIZED_PYTHON_SOURCES : undefined,
						requirePreferred,
					});
					if (requirePreferred) {
						this.pythonVersionsWithEnvironment.add(versionKey);
					} else if (environmentDeadline !== undefined) {
						// The rescan and the wait found no environment: later starts, in each worker, skip both.
						this.basePythonVersions.add(versionKey);
					}
				} catch (e) {
					if (e instanceof OnlyDeprioritizedRowsError) {
						if (environmentDeadline !== undefined) {
							// The rescan takes several seconds to list the environments.
							await this.quickinput.closeQuickInput().catch(() => { });
							throw e;
						}
						environmentDeadline = Date.now() + 15_000;
					}
					// The interpreter can be missing from the quick pick on the first attempt:
					// on remote hosts registration can lag the discovery-complete signal, and
					// after a reload the startup service may serve the cached runtime list when
					// the extension misses its 500ms discovery-root signature budget, skipping
					// roots added via settings such as r.customRootFolders (#16455).
					// Force a full rescan so the next retry of this `toPass` iteration sees it.
					await this.quickinput.closeQuickInput().catch(() => { });
					await this.quickaccess.runCommand('workbench.action.language.runtime.discoverAllRuntimes').catch(() => { });
					throw e;
				}
				await this.quickinput.waitForQuickInputClosed();
			}, 'Select runtime from quick pick').toPass({ timeout: 30000 });

			// Move mouse to prevent tooltip hover
			await this.code.driver.currentPage.mouse.move(0, 0);

			if (waitForReady) {
				await expect(this.console.activeConsole.getByText(/started/)).toBeVisible({ timeout: 90000 });
			}

			// For sessions with a disambiguator (like reticulate), find the session by name
			// to ensure we return the correct session ID. This is needed because starting
			// a reticulate session also starts an R session, and the active console may
			// be either one when we get here.
			if (options.disambiguator) {
				// Wait for the session with the disambiguator to appear in the session list
				let targetSession: { id: string; name: string } | undefined;
				await expect(async () => {
					const allSessions = await this.getAllSessionIdsAndNames();
					targetSession = allSessions.find(s =>
						s.name.toLowerCase().includes(options.disambiguator!.toLowerCase())
					);
					expect(targetSession).toBeDefined();
				}, `Wait for session with '${options.disambiguator}' in name`).toPass({ timeout: 30000 });

				if (targetSession) {
					return targetSession.id;
				}
			}

			// The foreground-session switch to the session we just started is async
			// (it lags the "started" text above), so a leftover session from an
			// earlier test in the same suite can still be active here. getCurrentSessionId()
			// trusts whichever session is currently active; confirm it actually matches the
			// language we just requested before returning it, otherwise callers (e.g.
			// pasteCodeToConsole) end up targeting the wrong session's console input.
			// Match the "Select runtime from quick pick" budget above -- this check is
			// effectively finishing off that same runtime-selection process, and is exposed
			// to the same CI-load-driven extension host stalls.
			const expectedIdPrefix = new RegExp(`^${language.toLowerCase()}(-notebook)?-`, 'i');
			let sessionId: string | undefined;
			await expect(async () => {
				sessionId = await this.getCurrentSessionId();
				expect(sessionId).toMatch(expectedIdPrefix);
			}, `Wait for ${language} session to become active`).toPass({ timeout: 30000 });

			return sessionId!;
		});
	}

	/**
	 * Action: Click the session picker. With the New UI on there is no picker, so run the command it runs instead.
	 */
	async openSessionPicker(): Promise<void> {
		if (await this.sessionPicker.count() > 0) {
			await this.sessionPicker.click();
		} else {
			await this.quickaccess.runCommand('workbench.action.language.runtime.selectSession', { keepOpen: true });
		}
	}

	/**
	 * Helper: Get the interpreter info for the currently selected runtime via the quickpick menu.
	 * @returns The interpreter info for the selected interpreter if found, otherwise undefined.
	 */
	async getSelectedSessionInfo(): Promise<Omit<ExtendedSessionInfo, 'id'>> {
		if (await this.sessionPicker.textContent() === 'Start Session') {
			throw new Error('No session is currently active');
		}

		await this.quickPick.openSessionQuickPickMenu(false);
		const selectedInterpreter = this.code.driver.currentPage.locator('.quick-input-list-entry').filter({ hasText: 'Currently Selected' });

		// Extract the runtime name
		const runtime = await selectedInterpreter.locator('.monaco-icon-label-container .label-name .monaco-highlighted-label').nth(0).textContent();

		// Extract the language, version, and source from runtime name
		const { language, version, source } = await this.quickPick.parseRuntimeName(runtime);

		// Extract the path
		const path = await selectedInterpreter.locator('.quick-input-list-label-meta .monaco-icon-label-container .label-name .monaco-highlighted-label').nth(0).textContent();

		await this.quickPick.closeSessionQuickPickMenu();

		return {
			name: `${language} ${version}`,
			language: language as 'Python' | 'R',
			version,
			source,
			path: path || '',
		};
	}

	/**
	 * Helper: Wait for runtimes to finish loading
	 */
	async expectNoStartUpMessaging() {
		await test.step('Wait runtimes to finish loading', async () => {
			await expect(this.code.driver.currentPage.locator('[id="workbench.parts.titlebar"]')).toBeVisible({ timeout: 30000 });
			await this.console.focus();
			await this.code.driver.currentPage.mouse.move(0, 0);
			await expect(this.page.locator(STARTUP_MESSAGING_SELECTOR)).toHaveCount(0, { timeout: STARTUP_MESSAGING_TIMEOUT });
		});
	}

	/**
	 * Helper: Wait for this launch's interpreter discovery to finish. Unlike
	 * expectNoStartUpMessaging, this also works while a console is running: the
	 * Start New Interpreter Session picker says "Discovering interpreters..."
	 * until startup is complete.
	 */
	async expectDiscoveryToComplete() {
		await test.step('Wait for interpreter discovery to complete', async () => {
			await this.quickPick.openSessionQuickPickMenu(true);
			await this.quickinput.waitForInterpreterDiscoveryToComplete({ timeout: STARTUP_MESSAGING_TIMEOUT });
			await this.quickPick.closeSessionQuickPickMenu();
		});
	}

	/**
	 * Helper: Get all session IDs for sessions in the console
	 *
	 * @returns the list of session IDs
	 */
	async getAllSessionIds(): Promise<string[]> {

		const allSessions = await this.sessions.all();

		const sessionIds = await Promise.all(allSessions.map(async session => {
			const testId = await session.getAttribute('data-testid');
			const match = testId?.match(/console-(?!tab-)(\S+)/);
			return match ? match[1] : null;
		}));

		return sessionIds.filter(sessionId => sessionId !== null) as string[];
	}

	/**
	 * Helper: Get all session IDs and their names for sessions in the console
	 *
	 * @returns An array of objects containing session IDs and names
	 */
	async getAllSessionIdsAndNames(): Promise<{ id: string; name: string }[]> {
		return await test.step('Get all session IDs and names', async () => {
			const sessionCount = await this.getSessionCount();

			if (sessionCount === 0) {
				// no sessions available
				return [];
			} else if (sessionCount === 1) {
				// single session, fetch metadata directly
				const { id, name } = await this.getMetadata();
				return [{ id, name }];
			} else {
				// multiple sessions, read every tab in one snapshot: a tab removed
				// mid-iteration (e.g. a session shutting down) would leave a dangling nth() locator
				const allSessions = await this.sessionTabs.evaluateAll(tabs =>
					tabs.map(tab => ({ testId: tab.getAttribute('data-testid'), ariaLabel: tab.getAttribute('aria-label') }))
				);
				const allSessionsData: { id: string; name: string }[] = [];

				for (const { testId, ariaLabel } of allSessions) {
					// extract session ID from data-testid attribute
					// The `-notebook` segment matters: without it a notebook
					// session's id is captured truncated, as just `python-notebook`.
					const match = testId?.match(/console-tab-((python|r)(-notebook)?-[a-zA-Z0-9]+)/);
					const id = match ? match[1] : null;

					// extract session name from aria-label attribute
					const name = ariaLabel ? ariaLabel.trim() : null;

					if (!id || !name) {
						throw new Error(`Session ID or name not found for session: ${testId}`);
					}
					allSessionsData.push({ id, name });
				}

				return allSessionsData;
			}
		});
	}

	/**
	 * Helper: Get the session ID for the currently selected session
	 *
	 * @returns the session ID or undefined if no session is selected
	 */
	async getCurrentSessionId(): Promise<string> {
		return await test.step('Get current session ID', async () => {
			// Notebook console sessions carry an extra `-notebook` segment
			// (e.g. `info-r-notebook-f77090bb`), so allow it in addition to
			// standalone sessions (`info-r-f77090bb`).
			const infoButton = this.page.getByTestId(/info-(python|r)(-notebook)?-[a-z0-9]+/i);
			const infoButtonCount = await infoButton.count();

			if (infoButtonCount === 0) {
				// With the New UI on, the Console toolbar has no info button. Ask for
				// the foreground session instead.
				const foregroundSessionId = await this.getForegroundSessionId();
				if (!foregroundSessionId) {
					throw new Error('No active session');
				}
				return foregroundSessionId;
			}

			const testId = await infoButton.getAttribute('data-testid');

			if (!testId || !/^info-((python|r)(-notebook)?-[a-z0-9]+)$/i.test(testId)) {
				throw new Error('No active session or unexpected session ID format');
			}

			return testId.replace(/^info-/, '');
		});
	}

	/**
	 * Helper: Get the metadata of the session
	 *
	 * @param sessionId the session ID to get metadata for, otherwise will use the current session
	 * @returns the metadata of the session
	 */
	async getMetadata(sessionId?: string): Promise<SessionMetaData> {
		return await test.step(`Get metadata for: ${sessionId ?? 'current session'}`, async () => {
			// The fast path reads metadata through the internal
			// `_positron.session.getMetadata` command, but that command is only
			// registered when the smoke-test driver is enabled (see
			// languageRuntimeActionsForSmokeTests.ts). The Electron and local web
			// launchers pass `--enable-smoke-test-driver`; the external-server runs
			// (Posit Workbench, Jupyter, Positron Server) connect to a server that
			// does not, so the command is absent there. Fall back to scraping the
			// session info popup in that case.
			return this.isExternalServer()
				? await this.getMetadataFromDialog(sessionId)
				: await this.getMetadataFromCommand(sessionId);
		});
	}

	/**
	 * Helper: True when connected to an external server (Posit Workbench on
	 * :8787, Jupyter on :8888, or Positron Server on :8080). These are launched
	 * without `--enable-smoke-test-driver`, so the smoke-test-only metadata
	 * command is unavailable and metadata must be scraped from the info popup
	 * instead. The local browser (port 9000+) and Electron are not external.
	 * Mirrors HotKeys.isExternalBrowser().
	 */
	private isExternalServer(): boolean {
		return /(8080|8787|8888)/.test(this.page.url());
	}

	/**
	 * Helper: Read session metadata via the internal smoke-test command.
	 */
	private async getMetadataFromCommand(sessionId?: string): Promise<SessionMetaData> {
		const metadata = await this.code.driver.executeCommand<SessionMetaData | undefined>(
			'_positron.session.getMetadata',
			sessionId
		);

		if (!metadata) {
			throw new Error(`No session metadata found for: ${sessionId ?? 'current session'}`);
		}

		return metadata;
	}

	/**
	 * Helper: Get the id of the foreground session, or undefined when there is
	 * none. Reads through the smoke-test metadata command, so this also returns
	 * undefined on external servers, where that command is not registered.
	 *
	 * A focused notebook makes its kernel session the foreground session, so this
	 * is how a test can learn which session a notebook is bound to.
	 */
	async getForegroundSessionId(): Promise<string | undefined> {
		if (this.isExternalServer()) {
			return undefined;
		}
		const metadata = await this.code.driver.executeCommand<SessionMetaData | undefined>(
			'_positron.session.getMetadata'
		);
		return metadata?.id;
	}

	/**
	 * Verify: The session has exited. Polls the smoke-test metadata command until
	 * the session is either gone from the runtime session service or reports the
	 * 'exited' state; both mean the service has released its notebook URI. No-op
	 * on external servers, where the command is not registered.
	 *
	 * Use this after closing a notebook so its kernel session is really gone
	 * before the next test opens a notebook that may be given the same URI.
	 */
	async expectSessionToBeGone(sessionId: string, { timeout = 15000 }: { timeout?: number } = {}): Promise<void> {
		if (this.isExternalServer()) {
			return;
		}
		await test.step(`Expect session to be gone: ${sessionId}`, async () => {
			await expect.poll(async () => {
				const metadata = await this.code.driver.executeCommand<SessionMetaData | undefined>(
					'_positron.session.getMetadata',
					sessionId
				);
				return metadata?.state ?? 'gone';
			}, {
				message: `Session ${sessionId} did not exit within ${timeout}ms`,
				timeout,
			}).toMatch(/^(gone|exited)$/);
		});
	}

	/**
	 * Helper: Read session metadata by opening the console info popup and
	 * scraping its fields. Used on external servers where the smoke-test command
	 * is not registered. Selects the target session's tab first when more than
	 * one session is open, mirroring what the popup reflects.
	 */
	private async getMetadataFromDialog(sessionId?: string): Promise<SessionMetaData> {
		const isSingleSession = (await this.getSessionCount()) === 1;

		if (!isSingleSession && sessionId) {
			const targetTab = this.getSessionTab(sessionId);
			await expect(async () => {
				// Use force to bypass notification toasts that may overlay the tab. A
				// toast can also swallow the click outright (it's on top, so the real
				// tab never receives it) -- verify the tab actually went active instead
				// of assuming the click landed, and retry if it didn't.
				await targetTab.click({ force: true });
				await expect(targetTab).toHaveClass(/tab-button--active/);
			}, `Select session tab: ${sessionId}`).toPass({ timeout: 10000 });
		}

		let metadata: SessionMetaData | undefined;
		await expect(async () => {
			await this.openMetadataDialog(sessionId);
			const [name, id, state, path, source] = await Promise.all([
				this.metadataDialog.getByTestId('session-name').textContent(),
				this.metadataDialog.getByTestId('session-id').textContent(),
				this.metadataDialog.getByTestId('session-state').textContent(),
				this.metadataDialog.getByTestId('session-path').textContent(),
				this.metadataDialog.getByTestId('session-source').textContent(),
			]);
			metadata = {
				name: (name ?? '').trim(),
				id: (id ?? '').replace('Session ID: ', ''),
				state: (state ?? '').replace('State: ', '') as SessionState,
				path: (path ?? '').replace('Path: ', ''),
				source: (source ?? '').replace('Source: ', ''),
			};
		}, 'Extract session metadata').toPass({ intervals: [500], timeout: 10000 });

		// Close the metadata dialog
		await this.page.keyboard.press('Escape');

		return metadata!;
	}

	/**
	 * Helper: Get all available runtimes with their categories
	 */
	async getAllAvailableRuntimes(): Promise<RuntimeInfo[]> {
		return await this.quickPick.getAllAvailableRuntimes();
	}

	/**
	 * Helper: Get Active Sessions in the Console Session Tab List
	 * Note: Sessions that are disconnected are filtered out
	 */
	async getActiveSessions(): Promise<QuickPickSessionInfo[]> {
		const sessionTabCount = await this.sessionTabs.count();
		const metadataButtonExists = await this.metadataButton.isVisible();

		if (sessionTabCount === 0) {
			// No active sessions
			if (!metadataButtonExists) { return []; }

			// One session exists but the tab list is hidden
			const { path, name, state } = await this.getMetadata();
			return state === 'disconnected' || state === 'exited' ? [] : [{ path, name }];
		}

		// Multiple sessions are present; read every tab in one snapshot so a tab
		// removed mid-iteration can't leave a dangling nth() locator
		const tabs = await this.sessionTabs.evaluateAll(els =>
			els.map(el => ({
				testId: el.getAttribute('data-testid'),
				isDisconnected: el.querySelector('.codicon-positron-runtime-status-disconnected') !== null,
			}))
		);
		const activeSessions = tabs
			.filter(tab => !tab.isDisconnected)
			// Extract session ID from data-testid attribute
			.map(tab => ({ sessionId: tab.testId?.match(/console-tab-(\S+)/)?.[1] ?? null }))
			.filter((session): session is { sessionId: string } => session.sessionId !== null);


		const activeSessionInfo: QuickPickSessionInfo[] = [];

		for (const session of activeSessions) {
			const { name, path } = await this.getMetadata(session.sessionId);

			activeSessionInfo.push({
				name,
				path,
			});
		}
		return activeSessionInfo;
	}

	/**
	 * Helper: Get the icon status of the session tab
	 *
	 * @param sessionIdOrName - A string representing the session name or id.
	 * @returns 'active', 'idle', 'disconnected', or 'unknown'
	 */
	async getIconStatus(sessionIdOrName: string): Promise<'active' | 'idle' | 'disconnected' | 'exited' | 'unknown'> {
		const session = this.getSessionTab(sessionIdOrName);

		if (await this.activeStatus(session).isVisible()) { return 'active'; }
		if (await this.idleStatus(session).isVisible()) { return 'idle'; }
		if (await this.disconnectedStatus(session).isVisible()) { return 'disconnected'; }
		return 'unknown';
	}

	/**
	 * Action: Rename a session via command
	 *
	 * @param oldName - Name of the session to rename (or part of the name)
	 * @param newName - New session name
	 */
	async rename(oldName: string, newName: string) {
		await test.step(`Rename session: ${oldName} to ${newName}`, async () => {
			await this.quickaccess.runCommand('workbench.action.language.runtime.renameSession', { keepOpen: true });
			await this.quickinput.waitForQuickInputOpened();
			await this.quickinput.type(oldName);
			await this.quickinput.waitForQuickInputElements(e => e.length === 1 && e[0].includes(oldName));
			await this.quickinput.quickInputList.getByText(oldName).first().click();
			await this.quickinput.type(newName);
			await this.code.driver.currentPage.keyboard.press('Enter');
		});
	}

	/**
	 * Action: Rename a session via UI
	 *
	 * @param sessionId - the id of the session
	 * @param newName - the new name for the session
	 */
	async renameViaUI(sessionId: string, newName: string): Promise<void> {
		await test.step(`Rename session: ${sessionId} to ${newName}`, async () => {
			await this.console.focus();
			const sessionTab = this.getSessionTab(sessionId);

			// open the context menu and select "Rename"
			await sessionTab.click({ button: 'right' });
			await this.renameMenuItem.hover();
			await this.page.waitForTimeout(500);
			await this.renameMenuItem.click();

			// input the new name
			await expect(sessionTab.getByRole('textbox')).toBeVisible();
			await sessionTab.getByRole('textbox').fill(newName);
			await this.page.keyboard.press('Enter');
		});
	}

	/**
	 * Action: Delete a session via UI
	 *
	 * @param sessionId - the id of the session
	 */
	async deleteViaUI(sessionId: string): Promise<void> {
		await test.step(`Delete session: ${sessionId}`, async () => {
			await this.console.focus();
			const sessionTab = this.getSessionTab(sessionId);

			await this.contextMenu.triggerAndClick({
				menuTrigger: sessionTab,
				menuTriggerButton: 'right',
				menuItemLabel: 'Delete'
			});
		});
	}

	/**
	* Action: Open the metadata dialog for the current session
	*
	* @param sessionId the session the dialog should reflect, if known -- click via the
	* button's testid (`info-unknown` until a real session lands in it) rather than its
	* role/label, so we wait for the click handler's React context to be ready, not just visible
	*/
	async openMetadataDialog(sessionId?: string) {
		const button = sessionId
			? this.page.getByTestId(`info-${sessionId}`)
			: this.page.getByTestId(/^info-(python|r)(-notebook)?-[a-z0-9]+$/i);

		// The info button's press handler no-ops while the button's testid is still `info-unknown`
		// -- the active console session isn't wired into React context yet. Wait for the real
		// `info-<id>` testid before clicking; once it's real a single click reliably opens the
		// dialog. Return early when the dialog is already open: clicking the button again dismisses
		// the popup, so the retry must never re-click an open dialog.
		await expect(button).toBeVisible();

		await expect(async () => {
			if (await this.metadataDialog.isVisible()) {
				return;
			}
			await button.click();
			await this.page.mouse.move(0, 0);
			await expect(this.metadataDialog).toBeVisible();
		}, 'Open the Metadata Dialog').toPass({ timeout: 3000 });
	}

	// -- Verifications --

	/**
	 * Verify: Check the status of the session
	 *
	 * @param sessionIdOrName - the id or name of the session
	 * @param expectedStatus - the expected status of the session: 'active', 'idle', or 'disconnected'
	 */
	async expectStatusToBe(sessionIdOrName: string, expectedStatus: 'active' | 'starting' | 'idle' | 'disconnected' | 'exited', options?: { timeout?: number }) {
		const timeout = options?.timeout || 30000;

		await test.step(`Verify ${sessionIdOrName} session status: ${expectedStatus}`, async () => {
			const sessionCount = await this.getSessionCount();

			if (sessionCount > 1) {
				// get status from icon in tab list view
				const sessionTab = this.getSessionTab(sessionIdOrName);
				const statusClass = `.codicon-positron-runtime-status-${expectedStatus}`;

				await expect(sessionTab).toBeVisible();
				await expect(sessionTab.locator(statusClass)).toBeVisible({ timeout });
			} else if (sessionCount === 1) {
				// get status from metadata dialog because there is no tab list view
				await this.openMetadataDialog();
				await expect(this.metadataDialog.getByText(`State: ${expectedStatus}`)).toBeVisible({ timeout });
				await this.page.keyboard.press('Escape');
			} else {
				throw new Error('No sessions found');
			}
		});
	}

	/**
	 * Verify: Check the name of the session
	 *
	 * @param sessionId - the id of the session
	 * @param expectedName - the expected name of the session
	 */
	async expectSessionNameToBe(sessionId: string, expectedName: string) {
		await test.step(`Verify session name: ${sessionId} is ${expectedName}`, async () => {
			// Assert on the aria-label rather than the tab's rendered text: the
			// tab ellipsizes the name to whatever fits, so the visible text is a
			// function of how many sessions are open and how wide the pane is.
			// The aria-label carries the whole name.
			const sessionTab = this.getSessionTab(sessionId);
			await expect(sessionTab).toHaveAttribute('aria-label', expectedName);
		});
	}

	/**
	 * Verify: Check the metadata of the session dialog
	 * @param session - the expected session info to verify
	 */
	async expectMetadataToBe(session: SessionMetaData) {
		await test.step(`Verify ${session.name} metadata: ${session.state}, ${session.path}`, async () => {

			await this.getSessionTab(session.id).click();
			await this.openMetadataDialog();

			// Verify metadata
			await expect(this.metadataDialog.getByTestId('session-name')).toContainText(session.name);
			await expect(this.metadataDialog.getByTestId('session-id')).toContainText(session.id);
			await expect(this.metadataDialog.getByTestId('session-state')).toContainText(session.state);
			await expect(this.metadataDialog.getByTestId('session-path')).toContainText(session.path);
			await expect(this.metadataDialog.getByTestId('session-source')).toContainText(session.source);

			await this.page.keyboard.press('Escape');

			const language = session.name.split(' ')[0].trim();

			await this.selectMetadataOption('Show Supervisor Output Channel');
			await expect(this.outputChannel).toHaveValue(`${language} Supervisor`);

			// Verify Output Channel
			await this.selectMetadataOption('Show Kernel Output Channel');
			await expect(this.outputChannel).toHaveValue(`${language} Kernel`);

			// Verify LSP Output Channel
			await this.selectMetadataOption('Show LSP Output Channel');
			await expect(this.outputChannel).toHaveValue(`${language} Language Server`);

			// Go back to console when done
			await this.console.focus();
		});
	}

	/**
	 * Verify: the runtime matches the runtime in the Session Picker button
	 *
	 * @param runtimeName - The descriptive string of the runtime to verify.
	 * @param options - Configuration options for the verification
	 * @param options.status - The optional status of the runtime to verify.
	 * @param options.timeout - The timeout for the assertion (default: 15000).
	 */
	async expectSessionPickerToBe(runtimeName: string | RegExp, options?: { status?: SessionState; timeout?: number }) {
		const { status, timeout = 15000 } = options ?? {};

		await test.step(`Verify session picker is: ${runtimeName}`, async () => {
			const normalizedRuntimeName = typeof runtimeName === 'string' ? runtimeName.replace(/-\s\d+$/, '').trim() : runtimeName;
			await expect(this.sessionPicker).toHaveText(normalizedRuntimeName, { timeout });

			if (status) {
				// TODO: Add proper status assertion once status element is available in UI @dhruvisompura
				expect(status).toBeTruthy();
			}
		});
	}

	/**
	 * Verify: the session count in the console
	 * @param count - the expected number of sessions
	 * @param sessionType - the type of session to count: 'all' or 'active'
	 */
	async expectSessionCountToBe(count: number, sessionType: 'all' | 'active' = 'all') {
		await test.step(`Verify session count: ${count}`, async () => {
			try {
				await expect(async () => {
					if (sessionType === 'active') {
						const activeSessionsFromConsole = await this.getActiveSessions();
						expect(activeSessionsFromConsole).toHaveLength(count);
					} else {
						if (count === 0) {
							await expect(this.sessionTabs).not.toBeVisible();
							await expect(this.metadataButton).not.toBeVisible();
						} else if (count === 1) {
							await expect(this.sessionTabs).not.toBeVisible();
							await expect(this.metadataButton).toBeVisible();
						} else {
							await expect(this.sessionTabs).toHaveCount(count);
						}
					}
				}).toPass({ timeout: 45000 });
			} catch (error) {
				const found = await this.describeSessionsForFailure();
				throw found ? new Error(`Expected ${count} session(s), but found: ${found}`, { cause: error }) : error;
			}
		});
	}

	// Empty when no session can be read, so a closed page or a test timeout is not blamed on a session.
	private async describeSessionsForFailure(): Promise<string> {
		try {
			const sessions = await this.getAllSessionIdsAndNames();
			const described = await Promise.all(sessions.map(async ({ id, name }) => {
				const reason = await this.getMetadata(id).then(metadata => metadata.startReasonId, () => undefined);
				return `"${name}" (start reason: ${reason ?? 'unknown'})`;
			}));
			return described.join(', ');
		} catch {
			return '';
		}
	}

	/**
	 * Verify: the active sessions match between console and session picker
	 *
	 * @param - count the expected number of active sessions
	 */
	async expectActiveSessionListsToMatch() {
		await test.step('Verify active sessions match between console and session picker', async () => {
			await expect(async () => {
				const activeSessionsFromConsole = await this.getActiveSessions();
				const activeSessionsFromPicker = await this.quickPick.getActiveSessions();

				expect(activeSessionsFromConsole).toStrictEqual(activeSessionsFromPicker);
			}).toPass({ timeout: 10000 });
		});
	}

	/**
	 * Verify: the session list is scrollable
	 *
	 * @param options - Configuration options for the session list
	 * @param options.horizontal - Whether the session list should be horizontally scrollable
	 * @param options.vertical - Whether the session list should be vertically scrollable
	 */
	async expectSessionListToBeScrollable(options: { horizontal?: boolean; vertical?: boolean } = {}) {
		const { horizontal = false, vertical = true } = options;
		const tabsContainer = this.page.locator('.console-core').getByRole('tablist');

		const isHorizontallyScrollable = await tabsContainer.evaluate(el => el.scrollWidth > el.clientWidth);
		const isVerticallyScrollable = await tabsContainer.evaluate(el => el.scrollHeight > el.clientHeight);

		expect(isHorizontallyScrollable).toBe(horizontal);
		expect(isVerticallyScrollable).toBe(vertical);
	}

	/**
	 * Verify: all sessions are "ready" (idle or disconnected)
	 */
	async expectAllSessionsToBeReady({ timeout = 15000 }: { timeout?: number } = {}) {
		await test.step('Expect all sessions to be ready', async () => {
			await this.expectNoStartUpMessaging();
			await expect(this.activeStatusIcon).toHaveCount(0, { timeout });
		});
	}

	/**
	 * Verify: Start a New Session menu is visible
	 */
	async expectStartNewSessionMenuToBeVisible() {
		await expect(this.quickPick.allSessionsMenu).toBeVisible();
	}

	/**
	 * Action: Open the "Start New Session" quickpick showing all available
	 * runtimes (the full interpreter list). Leaves the quickpick open so the
	 * caller can interact with or capture it.
	 */
	async openStartNewSessionQuickPick(): Promise<void> {
		await this.quickPick.openSessionQuickPickMenu(true);
	}

	/**
	 * Action: Open the session picker menu from the top action bar, which
	 * lists the running sessions and the "New Console Session..." item.
	 * Leaves the menu open so the caller can interact with or capture it.
	 */
	async openSessionPickerMenu(): Promise<void> {
		await this.quickPick.openSessionQuickPickMenu(false);
	}

	/**
	 * Action: Hide the console tab list with the Console: Hide Tabs command
	 */
	async hideConsoleTabs(): Promise<void> {
		await this.quickaccess.runCommand('workbench.action.positronConsole.hideTabs');
	}

	/**
	 * Action: Pick an item in the Switch Console dropdown: a console, by its session name, or
	 * 'Show Tabs'.
	 *
	 * @param label - the text of the item to pick
	 */
	async selectInSwitchConsoleDropdown(label: string): Promise<void> {
		await test.step(`Select in Switch Console dropdown: ${label}`, async () => {
			await this.switchConsoleDropdown.selectOption({ label });
		});
	}

	/**
	 * Get: the session names the console tabs show, in tab order. A tab with no room for its
	 * name shows an empty string, and a name with too little room is cut short.
	 */
	async getSessionTabNames(): Promise<string[]> {
		return this.sessionTabs.locator('.session-name').allInnerTexts();
	}

	/**
	 * Verify: the console tabs show these session names, in tab order
	 *
	 * @param names - the expected names, as getSessionTabNames returns them
	 */
	async expectSessionTabNamesToBe(names: string[]): Promise<void> {
		await test.step(`Verify console tab names: ${names.join(', ')}`, async () => {
			await expect(this.sessionTabs.locator('.session-name')).toHaveText(names);
		});
	}

	/**
	 * Verify: the console tab list is hidden and the Switch Console dropdown shows in its place
	 */
	async expectConsoleTabsToBeHidden(): Promise<void> {
		await test.step('Verify console tabs are hidden and the Switch Console dropdown shows', async () => {
			await expect(this.sessionTabs).toHaveCount(0);
			await expect(this.switchConsoleDropdown).toBeVisible();
		});
	}

	/**
	 * Verify: the console tab list shows the given number of tabs with the given session's tab
	 * selected, and the Switch Console dropdown is gone
	 *
	 * @param count - the expected number of console tabs
	 * @param selectedSessionName - the name of the session whose tab should be selected
	 */
	async expectConsoleTabsToBeShown(count: number, selectedSessionName: string): Promise<void> {
		await test.step(`Verify console tabs show ${count} tabs with ${selectedSessionName} selected`, async () => {
			await expect(this.sessionTabs).toHaveCount(count);
			// The tab's accessible name is the full session name. Its text can be cut short and
			// also includes the resource monitor.
			await expect(this.page.locator('.console-core').getByRole('tab', { name: selectedSessionName, exact: true, selected: true })).toBeVisible();
			await expect(this.switchConsoleDropdown).toBeHidden();
		});
	}

	/**
	 * Verify: the session is selected in the console tab list
	 *
	 * @param sessionIdOrName - the id, name, or pattern of the session
	 */
	async expectConsoleSessionToBeSelected(sessionIdOrName: string | RegExp) {
		await test.step(`Verify selected console session is: ${sessionIdOrName}`, async () => {
			await expect(this.currentSessionTab).toHaveText(sessionIdOrName);
		});
	}

	/**
	 * Verify: the session quick pick contains the given session entries in the specified order,
	 * even when the list is virtualized (i.e., rows load only when paged down).
	 *
	 * Uses PageDown key presses to trigger loading of more rows.
	 *
	 * @param sessionList - An array of expected session metadata in order of expected appearance
	 */
	async expectSessionQuickPickToContainInRelativeOrder(sessionList: { session: SessionMetaData }[]) {
		await this.quickPick.openSessionQuickPickMenu(true);

		const seen = new Set<string>();
		const actualEntries: { name: string; path: string }[] = [];

		let stable = false;
		while (!stable) {
			const entries = this.page.locator('.quick-input-list-entry');
			const entryCount = await entries.count();

			let newEntriesFound = false;
			for (let i = 0; i < entryCount; i++) {
				const entry = entries.nth(i);

				const rows = entry.locator('.quick-input-list-row');
				const name = await rows.nth(0).innerText();
				const path = await rows.nth(1).innerText();

				const key = `${name}||${path}`;
				if (!seen.has(key)) {
					seen.add(key);
					actualEntries.push({ name, path });
					newEntriesFound = true;
				}
			}

			if (newEntriesFound) {
				await this.page.keyboard.press('PageDown'); // first one just scoots the scroll bar down
				await this.page.keyboard.press('PageDown');
				await this.page.waitForTimeout(50); // allow more items to render
			} else {
				stable = true; // no new items found after a PageDown
			}
		}

		// Verify expected sessions appear in the given order
		let currentIndex = 0;
		for (const { session } of sessionList) {
			// Match on the path: a row shows the picker label and gray text
			// ("Python 3.10.15 pyenv"), not the session name ("Python 3.10.15 (Pyenv)").
			const nextIndex = actualEntries.findIndex((entry, i) =>
				i >= currentIndex &&
				entry.path === session.path
			);

			expect(nextIndex).not.toBe(-1);
			currentIndex = nextIndex + 1;
		}

		await this.quickPick.closeSessionQuickPickMenu();
	}

}

/**
 * Helper class to manage the session quick pick
 */
export class SessionQuickPick {
	private get quickInputTitleBar(): Locator { return this.code.driver.currentPage.locator('.quick-input-titlebar'); }
	private get sessionQuickMenu(): Locator { return this.quickInputTitleBar.getByText(SESSION_QUICK_MENU_PATTERN); }
	get allSessionsMenu(): Locator { return this.quickInputTitleBar.getByText(START_NEW_CONSOLE_SESSION_PATTERN); }

	constructor(private code: Code, private sessions: Sessions) { }

	// -- Actions --

	/**
	 * Action: Open the session quickpick menu via the "Start Session" button in top action bar.
	 */
	async openSessionQuickPickMenu(viewAllRuntimes = true) {
		await test.step('Open session quickpick menu', async () => {
			// something about the 1.97.0 upstream merge impacted the session picker
			// unfortunately we need to retry the session picker until it works
			await expect(async () => {
				if (!await this.sessionQuickMenu.isVisible()) {
					await this.sessions.openSessionPicker();
				}

				// Wait for the menu to actually render before callers query
				// its contents -- otherwise getActiveSessions can race against
				// rendering and read stale `.quick-input-list-rows` left in
				// DOM (display:none) by the previously-open menu.
				await expect(this.sessionQuickMenu).toBeVisible({ timeout: 1000 });

				if (viewAllRuntimes) {
					await this.code.driver.currentPage.getByRole('textbox', { name: SESSION_QUICK_MENU_PATTERN }).fill('New Session');
					await this.code.driver.currentPage.keyboard.press('Enter');
					await expect(this.code.driver.currentPage.getByText(START_NEW_CONSOLE_SESSION_PATTERN)).toBeVisible({ timeout: 1000 });
				}
			}, 'Open Session QuickPick Menu').toPass({ intervals: [500], timeout: 10000 });
		});
	}

	/**
	 * Action: Close the session quickpick menu if it is open.
	 */
	async closeSessionQuickPickMenu() {
		await test.step('Close session quickpick menu', async () => {
			if (await this.sessionQuickMenu.isVisible()) {
				await this.code.driver.currentPage.keyboard.press('Escape');
				await expect(this.sessionQuickMenu).not.toBeVisible();
			}
		});
	}

	// --- Helpers ---

	/**
	 * Helper: Get active sessions from the session picker.
	 * @returns The list of active sessions.
	 */
	async getActiveSessions(): Promise<QuickPickSessionInfo[]> {
		return await test.step('Get active sessions from session picker', async () => {
			await this.openSessionQuickPickMenu(false);

			// Check if the "All Sessions" menu is visible: ths indicates that
			// there are no active sessions and we were taken to the "All Sessions" menu
			const isAllSessionsMenuVisible = await this.allSessionsMenu.isVisible();
			const allSessions = isAllSessionsMenuVisible
				? []
				: await this.code.driver.currentPage.locator('.quick-input-list-rows').all();

			// Get the text of all sessions
			const activeSessions = await Promise.all(
				allSessions.map(async element => {
					const runtime = (await element.locator('.quick-input-list-row').nth(0).textContent())?.replace('Currently Selected', '');
					const path = await element.locator('.quick-input-list-row').nth(1).textContent();
					return { name: runtime?.trim() || '', path: path?.trim() || '' };
				})
			);

			// Filter out the one with "New Session..."
			const filteredSessions = activeSessions
				.filter(session => !session.name.includes(NEW_CONSOLE_SESSION_ITEM_LABEL));

			await this.closeSessionQuickPickMenu();
			return filteredSessions;
		});
	}

	/**
	 * Helper: Get all available runtimes from the Start New Console Session dialog with their categories.
	 * @returns The list of runtimes with their names, paths, and categories.
	 */
	async getAllAvailableRuntimes(): Promise<RuntimeInfo[]> {
		return await test.step('Get all available runtimes', async () => {
			await this.openSessionQuickPickMenu(true);

			// Clear the search text to show all runtimes
			await this.code.driver.currentPage.getByRole('textbox', { name: START_NEW_CONSOLE_SESSION_PATTERN }).clear();

			const seen = new Set<string>();
			const runtimes: RuntimeInfo[] = [];

			// Page through the list to load all entries (handles virtualized lists)
			let stable = false;
			while (!stable) {
				// Read every rendered entry in a single DOM pass rather than with per-element
				// locators. quickInputList.ts always renders both `.quick-input-list-row`
				// elements and the separator, but the *inner* `.label-name
				// .monaco-highlighted-label` only exists when that row has content, so a
				// chained locator read on a row without a detail waits forever. Reading
				// in-page yields '' for a missing node instead of blocking, and keeps this
				// cheap enough to poll. Not every entry is a runtime: extensions contribute
				// action items (e.g. "$(add) Create Python Environment") that can also have a
				// detail line, so runtimes are identified by the `positron-picker-runtime`
				// class the picker puts on interpreter rows.
				const entryData = await this.code.driver.currentPage
					.locator('.quick-input-list-entry')
					.evaluateAll(entries => entries.map(entry => {
						const rows = entry.querySelectorAll('.quick-input-list-row');
						const labelText = (root: Element | undefined) =>
							root?.querySelector('.label-name .monaco-highlighted-label')?.textContent ?? '';

						return {
							isRuntime: !!entry.querySelector('.positron-picker-runtime'),
							name: labelText(rows[0]),
							description: rows[0]?.querySelector('.label-description')?.textContent ?? '',
							path: labelText(rows[1]),
							category: entry.querySelector('.quick-input-list-separator')?.textContent ?? ''
						};
					}));

				let newEntriesFound = false;
				for (const { isRuntime, name, description, path, category } of entryData) {
					if (isRuntime && name && path) {
						const key = `${name}||${path}`;
						if (!seen.has(key)) {
							seen.add(key);
							runtimes.push({
								name: name.trim(),
								description: description.trim(),
								path: path.trim(),
								category: category.trim()
							});
							newEntriesFound = true;
						}
					}
				}

				if (newEntriesFound) {
					await this.code.driver.currentPage.keyboard.press('PageDown');
					await this.code.driver.currentPage.keyboard.press('PageDown');
					await this.code.driver.currentPage.waitForTimeout(50); // allow more items to render
				} else {
					stable = true; // no new items found after PageDown
				}
			}

			await this.closeSessionQuickPickMenu();
			return runtimes;
		});
	}

	// -- Utils --

	/**
	 * Utils: Parse the full runtime name into language, version, and source.
	 *
	 * @param runtimeName - the full runtime name to parse. E.g., "Python 3.10.15 (Pyenv)"
	 * @returns The parsed runtime name. E.g., { language: "Python", version: "3.10.15", source: "Pyenv" }
	 */
	async parseRuntimeName(runtimeName: string | null) {
		if (!runtimeName) {
			throw new Error('No interpreter string provided');
		}

		// Note: Some interpreters may not have a source, so the source is optional
		const match = runtimeName.match(/^(\w+)\s([\d.]+)(?:\s\(([^)]+)\))?$/);
		if (!match) {
			throw new Error(`Invalid interpreter format: ${runtimeName}`);
		}

		return {
			language: match[1],  // e.g., "Python", "R"
			version: match[2],   // e.g., "3.10.15", "4.4.1"
			source: match[3] || undefined    // e.g., "Pyenv", "System"
		};
	}
}

export type QuickPickSessionInfo = {
	name: string;
	path: string;
};

export type RuntimeInfo = {
	name: string;
	// Gray text after the label, e.g. "uv: .venv" or "Module: R 4.4.1 Module"
	description: string;
	path: string;
	category: string;
};

export type SessionTrigger = 'session-picker' | 'quickaccess' | 'hotkey';

export type SessionInfo = {
	name: string;
	language: 'Python' | 'R';
	version: string; // e.g. '3.10.15'
	disambiguator?: string; // additional string to differentiate in picker
	id: string;
	triggerMode?: SessionTrigger;
	waitForReady?: boolean;
};

export interface ExtendedSessionInfo extends SessionInfo {
	path: string;    // e.g. /usr/local/bin/python3
	source?: string; // e.g. Pyenv, Global, System, etc
}

export type SessionMetaData = {
	name: string;
	id: string;
	state: SessionState;
	source: string;
	path: string;
	/** Why the session was started. Only read through the smoke-test command, so absent on external servers. */
	startReasonId?: string;
};

export type SessionState = 'active' | 'idle' | 'disconnected' | 'exited';

// Lazy factory functions for session objects - these will use current environment values when called
const createPythonSession = (): SessionInfo => ({
	name: `Python ${getDesiredPython()}`,
	language: 'Python',
	version: getDesiredPython() || '',
	triggerMode: 'hotkey',
	id: '',
	waitForReady: true
});

const createPythonSessionAlt = (): SessionInfo => ({
	name: `Python ${getAlternatePython()}`,
	language: 'Python',
	version: getAlternatePython() || '',
	triggerMode: 'hotkey',
	id: '',
	waitForReady: true
});

const createPythonSessionHidden = (): SessionInfo => ({
	name: `Python ${getHiddenPython()}`,
	language: 'Python',
	version: getHiddenPython() || '',
	triggerMode: 'session-picker',
	id: '',
	waitForReady: true
});

const createPythonReticulate = (): SessionInfo => ({
	name: `Python (reticulate)`,
	language: 'Python',
	version: '',
	disambiguator: 'reticulate',
	triggerMode: 'session-picker',
	id: '',
	waitForReady: true
});

const createRSession = (): SessionInfo => ({
	name: `R ${getDesiredR()}`,
	language: 'R',
	version: getDesiredR() || '',
	triggerMode: 'hotkey',
	id: '',
	waitForReady: true
});

const createRSessionAlt = (): SessionInfo => ({
	name: `R ${getAlternateR()}`,
	language: 'R',
	version: getAlternateR() || '',
	triggerMode: 'hotkey',
	id: '',
	waitForReady: true
});

const createRSessionHidden = (): SessionInfo => ({
	name: `R ${getHiddenR()}`,
	language: 'R',
	version: getHiddenR() || '',
	triggerMode: 'session-picker',
	id: '',
	waitForReady: true
});

export type SessionRuntimes = 'python' | 'pythonAlt' | 'pythonHidden' | 'pythonReticulate' | 'r' | 'rAlt' | 'rHidden';

// Lazy getter for available runtimes - this will create fresh objects with current env values when accessed
export const availableRuntimes: { [key: string]: SessionInfo } = {
	get r() { return createRSession(); },
	get rAlt() { return createRSessionAlt(); },
	get rHidden() { return createRSessionHidden(); },
	get python() { return createPythonSession(); },
	get pythonAlt() { return createPythonSessionAlt(); },
	get pythonHidden() { return createPythonSessionHidden(); },
	get pythonReticulate() { return createPythonReticulate(); },
};
