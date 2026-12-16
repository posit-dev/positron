/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as os from 'os';
import { CancelablePromise, createCancelablePromise, IntervalTimer, Throttler, timeout } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { getWindowsReleaseSync } from '../../../base/node/windowsVersion.js';
import { IMeteredConnectionService } from '../../meteredConnection/common/meteredConnection.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILifecycleMainService, LifecycleMainPhase } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IProductService } from '../../product/common/productService.js';
import { IRequestService } from '../../request/common/request.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { AvailableForDownload, DisablementReason, IUpdate, IUpdateService, State, StateType, UpdateType } from '../common/update.js';

const LAST_KNOWN_VERSION_STORAGE_KEY = 'abstractUpdateService/lastKnownVersion';

export interface IUpdateURLOptions {
	readonly background?: boolean;
	readonly internalOrg?: string;
}

//--- Start Positron ---
import * as crypto from 'crypto';
// eslint-disable-next-line no-duplicate-imports
import { asJson, asText } from '../../request/common/request.js';
// eslint-disable-next-line no-duplicate-imports
import { disposableTimeout } from '../../../base/common/async.js';
import { hasUpdate } from '../common/positronVersion.js';
import { INativeHostMainService } from '../../native/electron-main/nativeHostMainService.js';
import { IStateService } from '../../state/node/state.js';
import { buildReleaseNotesUrl, buildUpdateUrl, mergeActiveLanguageRecord, parseActiveLanguageRecord, reportableLanguages } from '../common/positronUpdateUtils.js';

// This was modfied from the original createUpdateURL as our update URL structure is much simpler
export function createUpdateURL(platform: string, channel: string, productService: IProductService): string {
	return `${productService.updateUrl}/${channel}/${platform}`;
}

/** How long each simulated download state is held during dev update testing. */
const DEV_STAGING_STATE_DURATION = 3000;

/**
 * How long the overwrite re-check waits for the feed before keeping the pending update. Short
 * because the check also runs on the way into a restart the user has already accepted.
 */
const OVERWRITE_CHECK_TIMEOUT = 2000;

/**
 * How many times to check again, one overwrite interval apart, after an overwrite round failed
 * once the platform had discarded the pending update (see `handleFailedOverwrite`). An hour at the
 * usual interval: long enough to outlast a network that is slow to come back after a wake, short
 * enough that a feed that no longer offers anything does not get polled indefinitely.
 */
const DISCARDED_UPDATE_RETRY_LIMIT = 12;

/**
 * How many overwrite rounds may fail after the feed check passed (in the download or staging) for
 * the same pending update before the overwrite re-check stops running every interval. Each such
 * round downloads the newer installer again, so a newer build that always fails (a bad checksum,
 * a proxy that resets large downloads, an installer that exits early) would otherwise cost a full
 * download every interval. The scheduled check, an explicit check, and the check at restart still
 * try it.
 */
const FAILED_OVERWRITE_DOWNLOAD_LIMIT = 3;
//--- End Positron ---

/**
 * Builds common headers for update requests, including those issued
 * via Electron's auto-updater (e.g. setFeedURL({ url, headers })) and
 * manual HTTP requests that bypass the auto-updater. The headers include
 * OS version information which the update server uses for EOL detection.
 *
 * On macOS, the User-Agent includes the Darwin kernel version.
 * On Windows, the User-Agent includes accurate Windows version from the registry.
 */
export function getUpdateRequestHeaders(productVersion: string): Record<string, string> | undefined {
	if (isMacintosh) {
		const darwinVersion = os.release();
		return {
			'User-Agent': `Code/${productVersion} Darwin/${darwinVersion}`
		};
	}

	if (isWindows) {
		const match = getWindowsReleaseSync().match(/^(\d+\.\d+)/);
		if (match) {
			return {
				'User-Agent': `Code/${productVersion} Electron/${process.versions.electron} Windows NT ${match[1]}`
			};
		}
	}

	return undefined;
}

export type UpdateErrorClassification = {
	owner: 'joaomoreno';
	messageHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The hash of the error message.' };
	comment: 'This is used to know how often VS Code updates have failed.';
};

/**
 * States representing in-flight or pending update work that takes time to tear down when updates
 * are disabled at runtime. Used to decide whether to surface a transient `Cancelling` state.
 */
function isCancellableState(type: StateType): boolean {
	switch (type) {
		case StateType.CheckingForUpdates:
		case StateType.AvailableForDownload:
		case StateType.Downloading:
		case StateType.Downloaded:
		case StateType.Updating:
		case StateType.Ready:
		case StateType.Overwriting:
			return true;
		default:
			return false;
	}
}

// --- Start Positron ---
/**
 * The states an overwrite round moves through between leaving `Ready` and reaching it again:
 * the feed check, the download, and staging, which is `Updating` on win32 with background updates.
 */
function isOverwriteRoundState(type: StateType): boolean {
	switch (type) {
		case StateType.Overwriting:
		case StateType.Downloading:
		case StateType.Downloaded:
		case StateType.Updating:
			return true;
		default:
			return false;
	}
}

/**
 * The states a check after a discarded pending update moves through before it gets an update
 * back. Falling from one of these to Idle means the check or download failed, or found nothing.
 */
function isDiscardedUpdateRetryState(type: StateType): boolean {
	switch (type) {
		case StateType.CheckingForUpdates:
		case StateType.Downloading:
		case StateType.Downloaded:
		case StateType.Updating:
			return true;
		default:
			return false;
	}
}
// --- End Positron ---

interface IInternalUpdateState {
	readonly state: State;
	readonly deferred: boolean;
}

export abstract class AbstractUpdateService extends Disposable implements IUpdateService {

	declare readonly _serviceBrand: undefined;



	// --- Start Positron ---
	// Retained for upstream compatibility: the new state machine's disable() clears it.
	// Positron resolves the feed URL from the release channel, not from quality.
	protected quality: string | undefined;
	protected url: string | undefined;
	// enable the service to download and apply updates automatically
	protected enableAutoUpdate = false;
	private static readonly TELEMETRY_ID_KEY = 'telemetry.anonymousId';
	private static readonly ACTIVE_LANGUAGES_KEY = 'update.activeLanguages';
	private static readonly ACTIVE_LANGUAGES_MAX_AGE_DAYS = 7;
	/** The in-flight simulated download, if any; see `simulateStagedUpdate`. */
	private readonly devStagingSimulation = this._register(new MutableDisposable<IDisposable>());
	// --- End Positron ---

	private _state: IInternalUpdateState = { state: State.Uninitialized, deferred: false };
	protected _overwrite: boolean = false;
	private _hasCheckedForOverwriteOnQuit: boolean = false;
	private readonly overwriteUpdatesCheckInterval = this._register(new IntervalTimer());
	// --- Start Positron ---
	/**
	 * The update that was pending when the current overwrite round started, so a failure at any
	 * point of that round (the feed check, the download, or staging) can put it back rather than
	 * dropping to Idle, where the platform still has it (see `handleFailedOverwrite`). Neither
	 * state carries it the whole way: win32's `Downloading` holds the
	 * *new* update. Cleared by `setState` as soon as the round is over.
	 */
	private _overwrittenUpdate: { update: IUpdate; explicit: boolean; discarded?: boolean } | undefined;
	/**
	 * Checks left to recover from an overwrite round that failed after the platform discarded the
	 * pending update, or `undefined` when no such recovery is under way. While it is set, every
	 * check or download that falls back to Idle schedules another one (see `setState`).
	 */
	private _discardedUpdateRetriesLeft: number | undefined;
	/** The next of those checks, if one is scheduled. */
	private readonly discardedUpdateRetry = this._register(new MutableDisposable<IDisposable>());
	/**
	 * How many overwrite rounds in a row failed in the download or staging while `pendingVersion`
	 * was the pending update (see `FAILED_OVERWRITE_DOWNLOAD_LIMIT`). Cleared in Idle and Disabled.
	 */
	private _failedOverwriteDownloads: { pendingVersion: string; count: number } | undefined;
	// --- End Positron ---
	private _internalOrg: string | undefined = undefined;

	/** Disabled for a non-reversible reason (e.g. not built, missing config); ignores `update.mode` changes. */
	private _disabledPermanently: boolean = false;
	/** Whether one-time platform init (e.g. background update GC, pending update resume) has run. */
	private _postInitialized: boolean = false;
	/** Cancels the pending scheduled update check, if any. */
	private readonly scheduler = this._register(new MutableDisposable<IDisposable>());
	/** Serializes reconfiguration so overlapping `update.mode` changes settle on the latest value. */
	private readonly reconfigureThrottler = this._register(new Throttler());

	private readonly _onStateChange = this._register(new Emitter<State>());
	readonly onStateChange: Event<State> = this._onStateChange.event;

	get state(): State {
		return this._state.state;
	}

	protected setState(state: State, options?: { deferred?: boolean }): void {
		if (state.type === StateType.Updating) {
			this.logService.trace('update#setState', state.type);
		} else {
			this.logService.info('update#setState', state.type);
		}
		// --- Start Positron ---
		const previousType = this._state.state.type;
		// --- End Positron ---
		this._state = { state, deferred: options?.deferred ?? false };
		// --- Start Positron ---
		// The overwrite round is over once it leaves the states it moves through, whether it
		// reached Ready (with either update), fell to Idle, or was cancelled. win32 with background
		// updates stages the new installer in `Updating`, so the round is still on there.
		if (!isOverwriteRoundState(state.type)) {
			this._overwrittenUpdate = undefined;
		}
		if (state.type === StateType.Idle || state.type === StateType.Disabled) {
			this._failedOverwriteDownloads = undefined;
		}
		this.continueDiscardedUpdateRetries(previousType, state.type);
		// --- End Positron ---
		this._onStateChange.fire(state);

		// Clear transient one-time properties from Idle state after delivering the event.
		// This prevents new windows from seeing stale error/notAvailable messages.
		if (state.type === StateType.Idle && (state.error || state.notAvailable)) {
			this._state = { state: State.Idle(state.updateType), deferred: false };
		}

		// Schedule recurring checks when in Ready state and overwrite is supported
		if (this.supportsUpdateOverwrite) {
			// --- Start Positron ---
			// Not after the newer build has failed to download or stage too many times in a row.
			// if (state.type === StateType.Ready) {
			if (state.type === StateType.Ready && !this.hasTooManyFailedOverwriteDownloads(state.update)) {
				// --- End Positron ---
				this.overwriteUpdatesCheckInterval.cancelAndSet(() => this.checkForOverwriteUpdates(), this.overwriteCheckIntervalMs);
			} else {
				this.overwriteUpdatesCheckInterval.cancel();
			}
		}
	}

	private setDeferred(deferred: boolean): void {
		if (this._state.deferred !== deferred) {
			this._state = { ...this._state, deferred };
		}
	}

	constructor(
		@ILifecycleMainService protected readonly lifecycleMainService: ILifecycleMainService,
		@IConfigurationService protected configurationService: IConfigurationService,
		@IEnvironmentMainService protected environmentMainService: IEnvironmentMainService,
		@IRequestService protected requestService: IRequestService,
		@ILogService protected logService: ILogService,
		@ITelemetryService protected readonly telemetryService: ITelemetryService,
		@IApplicationStorageMainService protected readonly applicationStorageMainService: IApplicationStorageMainService,
		@IMeteredConnectionService protected readonly meteredConnectionService: IMeteredConnectionService,
		// --- Start Positron ---
		@IProductService protected readonly productService: IProductService,
		@INativeHostMainService protected readonly nativeHostMainService: INativeHostMainService,
		@IStateService protected readonly stateService: IStateService,
		// --- End Positron ---
		protected readonly supportsUpdateOverwrite: boolean,
	) {
		super();

		lifecycleMainService.when(LifecycleMainPhase.AfterWindowOpen)
			.finally(() => this.initialize());

		this._register(this.meteredConnectionService.onDidChangeIsConnectionMetered(isMetered => {
			if (!isMetered) {
				this.resumeAutomaticUpdates();
			}
		}));
	}

	/**
	 * This must be called before any other call. This is a performance
	 * optimization, to avoid using extra CPU cycles before first window open.
	 * https://github.com/microsoft/vscode/issues/89784
	*/
	protected async initialize(): Promise<void> {
		// --- Start Positron ---
		// Positron resolves the update feed from a release channel (env override or the
		// `update.positron.channel` setting) rather than product.json's updateUrl, so unlike
		// upstream we do not permanently disable updates in dev here; dev handling lives in
		// doReconfigure() (which still allows manual update checks when auto-update is off).
		const updateChannel = this.getUpdateChannel();
		if (process.env.POSITRON_UPDATE_CHANNEL) {
			this.logService.info('update#initialize - using update channel from environment variable', process.env.POSITRON_UPDATE_CHANNEL);
		}
		// --- End Positron ---
		this.enableAutoUpdate = this.configurationService.getValue<boolean>('update.autoUpdate');

		await this.trackVersionChange();

		if (this.environmentMainService.disableUpdates) {
			this.setDisabledPermanently(DisablementReason.DisabledByEnvironment);
			this.logService.info('update#ctor - updates are disabled by the environment');
			return;
		}

		// --- Start Positron ---
		// Positron can update from a release channel even when product.json lacks updateUrl/commit,
		// so only disable when there is neither product config nor a channel.
		if ((!this.productService.updateUrl || !this.productService.commit) && !updateChannel) {
			this.setDisabledPermanently(DisablementReason.MissingConfiguration);
			// --- End Positron ---
			this.logService.info('update#ctor - updates are disabled as there is no update URL');
			return;
		}

		await this.meteredConnectionService.whenConnectionStateInitialized;

		// React to runtime `update.mode`/policy changes so switching to/from `none` applies without a restart.
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('update.mode')) {
				this.reconfigure().catch(err => this.logService.error('update#reconfigure - failed to apply update mode change', err));
			}
		}));

		// Apply the currently configured update mode.
		await this.reconfigure();
	}

	/**
	 * Evaluates the current `update.mode` setting (and its policy) and brings the service into the matching state.
	 * Runs on startup and on every change, enabling or disabling updates without a restart.
	 */
	private reconfigure(): Promise<void> {
		return this.reconfigureThrottler.queue(() => this.doReconfigure());
	}

	private async doReconfigure(): Promise<void> {
		if (this._disabledPermanently) {
			return;
		}

		const updateMode = this.configurationService.getValue<'none' | 'manual' | 'start' | 'default'>('update.mode');
		const updateModeInspection = this.configurationService.inspect<'none' | 'manual' | 'start' | 'default'>('update.mode');
		const policyDisablesUpdates = updateModeInspection.policyValue !== undefined && !this.getProductQuality(updateModeInspection.policyValue);
		const quality = this.getProductQuality(updateMode);

		if (!quality) {
			const reason = policyDisablesUpdates ? DisablementReason.Policy : DisablementReason.ManuallyDisabled;

			// Skip if already disabled for this reason, so a repeated write or policy refresh is a no-op.
			if (this.state.type === StateType.Disabled && this.state.reason === reason) {
				return;
			}

			await this.disable(reason);
			return;
		}

		// --- Start Positron ---
		// Positron builds the update feed URL from the release channel, not from quality+commit.
		this.url = this.buildUpdateFeedUrl(this.getUpdateChannel());
		this.logService.debug('update#doReconfigure - update URL is', this.url);

		// Auto-updates don't work in dev, so when running unbuilt we disable update checking
		// only if auto-update is enabled; when it's off we still allow manual/explicit checks.
		if (!this.environmentMainService.isBuilt && this.enableAutoUpdate && !this.devUpdateTesting) {
			this.setState(State.Disabled(DisablementReason.NotBuilt));
			return; // updates are never enabled when running out of sources
		}
		if (!this.url) {
			this.setDisabledPermanently(DisablementReason.InvalidConfiguration);
			// --- End Positron ---
			this.logService.info('update#ctor - updates are disabled as the update URL is badly formed');
			return;
		}

		// hidden setting
		if (this.configurationService.getValue<boolean>('_update.prss')) {
			const url = new URL(this.url);
			url.searchParams.set('prss', 'true');
			this.url = url.toString();
		}

		// Move to Idle so one-time platform init (which may resume a pending update) can act; it requires Idle.
		if (this.state.type === StateType.Disabled || this.state.type === StateType.Uninitialized) {
			this.setState(State.Idle(this.getUpdateType()));
		}

		// One-time platform init, gated behind updates being enabled so a pending update is never resumed under `none`.
		if (!this._postInitialized) {
			await this.postInitialize();
			this._postInitialized = true;
		}

		this.scheduleAccordingToMode(updateMode);
	}

	/**
	 * Disables updates for a reversible reason (user preference or policy), cancelling the scheduled check loop
	 * and any in-flight or pending update before moving to Disabled.
	 */
	private async disable(reason: DisablementReason): Promise<void> {
		this.scheduler.clear();

		// Show a transient Cancelling state only when there is in-flight or pending work to tear down.
		if (isCancellableState(this.state.type)) {
			this.setState(State.Cancelling);
		}

		try {
			await this.cancelUpdate();
		} catch (err) {
			this.logService.warn('update#disable - failed to cancel pending update', err);
		}

		this.quality = undefined;

		if (reason === DisablementReason.Policy) {
			this.logService.info('update#disable - updates are disabled by policy');
		} else {
			this.logService.info('update#disable - updates are disabled by user preference');
		}

		this.setState(State.Disabled(reason));
	}

	/** Disables updates for a non-reversible reason; subsequent `update.mode` changes are ignored. */
	private setDisabledPermanently(reason: DisablementReason): void {
		this._disabledPermanently = true;
		this.scheduler.clear();
		this.setState(State.Disabled(reason));
	}

	private scheduleAccordingToMode(updateMode: 'none' | 'manual' | 'start' | 'default'): void {
		this.scheduler.clear();

		if (updateMode === 'manual') {
			this.logService.info('update#ctor - manual checks only; automatic updates are disabled by user preference');
			return;
		}

		if (this._state.deferred && !this.meteredConnectionService.isConnectionMetered) {
			this.resumeAutomaticUpdates();
			return;
		}

		if (this.state.type !== StateType.Idle) {
			return;
		}
		this.setDeferred(false);

		if (updateMode === 'start') {
			this.logService.info('update#ctor - startup checks only; automatic updates are disabled by user preference');

			// Check for updates only once after 30 seconds
			this.scheduleCheckForUpdates(30 * 1000, false);
		} else {
			// Start checking for updates after 30 seconds
			this.scheduleCheckForUpdates(30 * 1000, true);
		}
	}

	// --- Start Positron ---
	protected getUpdateChannel(): string {
		let persistedUpdateChannel = this.configurationService.getValue<string>('update.positron.channel');

		// settings migration from prereleases to releases
		if (persistedUpdateChannel && persistedUpdateChannel === 'prereleases') {
			this.configurationService.updateValue('update.positron.channel', 'releases');
			persistedUpdateChannel = 'releases';
		}

		return process.env.POSITRON_UPDATE_CHANNEL ?? persistedUpdateChannel;
	}

	/**
	 * Whether a source build has been deliberately configured to check for updates.
	 *
	 * `quality` is empty in the repo's product.json, so the only way an unbuilt Positron has one is
	 * through the gitignored `product.overrides.json`, which is a dev-only opt-in. That same file is
	 * where an older `positronVersion` / `positronBuildNumber` goes, so the feed's latest release
	 * looks like an update instead of being older than the unreleased calver a source build carries.
	 *
	 * Checking is all this enables: the flow stops at `AvailableForDownload`, which opens the
	 * download page rather than installing anything.
	 */
	protected get devUpdateTesting(): boolean {
		return !this.environmentMainService.isBuilt && !!this.productService.quality;
	}

	/**
	 * How often a pending update re-checks the feed, so that a restart installs whatever is latest
	 * at restart time. Shortened for dev update testing, where waiting five minutes for each attempt
	 * makes the overwrite flow impractical to exercise by hand.
	 */
	protected get overwriteCheckIntervalMs(): number {
		return this.devUpdateTesting ? 30 * 1000 : 5 * 60 * 1000;
	}

	/**
	 * Reads the current state type behind a call, so that checking it in one place does not narrow
	 * `this.state` for the checks that follow.
	 */
	private isCurrentState(type: StateType): boolean {
		return this.state.type === type;
	}

	/**
	 * Stands in for the platform's download pipeline, which a source build cannot use: macOS is
	 * unsigned so Electron's auto-updater refuses it, and Windows has no Inno install to hand an
	 * installer to. Walks the same states a real download does so the pending-update UI and the
	 * `Ready` -> `Overwriting` -> `Ready` flow can be exercised by hand; nothing is downloaded and
	 * a restart will not install anything.
	 *
	 * The states are held for a few seconds each, because a real download is not instant and a
	 * flow that jumps straight to `Ready` never renders the states a tester needs to look at.
	 */
	protected simulateStagedUpdate(update: IUpdate, explicit: boolean): void {
		this.logService.info('update#simulateStagedUpdate - dev update testing, staging update without downloading it', update.version);
		this.setState(State.Downloading(update, explicit, this._overwrite));

		const promise = createCancelablePromise(async token => {
			await timeout(DEV_STAGING_STATE_DURATION, token);
			// Anything that moved the state on in the meantime (a cancel, or updates being
			// disabled) wins; do not drag it back to a staged update.
			if (!this.isCurrentState(StateType.Downloading)) {
				return;
			}
			this.setState(State.Downloaded(update, explicit, this._overwrite));

			await timeout(DEV_STAGING_STATE_DURATION, token);
			if (!this.isCurrentState(StateType.Downloaded)) {
				return;
			}
			this.setState(State.Ready(update, explicit, this._overwrite));
		});

		// Cancels a simulation still in flight, so a second check cannot race the first to Ready.
		this.devStagingSimulation.value = toDisposable(() => promise.cancel());
		promise.catch(() => { /* cancelled, or the service went away */ });
	}
	// --- End Positron ---

	private resumeAutomaticUpdates(): void {
		// --- Start Positron ---
		// Positron resolves the feed URL from the release channel and never sets `quality`.
		// if (this._disabledPermanently || !this._postInitialized || !this.quality) {
		if (this._disabledPermanently || !this._postInitialized || !this.url) {
			// --- End Positron ---
			return;
		}

		const updateMode = this.configurationService.getValue<'none' | 'manual' | 'start' | 'default'>('update.mode');
		if (updateMode === 'none' || updateMode === 'manual') {
			return;
		}

		if (this.state.type === StateType.AvailableForDownload) {
			if (this._state.deferred) {
				this.resumeDeferredDownload();
			}
			return;
		}

		if (this.state.type === StateType.Ready) {
			if (this._state.deferred) {
				void this.checkForOverwriteUpdates();
			}
			return;
		}

		if (this.state.type !== StateType.Idle) {
			return;
		}

		if (updateMode === 'start' && !this._state.deferred) {
			return;
		}
		this.setDeferred(false);
		this.scheduleCheckForUpdates(0, updateMode === 'default');
	}

	private async trackVersionChange(): Promise<void> {
		await this.applicationStorageMainService.whenReady;

		interface ILastKnownVersion {
			readonly version: string;
			readonly commit: string | undefined;
			readonly timestamp: number;
		}

		let from: ILastKnownVersion | undefined;
		const raw = this.applicationStorageMainService.get(LAST_KNOWN_VERSION_STORAGE_KEY, StorageScope.APPLICATION);
		if (typeof raw === 'string') {
			try {
				from = JSON.parse(raw);
			} catch (error) {
				// ignore
			}
		}

		const to: ILastKnownVersion = {
			version: this.productService.version,
			commit: this.productService.commit,
			timestamp: Date.now(),
		};

		if (from?.commit === to.commit) {
			return;
		}

		this.applicationStorageMainService.store(LAST_KNOWN_VERSION_STORAGE_KEY, JSON.stringify(to), StorageScope.APPLICATION, StorageTarget.MACHINE);

		if (!from) {
			return;
		}

		type VersionChangeEvent = {
			fromVersion: string | undefined;
			fromCommit: string | undefined;
			fromVersionTime: number | undefined;
			toVersion: string;
			toCommit: string | undefined;
			timeToUpdateMs: number | undefined;
			updateMode: string | undefined;
		};

		type VersionChangeClassification = {
			owner: 'dmitriv';
			comment: 'Fired when VS Code detects a version change on startup.';
			fromVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The previous version of VS Code.' };
			fromCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The commit hash of the previous version.' };
			fromVersionTime: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Timestamp when the previous version was first detected.' };
			toVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The current version of VS Code.' };
			toCommit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The commit hash of the current version.' };
			timeToUpdateMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Milliseconds between the previous version install and this version install.' };
			updateMode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The update mode configured by the user.' };
		};

		this.telemetryService.publicLog2<VersionChangeEvent, VersionChangeClassification>('update:versionChanged', {
			fromVersion: from.version,
			fromCommit: from.commit,
			fromVersionTime: from.timestamp,
			toVersion: to.version,
			toCommit: to.commit,
			timeToUpdateMs: to.timestamp - from.timestamp,
			updateMode: this.configurationService.getValue<string>('update.mode'),
		});
	}


	private getProductQuality(updateMode: string): string | undefined {
		return updateMode === 'none' ? undefined : this.productService.quality;
	}

	// --- Start Positron ---
	// Adopt upstream's scheduler-backed cancellation (so disable()/reconfigure can cancel a
	// pending check), but keep Positron's 6-hour recurring cadence.
	private scheduleCheckForUpdates(delay = 6 * 60 * 60 * 1000, repeat = true): void {
		const promise: CancelablePromise<void> = timeout(delay);
		this.scheduler.value = toDisposable(() => promise.cancel());

		promise
			.then(() => this.checkForUpdates(false))
			.then(() => {
				if (repeat) {
					// Check again after 6 hours
					this.scheduleCheckForUpdates(6 * 60 * 60 * 1000, true);
				}
			})
			.catch(err => {
				if (!isCancellationError(err)) {
					this.logService.error(err);
				}
			});
	}
	// --- End Positron ---

	// --- Start Positron ---
	/**
	 * The running build as the feed spells it, `<positronVersion>-<positronBuildNumber>`. Always
	 * compare with this rather than `positronVersion` alone: `compare()` in `positronVersion.ts`
	 * reports two versions as equal whenever either side omits the build number.
	 */
	private get currentVersion(): string {
		return `${this.productService.positronVersion}-${this.productService.positronBuildNumber}`;
	}

	async checkForUpdates(explicit: boolean): Promise<void> {
		// With an update already pending there is nothing to find for the installed version, but
		// the pending update itself may have been superseded. Route the check to the overwrite
		// re-check, so "Check for Updates" (and the scheduled check) can pick up a newer build
		// instead of doing nothing until the next interval or a restart.
		if (this.state.type === StateType.Ready && this.supportsUpdateOverwrite) {
			this.logService.info('update#checkForUpdates - an update is pending, checking whether a newer one is available');
			await this.checkForOverwriteUpdates(explicit);
			return;
		}

		const includeLanguages = this.configurationService.getValue<boolean>('update.primaryLanguageReporting');
		const includeAnonymousId = this.configurationService.getValue<boolean>('update.anonymousUsageReporting');

		this.logService.debug('update#checkForUpdates, includeLanguages =', includeLanguages);
		this.logService.debug('update#checkForUpdates, includeAnonymousUsage =', includeAnonymousId);
		this.logService.trace('update#checkForUpdates, state = ', this.state.type);

		const languages = this.getReportableLanguages();
		this.logService.debug('update#checkForUpdates, languages =', languages.join(', '));


		if (this.state.type !== StateType.Idle) {
			return;
		}

		if (!explicit && this.meteredConnectionService.isConnectionMetered) {
			this.setDeferred(true);
			this.logService.info('update#checkForUpdates - skipping automatic check because connection is metered');
			return;
		}

		this.setDeferred(false);
		this.setState(State.CheckingForUpdates(explicit));

		// Build URL with optional parameters
		const anonymousId = includeAnonymousId ? this.getOrCreateTelemetryId() : undefined;
		const releaseMetadataUrl = buildUpdateUrl(this.url!, languages, includeLanguages, anonymousId);

		this.logService.debug('update#checkForUpdates, url =', releaseMetadataUrl);

		this.requestService.request({ url: releaseMetadataUrl, disableCache: true, callSite: 'update.checkForUpdates' }, CancellationToken.None)
			.then<IUpdate | null>(asJson)
			.catch(err => {
				this.logService.trace('update#checkForUpdates, update request did not return valid update metadata:', err.message);
			})
			.then(update => {
				if (!update || !update.url || !update.version) {
					this.setState(State.Idle(this.getUpdateType()));
					return Promise.resolve(null);
				}

				if (hasUpdate(update, this.currentVersion)) {
					this.logService.info(`update#checkForUpdates, ${update.version} is available`);
					this.updateAvailable(update);
				} else {
					this.logService.info(`update#checkForUpdates, ${this.currentVersion} is the latest version`);
					this.setState(State.Idle(this.getUpdateType()));
				}
				return Promise.resolve(update);
			})
			.then(undefined, err => {
				this.logService.error(err);

				// only show message when explicitly checking for updates
				const message: string | undefined = !!explicit ? (err.message || err) : undefined;
				this.setState(State.Idle(this.getUpdateType(), message));
			});
	}

	/**
	 * Fetches the release notes for the current version of Positron.
	 *
	 * This is done in the update service because the ReleaseNotesManager is at the workbench level,
	 * which would encounter a CORS error when trying to fetch the release notes.
	 *
	 * @returns the release notes as a string
	 */
	async getReleaseNotes(version?: string): Promise<string> {
		const targetVersion = version ?? this.productService.positronVersion;
		const channel = process.env.POSITRON_UPDATE_CHANNEL ?? this.configurationService.getValue<string>('update.positron.channel');
		const url = buildReleaseNotesUrl(this.productService.updateUrl ?? '', channel, targetVersion);
		const releaseNotesResponse = await this.requestService.request({ url, callSite: 'update.getReleaseNotes' }, CancellationToken.None);

		if (process.env.POSITRON_UPDATE_CHANNEL) {
			this.logService.info('update#getReleaseNotes - using release notes channel from environment variable:', process.env.POSITRON_UPDATE_CHANNEL);
		}

		if (releaseNotesResponse.res.statusCode !== 200) {
			throw new Error(`Failed to fetch release notes: ${releaseNotesResponse.res.statusCode}`);
		}
		const releaseNotesText = await asText(releaseNotesResponse);
		if (!releaseNotesText) {
			throw new Error('Release notes are empty');
		}
		return releaseNotesText;
	}
	// --- End Positron ---

	async downloadUpdate(explicit: boolean): Promise<void> {
		this.logService.trace('update#downloadUpdate, state = ', this.state.type);

		if (this.state.type !== StateType.AvailableForDownload) {
			return;
		}

		if (!explicit && this.meteredConnectionService.isConnectionMetered) {
			this.setDeferred(true);
			this.logService.info('update#downloadUpdate - skipping download because connection is metered');
			return;
		}

		this.setDeferred(false);
		await this.doDownloadUpdate(this.state);
	}

	// --- Start Positron ---
	protected async doDownloadUpdate(state: AvailableForDownload): Promise<void> {
		if (state.update.url) {
			this.nativeHostMainService.openExternal(undefined, state.update.url);
		} else if (this.productService.downloadUrl && this.productService.downloadUrl.length > 0) {
			// Use the download URL if available as we don't currently detect the package type that was
			// installed and the website download page is more useful than the tarball generally.
			this.nativeHostMainService.openExternal(undefined, this.productService.downloadUrl);
		}

		this.setState(State.Idle(this.getUpdateType()));
	}
	// --- End Positron ---

	protected resumeDeferredDownload(): void {
		void this.downloadUpdate(false);
	}

	protected deferAutomaticDownload(update: IUpdate, explicit: boolean): boolean {
		if (explicit || !this.meteredConnectionService.isConnectionMetered) {
			return false;
		}

		this.logService.info('update#deferAutomaticDownload - deferring download because connection is metered');
		this.setState(State.AvailableForDownload(update), { deferred: true });
		return true;
	}

	async applyUpdate(): Promise<void> {
		this.logService.trace('update#applyUpdate, state = ', this.state.type);

		if (this.state.type !== StateType.Downloaded) {
			return;
		}

		await this.doApplyUpdate();
	}

	protected async doApplyUpdate(): Promise<void> {
		// noop
	}

	// --- Start Positron ---
	/**
	 * Called once the user has accepted the restart but before the shutdown begins, so that a
	 * platform can hand off to its installer while the app is still running. Windows needs this:
	 * the installer reads the update flag file as soon as the app mutex clears, and the mutex is
	 * released during `onWillShutdown`, which is before `lifecycleMainService.quit()` resolves.
	 */
	protected async prepareForQuitAndInstall(): Promise<void> {
		// noop
	}

	/** Undoes {@link prepareForQuitAndInstall} when the quit turns out to be vetoed. */
	protected async undoPrepareForQuitAndInstall(): Promise<void> {
		// noop
	}

	// `async` so that `prepareForQuitAndInstall()` can complete before the shutdown starts.
	// quitAndInstall(): Promise<void> {
	// --- End Positron ---
	async quitAndInstall(): Promise<void> {
		this.logService.trace('update#quitAndInstall, state = ', this.state.type);

		if (this.state.type !== StateType.Ready) {
			return Promise.resolve(undefined);
		}

		if (this.supportsUpdateOverwrite && !this._hasCheckedForOverwriteOnQuit) {
			this._hasCheckedForOverwriteOnQuit = true;
			const didOverwrite = await this.checkForOverwriteUpdates(true);

			if (didOverwrite) {
				this.logService.info('update#quitAndInstall(): overwrite update detected, postponing quitAndInstall');
				return;
			}
		}

		// Remember the Ready state so we can restore it if the quit is vetoed
		const readyState = this.state;

		this.setState(State.Restarting(this.state.update));
		this.logService.trace('update#quitAndInstall(): before lifecycle quit()');

		// --- Start Positron ---
		// this.lifecycleMainService.quit(true /* will restart */).then(vetod => {

		await this.prepareForQuitAndInstall();

		// `async` so that the undo completes before Ready is advertised again. Otherwise a failed
		// restore would leave us advertising Ready with no flag file on disk, and the next ordinary
		// quit would let the installer swap and then relaunch Positron behind the user's back.

		// --- End Positron ---
		this.lifecycleMainService.quit(true /* will restart */).then(async vetod => {
			this.logService.trace(`update#quitAndInstall(): after lifecycle quit() with veto: ${vetod}`);
			if (vetod) {
				this.logService.info('update#quitAndInstall(): quit was vetoed, restoring Ready state');
				// --- Start Positron ---
				await this.undoPrepareForQuitAndInstall().catch(err => this.logService.error('update#quitAndInstall(): failed to undo the install preparation', err));
				// A veto puts the user back in the session indefinitely after they had already
				// accepted the restart, and `setState(Ready)` re-arms the recurring overwrite
				// check. Clear the once-per-quit guard so the *next* restart request re-checks the
				// feed too; otherwise a build published after the veto would install stale.
				this._hasCheckedForOverwriteOnQuit = false;
				// --- End Positron ---
				this.setState(readyState);
				return;
			}

			this.logService.trace('update#quitAndInstall(): running raw#quitAndInstall()');
			this.doQuitAndInstall();
		});

		return Promise.resolve(undefined);
	}

	private async checkForOverwriteUpdates(explicit: boolean = false): Promise<boolean> {
		if (this.state.type !== StateType.Ready) {
			return false;
		}

		if (this.deferOverwriteCheckIfMetered(explicit)) {
			return false;
		}

		this.setDeferred(false);
		// --- Start Positron ---
		// Electron's `update-downloaded` event maps its release *notes* to `version`, which is
		// where upstream's server puts the commit. Positron's feed has no notes, so `version` can
		// arrive empty; the product version carries the same calver and works as the baseline.
		// const pendingUpdateCommit = this.state.update.version;
		const pendingUpdateCommit = this.state.update.version || this.state.update.productVersion;

		if (!pendingUpdateCommit || pendingUpdateCommit === 'unknown') {
			// Say so: a silent return here hid a pending update that was never re-checked.
			this.logService.info('update#checkForOverwriteUpdates - skipping, the pending update has no version to compare against', this.state.update);
			return false;
		}
		// --- End Positron ---

		let isLatest: boolean | undefined;
		// --- Start Positron ---
		// Tracked so the log can tell "the feed says there is nothing newer" apart from "we never
		// got an answer": both leave `isLatest` unusable, but only one of them means the pending
		// update really is the newest build.
		let timedOut = false;
		// --- End Positron ---

		const cts = new CancellationTokenSource();
		try {
			const timeoutPromise = timeout(OVERWRITE_CHECK_TIMEOUT, cts.token).then(() => { timedOut = true; cts.cancel(); return undefined; });
			isLatest = await Promise.race([this.doIsLatestVersion(pendingUpdateCommit, cts.token), timeoutPromise]);
		} catch (error) {
			this.logService.warn('update#checkForOverwriteUpdates(): failed to check for updates, proceeding with restart');
			this.logService.warn(error);
			return false;
		} finally {
			cts.dispose(true);
		}

		// --- Start Positron ---
		// Report the outcome. Upstream returns silently here, which left the far more common
		// outcomes ("nothing newer" and "could not tell") indistinguishable in the logs from the
		// check never having run at all.
		if (isLatest === true) {
			this.logService.info(`update#checkForOverwriteUpdates - nothing newer than the pending ${pendingUpdateCommit}, keeping it`);
			return false;
		}

		if (isLatest === undefined) {
			this.logService.info(timedOut
				? `update#checkForOverwriteUpdates - the check for something newer than the pending ${pendingUpdateCommit} timed out after ${OVERWRITE_CHECK_TIMEOUT}ms, keeping it`
				: `update#checkForOverwriteUpdates - could not determine whether the pending ${pendingUpdateCommit} is still the latest, keeping it`);
			return false;
		}

		if (!this.isCurrentState(StateType.Ready)) {
			this.logService.info('update#checkForOverwriteUpdates - a newer update is available, but the update state changed to', this.state.type);
			return false;
		}

		// if (isLatest === false && this.state.type === StateType.Ready) {
		if (isLatest === false) {
			// --- End Positron ---
			if (this.deferOverwriteCheckIfMetered(explicit)) {
				return false;
			}

			this.logService.info('update#readyStateCheck: newer update available, restarting update machinery');

			try {
				await this.cancelPendingUpdate();
			} catch (error) {
				this.logService.error('update#checkForOverwriteUpdates(): failed to cancel pending update, aborting overwrite');
				this.logService.error(error);
				return false;
			}

			if (this.deferOverwriteCheckIfMetered(explicit)) {
				return false;
			}

			this._overwrite = true;
			// --- Start Positron ---
			this._overwrittenUpdate = { update: this.state.update, explicit };
			// --- End Positron ---
			this.setState(State.Overwriting(this.state.update, explicit));
			this.doCheckForUpdates(explicit, pendingUpdateCommit);
			return true;
		}

		return false;
	}

	private deferOverwriteCheckIfMetered(explicit: boolean): boolean {
		if (explicit || !this.meteredConnectionService.isConnectionMetered) {
			return false;
		}

		this.setDeferred(true);
		this.logService.info('update#checkForOverwriteUpdates - deferring overwrite because connection is metered');
		return true;
	}

	async isLatestVersion(commit?: string, token: CancellationToken = CancellationToken.None): Promise<boolean | undefined> {
		if (this.meteredConnectionService.isConnectionMetered) {
			this.logService.info('update#isLatestVersion - skipping automatic check because connection is metered');
			return undefined;
		}

		return this.doIsLatestVersion(commit, token);
	}

	protected async doIsLatestVersion(commit?: string, token: CancellationToken = CancellationToken.None): Promise<boolean | undefined> {
		// --- Start Positron ---
		// Reports whether a build is the newest one the feed offers, defaulting to the running
		// build. `checkForOverwriteUpdates()` passes the build it has already staged, so that a
		// pending update is only discarded when the feed has moved past *it*. An unknown answer is
		// `undefined`, which every caller treats as "carry on": a feed we cannot read must not
		// cancel a staged update or suppress startup telemetry.
		//
		// `commit` keeps upstream's parameter name and signature. Positron's feed is versioned
		// rather than commit-addressed, so callers pass a `<version>-<build>` string. Unlike
		// upstream's update server, which answers 204 when the given commit is already the latest,
		// Positron's feed is a static JSON document that always describes the latest release, so
		// "latest" is decided client-side by comparing the feed against that baseline.
		//
		// As long as updates are enabled, we check the update URL
		const mode = this.configurationService.getValue<'none' | 'manual' | 'start' | 'default'>('update.mode');

		if (mode === 'none') {
			return undefined;
		}

		// The constructor returns early (leaving `this.url` undefined) when
		// updates are disabled by environment, missing product config, or
		// running unbuilt. Issuing the request anyway throws synchronously
		// because Node's URL parser rejects undefined urls, and the timer
		// service's startup barrier never opens. See upstream's matching guard.
		if (!this.url) {
			return undefined;
		}

		// Compare against the full `<version>-<build>` string. `compare()` treats a missing build
		// number as "equal", so passing the bare version reports every same-month daily as the
		// same build, and `hasUpdate()` is then false for an update that really is newer.
		const baseline = commit ?? this.currentVersion;

		// Awaited inside the `try`, not returned from it: a returned promise settles after the
		// block has exited, so a failed request, unparseable JSON, or the `hasUpdate()` throw on a
		// malformed version would reject instead of reporting the unknown answer promised above.
		try {
			// `disableCache` because the channel feed is a static JSON document served without
			// `Cache-Control`, so Chromium's HTTP cache (this runs on `net.request`) is free to
			// pick its own freshness lifetime and answer from disk. That silently pinned this
			// check to whatever the feed said the last time it was fetched, which is how a
			// pending build kept looking like the latest one after a newer build had published.
			const context = await this.requestService.request({ url: this.url, disableCache: true, callSite: 'update.poll' }, token);
			const update = await asJson<IUpdate>(context);

			if (!update || !update.version) {
				this.logService.info('update#isLatestVersion - the feed does not advertise a version', update);
				return undefined;
			}

			// `hasUpdate()` answers the opposite question: it is true when the feed has
			// something newer, which is exactly when `baseline` is *not* the latest.
			const isLatest = !hasUpdate(update, baseline);
			this.logService.info(`update#isLatestVersion - the feed advertises ${update.version}, baseline is ${baseline}: ${isLatest ? 'nothing newer' : 'a newer build is available'}`);
			return isLatest;
		} catch (error) {
			this.logService.error('update#isLatestVersion(): failed to check for updates');
			this.logService.error(error);
			return undefined;
		}
		// --- End Positron ---
	}

	async _applySpecificUpdate(packagePath: string): Promise<void> {
		// noop
	}

	// --- Start Positron ---
	/**
	 * Developer hook: stage the build advertised by an arbitrary feed document as the pending
	 * update, so the overwrite flow can be exercised against the real channel feed without
	 * waiting for two builds to publish. Platforms that can stage an update override this.
	 */
	async _stageUpdateFromFeed(feedUrl: string): Promise<void> {
		this.logService.warn('update#_stageUpdateFromFeed - not supported on this platform', feedUrl);
	}
	// --- End Positron ---

	async setInternalOrg(internalOrg: string | undefined): Promise<void> {
		if (this._internalOrg === internalOrg) {
			return;
		}

		this.logService.info('update#setInternalOrg', internalOrg);
		this._internalOrg = internalOrg;
	}

	protected getInternalOrg(): string | undefined {
		return this._internalOrg;
	}

	protected getUpdateType(): UpdateType {
		return UpdateType.Archive;
	}

	protected doQuitAndInstall(): void {
		// noop
	}

	protected async postInitialize(): Promise<void> {
		// noop
	}

	protected async cancelPendingUpdate(): Promise<void> {
		// noop
	}

	// --- Start Positron ---
	/**
	 * The update that was pending when the current overwrite round started, or `undefined` outside
	 * one. A platform that deletes stale downloads before fetching a new one must keep this one's.
	 */
	protected get overwrittenUpdate(): IUpdate | undefined {
		return this._overwrittenUpdate?.update;
	}

	/**
	 * Record that the platform has discarded the pending update during the current overwrite
	 * round, so a failure from here on cannot go back to it. macOS calls this when it hands the
	 * round to Squirrel, which deletes its staged update before it requests the feed. win32 never
	 * does: Positron keeps the pending installer itself. A no-op outside an overwrite round.
	 */
	protected markOverwrittenUpdateDiscarded(): void {
		if (this._overwrittenUpdate) {
			this._overwrittenUpdate.discarded = true;
		}
	}

	/**
	 * A check, download or staging step failed, or found nothing newer. If that happened during an
	 * overwrite round, go back to the update that was already pending instead of dropping to Idle:
	 * it is still installable, and Idle would also stop the overwrite re-check, leaving "Check for
	 * Updates" in the menu until the next scheduled check hours later.
	 *
	 * When the platform has already discarded the pending update (see
	 * `markOverwrittenUpdateDiscarded`), offering it again would put "Restart to Update" in the
	 * menu for an update that cannot install. Then go to Idle, and check again after the overwrite
	 * interval rather than waiting for the next scheduled check.
	 *
	 * @param reason Why the round is being abandoned, for the log.
	 * @returns A promise the caller should chain so a cancellation waits for it, or `undefined`
	 * when this is not an overwrite round and the caller should handle the failure as it normally
	 * would.
	 */
	protected handleFailedOverwrite(reason: string): Promise<void> | undefined {
		const overwritten = this._overwrittenUpdate;
		if (!overwritten) {
			return undefined;
		}

		if (!isOverwriteRoundState(this.state.type)) {
			return undefined;
		}

		const pendingVersion = overwritten.update.version || overwritten.update.productVersion;
		this._overwrittenUpdate = undefined;

		if (overwritten.discarded) {
			this.logService.info(`update#handleFailedOverwrite - ${reason}; the pending ${pendingVersion} was already discarded, checking again in ${Math.round(this.overwriteCheckIntervalMs / 1000)}s`);
			this._overwrite = false;
			this.setState(State.Idle(this.getUpdateType()));
			// Not a single retry: the failure that ended this round (a machine going back to sleep,
			// say) can easily still be there when it runs. These checks use their own timer, so the
			// recurring check in 'default' mode keeps its cadence, and in the other modes they
			// continue the overwrite re-check, which runs whatever the mode, rather than turning on
			// automatic checks.
			this._discardedUpdateRetriesLeft = DISCARDED_UPDATE_RETRY_LIMIT;
			this.scheduleDiscardedUpdateRetry();
			return Promise.resolve();
		}

		// A failed feed check costs one small request and is what a dark wake looks like, so only a
		// round that got as far as the download or staging counts towards the limit.
		if (this.state.type !== StateType.Overwriting && pendingVersion) {
			const count = this._failedOverwriteDownloads?.pendingVersion === pendingVersion ? this._failedOverwriteDownloads.count + 1 : 1;
			this._failedOverwriteDownloads = { pendingVersion, count };
		}

		this.logService.info(`update#handleFailedOverwrite - ${reason}, keeping the pending ${pendingVersion}`);
		return this.restorePendingUpdate(overwritten.update, overwritten.explicit);
	}

	/**
	 * Whether the newer build failed to download or stage over `update` so many times in a row that
	 * the overwrite re-check should stop running every interval (see
	 * `FAILED_OVERWRITE_DOWNLOAD_LIMIT`).
	 */
	private hasTooManyFailedOverwriteDownloads(update: IUpdate): boolean {
		const failed = this._failedOverwriteDownloads;
		if (!failed || failed.pendingVersion !== (update.version || update.productVersion) || failed.count < FAILED_OVERWRITE_DOWNLOAD_LIMIT) {
			return false;
		}
		this.logService.info(`update#hasTooManyFailedOverwriteDownloads - the newer update failed to download or stage over the pending ${failed.pendingVersion} ${failed.count} times, leaving it to the next scheduled, manual or restart check`);
		return true;
	}

	/**
	 * Keep the checks after a discarded pending update going until one gets an update back. A
	 * check or download that falls back to Idle schedules the next, until the limit runs out;
	 * reaching an update (or being disabled or cancelled) ends the recovery.
	 */
	private continueDiscardedUpdateRetries(previousType: StateType, type: StateType): void {
		if (this._discardedUpdateRetriesLeft === undefined) {
			return;
		}

		if (type === StateType.Idle) {
			if (!isDiscardedUpdateRetryState(previousType)) {
				return;
			}
			if (this._discardedUpdateRetriesLeft > 0) {
				this.logService.info(`update#continueDiscardedUpdateRetries - the check found no update, checking again in ${Math.round(this.overwriteCheckIntervalMs / 1000)}s (${this._discardedUpdateRetriesLeft} left)`);
				this.scheduleDiscardedUpdateRetry();
			} else {
				this.logService.info('update#continueDiscardedUpdateRetries - no update after the last retry, leaving it to the next scheduled or manual check');
				this._discardedUpdateRetriesLeft = undefined;
			}
			return;
		}

		if (!isDiscardedUpdateRetryState(type)) {
			this._discardedUpdateRetriesLeft = undefined;
			this.discardedUpdateRetry.clear();
		}
	}

	private scheduleDiscardedUpdateRetry(): void {
		this._discardedUpdateRetriesLeft = (this._discardedUpdateRetriesLeft ?? 1) - 1;
		// A check started some other way in the meantime is already doing this one's job:
		// `checkForUpdates` only starts one from Idle.
		// On a metered connection `checkForUpdates` only marks the check deferred and stays in Idle,
		// so no retry follows. The retries left stay set: in 'default' and 'start' mode the deferred
		// check runs once the connection is unmetered, and the next check that falls back to Idle
		// carries on with them.
		this.discardedUpdateRetry.value = disposableTimeout(() => void this.checkForUpdates(false), this.overwriteCheckIntervalMs);
	}

	/**
	 * Advertise `update`, which an overwrite round cancelled, as the pending update again. This
	 * default suits a platform whose `cancelPendingUpdate()` leaves the download in place (macOS);
	 * one that tears it down has to re-stage it.
	 */
	protected async restorePendingUpdate(update: IUpdate, explicit: boolean): Promise<void> {
		this._overwrite = false;
		this.setState(State.Ready(update, explicit, false));
	}
	// --- End Positron ---

	/**
	 * Aborts in-flight or pending update work when updates are being disabled at runtime. The default cancels a
	 * pending update; platform services override this to also abort in-flight checks/downloads.
	 */
	protected async cancelUpdate(): Promise<void> {
		await this.cancelPendingUpdate();
	}

	protected abstract doCheckForUpdates(explicit: boolean, pendingCommit?: string): void;

	// --- Start Positron ---
	// This is changed from the original buildUpdateFeedUrl as our update URL structure is much simpler and doesn't require the commit or quality to build the URL
	protected abstract buildUpdateFeedUrl(channel: string): string | undefined;
	// --- End Positron ---

	protected updateAvailable(context: IUpdate): void {
		this.setState(State.AvailableForDownload(context));
	}

	// --- Start Positron ---
	updateActiveLanguages(languages: string[]): void {
		// Persist the day's usage so it can be reported on a later launch, even if
		// this session ends before an update check fires. Every window pushes into
		// this single main-process service, each reporting only its own languages,
		// so merge into the stored record rather than overwriting it (so R in one
		// window and Python in another are both reported).
		const stored = this.stateService.getItem<string>(AbstractUpdateService.ACTIVE_LANGUAGES_KEY);
		const record = mergeActiveLanguageRecord(stored, languages, Date.now(), AbstractUpdateService.ACTIVE_LANGUAGES_MAX_AGE_DAYS);
		if (record !== undefined) {
			this.stateService.setItem(AbstractUpdateService.ACTIVE_LANGUAGES_KEY, record);
		}
	}

	private getReportableLanguages(): string[] {
		// The stored record is the source of truth: it holds the last day each
		// language was used, across all windows and launches, so the report is
		// every language used within the retention window.
		const stored = this.stateService.getItem<string>(AbstractUpdateService.ACTIVE_LANGUAGES_KEY);
		return reportableLanguages(
			parseActiveLanguageRecord(stored),
			Date.now(),
			AbstractUpdateService.ACTIVE_LANGUAGES_MAX_AGE_DAYS
		);
	}

	private getOrCreateTelemetryId(): string {
		let id = this.stateService.getItem<string>(AbstractUpdateService.TELEMETRY_ID_KEY);
		if (!id) {
			id = crypto.randomUUID();
			this.stateService.setItem(AbstractUpdateService.TELEMETRY_ID_KEY, id);
		}
		return id;
	}

	resetTelemetryId(): void {
		const newId = crypto.randomUUID();
		this.stateService.setItem(AbstractUpdateService.TELEMETRY_ID_KEY, newId);
	}
	// --- End Positron ---
}
