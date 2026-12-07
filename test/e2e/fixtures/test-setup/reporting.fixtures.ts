/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import path = require('path');
import archiver from 'archiver';
import * as playwright from '@playwright/test';
import { Application } from '../../infra';
import { isArtifactEnabled, isKeptForTest } from '../../infra/artifactSwitches.js';
import { secretValues } from '../../infra/appEnv.js';
import { WORKBENCH_OPENID_USER } from '../../pages/workbench/auth.page';
import { scrubDirectory, scrubZip } from '../../infra/secretScrub.js';

export interface AttachScreenshotsToReportOptions {
	app: Application;
	testInfo: playwright.TestInfo;
}

export interface AttachLogsToReportOptions {
	suiteId: string;
	logsPath: string;
	testInfo: playwright.TestInfo;
	/** Attach even for a test that passed on its first attempt. */
	always?: boolean;
}

export interface TracingOptions {
	app: Application;
	testInfo: playwright.TestInfo;
}

export interface AttachCrashDumpsToReportOptions {
	crashesPath: string;
	testInfo: playwright.TestInfo;
}

export function AttachScreenshotsToReportFixture() {
	return async (options: AttachScreenshotsToReportOptions, use: (arg0: void) => Promise<void>) => {
		const { app, testInfo } = options;
		let screenShotCounter = 1;
		const page = app.code.driver.currentPage;
		const screenshots: string[] = [];

		app.code.driver.takeScreenshot = async function (name: string) {
			const screenshotPath = testInfo.outputPath(`${screenShotCounter++}-${name}.png`);
			await page.screenshot({ path: screenshotPath });
			screenshots.push(screenshotPath);
		};

		const attachFailureScreenshot = async () => {
			if (testInfo.status === testInfo.expectedStatus) { return; }
			try {
				const screenshot = await page.screenshot();
				await testInfo.attach('on-test-fail', { body: screenshot, contentType: 'image/png' });
			} catch {
				// Page may not be available if app failed to start
			}
		};

		// Capture the failure screenshot the instant the test function throws, via the
		// same private callback hook Playwright's own built-in `screenshot:
		// 'only-on-failure'` uses internally. This fires before afterEach/afterAll hooks
		// and before fixture teardown, so it shows the state that caused the failure
		// rather than whatever teardown left behind. There's no public API for this
		// timing; if a future Playwright release removes the hook, fall back to
		// capturing at fixture teardown (the old, later timing) so failure screenshots
		// don't silently disappear.
		const onDidFinishTestFunctionCallbacks = (testInfo as unknown as {
			_onDidFinishTestFunctionCallbacks?: Set<() => unknown>;
		})._onDidFinishTestFunctionCallbacks;
		onDidFinishTestFunctionCallbacks?.add(attachFailureScreenshot);

		await use();

		if (!onDidFinishTestFunctionCallbacks) {
			await attachFailureScreenshot();
		}

		for (const screenshotPath of screenshots) {
			testInfo.attachments.push({ name: path.basename(screenshotPath), path: screenshotPath, contentType: 'image/png' });
		}
	};
}

export function AttachLogsToReportFixture() {
	return async (options: AttachLogsToReportOptions, use: (arg0: void) => Promise<void>) => {
		const { suiteId, logsPath, testInfo, always } = options;

		await use();

		if (!suiteId) { return; }
		if (!isArtifactEnabled('E2E_ATTACH_LOGS')) { return; }
		// The zip holds the whole spec's logs, so skip passing tests in CI.
		if (!always && !isKeptForTest(testInfo)) { return; }

		// The attachment is zipped now, before the worker-level scrub in the app fixture.
		await scrubDirectory(logsPath, secretValues(process.env));

		// For e2e-workbench, pull logs from Docker container
		const isWorkbenchProject = testInfo.project.name === 'e2e-workbench';
		if (isWorkbenchProject) {
			await attachDockerLogsToReport(logsPath, testInfo);
		} else {
			await attachLocalLogsToReport(logsPath, testInfo);
		}
	};
}

/**
 * Dumps already attached by this worker. `crashesPath` is per worker, so without
 * this every test after a crash re-attaches the same minidump.
 */
const attachedCrashDumps = new Set<string>();

/**
 * Attach any Electron minidump written during this test to the report, so a
 * native crash arrives with the failure.
 *
 * Deliberately does not wait for a dump: crashpad writes asynchronously, and
 * polling on every test to catch the rare late write would cost more than it
 * saves. A dump that lands after teardown stays in `.build/crashes` locally.
 */
export function AttachCrashDumpsToReportFixture() {
	return async (options: AttachCrashDumpsToReportOptions, use: (arg0: void) => Promise<void>) => {
		const { crashesPath, testInfo } = options;

		await use();

		if (!isArtifactEnabled('E2E_ATTACH_CRASH_DUMPS')) { return; }

		let dumps: string[];
		try {
			dumps = (await fs.promises.readdir(crashesPath, { recursive: true, withFileTypes: true }))
				.filter(entry => entry.isFile())
				.map(entry => path.join(entry.parentPath, entry.name))
				.filter(file => !attachedCrashDumps.has(file));
		} catch {
			// No crashes directory means no crash: the common case.
			return;
		}

		for (const dump of dumps) {
			attachedCrashDumps.add(dump);
			try {
				await testInfo.attach(`crash-dump-${path.basename(dump)}`, {
					path: dump,
					contentType: 'application/octet-stream',
				});
			} catch (err) {
				console.error(`Failed to attach crash dump ${dump}:`, err);
			}
		}
	};
}

/**
 * Attach logs from the local filesystem (non-Docker projects)
 */
async function attachLocalLogsToReport(logsPath: string, testInfo: playwright.TestInfo): Promise<void> {
	const zipPath = path.join(logsPath, 'logs.zip');
	const output = fs.createWriteStream(zipPath);
	const archive = archiver('zip', { zlib: { level: 9 } });

	archive.on('error', (err: Error) => {
		throw err;
	});

	archive.pipe(output);

	// add all log files to the archive
	archive.glob('**/*', { cwd: logsPath, ignore: ['logs.zip'] });

	// wait for the archive to finalize and the output stream to close
	await new Promise((resolve, reject) => {
		output.on('close', () => resolve(undefined));
		output.on('error', reject);
		archive.finalize();
	});

	// attach the zipped file to the report
	await testInfo.attach(`logs-${path.basename(testInfo.file)}.zip`, {
		path: zipPath,
		contentType: 'application/zip',
	});

	// remove the logs.zip file
	try {
		await fs.promises.unlink(zipPath);
	} catch (err) {
		console.error(`Failed to remove ${zipPath}:`, err);
	}
}

/**
 * Pull logs from Docker container, attach to report, and clean up container logs
 */
async function attachDockerLogsToReport(logsPath: string, testInfo: playwright.TestInfo): Promise<void> {
	const { exec } = require('child_process');
	const { promisify } = require('util');
	const execP = promisify(exec);

	const containerName = 'test';
	const tempLogsDir = path.join(logsPath, 'docker-logs');
	const zipPath = path.join(logsPath, 'logs.zip');
	// Most shards run the session as user1; the Azure shard runs it as the JIT
	// user positron.service, so its Positron logs live under that home instead.
	const containerLogDirs = [
		{ source: '/home/user1/.local/state/positron/logs', dest: tempLogsDir },
		{ source: `/home/${WORKBENCH_OPENID_USER}/.local/state/positron/logs`, dest: path.join(tempLogsDir, WORKBENCH_OPENID_USER) },
	];

	try {
		// Create temporary directory to store copied logs
		await fs.promises.mkdir(tempLogsDir, { recursive: true });

		// Copy logs from container to local temp directory
		// Using tar to handle file permissions and nested directories properly
		let hasDockerLogs = false;
		for (const { source, dest } of containerLogDirs) {
			try {
				await execP(`docker exec ${containerName} test -d ${source}`);
			} catch {
				continue;
			}
			try {
				await fs.promises.mkdir(dest, { recursive: true });
				await execP(`docker exec ${containerName} tar -C ${source} -cf - . | tar -C ${dest} -xf -`, {
					maxBuffer: 1024 * 1024 * 50, // 50 MB buffer for logs
				});
				hasDockerLogs = true;
			} catch (err: any) {
				console.warn(`Failed to copy logs from Docker container (${source}): ${err.message}`);
			}
		}

		// Check if we got any files from Docker
		const dockerFiles = hasDockerLogs ? await fs.promises.readdir(tempLogsDir) : [];
		if (dockerFiles.length === 0) {
			console.log('No logs found in Docker container');
		}

		// Check if local test logs exist (these are always local, not in Docker)
		let hasLocalLogs = false;
		try {
			const localLogStats = await fs.promises.stat(logsPath);
			if (localLogStats.isDirectory()) {
				const localFiles = await fs.promises.readdir(logsPath);
				hasLocalLogs = localFiles.some(f => f !== 'docker-logs' && f !== 'logs.zip');
			}
		} catch (err: any) {
			console.warn(`Failed to check local logs: ${err.message}`);
		}

		// If we have neither Docker logs nor local logs, nothing to attach
		if (dockerFiles.length === 0 && !hasLocalLogs) {
			console.log('No logs to attach');
			return;
		}

		await scrubDirectory(tempLogsDir, secretValues(process.env));

		// Create zip archive from both Docker logs and local test logs
		const output = fs.createWriteStream(zipPath);
		const archive = archiver('zip', { zlib: { level: 9 } });

		archive.on('error', (err: Error) => {
			throw err;
		});

		archive.pipe(output);

		// Add Docker logs to the archive (from temp directory)
		if (dockerFiles.length > 0) {
			archive.glob('**/*', { cwd: tempLogsDir, ignore: ['logs.zip'] });
		}

		// Add local test logs to the archive (from logsPath)
		if (hasLocalLogs) {
			archive.glob('**/*', { cwd: logsPath, ignore: ['logs.zip', 'docker-logs', 'docker-logs/**'] });
		}

		// Wait for the archive to finalize and the output stream to close
		await new Promise((resolve, reject) => {
			output.on('close', () => resolve(undefined));
			output.on('error', reject);
			archive.finalize();
		});

		// Attach the zipped file to the report
		await testInfo.attach(`logs-${path.basename(testInfo.file)}.zip`, {
			path: zipPath,
			contentType: 'application/zip',
		});

		// NOTE: We do NOT clean up container logs here because:
		// - The app runs at worker scope (one instance per test file)
		// - If we delete logs after test 1, the app won't recreate them for test 2+
		// - Logs are cleaned up once at worker teardown in _test.setup.ts
	} catch (err: any) {
		console.error(`Failed to process Docker logs: ${err.message}`);
	} finally {
		// Clean up local temporary files
		try {
			await fs.promises.rm(tempLogsDir, { recursive: true, force: true });
		} catch (err) {
			console.error(`Failed to remove temporary logs directory: ${err}`);
		}

		try {
			await fs.promises.unlink(zipPath);
		} catch (err) {
			// Ignore - zip file may not exist
		}
	}
}

/**
 * Whether we manage Playwright tracing ourselves via per-test chunks (Positron
 * desktop runs and all command-line runs), as opposed to letting Playwright's
 * built-in tracing handle it (browser-based runs in UI mode or the VS Code
 * extension). The continuous recording is started once per worker when the app
 * context is created; we slice it into per-test chunks (see `TracingFixture`).
 */
export function shouldUseCustomTracing(project: playwright.FullProject): boolean {
	const isCommandLineRun = !!process.env.npm_execpath && !(process.env.PW_UI_MODE === 'true');
	// Use Playwright's built-in tracing only for browser-based runs (extension, UI mode).
	return !(project.use.browserName && !isCommandLineRun);
}

export function TracingFixture() {
	return async (options: TracingOptions, use: (arg0: Application) => Promise<void>) => {
		const { app, testInfo } = options;

		if (!shouldUseCustomTracing(testInfo.project)) {
			// Playwright's built-in tracing manages the trace for this run.
			await use(app);
			return;
		}

		if (!isArtifactEnabled('E2E_TRACES')) {
			// Traces are off: no chunks, no trace attachment.
			await use(app);
			return;
		}

		// Ensure a chunk is recording for this test. This fixture is an auto fixture,
		// so it sets up before the test's request fixtures (`python`, `r`, ...) and
		// `beforeEach` hooks -- their activity is captured. For the first test in the
		// worker this is a no-op: the driver already opened the "startup" chunk at
		// context creation, so that chunk (covering app startup and `beforeAll`) is
		// reused and exported as the first test's trace. We deliberately open here at
		// setup rather than re-opening in teardown: a test that leaves a blocking
		// native dialog (e.g. the PDF print preview) would hang startTracing() in
		// teardown. The try/finally still ensures we export even when `use()` rejects.
		await app.startTracing(testInfo.titlePath.join(' › '));
		try {
			await use(app);
		} finally {
			const title = path.basename(`_trace`); // do NOT use title of 'trace' - conflicts with the default trace

			// With traces on (E2E_TRACES; off by default in CI): keep the trace locally, and in CI only for failures, retries, or PW_TRACE=on.
			// Otherwise close the chunk without writing it: exporting the zip costs ~1.5s per test.
			const isCI = process.env.CI === 'true';
			if (!isCI || testInfo.status !== testInfo.expectedStatus || testInfo.retry || process.env.PW_TRACE === 'on') {
				const tracePath = testInfo.outputPath(`${title}.zip`);
				await app.stopTracing(title, true, tracePath);
				try {
					await scrubZip(tracePath, secretValues(process.env));
					testInfo.attachments.push({ name: 'trace', path: tracePath, contentType: 'application/zip' });
				} catch (e) {
					// Never attach a trace that may still hold a typed secret.
					console.error(`Dropped trace ${tracePath}: scrub failed: ${e}`);
					await fs.promises.rm(tracePath, { force: true });
				}
			} else {
				await app.stopTracing(title, false);
			}
		}
	};
}
