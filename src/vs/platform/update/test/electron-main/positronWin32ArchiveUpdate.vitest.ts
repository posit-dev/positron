/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import { basename, join } from '../../../../base/common/path.js';
import { streamToBuffer, VSBuffer, VSBufferReadableStream } from '../../../../base/common/buffer.js';
import { Event } from '../../../../base/common/event.js';
import { newWriteableStream } from '../../../../base/common/stream.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { IFileService } from '../../../files/common/files.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { NullLogService } from '../../../log/common/log.js';
import { IMeteredConnectionService } from '../../../meteredConnection/common/meteredConnection.js';
import { INativeHostMainService } from '../../../native/electron-main/nativeHostMainService.js';
import { IProductService } from '../../../product/common/productService.js';
import { IRequestService } from '../../../request/common/request.js';
import { IStateService } from '../../../state/node/state.js';
import { IApplicationStorageMainService } from '../../../storage/electron-main/storageMainService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { IWindowsMainService } from '../../../windows/electron-main/windows.js';
import { hasKey } from '../../../../base/common/types.js';
import { stubInterface } from '../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../test/vitest/vitestUtils.js';
import { IUpdate, State, StateType, UpdateType } from '../../common/update.js';
import { Win32UpdateService } from '../../electron-main/updateService.win32.js';

// The `electron-main` imports pull in the real `electron` package, whose postinstall shim throws
// when the Electron binary is missing (as in the unit-test CI container). Nothing here reaches
// electron, so inert placeholders are enough. Matches the other `electron-main` vitest files.
vi.mock('electron', () => {
	const nodeEventEmitter = () => ({ on: () => { }, removeListener: () => { } });
	return {
		default: { app: nodeEventEmitter(), ipcMain: nodeEventEmitter() },
		app: nodeEventEmitter(),
		ipcMain: nodeEventEmitter(),
		powerMonitor: nodeEventEmitter(),
		screen: nodeEventEmitter(),
		session: {},
		webContents: { fromId: () => undefined },
		BrowserWindow: {},
		Menu: {},
		Notification: class { },
		clipboard: {},
		contentTracing: {},
		dialog: {},
		nativeImage: {},
		powerSaveBlocker: {},
		shell: {},
		systemPreferences: {},
	};
});

// With background updates on, the service stages an installer by spawning Inno Setup and watching
// its named mutexes. Both are faked so a test can decide when the installer exits or reports ready.
const installer = vi.hoisted(() => ({
	/** Called for each installer the service spawns, with the fake child it gets back. */
	onSpawn: (_child: EventEmitter, _packagePath: string) => { },
	/** The named mutexes currently held, e.g. `positron-ready` once an installer is staged. */
	activeMutexes: new Set<string>(),
}));

vi.mock('child_process', async importOriginal => {
	const original = await importOriginal<typeof import('child_process')>();
	const spawn = (packagePath: string) => {
		const child = Object.assign(new EventEmitter(), { pid: 1, exitCode: null });
		installer.onSpawn(child, packagePath);
		return child;
	};
	// Under happy-dom the source's named import of a Node built-in resolves through `default`.
	return { ...original, spawn, default: { ...original, spawn } };
});

vi.mock('@vscode/windows-mutex', () => ({
	isActive: (name: string) => installer.activeMutexes.has(name),
}));

/**
 * A zip install of Positron for Windows (the portable build, issue #3932) has no `target` in
 * product.json; only the installer's copy gets one. Its update check has to read the archive
 * feed, and it must only ever offer a download link: the feed advertises the next zip, which
 * is not an installer the update service can run.
 */
describe('Win32UpdateService for a zip install', () => {

	class TestWin32UpdateService extends Win32UpdateService {
		feedUrl(channel: string): string | undefined {
			return this.buildUpdateFeedUrl(channel);
		}

		/** Reports an update the way the regular check does, with `update.autoUpdate` on (its default). */
		reportUpdate(): void {
			this.enableAutoUpdate = true;
			this.updateAvailable({ version: '2026.12.0-1', url: 'https://cdn.example/Positron-win32-2026.12.0-1-x64.zip' });
		}
	}

	function createService(target: string | undefined): TestWin32UpdateService {
		return new TestWin32UpdateService(
			stubInterface<ILifecycleMainService>({
				// Never resolves, so `initialize()` stays out of these tests.
				when: () => new Promise<void>(() => { }),
				setRelaunchHandler: () => { },
			}),
			stubInterface<IConfigurationService>({}),
			stubInterface<ITelemetryService>({}),
			stubInterface<IEnvironmentMainService>({ isBuilt: true }),
			stubInterface<IRequestService>({}),
			new NullLogService(),
			stubInterface<IFileService>({}),
			stubInterface<INativeHostMainService>({}),
			stubInterface<IProductService>({ target, updateUrl: 'https://cdn.example/positron', win32MutexName: 'positron' }),
			stubInterface<IApplicationStorageMainService>({}),
			stubInterface<IMeteredConnectionService>({ onDidChangeIsConnectionMetered: Event.None }),
			stubInterface<IStateService>({}),
			stubInterface<IWindowsMainService>({}),
		);
	}

	ensureNoLeakedDisposables();

	it('reads the archive feed published next to the zip', () => {
		const service = createService(undefined);

		expect(service.feedUrl('releases')).toMatch(/^https:\/\/cdn\.example\/positron\/releases\/win\/(x86_64|arm64)\/releases\.json$/);

		service.dispose();
	});

	it('still reads the installer feed for its own target', () => {
		const service = createService('user');

		expect(service.feedUrl('releases')).toMatch(/\/win\/(x86_64|arm64)\/user-releases\.json$/);

		service.dispose();
	});

	it('offers the new zip as a download instead of staging it as an installer', () => {
		const service = createService(undefined);

		service.reportUpdate();

		// The feed carries no `productVersion`, and the workbench shows no notification without one.
		const state = service.state;
		expect({
			type: state.type,
			productVersion: state.type === StateType.AvailableForDownload ? state.update.productVersion : undefined,
		}).toEqual({ type: StateType.AvailableForDownload, productVersion: '2026.12.0-1' });

		service.dispose();
	});

	it('reports that Stage Pending Update from Feed URL cannot stage on a zip install', async () => {
		const service = createService(undefined);

		await expect(service._stageUpdateFromFeed('https://cdn.example/positron/dailies/win/x86_64/releases.json')).rejects.toThrow(/zip install/);

		service.dispose();
	});
});

/**
 * An overwrite round cancels the pending update and downloads a newer one. If that download fails
 * partway, the round must re-stage the pending installer rather than drop to Idle, and for that the
 * installer has to survive the cache cleanup that runs before the download starts.
 */
describe('Win32UpdateService overwrite round', () => {

	const PENDING_VERSION = '2026.12.0-1';
	const NEWER_VERSION = '2026.12.0-2';
	const FEED_URL = 'https://cdn.example/positron/dailies/win/x86_64/user-releases.json';
	const DOWNLOAD_URL = 'https://cdn.example/positron/PositronSetup-2026.12.0-2.exe';

	let cacheDir: string;

	class TestWin32UpdateService extends Win32UpdateService {
		override get cachePath(): Promise<string> {
			return Promise.resolve(cacheDir);
		}

		protected override getUpdateType(): UpdateType {
			return UpdateType.Setup;
		}

		/** The shortest wait the 1s-resolution scheduler allows, instead of an hour. */
		protected override get installerReadyTimeoutMs(): number {
			return 1000;
		}

		/** The real service reaches Ready through the download chain, which these tests stub out. */
		becomeReady(update: IUpdate): void {
			this.url = FEED_URL;
			this.setState(State.Ready(update, false, false));
		}
	}

	/**
	 * A download whose connection drops after the response started, like one cut off when the
	 * machine goes back to sleep.
	 */
	function failingDownload(): VSBufferReadableStream {
		const stream = newWriteableStream<VSBuffer>(chunks => VSBuffer.concat(chunks));
		stream.error(new Error('ECONNRESET'));
		stream.end();
		return stream;
	}

	/** A download that completes, so the round goes on to stage the new installer. */
	function successfulDownload(): VSBufferReadableStream {
		return newWriteableStreamFrom('newer installer');
	}

	function createService(options?: { backgroundUpdates?: boolean; download?: () => VSBufferReadableStream }): TestWin32UpdateService {
		const download = options?.download ?? failingDownload;
		return new TestWin32UpdateService(
			stubInterface<ILifecycleMainService>({
				// Never resolves, so `initialize()` stays out of these tests.
				when: () => new Promise<void>(() => { }),
				setRelaunchHandler: () => { },
			}),
			new TestConfigurationService({
				'update.mode': 'default',
				'update.positron.channel': 'dailies',
				'update.enableWindowsBackgroundUpdates': options?.backgroundUpdates ?? false,
			}),
			stubInterface<ITelemetryService>({ publicLog2: () => { } }),
			stubInterface<IEnvironmentMainService>({ isBuilt: true }),
			stubInterface<IRequestService>({
				request: async options => {
					if (options.url === DOWNLOAD_URL) {
						return { res: { headers: { 'content-length': '1000' } }, stream: download() };
					}
					return {
						res: { statusCode: 200, headers: {} },
						stream: newWriteableStreamFrom(JSON.stringify({ version: NEWER_VERSION, url: DOWNLOAD_URL })),
					};
				}
			}),
			new NullLogService(),
			stubInterface<IFileService>({
				// Drains the download the way the real service does, so a stream's error surfaces.
				writeFile: async (resource, content) => {
					const buffer = await streamToBuffer(content as VSBufferReadableStream);
					fs.writeFileSync(resource.fsPath, buffer.buffer);
					return stubInterface({});
				}
			}),
			stubInterface<INativeHostMainService>({}),
			stubInterface<IProductService>({ target: 'user', quality: 'dailies', version: '1.0.0', updateUrl: 'https://cdn.example/positron', win32MutexName: 'positron' }),
			stubInterface<IApplicationStorageMainService>({}),
			stubInterface<IMeteredConnectionService>({ isConnectionMetered: false, onDidChangeIsConnectionMetered: Event.None }),
			stubInterface<IStateService>({}),
			stubInterface<IWindowsMainService>({}),
		);
	}

	function newWriteableStreamFrom(text: string): VSBufferReadableStream {
		const stream = newWriteableStream<VSBuffer>(chunks => VSBuffer.concat(chunks));
		stream.end(VSBuffer.fromString(text));
		return stream;
	}

	ensureNoLeakedDisposables();

	beforeEach(() => {
		cacheDir = fs.mkdtempSync(join(os.tmpdir(), 'positron-win32-overwrite-'));
		installer.onSpawn = () => { };
		installer.activeMutexes.clear();
	});

	afterEach(() => {
		fs.rmSync(cacheDir, { recursive: true, force: true });
	});

	it('re-stages the pending installer when the newer download fails partway', async () => {
		fs.writeFileSync(join(cacheDir, `CodeSetup-dailies-${PENDING_VERSION}.exe`), 'pending installer');
		fs.writeFileSync(join(cacheDir, 'CodeSetup-dailies-2026.11.0-9.exe'), 'stale installer');

		const service = createService();
		service.becomeReady({ version: PENDING_VERSION, productVersion: PENDING_VERSION });

		const states: { type: StateType; version?: string }[] = [];
		const listener = service.onStateChange(state => states.push({ type: state.type, version: hasKey(state, { update: true }) ? state.update?.version : undefined }));

		await service.checkForUpdates(true);
		await vi.waitFor(() => expect(states.at(-1)?.type).toBe(StateType.Ready));

		expect({ states, cache: fs.readdirSync(cacheDir).sort() }).toEqual({
			states: [
				{ type: StateType.Overwriting, version: PENDING_VERSION },
				{ type: StateType.Downloading, version: NEWER_VERSION },
				{ type: StateType.Downloaded, version: PENDING_VERSION },
				{ type: StateType.Ready, version: PENDING_VERSION },
			],
			// The cleanup before the download still removes stale installers, but not the pending one.
			cache: [`CodeSetup-dailies-${PENDING_VERSION}.exe`],
		});

		listener.dispose();
		service.dispose();
	});
	it('re-stages the pending installer when the newer installer exits before it is ready', async () => {
		// Background updates (the default) stage the download by running Inno Setup, which can
		// fail or be cancelled after the download itself succeeded.
		fs.writeFileSync(join(cacheDir, `CodeSetup-dailies-${PENDING_VERSION}.exe`), 'pending installer');

		const spawned: string[] = [];
		installer.onSpawn = (child, packagePath) => {
			const version = basename(packagePath).replace(/^CodeSetup-dailies-|\.exe$/g, '');
			spawned.push(version);
			if (version === NEWER_VERSION) {
				setTimeout(() => child.emit('exit', 1), 0);
			} else {
				installer.activeMutexes.add('positron-ready');
			}
		};

		const service = createService({ backgroundUpdates: true, download: successfulDownload });
		service.becomeReady({ version: PENDING_VERSION, productVersion: PENDING_VERSION });

		const states: { type: StateType; version?: string }[] = [];
		const listener = service.onStateChange(state => states.push({ type: state.type, version: hasKey(state, { update: true }) ? state.update?.version : undefined }));

		await service.checkForUpdates(true);
		await vi.waitFor(() => expect(states.at(-1)?.type).toBe(StateType.Ready));

		expect({ states, spawned }).toEqual({
			states: [
				{ type: StateType.Overwriting, version: PENDING_VERSION },
				{ type: StateType.Downloading, version: NEWER_VERSION },
				{ type: StateType.Downloaded, version: NEWER_VERSION },
				{ type: StateType.Updating, version: NEWER_VERSION },
				{ type: StateType.Downloaded, version: PENDING_VERSION },
				{ type: StateType.Updating, version: PENDING_VERSION },
				{ type: StateType.Ready, version: PENDING_VERSION },
			],
			spawned: [NEWER_VERSION, PENDING_VERSION],
		});

		// The failed installer's poll was cancelled mid-sleep; let it wake and dispose its timers.
		await new Promise<void>(resolve => setTimeout(resolve, 600));
		listener.dispose();
		service.dispose();
	});

	it('stops the newer installer and re-stages the pending one when the newer installer never gets ready', async () => {
		fs.writeFileSync(join(cacheDir, `CodeSetup-dailies-${PENDING_VERSION}.exe`), 'pending installer');

		const spawned: string[] = [];
		let newerInstallerStopped = false;
		installer.onSpawn = (child, packagePath) => {
			const version = basename(packagePath).replace(/^CodeSetup-dailies-|\.exe$/g, '');
			spawned.push(version);
			if (version === NEWER_VERSION) {
				// Hangs until the service asks it to stop through the cancel file, as Inno does.
				const watch = setInterval(() => {
					if (fs.existsSync(join(cacheDir, 'cancel.flag'))) {
						clearInterval(watch);
						newerInstallerStopped = true;
						child.emit('exit', 1);
					}
				}, 50);
			} else {
				installer.activeMutexes.add('positron-ready');
			}
		};

		const service = createService({ backgroundUpdates: true, download: successfulDownload });
		service.becomeReady({ version: PENDING_VERSION, productVersion: PENDING_VERSION });

		const states: { type: StateType; version?: string }[] = [];
		const listener = service.onStateChange(state => states.push({ type: state.type, version: hasKey(state, { update: true }) ? state.update?.version : undefined }));

		await service.checkForUpdates(true);
		await vi.waitFor(() => expect(states.at(-1)?.type).toBe(StateType.Ready), { timeout: 5000 });

		expect({ states, spawned, newerInstallerStopped }).toEqual({
			states: [
				{ type: StateType.Overwriting, version: PENDING_VERSION },
				{ type: StateType.Downloading, version: NEWER_VERSION },
				{ type: StateType.Downloaded, version: NEWER_VERSION },
				{ type: StateType.Updating, version: NEWER_VERSION },
				{ type: StateType.Downloaded, version: PENDING_VERSION },
				{ type: StateType.Updating, version: PENDING_VERSION },
				{ type: StateType.Ready, version: PENDING_VERSION },
			],
			spawned: [NEWER_VERSION, PENDING_VERSION],
			newerInstallerStopped: true,
		});

		// Let the stopped poll wake from its sleep and dispose its timers.
		await new Promise<void>(resolve => setTimeout(resolve, 600));
		listener.dispose();
		service.dispose();
	});
});
