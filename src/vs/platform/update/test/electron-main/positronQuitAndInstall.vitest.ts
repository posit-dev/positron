/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../log/common/log.js';
import { ILifecycleMainService } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { IRequestService } from '../../../request/common/request.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { IApplicationStorageMainService } from '../../../storage/electron-main/storageMainService.js';
import { Event } from '../../../../base/common/event.js';
import { IMeteredConnectionService } from '../../../meteredConnection/common/meteredConnection.js';
import { IProductService } from '../../../product/common/productService.js';
import { INativeHostMainService } from '../../../native/electron-main/nativeHostMainService.js';
import { IStateService } from '../../../state/node/state.js';
import { hasKey } from '../../../../base/common/types.js';
import { stubInterface } from '../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../test/vitest/vitestUtils.js';
import { AbstractUpdateService } from '../../electron-main/abstractUpdateService.js';
import { IUpdate, State, StateType, UpdateType } from '../../common/update.js';

// The interfaces above come from `electron-main` files whose import chain pulls in the real
// `electron` package, and requiring that package runs a postinstall shim that downloads the
// Electron binary (and throws when it cannot). The unit-test CI container has no binary and no
// download, so without this mock the whole file fails to load there. Nothing in these tests
// reaches electron -- every collaborator is a stub -- so inert placeholders are enough. Match
// the other `electron-main` vitest files and keep the mock.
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

/**
 * The Windows installer reads the update flag file as soon as the app mutex clears, and that mutex
 * is released during `onWillShutdown`, i.e. before `lifecycleMainService.quit()` resolves. So
 * `prepareForQuitAndInstall()` has to run before the quit, not after it. These tests pin that
 * ordering, which is easy to lose in an upstream merge.
 */
describe('AbstractUpdateService quit-and-install hooks', () => {

	/** Records the order of the interesting calls so a test can assert on the whole sequence. */
	let calls: string[];
	/** Whether the fake lifecycle service reports the quit as vetoed. */
	let veto: boolean;

	class TestUpdateService extends AbstractUpdateService {
		protected override doCheckForUpdates(): void { }
		protected override buildUpdateFeedUrl(): string | undefined { return undefined; }

		protected override async prepareForQuitAndInstall(): Promise<void> {
			// Yield before recording, so that these tests pin *completion* before the quit rather
			// than merely the call order. Without this, dropping the `await` in `quitAndInstall()`
			// would reintroduce the race the hook exists to prevent and the tests would stay green.
			// Do not simplify this away.
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			calls.push('prepare');
		}

		protected override async undoPrepareForQuitAndInstall(): Promise<void> {
			calls.push('undo');
		}

		protected override doQuitAndInstall(): void {
			calls.push('doQuitAndInstall');
		}

		/** The real service reaches Ready through the download/apply chain, which needs a network. */
		becomeReady(): void {
			this.setState(State.Ready({ version: '2026.09.0-1' }, false, false));
		}
	}

	function createService(): TestUpdateService {
		const lifecycleMainService = stubInterface<ILifecycleMainService>({
			// Never resolves, so `initialize()` stays out of these tests.
			when: () => new Promise<void>(() => { }),
			quit: async () => {
				calls.push('quit');
				return veto;
			}
		});

		return new TestUpdateService(
			lifecycleMainService,
			stubInterface<IConfigurationService>({}),
			stubInterface<IEnvironmentMainService>({}),
			stubInterface<IRequestService>({}),
			new NullLogService(),
			stubInterface<ITelemetryService>({}),
			stubInterface<IApplicationStorageMainService>({}),
			stubInterface<IMeteredConnectionService>({ onDidChangeIsConnectionMetered: Event.None }),
			stubInterface<IProductService>({}),
			stubInterface<INativeHostMainService>({}),
			stubInterface<IStateService>({}),
			false /* supportsUpdateOverwrite */
		);
	}

	// Must be at describe scope: the helper registers its own beforeEach/afterEach, so calling it
	// from inside a running beforeEach registers them too late to have any effect.
	ensureNoLeakedDisposables();

	beforeEach(() => {
		calls = [];
		veto = false;
	});

	it('prepares for the install before the shutdown starts', async () => {
		const service = createService();
		service.becomeReady();

		await service.quitAndInstall();
		await vi.waitFor(() => expect(calls).toContain('doQuitAndInstall'));

		expect(calls).toEqual(['prepare', 'quit', 'doQuitAndInstall']);
		service.dispose();
	});

	it('undoes the preparation and restores Ready when the quit is vetoed', async () => {
		veto = true;
		const service = createService();
		service.becomeReady();

		await service.quitAndInstall();
		await vi.waitFor(() => expect(calls).toContain('undo'));

		expect(calls).toEqual(['prepare', 'quit', 'undo']);
		expect(service.state.type).toBe(StateType.Ready);
		service.dispose();
	});

	it('does nothing at all when there is no update ready', async () => {
		const service = createService();

		await service.quitAndInstall();

		expect(calls).toEqual([]);
		service.dispose();
	});
});

/**
 * The overwrite flow is what makes "Restart to Update" install the version that is latest *at
 * restart time* (posit-dev/positron#8284): `quitAndInstall()` re-checks the feed against the
 * pending update, and when something newer exists it cancels the pending update, re-downloads,
 * and postpones the quit. These tests pin that decision logic; the platform download pipelines
 * are exercised manually.
 */
describe('AbstractUpdateService overwrite updates', () => {

	const PENDING_VERSION = '2026.09.0-1';

	/** Records the order of the interesting calls so a test can assert on the whole sequence. */
	let calls: string[];
	/** The version the fake release feed advertises. */
	let feedVersion: string;
	/** When true, `cancelPendingUpdate()` throws, simulating an installer that cannot be torn down. */
	let cancelFails: boolean;
	/** Whether the fake connection reports itself as metered. */
	let metered: boolean;
	/** How long a pending update waits before re-checking the feed; kept long unless a test wants it. */
	let overwriteCheckIntervalMs: number;
	/** The versions handed to the platform installer, in order. */
	let installed: (string | undefined)[];
	/** Whether the fake lifecycle service reports the quit as vetoed. */
	let vetoQuit: boolean;
	/** How many more feed requests fail, as they do while the network is still down after a wake. */
	let feedFailures: number;
	/** How many feed requests were made. */
	let feedRequests: number;

	class TestUpdateService extends AbstractUpdateService {
		protected override doCheckForUpdates(_explicit: boolean, pendingCommit?: string): void {
			calls.push(`doCheckForUpdates(${pendingCommit})`);
		}

		protected override get overwriteCheckIntervalMs(): number {
			return overwriteCheckIntervalMs;
		}

		protected override buildUpdateFeedUrl(): string | undefined { return undefined; }

		protected override doQuitAndInstall(): void {
			calls.push('doQuitAndInstall');
			// The platform installs whatever the *current* state carries, which is the whole point
			// of the overwrite flow, so record it rather than the version that was first pending.
			installed.push(this.state.type === StateType.Restarting ? this.state.update.version : undefined);
		}

		protected override async cancelPendingUpdate(): Promise<void> {
			calls.push('cancelPendingUpdate');
			if (cancelFails) {
				throw new Error('another instance is still running setup');
			}
		}

		/** Points `isLatestVersion()` at the fake feed without running `initialize()`. */
		setFeed(): void {
			this.url = 'https://positron.example.com/releases.json';
		}

		/** The real service reaches Ready through the download/apply chain, which needs a network. */
		becomeReady(update: string | IUpdate = PENDING_VERSION): void {
			this.setFeed();
			this.setState(State.Ready(typeof update === 'string' ? { version: update } : update, false, false));
		}

		/** Leaving Ready, e.g. because updates were disabled after the update was staged. */
		backToIdle(): void {
			this.setState(State.Idle(UpdateType.Archive));
		}

		/** The platform pipeline has started downloading `version`, as it does once the feed check passes. */
		startDownload(version: string, overwrite = true): void {
			this.setState(State.Downloading({ version }, false, overwrite));
		}

		/** The platform pipeline has finished downloading `version` but not yet staged it. */
		finishDownload(version: string): void {
			this.setState(State.Downloaded({ version }, false, true));
		}

		/** What macOS does when it hands the round to Squirrel, which deletes the staged update. */
		discardPending(): void {
			this.markOverwrittenUpdateDiscarded();
		}

		/** The platform pipeline failed. Mirrors how both platforms handle a failed check or download. */
		failDownload(): void {
			if (!this.handleFailedOverwrite('the test download failed')) {
				this.setState(State.Idle(UpdateType.Archive, 'the test download failed'));
			}
		}
	}

	/** The state type plus the version it carries, so one assertion pins both. */
	function stateSummary(service: TestUpdateService): { type: StateType; version?: string } {
		const state = service.state;
		return { type: state.type, version: hasKey(state, { update: true }) ? state.update?.version : undefined };
	}

	function createService(options?: { updateMode?: string; positronVersion?: string; positronBuildNumber?: number }): TestUpdateService {
		const lifecycleMainService = stubInterface<ILifecycleMainService>({
			// Never resolves, so `initialize()` stays out of these tests.
			when: () => new Promise<void>(() => { }),
			quit: async () => {
				calls.push('quit');
				return vetoQuit;
			}
		});

		const requestService = stubInterface<IRequestService>({
			request: async () => {
				feedRequests++;
				if (feedFailures > 0) {
					feedFailures--;
					throw new Error('ENETDOWN');
				}
				return {
					res: { statusCode: 200, headers: {} },
					stream: bufferToStream(VSBuffer.fromString(JSON.stringify({
						version: feedVersion,
						url: 'https://positron.example.com/download'
					})))
				};
			}
		});

		return new TestUpdateService(
			lifecycleMainService,
			new TestConfigurationService({ 'update.mode': options?.updateMode ?? 'default' }),
			stubInterface<IEnvironmentMainService>({}),
			requestService,
			new NullLogService(),
			stubInterface<ITelemetryService>({}),
			stubInterface<IApplicationStorageMainService>({}),
			stubInterface<IMeteredConnectionService>({
				// A getter, so a test can flip `metered` after the service is built.
				get isConnectionMetered() { return metered; },
				onDidChangeIsConnectionMetered: Event.None,
			}),
			stubInterface<IProductService>({
				positronVersion: options?.positronVersion ?? '2026.09.0',
				positronBuildNumber: options?.positronBuildNumber ?? 1
			}),
			stubInterface<INativeHostMainService>({}),
			// The retry after a failed overwrite runs a real check, which reads the stored languages.
			stubInterface<IStateService>({ getItem: () => undefined }),
			true /* supportsUpdateOverwrite */
		);
	}

	ensureNoLeakedDisposables();

	beforeEach(() => {
		calls = [];
		feedVersion = PENDING_VERSION;
		cancelFails = false;
		metered = false;
		// Long enough that the interval never fires unless a test shortens it.
		overwriteCheckIntervalMs = 60 * 60 * 1000;
		installed = [];
		vetoQuit = false;
		feedFailures = 0;
		feedRequests = 0;
	});

	describe('quitAndInstall', () => {

		it('postpones the quit and restarts the update machinery when a newer version exists', async () => {
			feedVersion = '2026.09.0-2';
			const service = createService();
			service.becomeReady();

			await service.quitAndInstall();

			expect(calls).toEqual(['cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`]);
			expect(service.state.type).toBe(StateType.Overwriting);
			service.dispose();
		});

		it('proceeds with the restart when the pending update is still the latest', async () => {
			const service = createService();
			service.becomeReady();

			await service.quitAndInstall();
			await vi.waitFor(() => expect(calls).toContain('doQuitAndInstall'));

			expect(calls).toEqual(['quit', 'doQuitAndInstall']);
			service.dispose();
		});

		it('only checks for an overwrite once, so the second restart request goes through', async () => {
			feedVersion = '2026.09.0-2';
			const service = createService();
			service.becomeReady();

			// First click: postponed while the newer version is fetched.
			await service.quitAndInstall();
			expect(calls).toContain(`doCheckForUpdates(${PENDING_VERSION})`);

			// The newer version reaches Ready; second click must restart, not re-check.
			calls = [];
			service.becomeReady();
			await service.quitAndInstall();
			await vi.waitFor(() => expect(calls).toContain('doQuitAndInstall'));

			expect(calls).toEqual(['quit', 'doQuitAndInstall']);
			service.dispose();
		});

		it('re-checks on the next restart request after a vetoed quit', async () => {
			// A veto leaves the user in the session after they had already accepted the restart, so
			// the once-per-quit guard has to reset. Otherwise a build published during that window
			// installs stale, which is the bug this whole flow exists to prevent.
			vetoQuit = true;
			const service = createService();
			service.becomeReady();

			// First click: the feed still advertises the pending version, so the quit goes ahead
			// and is then vetoed.
			await service.quitAndInstall();
			await vi.waitFor(() => expect(service.state.type).toBe(StateType.Ready));
			expect(calls).toEqual(['quit']);

			// A newer build ships while the user stays in the vetoed session.
			calls = [];
			feedVersion = '2026.09.0-2';
			await service.quitAndInstall();

			expect(calls).toEqual(['cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`]);
			expect(service.state.type).toBe(StateType.Overwriting);
			service.dispose();
		});

		it('installs the version from the overwrite check, not the one that was first pending', async () => {
			// The point of the whole flow: a build that shipped while the update sat pending is the
			// one that gets installed.
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			const service = createService();
			service.becomeReady();

			// First restart request: postponed while the newer version is fetched.
			await service.quitAndInstall();
			expect(service.state.type).toBe(StateType.Overwriting);

			// The platform download pipeline lands the newer version in Ready.
			service.becomeReady(NEWER_VERSION);

			await service.quitAndInstall();
			await vi.waitFor(() => expect(calls).toContain('doQuitAndInstall'));

			expect(installed).toEqual([NEWER_VERSION]);
			service.dispose();
		});

		it('still overwrites on a metered connection, because the restart is an explicit action', async () => {
			// Upstream defers the *automatic* overwrite check on a metered connection, but a user
			// asking to restart is explicit and must still land on the latest version.
			feedVersion = '2026.09.0-2';
			metered = true;
			const service = createService();
			service.becomeReady();

			await service.quitAndInstall();

			expect(calls).toEqual(['cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`]);
			expect(service.state.type).toBe(StateType.Overwriting);
			service.dispose();
		});

		it('compares against the product version when the pending update has no version', async () => {
			// On macOS, Electron's `update-downloaded` event maps the feed's release *notes* to
			// `version`. Positron's feed has none, so a pending update can arrive with an empty
			// version and only the product version set; the overwrite check must still run.
			feedVersion = '2026.09.0-2';
			const service = createService();
			service.becomeReady({ version: '', productVersion: PENDING_VERSION });

			await service.quitAndInstall();

			expect(calls).toEqual(['cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`]);
			expect(service.state.type).toBe(StateType.Overwriting);
			service.dispose();
		});

		it('restarts into the pending update when there is no version at all to compare', async () => {
			feedVersion = '2026.09.0-2';
			const service = createService();
			service.becomeReady({ version: '' });

			await service.quitAndInstall();
			await vi.waitFor(() => expect(calls).toContain('doQuitAndInstall'));

			// Nothing to compare, so no overwrite; the restart itself must still go through.
			expect(calls).toEqual(['quit', 'doQuitAndInstall']);
			service.dispose();
		});

		it('proceeds with the restart of the pending update when the cancel fails', async () => {
			feedVersion = '2026.09.0-2';
			cancelFails = true;
			const service = createService();
			service.becomeReady();

			await service.quitAndInstall();
			await vi.waitFor(() => expect(calls).toContain('doQuitAndInstall'));

			expect(calls).toEqual(['cancelPendingUpdate', 'quit', 'doQuitAndInstall']);
			service.dispose();
		});
	});

	describe('automatic overwrite checks', () => {

		// A pending update can sit in Ready for hours while a newer build ships, so the service
		// re-checks the feed on an interval rather than waiting for the user to hit restart.

		it('starts an overwrite when a newer version ships while an update is pending', async () => {
			feedVersion = '2026.09.0-2';
			overwriteCheckIntervalMs = 5;
			const service = createService();
			service.becomeReady();

			await vi.waitFor(() => expect(service.state.type).toBe(StateType.Overwriting));

			expect(calls).toEqual(['cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`]);
			service.dispose();
		});

		it('leaves the pending update alone while the feed still advertises it', async () => {
			overwriteCheckIntervalMs = 5;
			const service = createService();
			service.becomeReady();

			// Several intervals' worth, so a check that wrongly fired has time to show up.
			await new Promise<void>(resolve => setTimeout(resolve, 50));

			expect(calls).toEqual([]);
			expect(service.state.type).toBe(StateType.Ready);
			service.dispose();
		});

		it('defers the check on a metered connection, so no background download starts', async () => {
			// Unlike the restart, which is explicit, this check is automatic: on a metered
			// connection it must not spend the user's data re-downloading the update.
			feedVersion = '2026.09.0-2';
			metered = true;
			overwriteCheckIntervalMs = 5;
			const service = createService();
			service.becomeReady();

			await new Promise<void>(resolve => setTimeout(resolve, 50));

			expect(calls).toEqual([]);
			expect(service.state.type).toBe(StateType.Ready);
			service.dispose();
		});

		// A newer build ships while an update is pending, the re-check starts downloading it, and
		// the download fails partway, e.g. because the machine went back to sleep two seconds into
		// a dark wake. Where the platform keeps the staged update (win32), the menu must keep
		// offering it.

		it('keeps the pending update when the overwrite download fails after it starts', async () => {
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			overwriteCheckIntervalMs = 5;
			const service = createService();
			service.becomeReady();
			await vi.waitFor(() => expect(service.state.type).toBe(StateType.Overwriting));

			service.startDownload(NEWER_VERSION);
			service.failDownload();

			// The pending update, not the one that failed to download.
			expect(stateSummary(service)).toEqual({ type: StateType.Ready, version: PENDING_VERSION });

			// Back in Ready, the re-check is armed again, so the next wake retries the newer build.
			await vi.waitFor(() => expect(service.state.type).toBe(StateType.Overwriting));
			expect(calls).toEqual([
				'cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`,
				'cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`,
			]);
			service.dispose();
		});

		it('keeps the pending update when the overwrite fails after downloading but before staging', async () => {
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			const service = createService();
			service.becomeReady();
			await service.checkForUpdates(true);
			expect(service.state.type).toBe(StateType.Overwriting);

			service.startDownload(NEWER_VERSION);
			service.finishDownload(NEWER_VERSION);
			service.failDownload();

			expect(stateSummary(service)).toEqual({ type: StateType.Ready, version: PENDING_VERSION });
			service.dispose();
		});

		// A newer build that always fails to download (a feed checksum that does not match the
		// file, a proxy that resets large downloads) would otherwise be downloaded again every
		// interval for the rest of the session.

		it('stops re-checking every interval after the newer build fails to download three times', async () => {
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			overwriteCheckIntervalMs = 5;
			const service = createService();
			service.becomeReady();

			for (let round = 0; round < 3; round++) {
				await vi.waitFor(() => expect(service.state.type).toBe(StateType.Overwriting));
				service.startDownload(NEWER_VERSION);
				service.failDownload();
			}

			// Long enough for several intervals: no fourth round starts on its own.
			await new Promise<void>(resolve => setTimeout(resolve, 50));
			expect({ rounds: calls.filter(call => call === 'cancelPendingUpdate').length, state: stateSummary(service) })
				.toEqual({ rounds: 3, state: { type: StateType.Ready, version: PENDING_VERSION } });

			// "Check for Updates" still tries the newer build.
			await service.checkForUpdates(true);
			expect(service.state.type).toBe(StateType.Overwriting);
			service.dispose();
		});

		it('keeps re-checking every interval when only the feed check fails', async () => {
			// A failed feed check costs one small request; it is what a dark wake looks like.
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			overwriteCheckIntervalMs = 5;
			const service = createService();
			service.becomeReady();

			for (let round = 0; round < 3; round++) {
				await vi.waitFor(() => expect(service.state.type).toBe(StateType.Overwriting));
				service.failDownload();
			}

			await vi.waitFor(() => expect(service.state.type).toBe(StateType.Overwriting));
			service.dispose();
		});

		// On macOS the staged update is gone once the round reaches Squirrel, which prunes it before
		// requesting the feed. Offering it again would put "Restart to Update" in the menu for an
		// update that cannot install, so the round ends in Idle and checks again soon instead.

		it('goes to Idle and checks again when the platform already discarded the pending update', async () => {
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			const service = createService();
			service.becomeReady();
			await service.checkForUpdates(true);
			expect(service.state.type).toBe(StateType.Overwriting);

			service.discardPending();
			service.startDownload(NEWER_VERSION);
			overwriteCheckIntervalMs = 5;
			service.failDownload();

			expect(stateSummary(service)).toEqual({ type: StateType.Idle, version: undefined });

			// The retry finds the newer build after the overwrite interval, not hours later.
			await vi.waitFor(() => expect(stateSummary(service)).toEqual({ type: StateType.AvailableForDownload, version: NEWER_VERSION }));
			service.dispose();
		});

		it('keeps checking again while the retries also fail, until one finds the update', async () => {
			// The network is still down when the first retries run, e.g. right after the next wake.
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			const service = createService({ updateMode: 'manual' });
			service.becomeReady();
			await service.checkForUpdates(true);

			service.discardPending();
			service.startDownload(NEWER_VERSION);
			overwriteCheckIntervalMs = 5;
			feedFailures = 3;
			service.failDownload();

			await vi.waitFor(() => expect(stateSummary(service)).toEqual({ type: StateType.AvailableForDownload, version: NEWER_VERSION }));
			// The overwrite round's own feed check, three failed retries, and the one that worked.
			expect(feedRequests).toBe(5);
			service.dispose();
		});

		it('stops checking again after the retry limit', async () => {
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			const service = createService({ updateMode: 'manual' });
			service.becomeReady();
			await service.checkForUpdates(true);

			service.discardPending();
			service.startDownload(NEWER_VERSION);
			overwriteCheckIntervalMs = 1;
			feedFailures = Number.MAX_SAFE_INTEGER;
			service.failDownload();

			// The overwrite round's own feed check plus twelve retries, and then no more.
			await vi.waitFor(() => expect(feedRequests).toBe(13));
			await new Promise<void>(resolve => setTimeout(resolve, 50));
			expect({ feedRequests, state: stateSummary(service) }).toEqual({ feedRequests: 13, state: { type: StateType.Idle, version: undefined } });
			service.dispose();
		});

		it('still goes to Idle when an ordinary download fails', async () => {
			// No update was pending, so there is nothing to fall back to.
			const service = createService();
			service.setFeed();

			service.startDownload('2026.09.0-2', false);
			service.failDownload();

			expect(stateSummary(service)).toEqual({ type: StateType.Idle, version: undefined });
			service.dispose();
		});

		it('does not bring back the replaced update once an overwrite has succeeded', async () => {
			const NEWER_VERSION = '2026.09.0-2';
			feedVersion = NEWER_VERSION;
			const service = createService();
			service.becomeReady();
			await service.checkForUpdates(true);

			// The overwrite round stages the newer build.
			service.startDownload(NEWER_VERSION);
			service.becomeReady(NEWER_VERSION);

			// A later, unrelated download fails: the update replaced above is long gone.
			service.startDownload('2026.09.0-3', false);
			service.failDownload();

			expect(stateSummary(service)).toEqual({ type: StateType.Idle, version: undefined });
			service.dispose();
		});

		it('stops checking once the pending update is gone', async () => {
			feedVersion = '2026.09.0-2';
			overwriteCheckIntervalMs = 5;
			const service = createService();
			service.becomeReady();
			service.backToIdle();

			await new Promise<void>(resolve => setTimeout(resolve, 50));

			expect(calls).toEqual([]);
			service.dispose();
		});
	});

	describe('checkForUpdates while an update is pending', () => {

		// Nothing newer can be found for the *installed* version once an update is pending, so the
		// regular check is routed to the overwrite re-check instead of silently doing nothing.

		it('re-checks the feed for a build newer than the pending update', async () => {
			feedVersion = '2026.09.0-2';
			const service = createService();
			service.becomeReady();

			await service.checkForUpdates(true);

			expect(calls).toEqual(['cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`]);
			expect(service.state.type).toBe(StateType.Overwriting);
			service.dispose();
		});

		it('leaves the pending update alone when the feed still advertises it', async () => {
			const service = createService();
			service.becomeReady();

			await service.checkForUpdates(true);

			expect(calls).toEqual([]);
			expect(service.state.type).toBe(StateType.Ready);
			service.dispose();
		});

		it('defers a scheduled check on a metered connection but not an explicit one', async () => {
			feedVersion = '2026.09.0-2';
			metered = true;
			const service = createService();
			service.becomeReady();

			await service.checkForUpdates(false);
			expect(calls).toEqual([]);
			expect(service.state.type).toBe(StateType.Ready);

			await service.checkForUpdates(true);
			expect(calls).toEqual(['cancelPendingUpdate', `doCheckForUpdates(${PENDING_VERSION})`]);
			service.dispose();
		});
	});

	describe('isLatestVersion', () => {

		it('reports not latest when the feed is newer than the given version', async () => {
			feedVersion = '2026.09.0-2';
			const service = createService();
			service.setFeed();

			expect(await service.isLatestVersion(PENDING_VERSION)).toBe(false);
			service.dispose();
		});

		it('reports latest when the feed matches the given version', async () => {
			const service = createService();
			service.setFeed();

			expect(await service.isLatestVersion(PENDING_VERSION)).toBe(true);
			service.dispose();
		});

		it('reports latest when the feed is older than the given version', async () => {
			feedVersion = '2026.08.0-9';
			const service = createService();
			service.setFeed();

			expect(await service.isLatestVersion(PENDING_VERSION)).toBe(true);
			service.dispose();
		});

		it('compares against the installed version including the build number when no version is given', async () => {
			// Same calver as the installed build, newer build number: exactly the daily-channel case.
			feedVersion = '2026.09.0-2';
			const service = createService({ positronVersion: '2026.09.0', positronBuildNumber: 1 });
			service.setFeed();

			expect(await service.isLatestVersion()).toBe(false);
			service.dispose();
		});

		it('reports latest when the feed matches the installed version and build number', async () => {
			feedVersion = '2026.09.0-1';
			const service = createService({ positronVersion: '2026.09.0', positronBuildNumber: 1 });
			service.setFeed();

			expect(await service.isLatestVersion()).toBe(true);
			service.dispose();
		});

		it('cannot answer when updates are disabled or the feed URL is not configured', async () => {
			const disabled = createService({ updateMode: 'none' });
			disabled.setFeed();
			expect(await disabled.isLatestVersion(PENDING_VERSION)).toBeUndefined();
			disabled.dispose();

			const noFeed = createService();
			expect(await noFeed.isLatestVersion(PENDING_VERSION)).toBeUndefined();
			noFeed.dispose();
		});

		it('cannot answer on a metered connection, so no automatic check hits the network', async () => {
			feedVersion = '2026.09.0-2';
			metered = true;
			const service = createService();
			service.setFeed();

			expect(await service.isLatestVersion(PENDING_VERSION)).toBeUndefined();
			service.dispose();
		});

		it('cannot answer when the feed advertises an unparseable version', async () => {
			feedVersion = 'not-a-version';
			const service = createService();
			service.setFeed();

			expect(await service.isLatestVersion(PENDING_VERSION)).toBeUndefined();
			service.dispose();
		});
	});
});
