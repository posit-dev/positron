/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as os from 'os';
import * as playwright from '@playwright/test';
import { IElement, ILocaleInfo, ILocalizedStrings, ILogFile } from './driver';
import { Logger, measureAndLog } from './logger';
import { launch as launchPlaywrightBrowser } from './playwrightBrowser';
import { PlaywrightDriver } from './playwrightDriver';
import { launch as launchPlaywrightElectron } from './playwrightElectron';
import { Quality } from './application';

// --- Start Positron ---
import treeKill from 'tree-kill';
import { promisify } from 'util';
import { launch as launchPlaywrightExternalServer } from './playwrightExternalServer';
import { ElectronApplication } from '@playwright/test';
// --- End Positron ---

// --- Start Positron ---
// Type treeKill properly to accept signal parameter
type TreeKillFunction = (pid: number, signal?: string | number) => void;
const treeKillAsync = promisify<number, string | number | undefined, void>(treeKill as TreeKillFunction);

export type Browser = 'chromium' | 'firefox' | 'webkit' | 'chromium-msedge' | 'chromium-chrome' | undefined;

/**
 * Mirrors the `snapshots` option of Playwright's `tracing.start()`. `true` is
 * shorthand for DOM snapshots only; the object form adds aria and/or screen
 * snapshots, which cost trace size and test duration.
 */
export type TraceSnapshots = boolean | { dom?: boolean; aria?: boolean; screen?: boolean };
// --- End Positron ---

export interface LaunchOptions {
	// Allows you to override the Playwright instance
	playwright?: typeof playwright;
	codePath?: string;
	/** Isolated source-app metadata and bootstrap overlay; ignored for packaged builds. */
	readonly sourceAppRoot?: string;
	readonly workspacePath?: string;
	userDataDir?: string;
	readonly extensionsPath?: string;
	readonly logger: Logger;
	logsPath: string;
	crashesPath: string;
	readonly videosPath?: string;
	verbose?: boolean;
	useInMemorySecretStorage?: boolean;
	readonly extraArgs?: string[];
	readonly remote?: boolean;
	/** The authority a `remote` window opens its workspace with, `test+test` by default. */
	readonly remoteAuthority?: string;
	readonly web?: boolean;
	readonly tracing?: boolean;
	/**
	 * When true, we manage tracing ourselves via per-test chunks (Positron desktop
	 * runs and all command-line runs) and open the first chunk at context creation
	 * so early startup is captured. When false, Playwright's built-in tracing
	 * handles it (browser-based runs in UI mode or the VS Code extension).
	 */
	readonly customTracing?: boolean;
	snapshots?: TraceSnapshots;
	readonly headless?: boolean;
	readonly browser?: 'chromium' | 'webkit' | 'firefox' | 'chromium-msedge' | 'chromium-chrome';
	readonly quality: Quality;
	version: { major: number; minor: number; patch: number };
	readonly extensionDevelopmentPath?: string;

	/**
	 * Extra environment variables merged on top of the inherited `process.env`
	 * when launching the Electron child process. Set a value to `undefined`
	 * to unset the variable. Used by tests that need to inject env-based
	 * mocks (e.g. `VSCODE_COPILOT_CHAT_TOKEN`).
	 */
	readonly extraEnv?: Readonly<Record<string, string | undefined>>;

	// --- Start Positron ---
	readonly useExternalServer?: boolean;
	readonly externalServerUrl?: string;
	/** Video recording configuration for demo scripts */
	readonly recordVideo?: { dir: string; size?: { width: number; height: number } };
	// --- End Positron ---
}

interface ICodeInstance {
	kill: () => Promise<void>;
}

const instances = new Set<ICodeInstance>();

function registerInstance(process: cp.ChildProcess, logger: Logger, type: 'electron' | 'server'): { safeToKill: Promise<void> } {
	const instance = {
		kill: async () => {
			if (process.pid) {
				try {
					await treeKillAsync(process.pid, 'SIGKILL');
				} catch (e) {
					logger.log(`Failed to kill process tree for PID ${process.pid}: ${e}`);
				}
			}
		}
	};
	instances.add(instance);

	const safeToKill = new Promise<void>(resolve => {
		process.stdout?.on('data', data => {
			const output = data.toString();
			if (output.indexOf('calling app.quit()') >= 0 && type === 'electron') {
				setTimeout(() => resolve(), 500 /* give Electron some time to actually terminate fully */);
			}
			logger.log(`[${type}] stdout: ${output}`);
		});
		process.stderr?.on('data', error => logger.log(`[${type}] stderr: ${error}`));
	});

	process.once('exit', (code, signal) => {
		logger.log(`[${type}] Process terminated (pid: ${process.pid}, code: ${code}, signal: ${signal})`);

		instances.delete(instance);
	});

	return { safeToKill };
}

async function teardownAll(signal?: number) {
	stopped = true;

	for (const instance of instances) {
		await instance.kill();
	}

	if (typeof signal === 'number') {
		process.exit(signal);
	}
}

let stopped = false;
process.on('exit', () => teardownAll());
process.on('SIGINT', () => teardownAll(128 + 2)); 	 // https://nodejs.org/docs/v14.16.0/api/process.html#process_signal_events
process.on('SIGTERM', () => teardownAll(128 + 15)); // same as above

export async function launch(options: LaunchOptions): Promise<Code> {
	if (stopped) {
		throw new Error('Smoke test process has terminated, refusing to spawn Code');
	}

	// --- Start Positron ---
	// External server smoke tests (e.g. Posit Workbench, Positron Server)
	if (options.web && options.useExternalServer) {
		if (!options.externalServerUrl) {
			throw new Error('External server URL must be provided when useExternalServer is true');
		}

		const { driver } = await measureAndLog(() => launchPlaywrightExternalServer(options, options.externalServerUrl!), 'launch playwright (external server)', options.logger);

		return new Code(driver, options.logger, null, undefined, options.quality, options.version);
	}
	// --- End Positron ---

	// Browser smoke tests
	if (options.web) {
		const { serverProcess, driver } = await measureAndLog(() => launchPlaywrightBrowser(options), 'launch playwright (browser)', options.logger);
		registerInstance(serverProcess, options.logger, 'server');

		return new Code(driver, options.logger, serverProcess, undefined, options.quality, options.version);
	}

	// Electron smoke tests (playwright)
	else {
		// --- Start Positron ---
		const { electronProcess, driver, electronApp } = await measureAndLog(() => launchPlaywrightElectron(options), 'launch playwright (electron)', options.logger);
		const { safeToKill } = registerInstance(electronProcess, options.logger, 'electron');

		return new Code(driver, options.logger, electronProcess, safeToKill, options.quality, options.version, electronApp);
		// --- End Positron ---
	}
}

export class Code {

	readonly driver: PlaywrightDriver;

	constructor(
		driver: PlaywrightDriver,
		readonly logger: Logger,
		// --- Start Positron ---
		private readonly mainProcess: cp.ChildProcess | null,
		// --- End Positron ---
		private readonly safeToKill: Promise<void> | undefined,
		readonly quality: Quality,
		readonly version: { major: number; minor: number; patch: number },
		// --- Start Positron ---
		// Only available when running against Electron
		readonly electronApp?: ElectronApplication,
		// --- End Positron ---
	) {
		this.driver = new Proxy(driver, {
			get(target, prop) {
				if (typeof prop === 'symbol') {
					throw new Error('Invalid usage');
				}

				// eslint-disable-next-line local/code-no-any-casts
				const targetProp = (target as any)[prop];
				if (typeof targetProp !== 'function') {
					return targetProp;
				}

				return function (this: any, ...args: any[]) {
					logger.log(`${prop}`, ...args.filter(a => typeof a === 'string'));
					return targetProp.apply(this, args);
				};
			}
		});
	}

	// --- Start Positron ---
	/**
	 * The process to root a process-tree walk at, whichever lane is running.
	 *
	 * Electron supplies the main process; the spawned browser path supplies the
	 * server. Undefined on the external-server path, which holds null here
	 * because the server was started outside Playwright.
	 */
	get rootPid(): number | undefined {
		return this.electronApp?.process().pid ?? this.mainProcess?.pid ?? undefined;
	}
	// --- End Positron ---

	get editContextEnabled(): boolean {
		return !(this.quality === Quality.Stable && this.version.major === 1 && this.version.minor < 101);
	}

	async startTracing(name?: string): Promise<void> {
		return await this.driver.startTracing(name);
	}

	// --- Start Positron ---
	async stopTracing(name?: string, persist: boolean = false, customPath?: string): Promise<void> {
		return await this.driver.stopTracing(name, persist, customPath);
	}
	// --- End Positron ---

	/**
	 * Dispatch a keybinding to the application.
	 * @param keybinding The keybinding to dispatch, e.g. 'ctrl+shift+p'.
	 * @param accept The acceptance function to await before returning. Wherever
	 * possible this should verify that the keybinding did what was expected,
	 * otherwise it will likely be a cause of difficult to investigate race
	 * conditions. This is particularly insidious when used in the automation
	 * library as it can surface across many test suites.
	 *
	 * This requires an async function even when there's no implementation to
	 * force the author to think about the accept callback and prevent mistakes
	 * like not making it async.
	 */
	async dispatchKeybinding(keybinding: string, accept: () => Promise<void>): Promise<void> {
		await this.driver.sendKeybinding(keybinding, accept);
	}

	async didFinishLoad(): Promise<void> {
		return this.driver.didFinishLoad();
	}

	async exit(options?: { saveState?: boolean }): Promise<void> {
		// --- Start Positron ---
		// Kill the process tree BEFORE driver.close() to prevent orphaned children
		// If we wait for the process to exit naturally, children get reparented and we can't kill them
		// With saveState the app quits as it does for a user: the kill would lose
		// state written in the last 100ms or so, which storage has not flushed yet.
		let descendants: number[] = [];
		if (this.mainProcess?.pid) {
			if (options?.saveState) {
				descendants = await this.listDescendants(this.mainProcess.pid);
			} else {
				this.logger.log('Smoke test exit(): proactively killing process tree before close');
				await this.killProcessTree(this.mainProcess.pid);
			}
		}
		// --- End Positron ---

		await measureAndLog(() => new Promise<void>(resolve => {
			// If no main process (external server mode), just close the driver
			if (!this.mainProcess) {
				this.driver.close().finally(() => resolve());
				return;
			}

			const pid = this.mainProcess.pid!;

			let processExited = false;
			let driverClosed = false;
			let driverCloseTimeout: NodeJS.Timeout | undefined;

			// Helper to resolve when both process has exited AND driver.close() has completed
			const maybeResolve = () => {
				if (processExited && driverClosed) {
					if (driverCloseTimeout) {
						clearTimeout(driverCloseTimeout);
					}
					resolve();
				} else if (processExited && !driverClosed && !driverCloseTimeout) {
					// Process exited but driver.close() hasn't completed yet.
					// Start a failsafe timeout to prevent hanging if driver.close() wedges.
					driverCloseTimeout = setTimeout(() => {
						if (!driverClosed) {
							this.logger.log('Smoke test exit(): WARNING - driver.close() did not complete within 5s after process exit, resolving anyway to prevent hang');
							driverClosed = true;
							resolve();
						}
					}, 5000);
				}
			};

			// Start the exit flow via driver - track when it completes
			this.driver.close().finally(() => {
				this.logger.log('Smoke test exit(): driver.close() completed');
				driverClosed = true;
				maybeResolve();
			});

			let safeToKill = false;
			this.safeToKill?.then(() => {
				this.logger.log('Smoke test exit(): safeToKill() called');
				safeToKill = true;
			});

			// Await the exit of the application
			(async () => {
				let retries = 0;
				while (!processExited) {
					retries++;

					if (safeToKill) {
						this.logger.log('Smoke test exit(): call did not terminate the process yet, but safeToKill is true, so we can kill it');
						await this.killProcessTree(pid);
						processExited = true;
						maybeResolve();
						return;
					}

					switch (retries) {

						// after 10 seconds: forcefully kill
						case 20: {
							this.logger.log('Smoke test exit(): call did not terminate process after 10s, forcefully exiting the application...');
							await this.killProcessTree(pid);
							processExited = true;
							maybeResolve();
							return;
						}

						// after 20 seconds: give up
						case 40: {
							this.logger.log('Smoke test exit(): call did not terminate process after 20s, giving up');
							await this.killProcessTree(pid);
							processExited = true;
							maybeResolve();
							return;
						}
					}

					try {
						process.kill(pid, 0); // throws an exception if the process doesn't exist anymore.
						await this.wait(500);
					} catch (error) {
						this.logger.log('Smoke test exit(): call terminated process successfully');
						processExited = true;
						maybeResolve();
					}
				}
			})();
		}), 'Code#exit()', this.logger);

		// --- Start Positron ---
		for (const pid of descendants) {
			try {
				process.kill(pid, 'SIGKILL');
				this.logger.log(`Smoke test exit(): killed PID ${pid}, which outlived the app`);
			} catch {
				// Already gone.
			}
		}
		// --- End Positron ---
	}

	// --- Start Positron ---
	private async listDescendants(pid: number): Promise<number[]> {
		const [command, args] = process.platform === 'win32'
			? ['powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.ParentProcessId }`]]
			: ['ps', ['-A', '-o', 'pid=,ppid=']];
		try {
			const { stdout } = await promisify(cp.execFile)(command, args, { maxBuffer: 16 * 1024 * 1024 });
			const childrenOf = new Map<number, number[]>();
			for (const line of stdout.split('\n')) {
				const [child, parent] = line.trim().split(/\s+/).map(Number);
				if (child && parent) {
					childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), child]);
				}
			}
			const found: number[] = [];
			const queue = [pid];
			while (queue.length > 0) {
				for (const child of childrenOf.get(queue.shift()!) ?? []) {
					found.push(child);
					queue.push(child);
				}
			}
			return found;
		} catch (e) {
			this.logger.log(`Smoke test exit(): could not list the descendants of PID ${pid}: ${e}`);
			return [];
		}
	}
	// --- End Positron ---

	// --- Start Positron ---
	// private kill(pid: number): void {
	// 	try {
	// 		process.kill(pid, 0); // throws an exception if the process doesn't exist anymore.
	// 	} catch (e) {
	// 		this.logger.log('Smoke test kill(): returning early because process does not exist anymore');
	// 		return;
	// 	}

	// 	try {
	// 		this.logger.log(`Smoke test kill(): Trying to SIGTERM process: ${pid}`);
	// 		process.kill(pid);
	// 	} catch (e) {
	// 		this.logger.log('Smoke test kill(): SIGTERM failed', e);
	// 	}
	// }

	/**
	 * Kill the entire process tree starting from the given PID.
	 * This ensures child processes (kernels, language servers, etc.) are also terminated.
	 * Uses immediate SIGKILL to prevent orphaned children when parent exits.
	 */
	private async killProcessTree(pid: number): Promise<void> {
		const isAlive = () => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};

		if (!isAlive()) {
			this.logger.log('Smoke test killProcessTree(): process does not exist, skipping');
			return;
		}

		// Send SIGKILL immediately to kill parent and children together
		// This prevents the parent from exiting cleanly and orphaning its children
		this.logger.log(`Smoke test killProcessTree(): Sending SIGKILL to PID ${pid} and descendants`);
		try {
			await treeKillAsync(pid, 'SIGKILL');
		} catch (e) {
			this.logger.log(`Smoke test killProcessTree(): SIGKILL failed: ${e}`);
		}

		await this.wait(1000);
		if (!isAlive()) {
			this.logger.log(`Smoke test killProcessTree(): PID ${pid} exited after SIGKILL`);
		} else {
			this.logger.log(`Smoke test killProcessTree(): WARNING - PID ${pid} still alive after SIGKILL`);
		}
	}
	// --- End Positron ---

	async getElement(selector: string): Promise<IElement | undefined> {
		return (await this.driver.getElements(selector))?.[0];
	}

	async getElements(selector: string, recursive: boolean): Promise<IElement[] | undefined> {
		return this.driver.getElements(selector, recursive);
	}

	async waitForTextContent(selector: string, textContent?: string, accept?: (result: string) => boolean, retryCount?: number): Promise<string> {
		accept = accept || (result => textContent !== undefined ? textContent === result : !!result);

		return await this.poll(
			() => this.driver.getElements(selector).then(els => els.length > 0 ? Promise.resolve(els[0].textContent) : Promise.reject(new Error('Element not found for textContent'))),
			s => accept!(typeof s === 'string' ? s : ''),
			`get text content '${selector}'`,
			retryCount
		);
	}

	async waitAndClick(selector: string, xoffset?: number, yoffset?: number, retryCount: number = 200): Promise<void> {
		await this.poll(() => this.driver.click(selector, xoffset, yoffset), () => true, `click '${selector}'`, retryCount);
	}

	/**
	 * Clicks an element using Playwright's actionability-checked `page.click` (which
	 * re-verifies `elementFromPoint` right before dispatching, so the element can't
	 * shift under the click), with a stable-coordinates fallback when actionability
	 * checks fail due to an overlay intercepting pointer events. Unlike
	 * {@link waitAndClick} this does not poll/retry the click — it waits for the
	 * element to exist first, then attempts a single click. Use for elements that
	 * may shift due to siblings being inserted asynchronously (e.g. status bar items
	 * in the editor area when extensions register a language status item).
	 */
	async robustClick(selector: string): Promise<void> {
		await this.waitForElement(selector);
		await this.driver.robustClick(selector);
	}

	async waitForSetValue(selector: string, value: string): Promise<void> {
		await this.poll(() => this.driver.setValue(selector, value), () => true, `set value '${selector}'`);
	}

	async waitForElements(selector: string, recursive: boolean, accept: (result: IElement[]) => boolean = result => result.length > 0, retryCount?: number): Promise<IElement[]> {
		return await this.poll(() => this.driver.getElements(selector, recursive), accept, `get elements '${selector}'`, retryCount);
	}

	async waitForElement(selector: string, accept: (result: IElement | undefined) => boolean = result => !!result, retryCount: number = 200): Promise<IElement> {
		return await this.poll<IElement>(() => this.driver.getElements(selector).then(els => els[0]), accept, `get element '${selector}'`, retryCount);
	}

	async waitForActiveElement(selector: string, retryCount: number = 200): Promise<void> {
		await this.poll(() => this.driver.isActiveElement(selector), r => r, `is active element '${selector}'`, retryCount);
	}

	async waitForTitle(accept: (title: string) => boolean): Promise<void> {
		await this.poll(() => this.driver.getTitle(), accept, `get title`);
	}

	async waitForTypeInEditor(selector: string, text: string): Promise<void> {
		await this.poll(() => this.driver.typeInEditor(selector, text), () => true, `type in editor '${selector}'`);
	}

	async waitForEditorSelection(selector: string, accept: (selection: { selectionStart: number; selectionEnd: number }) => boolean): Promise<void> {
		await this.poll(() => this.driver.getEditorSelection(selector), accept, `get editor selection '${selector}'`);
	}

	async waitForTerminalBuffer(selector: string, accept: (result: string[]) => boolean): Promise<void> {
		await this.poll(() => this.driver.getTerminalBuffer(selector), accept, `get terminal buffer '${selector}'`);
	}

	async writeInTerminal(selector: string, value: string): Promise<void> {
		await this.poll(() => this.driver.writeInTerminal(selector, value), () => true, `writeInTerminal '${selector}'`);
	}

	async whenWorkbenchRestored(): Promise<void> {
		await this.poll(() => this.driver.whenWorkbenchRestored(), () => true, `when workbench restored`);
	}

	/**
	 * Triggers a window reload via `trigger` and waits until the new window is up
	 * and its workbench restored. Awaiting {@link whenWorkbenchRestored} alone is
	 * not enough because that call can still be answered by the old, already
	 * restored document before the reload took effect.
	 */
	async reloadWindow(trigger: () => Promise<void>): Promise<void> {
		const marker = await this.driver.markWindowForReload();
		await trigger();
		await this.driver.waitForWindowReload(marker);
		await this.whenWorkbenchRestored();
	}

	getLocaleInfo(): Promise<ILocaleInfo> {
		return this.driver.getLocaleInfo();
	}

	getLocalizedStrings(): Promise<ILocalizedStrings> {
		return this.driver.getLocalizedStrings();
	}

	getLogs(): Promise<ILogFile[]> {
		return this.driver.getLogs();
	}

	wait(millis: number): Promise<void> {
		return this.driver.wait(millis);
	}

	private async poll<T>(
		fn: () => Promise<T>,
		acceptFn: (result: T) => boolean,
		timeoutMessage: string,
		retryCount = 200,
		retryInterval = 100 // millis
	): Promise<T> {
		let trial = 1;
		let lastError: string = '';
		let lastResult: string | undefined;

		while (true) {
			if (trial > retryCount) {
				this.logger.log('Timeout!');
				this.logger.log(lastError);
				this.logger.log(`Timeout: ${timeoutMessage} after ${(retryCount * retryInterval) / 1000} seconds.`);

				throw new Error(`Timeout: ${timeoutMessage} after ${(retryCount * retryInterval) / 1000} seconds.${lastResult !== undefined ? ` Last result: ${lastResult}` : ''}`);
			}

			let result;
			try {
				result = await fn();
				if (acceptFn(result)) {
					return result;
				} else {
					lastResult = describePollResult(result);
					lastError = `Did not pass accept function, last result: ${lastResult}`;
				}
			} catch (e: any) {
				lastResult = undefined;
				lastError = Array.isArray(e.stack) ? e.stack.join(os.EOL) : e.stack;
			}

			await this.wait(retryInterval);
			trial++;
		}
	}
}

const MAX_POLL_RESULT_LENGTH = 500;

function describePollResult(result: unknown): string {
	let text: string;
	try {
		text = JSON.stringify(result) ?? String(result);
	} catch {
		text = String(result);
	}
	return text.length > MAX_POLL_RESULT_LENGTH ? `${text.slice(0, MAX_POLL_RESULT_LENGTH)}... (${text.length} characters)` : text;
}

export function findElement(element: IElement, fn: (element: IElement) => boolean): IElement | null {
	const queue = [element];

	while (queue.length > 0) {
		const element = queue.shift()!;

		if (fn(element)) {
			return element;
		}

		queue.push(...element.children);
	}

	return null;
}

export function findElements(element: IElement, fn: (element: IElement) => boolean): IElement[] {
	const result: IElement[] = [];
	const queue = [element];

	while (queue.length > 0) {
		const element = queue.shift()!;

		if (fn(element)) {
			result.push(element);
		}

		queue.push(...element.children);
	}

	return result;
}

// --- Start Positron ---
/**
 * Creates a minimal Code instance from a Playwright Page for use with POMs in secondary windows.
 * This is not a fully functional Code instance - only suitable for POM interactions that primarily
 * use code.driver.currentPage. Operations requiring the main process (like exit() or tracing) will not work.
 *
 * @param parentCode The parent Code instance to borrow configuration from
 * @param page The Playwright Page for the secondary window
 * @returns A minimal Code instance wrapping the given page
 */
export function createCodeFromPage(parentCode: Code, page: playwright.Page): Code {
	// Create a minimal PlaywrightDriver with the new page
	const minimalOptions: LaunchOptions = {
		workspacePath: '',
		logger: parentCode.logger,
		logsPath: '',
		crashesPath: '',
		quality: parentCode.quality,
		version: parentCode.version
	};

	const driver = new PlaywrightDriver(
		parentCode.electronApp!,  // Use parent's electron app
		page.context(),           // Get context from the page
		page,                     // The new page
		undefined,                // No server process
		page.waitForLoadState(),  // Simple load promise
		minimalOptions
	);

	// Create a minimal Code instance
	return new Code(
		driver,
		parentCode.logger,        // Reuse parent logger
		null,                     // No main process
		undefined,                // No safeToKill
		parentCode.quality,
		parentCode.version,
		parentCode.electronApp
	);
}
// --- End Positron ---
