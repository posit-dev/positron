/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { IPositronPlotMetadata, PlotClientInstance, PlotClientLocation, PlotClientState } from '../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { ILanguageRuntimeMessageOutput, LanguageRuntimeSessionMode, RuntimeOnlineState, RuntimeOutputKind, RuntimeState, UiRuntimeNotifications } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeClientInstance, IRuntimeSessionService, RuntimeClientType } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { HTMLFileSystemProvider } from '../../../../platform/files/browser/htmlFileSystemProvider.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createSuggestedFileNameForPlot, DarkFilter, HistoryPolicy, IOpenImageInEditorOptions, IPositronPlotClient, IPositronPlotsService, PlotOpenTarget, PlotRenderFormat, PlotRenderSettings, PlotsDisplayLocation, POSITRON_PLOTS_LOCATION_CONTEXT, POSITRON_PLOTS_VIEW_ID, ZoomLevel } from '../../../services/positronPlots/common/positronPlots.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { StaticPlotClient } from '../../../services/positronPlots/common/staticPlotClient.js';
import { IStorageService, StorageTarget, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { openViewPreservingActiveTab } from '../../../services/views/browser/positronViews.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { getAgentAttribution, IAgentAttribution } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { IPlotSize, IPositronPlotSizingPolicy } from '../../../services/positronPlots/common/sizingPolicy.js';
import { PlotSizingPolicyAuto } from '../../../services/positronPlots/common/sizingPolicyAuto.js';
import { PlotSizingPolicySquare } from '../../../services/positronPlots/common/sizingPolicySquare.js';
import { PlotSizingPolicyFill } from '../../../services/positronPlots/common/sizingPolicyFill.js';
import { PlotSizingPolicyLandscape } from '../../../services/positronPlots/common/sizingPolicyLandscape.js';
import { PlotSizingPolicyPortrait } from '../../../services/positronPlots/common/sizingPolicyPortrait.js';
import { PlotSizingPolicyCustom } from '../../../services/positronPlots/common/sizingPolicyCustom.js';
import { IPositronNotebookOutputWebviewService } from '../../positronOutputWebview/browser/notebookOutputWebviewService.js';
import { IPositronIPyWidgetsService } from '../../../services/positronIPyWidgets/common/positronIPyWidgetsService.js';
import { Schemas } from '../../../../base/common/network.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { decodeImageDataUrl, getImageContentId, getImageExtensionForMimeType, parseImageDataUrl, toBase64ImageDataUrl } from '../../../services/positronPlots/common/imageDataUrl.js';
import { SavePlotOptions, showSavePlotModalDialog } from './modalDialogs/savePlotModalDialog.js';
import { showCopyPlotModalDialog } from './modalDialogs/copyPlotModalDialog.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { localize } from '../../../../nls.js';
import { PlotPoint, ShowHtmlFileDestination, UiFrontendEvent } from '../../../services/languageRuntime/common/positronUiComm.js';
import { IShowHtmlUriEvent } from '../../../services/languageRuntime/common/languageRuntimeUiClient.js';
import { IPositronPreviewService } from '../../positronPreview/browser/positronPreviewSevice.js';
import { NotebookOutputPlotClient } from './notebookOutputPlotClient.js';
import { HtmlPlotClient } from './htmlPlotClient.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IPositronWebviewPreloadService } from '../../../services/positronWebviewPreloads/browser/positronWebviewPreloadService.js';
import { PlotSizingPolicyIntrinsic } from '../../../services/positronPlots/common/sizingPolicyIntrinsic.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { getRemoteName } from '../../../../platform/remote/common/remoteHosts.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { WebviewPlotClient } from './webviewPlotClient.js';
import { ACTIVE_GROUP, AUX_WINDOW_GROUP, IEditorService, SIDE_GROUP } from '../../../services/editor/common/editorService.js';
import { URI } from '../../../../base/common/uri.js';
import { PositronPlotCommProxy } from '../../../services/languageRuntime/common/positronPlotCommProxy.js';
import { PlotResult, PlotRenderSettings as PlotRenderCommSettings } from '../../../services/languageRuntime/common/positronPlotComm.js';
import { DynamicPlotInstance } from './components/dynamicPlotInstance.js';
import { plotOriginFromCodeLocation } from './plotUtils.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ISettableObservable, observableValue } from '../../../../base/common/observable.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { IEphemeralStateService } from '../../../../platform/ephemeralState/common/ephemeralState.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { PlotSaveMemory } from './plotSaveMemory.js';
import { IPlotLocator, IPlotLocatorPoints, PlotLocatorState } from '../../../services/positronPlots/common/plotLocator.js';
import { PositronPlotRenderQueue } from '../../../services/languageRuntime/common/positronPlotRenderQueue.js';

/** The maximum number of recent executions to store. */
const MaxRecentExecutions = 10;

/**
 * Time in milliseconds to wait for the plot of a locator request that arrived before
 * the plot. The locator ends with no point if the plot does not arrive by then.
 */
const LocatorPlotWaitTimeout = 5_000;

/** The maximum number of plots with an active webview. */
const MaxActiveWebviewPlots = 5;

/**
 * The maximum number of surfaced plot messages to retain for recreation. Bounded
 * so a long-running session emitting many plots doesn't accumulate their message
 * payloads (which include image data) and sessions without limit.
 */
const MaxSurfacedPlotMessages = 32;

/** Time in milliseconds after which webview plots are deactivated if they're not selected. */
const WebviewPlotInactiveTimeout = 120_000;

/** Interval in milliseconds at which inactive webview plots are checked. */
const WebviewPlotInactiveInterval = 1_000;

/** The desktop-only command that shows a file in the OS file manager. */
const RevealInOSCommandId = 'revealFileInOS';

/** The key used to store the cached plot thumbnail descriptors */
const CachedPlotThumbnailDescriptorsKey = 'positron.plots.cachedPlotThumbnailDescriptors';

/** The key used to store the preferred plot sizing policy */
const SizingPolicyStorageKey = 'positron.plots.sizingPolicy';

/** The key used to store the custom plot size */
const CustomPlotSizeStorageKey = 'positron.plots.customPlotSize';

/** Whether the Save Plot dialog keeps the aspect ratio. */
export const SaveKeepAspectRatioStorageKey = 'positronPlots.saveKeepAspectRatio';
/** Whether the Copy Plot dialog keeps the aspect ratio. */
export const CopyKeepAspectRatioStorageKey = 'positronPlots.copyKeepAspectRatio';
export const CopyResolutionStorageKey = 'positronPlots.copyResolution';

/** The config key used to store the dark mode setting */
const OldDarkFilterModeConfigKey = 'positron.plots.darkFilter';
const DarkFilterModeConfigKey = 'plots.darkFilter';

/** The config key used to store the default plot sizing policy setting */
const DefaultSizingPolicyConfigKey = 'plots.defaultSizingPolicy';

/** The config key used to store the history policy setting */
const HistoryPolicyConfigKey = 'plots.historyPolicy';

/** The key used to store the default "Open in..." target. */
const DefaultOpenTargetStorageKey = 'positronPlots.defaultOpenTarget';

/** Legacy keys used for one-way migration to DefaultOpenTargetStorageKey. */
const LegacyDefaultEditorActionStorageKey = 'positronPlots.defaultEditorAction';

/**
 * ICachedPlotThumbnailDescriptor interface.
 */
interface ICachedPlotThumbnailDescriptor {
	readonly plotClientId: string;
	readonly thumbnailURI: string;
}

/**
 * Finds the sizing policy a plot was stored with. A stored custom size keeps its own
 * width and height, since the service's one custom policy may have changed since.
 */
export function findStoredSizingPolicy(stored: IPositronPlotMetadata['sizing_policy'], policies: readonly IPositronPlotSizingPolicy[]): IPositronPlotSizingPolicy | undefined {
	if (stored?.id === PlotSizingPolicyCustom.ID && stored.size) {
		return new PlotSizingPolicyCustom(stored.size);
	}
	return policies.find(policy => policy.id === stored?.id);
}

/**
* PositronPlotsService class.
*/
export class PositronPlotsService extends Disposable implements IPositronPlotsService {
	/** Needed for service branding in dependency injector. */
	declare readonly _serviceBrand: undefined;

	/** The map of cached plot thumbnail descriptors. */
	private readonly _cachedPlotThumbnailDescriptors = new Map<string, ICachedPlotThumbnailDescriptor>();

	/** The list of Positron plots. */
	private readonly _plots: IPositronPlotClient[] = [];

	/** The list of sizing policies. */
	private readonly _sizingPolicies: IPositronPlotSizingPolicy[] = [];

	/** The emitter for the onDidChangeHistoryPolicy event */
	private readonly _onDidChangeHistoryPolicy = new Emitter<HistoryPolicy>();

	/** The emitter for the onDidChangeDarkFilterMode event */
	private readonly _onDidChangeDarkFilterMode = new Emitter<DarkFilter>();

	/** The emitter for the onDidReplacePlots event */
	private readonly _onDidReplacePlots = new Emitter<IPositronPlotClient[]>();

	/** The emitter for the onDidEmitPlot event */
	private readonly _onDidEmitPlot = new Emitter<IPositronPlotClient>();

	/** The emitter for the onDidSelectPlot event */
	private readonly _onDidSelectPlot = new Emitter<string>();

	/** The emitter for the onDidRemovePlot event */
	private readonly _onDidRemovePlot = new Emitter<string>();

	/** The emitter for the onDidUpdatePlotMetadata event */
	private readonly _onDidUpdatePlotMetadata = new Emitter<string>();

	/** The emitter for the onDidChangePlotsRenderSettings event */
	private readonly _onDidChangePlotsRenderSettings = new Emitter<PlotRenderSettings>();

	/** The emitter for the _sizingPolicyEmitter event */
	private readonly _onDidChangeSizingPolicyEmitter = new Emitter<IPositronPlotSizingPolicy>;

	/** The emitter for the onDidChangeDisplayLocation event */
	private readonly _onDidChangeDisplayLocationEmitter = new Emitter<PlotsDisplayLocation>();

	/** The current display location of the plots pane */
	private _displayLocation: PlotsDisplayLocation = PlotsDisplayLocation.MainWindow;

	/** Context key for tracking display location */
	private _displayLocationContextKey: IContextKey<string>;

	/** The ID Of the currently selected plot, if any */
	private _selectedPlotId: string | undefined;

	/** The currently selected sizing policy. */
	private _selectedSizingPolicy: IPositronPlotSizingPolicy;

	/** A custom sizing policy, if we have one. */
	private _customSizingPolicy?: PlotSizingPolicyCustom;

	/** The intrinsic sizing policy. */
	private _intrinsicSizingPolicy: PlotSizingPolicyIntrinsic;

	/** The currently selected history policy. */
	private _selectedHistoryPolicy: HistoryPolicy = HistoryPolicy.Automatic;

	/** The currently selected dark filter mode. */
	private _selectedDarkFilterMode: DarkFilter = DarkFilter.Auto;

	/** Map of the time that a plot was last selected, keyed by the plot client's ID. */
	private _lastSelectedTimeByPlotId = new Map<string, number>();

	private _editorPlots = new Map<string, IPositronPlotClient>();

	/** Map of plot clients, keyed by their plot id as generated by the runtime */
	private _plotClientsByComm = new Map<string, Array<PlotClientInstance>>();

	private _plotCommProxies = new Map<string, PositronPlotCommProxy>();

	/**
	 * A map of render queues, keyed by session ID. Each session has its own render queue
	 * to ensure only one plot render at a time is executed per session.
	 */
	private _renderQueues = new Map<string, PositronPlotRenderQueue>();

	/**
	 * A map of recently executed code; the map is from the parent ID to the
	 * code executed. We keep around the last 10 executions so that when a plot
	 * is emitted, we can generally find the code that generated it and display
	 * it in the plot view.
	 */
	private readonly _recentExecutions = new Map<string, string>();

	/** The IDs of each session's recent executions, oldest first. */
	private readonly _recentExecutionIds = new Map<string, string[]>();

	/** The AI agents that ran recent executions, keyed by execution ID, oldest first. */
	private readonly _recentAgentExecutions = new Map<string, IAgentAttribution>();

	/**
	 * A map of plot id to the runtime message (and its session) that produced a
	 * plot surfaced in the Plots pane from a console or notebook console. A
	 * console keeps showing a plot preview even after the user clears the Plots
	 * pane; clicking that preview reselects the plot by id, so we keep the
	 * originating message around to recreate the plot on demand (see
	 * {@link selectPlot}).
	 *
	 * Bounded to the most recent {@link MaxSurfacedPlotMessages} entries (via
	 * {@link rememberSurfacedPlotMessage}) so the retained message payloads and
	 * sessions don't accumulate without limit.
	 */
	private readonly _surfacedPlotMessages = new Map<string, { message: ILanguageRuntimeMessageOutput; session: ILanguageRuntimeSession }>();

	/** The current plot rendering settings. */
	private readonly _plotsRenderSettings: ISettableObservable<PlotRenderSettings>;

	/** The folder and format of the last plot save in this workspace */
	private readonly _saveMemory: PlotSaveMemory;

	/** Tracks the active locator() request. */
	private readonly _locatorState = this._register(new PlotLocatorState());

	/** Waits for the plot of the active locator to arrive, when the request came first. */
	private readonly _locatorPlotWait = this._register(new MutableDisposable<DisposableStore>());

	/** The listeners of each attached session. Removed with the session. */
	private readonly _sessionListeners = this._register(new DisposableMap<string, DisposableStore>());

	/** Creates the Positron plots service instance */
	constructor(
		@IClipboardService private _clipboardService: IClipboardService,
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEphemeralStateService ephemeralStateService: IEphemeralStateService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IFileDialogService private readonly _fileDialogService: IFileDialogService,
		@IFileService private readonly _fileService: IFileService,
		@ILabelService private readonly _labelService: ILabelService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IOpenerService private _openerService: IOpenerService,
		@IPositronConsoleService private readonly _positronConsoleService: IPositronConsoleService,
		@IPositronIPyWidgetsService private _positronIPyWidgetsService: IPositronIPyWidgetsService,
		@IPositronNotebookOutputWebviewService private _notebookOutputWebviewService: IPositronNotebookOutputWebviewService,
		@IPositronPreviewService private _positronPreviewService: IPositronPreviewService,
		@IPositronWebviewPreloadService private _positronWebviewPreloadService: IPositronWebviewPreloadService,
		@IRuntimeSessionService private _runtimeSessionService: IRuntimeSessionService,
		@IStorageService private _storageService: IStorageService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IViewsService private _viewsService: IViewsService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super();

		this._saveMemory = new PlotSaveMemory(ephemeralStateService, this._fileService, workspaceContextService.getWorkspace().id);

		// Initialize the display location context key
		this._displayLocationContextKey = POSITRON_PLOTS_LOCATION_CONTEXT.bindTo(contextKeyService);
		this._displayLocationContextKey.set(PlotsDisplayLocation.MainWindow);

		// Register for language runtime service startups
		this._register(this._runtimeSessionService.onDidStartRuntime((runtime) => {
			this.attachRuntime(runtime);
		}));

		// Register for session deletions to clean up render queues
		this._register(this._runtimeSessionService.onDidDeleteRuntimeSession((sessionId) => {
			this._sessionListeners.deleteAndDispose(sessionId);
			// Remove the render queue for this session
			if (this._renderQueues.has(sessionId)) {
				const renderQueue = this._renderQueues.get(sessionId);
				if (renderQueue) {
					renderQueue.dispose();
				}
				this._renderQueues.delete(sessionId);
			}
			for (const id of this._recentExecutionIds.get(sessionId) ?? []) {
				this._recentExecutions.delete(id);
			}
			this._recentExecutionIds.delete(sessionId);
		}));

		// Register for UI comm events
		this._register(this._runtimeSessionService.onDidReceiveRuntimeEvent(async event => {
			// If we have a new HTML file to show, turn it into a webview plot.
			if (event.event.name === UiFrontendEvent.ShowHtmlFile) {
				const data = event.event.data as IShowHtmlUriEvent;
				if (data.event.destination === ShowHtmlFileDestination.Plot) {
					await this.createWebviewPlot(event.session_id, data);
				}
			}
		}));

		// Listen for plots being selected and update the selected plot ID
		this._register(this._onDidSelectPlot.event((id) => {
			this._selectedPlotId = id;
			const selectedPlot = this._plots.find((plot) => plot.id === id);
			if (selectedPlot instanceof PlotClientInstance) {
				this.setSelectedSizingPolicy(selectedPlot.sizingPolicy);
			}
		}));

		// Remember which AI agent ran each recent execution, so its plots can
		// be attributed to it.
		this._register(this._positronConsoleService.onDidExecuteCode((event) => {
			const agent = getAgentAttribution(event.attribution);
			if (!agent) {
				return;
			}
			this._recentAgentExecutions.set(event.executionId, agent);
			if (this._recentAgentExecutions.size > MaxRecentExecutions) {
				this._recentAgentExecutions.delete(this._recentAgentExecutions.keys().next().value!);
			}
		}));

		// Listen for plot clients being created by the IPyWidget service and register them with the plots service
		// so they can be displayed in the plots pane.
		this._register(this._positronIPyWidgetsService.onDidCreatePlot((plotClient) => {
			this.registerWebviewPlotClient(plotClient, true, plotClient.metadata.execution_id);
		}));
		// Listen for plot clients from the holoviews service and register them with the plots
		// service so they can be displayed in the plots pane.
		this._register(this._positronWebviewPreloadService.onDidCreatePlot((plotClient) => {
			this.registerWebviewPlotClient(plotClient, true, plotClient.metadata.execution_id);
		}));

		// When the storage service is about to save state, store policies and cached plot thumbnail descriptors.
		this._register(this._storageService.onWillSaveState(() => {
			this._storageService.store(
				SizingPolicyStorageKey,
				this._selectedSizingPolicy.id,
				StorageScope.WORKSPACE,
				StorageTarget.MACHINE);

			if (this._customSizingPolicy) {
				// If we have a custom sizing policy, store it in the workspace storage
				this._storageService.store(
					CustomPlotSizeStorageKey,
					JSON.stringify(this._customSizingPolicy.size),
					StorageScope.WORKSPACE,
					StorageTarget.MACHINE);
			} else {
				// If we don't, clear the custom plot size from storage
				this._storageService.store(
					CustomPlotSizeStorageKey,
					undefined,
					StorageScope.WORKSPACE,
					StorageTarget.MACHINE);
			}

			// Enumerate the plot clients and update the cached plot thumbnail descriptors.
			const keysToDelete: Set<string> = new Set(this._cachedPlotThumbnailDescriptors.keys());
			this._plots.forEach(plotClient => {
				keysToDelete.delete(plotClient.id);
				if (plotClient instanceof PlotClientInstance) {
					if (plotClient.lastRender?.uri) {
						this._cachedPlotThumbnailDescriptors.set(plotClient.id, {
							plotClientId: plotClient.id,
							thumbnailURI: plotClient.lastRender.uri
						});
					}
				} else if (plotClient instanceof HtmlPlotClient) {
					if (plotClient.thumbnailUri) {
						this._cachedPlotThumbnailDescriptors.set(plotClient.id, {
							plotClientId: plotClient.id,
							thumbnailURI: plotClient.thumbnailUri
						});
					}
				}

				this.storePlotMetadata(plotClient.metadata);
			});

			// Delete any cached plot thumbnail descriptors that are no longer valid.
			keysToDelete.forEach(key => this._cachedPlotThumbnailDescriptors.delete(key));

			// Update the cached plot thumbnail descriptors in workspace storage.
			if (this._cachedPlotThumbnailDescriptors.size) {
				this._storageService.store(
					CachedPlotThumbnailDescriptorsKey,
					JSON.stringify([...this._cachedPlotThumbnailDescriptors.values()]),
					StorageScope.WORKSPACE,
					StorageTarget.MACHINE);
			} else {
				this._storageService.store(
					CachedPlotThumbnailDescriptorsKey,
					undefined,
					StorageScope.WORKSPACE,
					StorageTarget.MACHINE);
			}
		}));

		// Listen for changes to the dark mode configuration
		this._selectedDarkFilterMode = this.getDarkFilterSetting();
		this._register(this._configurationService.onDidChangeConfiguration((evt) => {
			if (evt.affectsConfiguration(DarkFilterModeConfigKey) || evt.affectsConfiguration(OldDarkFilterModeConfigKey)) {
				const newMode = this.getDarkFilterSetting();
				if (newMode && newMode !== this.darkFilterMode) {
					this._selectedDarkFilterMode = newMode;
					this._onDidChangeDarkFilterMode.fire(newMode);
				}
			}
		}));

		// Listen for changes to the history policy configuration
		this._register(this._configurationService.onDidChangeConfiguration((evt) => {
			if (evt.affectsConfiguration(HistoryPolicyConfigKey)) {
				const newPolicy = this.getHistoryPolicySetting();
				if (newPolicy && newPolicy !== this.historyPolicy) {
					this._selectedHistoryPolicy = newPolicy;
					this._onDidChangeHistoryPolicy.fire(newPolicy);
				}
			}
		}));

		// When the extension service is about to stop, remove any HTML plots
		// from the plots list. These plots are backed by a proxy that runs in
		// the extension host, so may become invalid when the extension host is
		// stopped.
		this._register(this._extensionService.onWillStop((e) => {
			// Nothing to do if there are no plots
			if (this._plots.length === 0) {
				return;
			}
			let removedSelectedPlot = false;
			this._plots.forEach((plot, index) => {
				if (plot instanceof HtmlPlotClient) {
					plot.dispose();
					if (this._selectedPlotId === plot.id) {
						removedSelectedPlot = true;
					}
					this._plots.splice(index, 1);
				}
			});

			this._onDidReplacePlots.fire(this._plots);

			// If we removed the selected plot, select the first plot in the list
			if (removedSelectedPlot && this._plots.length > 0) {
				this.selectPlot(this._plots[0].id);
			}
		}));

		// Create the default sizing policy
		this._selectedSizingPolicy = new PlotSizingPolicyAuto();
		this._sizingPolicies.push(this._selectedSizingPolicy);

		// Add some other nifty sizing policies
		this._sizingPolicies.push(new PlotSizingPolicySquare());
		this._sizingPolicies.push(new PlotSizingPolicyLandscape());
		this._sizingPolicies.push(new PlotSizingPolicyPortrait());
		this._sizingPolicies.push(new PlotSizingPolicyFill());
		this._intrinsicSizingPolicy = new PlotSizingPolicyIntrinsic();
		this._sizingPolicies.push(this._intrinsicSizingPolicy);

		// See if there's a custom size policy in storage, and retrieve it if so
		const customSizingPolicy = this._storageService.get(
			CustomPlotSizeStorageKey,
			StorageScope.WORKSPACE);
		if (customSizingPolicy) {
			try {
				// Parse the custom size policy and create a new custom sizing policy
				const size = JSON.parse(customSizingPolicy) as IPlotSize;
				this._customSizingPolicy = new PlotSizingPolicyCustom(size);
				this._sizingPolicies.push(this._customSizingPolicy);
			} catch (error) {
				console.warn(`Error parsing custom plot size: ${error}`);
			}
		}

		// Initialize history policy from configuration
		this._selectedHistoryPolicy = this.getHistoryPolicySetting();

		// Load the cached plot thumbnail descriptors from workspace storage.
		const cachedPlotThumbnailDescriptorsJSON = this._storageService.get(CachedPlotThumbnailDescriptorsKey, StorageScope.WORKSPACE);
		if (cachedPlotThumbnailDescriptorsJSON) {
			try {
				// Parse the cached plot thumbnail descriptors.
				const cachedPlotThumbnailDescriptors = JSON.parse(cachedPlotThumbnailDescriptorsJSON) as ICachedPlotThumbnailDescriptor[];

				// Initialize the cached plot thumbnail descriptors.
				for (const cachedPlotThumbnailDescriptor of cachedPlotThumbnailDescriptors) {
					this._cachedPlotThumbnailDescriptors.set(cachedPlotThumbnailDescriptor.plotClientId, cachedPlotThumbnailDescriptor);
				}
			} catch (error) {
				this._logService.error(`Error parsing cached plot thumbnail descriptors: ${error}`);
			}
		}

		// When a plot is selected, update its last selected time.
		this._register(this._onDidSelectPlot.event(async (id) => {
			this._lastSelectedTimeByPlotId.set(id, Date.now());
		}));

		// Start an interval that checks for inactive webview plots and deactivates them.
		this._register(DOM.disposableWindowInterval(
			DOM.getActiveWindow(),
			() => {
				// Update the last selected time for the current selected plot.
				const now = Date.now();
				if (this._selectedPlotId) {
					this._lastSelectedTimeByPlotId.set(this._selectedPlotId, now);
				}

				// Get the active webview plots.
				const activeWebviewPlots = this._plots.filter(isActiveWebviewPlot);

				// Deactivate webview plots that have not been selected for a while.
				for (const plotClient of activeWebviewPlots) {
					const selectedTime = this._lastSelectedTimeByPlotId.get(plotClient.id);
					if (selectedTime && selectedTime + WebviewPlotInactiveTimeout < now) {
						this._logService.debug(
							`Deactivating plot '${plotClient.id}'; last selected ` +
							`${WebviewPlotInactiveTimeout / 1000} seconds ago`,
						);
						plotClient.deactivate();
					}
				}
			}, WebviewPlotInactiveInterval));

		// Initialise current render settings state. These defaults will be changed
		// at the first render of the plots pane. Plots pre-rendered before then stay
		// at these settings until the runtime is idle, so match the screen's density.
		this._plotsRenderSettings = observableValue<PlotRenderSettings>('plots-render-settings', {
			size: {
				width: 640,
				height: 400,
			},
			pixel_ratio: DOM.getActiveWindow().devicePixelRatio,
			format: PlotRenderFormat.Png,
		});
		this.onDidChangePlotsRenderSettings = Event.fromObservable(this._plotsRenderSettings);
	}

	/**
	 * Raises the Plots pane.
	 * @param executionId The ID of the execution that produced the plot, if known.
	 */
	private _showPlotsPane(executionId?: string) {
		// Only open the plots view in the main window if that's where plots are currently displayed.
		// If plots are in the auxiliary window, don't open the main window view.
		if (this._displayLocation === PlotsDisplayLocation.MainWindow) {
			if (executionId && this._positronConsoleService.shouldPreserveActiveTab(executionId)) {
				openViewPreservingActiveTab(POSITRON_PLOTS_VIEW_ID, this._viewsService, this._viewDescriptorService);
			} else {
				this._viewsService.openView(POSITRON_PLOTS_VIEW_ID, false);
			}
		}
	}

	/**
	 * Gets the ID of a session's most recent execution, for plot events that don't carry one.
	 */
	private mostRecentExecutionId(sessionId: string): string | undefined {
		return this._recentExecutionIds.get(sessionId)?.at(-1);
	}

	/** Makes a background plot available to capture even if its view is never mounted. */
	private async renderUnrenderedPlot(plotClient: PlotClientInstance): Promise<void> {
		if (plotClient.lastRender || plotClient.state !== PlotClientState.Unrendered) {
			return;
		}
		try {
			const intrinsicSize = await plotClient.getIntrinsicSize();
			// The visible view or a pre-render may have taken care of the first render while we waited.
			if (plotClient.lastRender || plotClient.state !== PlotClientState.Unrendered) {
				return;
			}
			const settings = this.getPlotsRenderSettings();
			const size = plotClient.sizingPolicy instanceof PlotSizingPolicyIntrinsic && !intrinsicSize
				? settings.size
				: plotClient.sizingPolicy.getPlotSize(settings.size);
			await plotClient.render(size, settings.pixel_ratio, settings.format);
		} catch (err) {
			if (!isCancellationError(err)) {
				this._logService.warn(`Failed to render background plot ${plotClient.id}: ${err}`);
			}
		}
	}

	openPlotInNewWindow(): void {

		if (!this._selectedPlotId) {
			throw new Error('Cannot open plot in new window: no plot selected');
		}

		const selectedPlot = this._plots.find(plot => plot.id === this._selectedPlotId);
		if (!selectedPlot) {
			throw new Error(`Cannot open plot in new window: plot ${this._selectedPlotId} not found`);
		}

		if (selectedPlot instanceof HtmlPlotClient) {
			this._openerService.open(selectedPlot.uri,
				{ openExternal: true, fromUserGesture: true });
		} else if (selectedPlot instanceof DynamicPlotInstance) {
		} else {
			throw new Error(`Cannot open plot in new window: plot ${this._selectedPlotId} is not an HTML plot`);
		}
	}

	/**
	 * Gets the currently known sizing policies.
	 */
	get sizingPolicies() {
		return this._sizingPolicies;
	}

	/**
	 * Gets the currently selected sizing policy.
	 */
	get selectedSizingPolicy() {
		return this._selectedSizingPolicy;
	}

	/**
	 * Gets the current history policy.
	 */
	get historyPolicy() {
		return this._selectedHistoryPolicy;
	}

	/**
	 * Gets the dark filter setting value, checking both new and old settings.
	 * @returns The dark filter mode
	 */
	private getDarkFilterSetting(): DarkFilter {
		// First check the new setting
		const newValue = this._configurationService.getValue<DarkFilter>(DarkFilterModeConfigKey);
		if (newValue !== undefined) {
			return newValue;
		}

		// Fall back to the old setting
		return this._configurationService.getValue<DarkFilter>(OldDarkFilterModeConfigKey) ?? DarkFilter.Auto;
	}

	/**
	 * Gets the history policy setting value from configuration.
	 * @returns The history policy
	 */
	private getHistoryPolicySetting(): HistoryPolicy {
		return this._configurationService.getValue<HistoryPolicy>(HistoryPolicyConfigKey) ?? HistoryPolicy.Automatic;
	}

	get darkFilterMode() {
		return this._selectedDarkFilterMode;
	}

	/**
	 * Gets the current display location.
	 */
	get displayLocation(): PlotsDisplayLocation {
		return this._displayLocation;
	}

	/**
	 * Event fired when the display location changes.
	 */
	readonly onDidChangeDisplayLocation: Event<PlotsDisplayLocation> = this._onDidChangeDisplayLocationEmitter.event;

	/**
	 * Sets the display location of the plots pane.
	 */
	setDisplayLocation(location: PlotsDisplayLocation): void {
		if (this._displayLocation !== location) {
			this._displayLocation = location;
			// Update the context key to show/hide the view
			this._displayLocationContextKey.set(location);
			this._onDidChangeDisplayLocationEmitter.fire(location);
		}
	}

	/**
	 * Gets the default sizing policy as defined in the setting.
	 */
	getDefaultSizingPolicy(): IPositronPlotSizingPolicy {
		const defaultPolicyId = this._configurationService.getValue<string>(DefaultSizingPolicyConfigKey) ?? 'auto';
		const policy = this._sizingPolicies.find(policy => policy.id === defaultPolicyId);
		return policy ?? this._sizingPolicies.find(policy => policy.id === 'auto')!;
	}

	/**
	 * Gets the sizing policy a new plot from a language starts with.
	 *
	 * @param languageId The language of the runtime that made the plot.
	 */
	private getDefaultSizingPolicyForLanguage(languageId: string | undefined): IPositronPlotSizingPolicy {
		const policy = this.getDefaultSizingPolicy();
		// Python plots know their own size (e.g. a matplotlib figsize), so Auto means Intrinsic.
		if (languageId === 'python' && policy.id === PlotSizingPolicyAuto.ID) {
			return this._intrinsicSizingPolicy;
		}
		return policy;
	}

	/**
	 * Gets the settings a runtime should pre-render its new plots at. The size comes from
	 * the selected plot's sizing policy, so it can differ from what a new plot's view asks for.
	 *
	 * @param languageId The language of the runtime.
	 */
	private getRenderSettingsForNewPlots(languageId: string): PlotRenderCommSettings {
		const settings = this.getPlotsRenderSettings();
		// Omit the size for plots drawn at their intrinsic size. Only Python's kernel
		// accepts settings without a size; Ark still requires one.
		if (languageId === 'python' &&
			this.getDefaultSizingPolicyForLanguage(languageId) instanceof PlotSizingPolicyIntrinsic) {
			return { pixel_ratio: settings.pixel_ratio, format: settings.format };
		}
		return settings;
	}

	/**
	 * Gets the cached plot thumbnail URI for a given plot ID.
	 * @param plotId The plot ID to get the thumbnail URI for.
	 * @returns The thumbnail URI for the plot, or undefined if not found.
	 */
	getCachedPlotThumbnailURI(plotId: string) {
		return this._cachedPlotThumbnailDescriptors.get(plotId)?.thumbnailURI;
	}

	/**
	 * Selects a new sizing policy and fires an event indicating that the policy
	 * has changed.
	 *
	 * @param id The sizing policy ID to select.
	 */
	selectSizingPolicy(id: string): void {
		// Is this the currently selected policy?
		if (this.selectedSizingPolicy.id === id) {
			return;
		}

		// Find the policy with the given ID
		const policy = this._sizingPolicies.find(policy => policy.id === id);
		if (!policy) {
			throw new Error(`Invalid sizing policy ID: ${id}`);
		}

		this.setSelectedSizingPolicy(policy);
		const selectedPlot = this._plots.find((plot) => this.selectedPlotId === plot.id);
		if (selectedPlot instanceof PlotClientInstance) {
			selectedPlot.sizingPolicy = policy;
		}
	}

	setEditorSizingPolicy(plotId: string, policyId: string): void {
		const plot = this._editorPlots.get(plotId);
		if (plot instanceof PlotClientInstance) {
			const policy = this._sizingPolicies.find(policy => policy.id === policyId);
			if (policy) {
				plot.sizingPolicy = policy;
			} else {
				this._notificationService.error(localize('positronPlots.sizing.invalidSizingPolicy', 'Invalid sizing policy: {0}', policyId));
			}
		} else {
			this._notificationService.error(localize('positronPlots.sizing.invalidPlotType', 'Cannot set size for this plot type'));
		}
	}

	/**
	 * Sets a custom plot size and applies it as a custom sizing policy.
	 *
	 * @param size The new custom plot size.
	 */
	setCustomPlotSize(size: IPlotSize): void {
		// See if we already have a custom sizing policy; if we do, remove it so
		// we can add a new one (currently we only support one custom sizing
		// policy at a time)
		if (this._customSizingPolicy) {
			this._sizingPolicies.splice(this._sizingPolicies.indexOf(this._customSizingPolicy), 1);
		}

		// Create and apply the new custom sizing policy
		const policy = new PlotSizingPolicyCustom(size);
		this._sizingPolicies.push(policy);
		this._selectedSizingPolicy = policy;
		this._customSizingPolicy = policy;
	}

	/**
	 * Clears the custom plot size, if one is set. If the custom plot size policy is in use,
	 * switch to the automatic sizing policy.
	 */
	clearCustomPlotSize(): void {
		// Check to see whether the custom sizing policy is currently in use
		const currentPolicy = this._customSizingPolicy === this._selectedSizingPolicy;

		if (this._customSizingPolicy) {
			// If there's a custom sizing policy, remove it from the list of
			// sizing policies.
			this._sizingPolicies.splice(this._sizingPolicies.indexOf(this._customSizingPolicy), 1);
			this._customSizingPolicy = undefined;

			// If the custom sizing policy was in use, switch to the automatic
			// sizing policy.
			if (currentPolicy) {
				this._selectedSizingPolicy = new PlotSizingPolicyAuto();
			}
		}
	}

	/**
	 * Selects a new history policy and fires an event indicating that the policy
	 * has changed.
	 */
	selectHistoryPolicy(policy: HistoryPolicy): void {
		// Is this the currently selected policy?
		if (this.historyPolicy === policy) {
			return;
		}

		this._selectedHistoryPolicy = policy;
		this._onDidChangeHistoryPolicy.fire(policy);
	}

	/**
	 * Selects a new dark filter mode.
	 */
	setDarkFilterMode(mode: DarkFilter): void {
		// Is this the currently selected policy?
		if (this.darkFilterMode === mode) {
			return;
		}

		this._selectedDarkFilterMode = mode;
		this._onDidChangeDarkFilterMode.fire(mode);
	}

	get activeLocator(): IPlotLocator | undefined {
		return this._locatorState.activeLocator;
	}

	get onDidChangeLocator(): Event<IPlotLocator | undefined> {
		return this._locatorState.onDidChangeLocator;
	}

	get locatorPoints(): IPlotLocatorPoints | undefined {
		return this._locatorState.points;
	}

	get onDidChangeLocatorPoints(): Event<IPlotLocatorPoints | undefined> {
		return this._locatorState.onDidChangePoints;
	}

	locatePlotPoint(sessionId: string, plotId: string, size: IPlotSize, executionId?: string): Promise<PlotPoint | undefined> {
		const locator: IPlotLocator = { sessionId, plotId, size, executionId };
		const result = this._locatorState.begin(locator);
		if (this.hasPlot(sessionId, plotId)) {
			this._locatorPlotWait.clear();
			this._showLocatorPlot(plotId);
		} else {
			this._waitForLocatorPlot(locator);
		}
		return result;
	}

	/**
	 * Selects the plot of a locator request and raises the Plots pane.
	 */
	private _showLocatorPlot(plotId: string): void {
		this.selectPlot(plotId);
		this._showPlotsPane();
	}

	/**
	 * Waits for the plot of a locator request that arrived before the plot itself. The kernel
	 * sends the plot on IOPub and the request on stdin, so the request can win the race. The
	 * locator ends with `undefined` if the plot does not arrive in time.
	 */
	private _waitForLocatorPlot(locator: IPlotLocator): void {
		const store = new DisposableStore();
		this._locatorPlotWait.value = store;

		store.add(this.onDidEmitPlot(plot => {
			if (plot.id === locator.plotId && this.hasPlot(locator.sessionId, locator.plotId)) {
				this._locatorPlotWait.clear();
				this._showLocatorPlot(locator.plotId);
			}
		}));

		// Stop waiting when this locator ends for any other reason.
		store.add(this._locatorState.onDidChangeLocator(active => {
			if (active !== locator) {
				this._locatorPlotWait.clear();
			}
		}));

		disposableTimeout(() => {
			this._locatorPlotWait.clear();
			if (this._locatorState.activeLocator === locator) {
				this._logService.warn(`Plot ${locator.plotId} for locator() did not arrive in time; ending the locator`);
				this._locatorState.resolve(undefined);
			}
		}, LocatorPlotWaitTimeout, store);
	}

	resolveLocator(point: PlotPoint | undefined): void {
		this._locatorState.resolve(point);
	}

	/**
	 * Ends the active locator, and removes the chosen points, if their plot is no longer in the
	 * Plots pane.
	 */
	private _cancelLocatorIfPlotGone(): void {
		// A plot that has not arrived yet is not gone.
		if (this._locatorPlotWait.value) {
			return;
		}
		const plotId = (this._locatorState.activeLocator ?? this._locatorState.points)?.plotId;
		if (plotId && !this._plots.some(plot => plot.id === plotId)) {
			this._locatorState.cancelPlot(plotId);
		}
	}

	/**
	 * Attaches to a language runtime session.
	 *
	 * @param session The language session to attach to.
	 */
	private attachRuntime(session: ILanguageRuntimeSession) {
		// The session is attached again each time it reconnects; replace the
		// listeners of the previous attach.
		const sessionListeners = new DisposableStore();
		this._sessionListeners.set(session.sessionId, sessionListeners);

		// End a locator() request when the session leaves the busy states. Interrupting
		// and Offline are not listed on purpose: R is still waiting in locator() then.
		sessionListeners.add(session.onDidChangeRuntimeState(state => {
			switch (state) {
				case RuntimeState.Idle:
					// The session also goes idle after each comm request that the kernel
					// answers while R waits in locator(), for example a Variables request.
					// When the waiting execute request is known, only its own Idle (below)
					// ends the locator.
					this._locatorState.cancelExecution(session.sessionId, undefined);
					break;
				case RuntimeState.Ready:
				case RuntimeState.Exiting:
				case RuntimeState.Exited:
				case RuntimeState.Restarting:
				case RuntimeState.Starting:
				case RuntimeState.Uninitialized:
					this._locatorState.cancelSession(session.sessionId);
					break;
			}
		}));

		// End a locator() request when the execute request that waits for it goes idle,
		// for example after an interrupt or an error.
		sessionListeners.add(session.onDidReceiveRuntimeMessageState(message => {
			if (message.state === RuntimeOnlineState.Idle) {
				this._locatorState.cancelExecution(session.sessionId, message.parent_id);
			}
		}));

		// Get the list of existing plot clients; these are expected in the
		// case of reconnecting to a running language runtime, and represent
		// the user's active set of plot objects.
		session.listClients(RuntimeClientType.Plot).then(clients => {
			const plotClients: Array<PlotClientInstance> = [];
			clients.forEach((client) => {
				if (client.getClientType() === RuntimeClientType.Plot) {
					// Check to see if we we already have a plot client for this
					// client ID. If so, we don't need to do anything.
					if (this.hasPlot(session.runtimeMetadata.runtimeId, client.getClientId())) {
						return;
					}

					// Attempt to load the metadata for this plot from storage
					const storedMetadata = this._storageService.get(
						this.generateStorageKey(session.sessionId, client.getClientId()),
						StorageScope.WORKSPACE);

					// If we have metadata, try to parse it and register the plot
					let registered = false;
					if (storedMetadata) {
						try {
							// Parse the plot metadata. If the metadata doesn't have a suggested file name, generate one.
							const metadata = JSON.parse(storedMetadata) as IPositronPlotMetadata;
							if (!metadata.suggested_file_name) {
								metadata.suggested_file_name = createSuggestedFileNameForPlot(this._storageService);
							}
							metadata.language = session.runtimeMetadata.languageId;

							if (!metadata.zoom_level) {
								metadata.zoom_level = ZoomLevel.Fit;
							}

							const commProxy = this.createCommProxy(client, metadata);
							plotClients.push(this.createRuntimePlotClient(commProxy, metadata));
							registered = true;

						} catch (error) {
							console.warn(`Error parsing plot metadata: ${error}`);
						}

					}
					// If we don't have metadata, register the plot with a default metadata object
					if (!registered) {
						const metadata: IPositronPlotMetadata = {
							created: Date.now(),
							id: client.getClientId(),
							session_id: session.sessionId,
							code: '',
							location: PlotClientLocation.View,
							suggested_file_name: createSuggestedFileNameForPlot(this._storageService),
							language: session.runtimeMetadata.languageId,
							zoom_level: ZoomLevel.Fit,
						};
						const commProxy = this.createCommProxy(client, metadata);
						const plotClient = this.createRuntimePlotClient(commProxy, metadata);
						// Fetch metadata from the backend to populate kind, name, execution_id, and code
						this.fetchAndUpdateMetadata(commProxy, metadata, plotClient);
						plotClients.push(plotClient);
					}
				} else {
					console.warn(
						`Unexpected client type ${client.getClientType()} ` +
						`(expected ${RuntimeClientType.Plot})`);
				}
			});

			// If we have no plot clients, we're done
			if (plotClients.length === 0) {
				return;
			}

			// Before we start registering plots, take note of whether we have
			// any plots already registered.
			const wasEmpty = this._plots.length === 0;

			// Register each plot client with the plots service, but don't fire the
			// events.
			plotClients.forEach((client) => {
				this.registerPlotClient(client, false);
				// Check if the plot also needs to be restored to an editor tab
				this.restoreEditorPlot(client.metadata.id, session.sessionId, this._plotCommProxies.get(client.metadata.id)!);
			});

			// Re-sort the plots by creation time since we may have added new ones that are
			// out of order.
			this._plots.sort((a, b) => a.metadata.created - b.metadata.created);

			// Fire the onDidReplacePlots event
			this._onDidReplacePlots.fire(this._plots);

			// If we had no plots before, select the first one
			if (wasEmpty && this._plots.length > 0) {
				this.selectPlot(this._plots[0].id);
			}
		});

		sessionListeners.add(session.onDidReceiveRuntimeMessageInput((message) => {
			// Add this code to the recent executions map. If the map is
			// already at the maximum size, remove the oldest entry.
			let recentExecutionIds = this._recentExecutionIds.get(session.sessionId);
			if (!recentExecutionIds) {
				recentExecutionIds = [];
				this._recentExecutionIds.set(session.sessionId, recentExecutionIds);
			}
			recentExecutionIds.push(message.parent_id);
			if (recentExecutionIds.length > MaxRecentExecutions) {
				const id = recentExecutionIds.shift();
				if (id) {
					this._recentExecutions.delete(id);
				}
			}
			this._recentExecutions.set(message.parent_id, message.code);
		}));

		// Listen for new dynamic plots being emitted, and register each one
		// with the plots service.
		sessionListeners.add(session.onDidCreateClientInstance((event) => {
			if (event.client.getClientType() === RuntimeClientType.Plot) {
				const clientId = event.client.getClientId();

				// Check to see if we we already have a plot client for this
				// client ID. If so, we don't need to do anything.
				if (this.hasPlot(session.sessionId, clientId)) {
					return;
				}

				// Get the code that generated this plot, if we have it
				const code = this._recentExecutions.has(event.message.parent_id) ?
					this._recentExecutions.get(event.message.parent_id)! : '';

				// Python sends the name and kind here, so the plot isn't relabeled when
				// the metadata reply arrives after the cell.
				const data = event.message.data as { pre_render?: PlotResult; name?: string; kind?: string };

				// Create the metadata object
				const metadata: IPositronPlotMetadata = {
					created: Date.parse(event.message.when),
					id: clientId,
					session_id: session.sessionId,
					code,
					name: data?.name,
					kind: data?.kind,
					suggested_file_name: createSuggestedFileNameForPlot(this._storageService),
					language: session.runtimeMetadata.languageId,
					zoom_level: ZoomLevel.Fit,
				};

				// Register the plot client
				const commProxy = this.createCommProxy(event.client, metadata);
				const plotClient = this.createRuntimePlotClient(
					commProxy, metadata, PlotClientLocation.View, data?.pre_render);
				// Fetch metadata from the backend to populate kind, name, execution_id, and code
				this.fetchAndUpdateMetadata(commProxy, metadata, plotClient);
				this.registerPlotClient(plotClient, true);

				// Ark opens plot comms without a parent ID, so fall back to the session's latest execution.
				const executionId = event.message.parent_id || this.mostRecentExecutionId(session.sessionId);
				if (executionId && this._positronConsoleService.shouldPreserveActiveTab(executionId)) {
					void this.renderUnrenderedPlot(plotClient);
				}

				// Raise the Plots pane so the plot is visible.
				this._showPlotsPane(executionId);
			}
		}));

		// Configure console-specific behavior. This applies to regular console
		// sessions as well as notebook sessions that have a console attached
		// ("notebook consoles"). Notebook consoles surface their static plots in
		// the Plots pane too, but passively: the pane is populated without being
		// raised. Plain notebooks (no console) render their plots inline in the
		// notebook and are excluded below.
		const isConsole = session.metadata.sessionMode === LanguageRuntimeSessionMode.Console;
		const isNotebook = session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook;
		if (isConsole || isNotebook) {
			// Determines whether this session's plots should be surfaced in the
			// Plots pane, and whether adding them should raise the pane. Console
			// sessions always do and raise the pane; notebook sessions only do so
			// once a console is attached, and never raise the pane. This is
			// evaluated per message because a notebook console may attach after
			// the session starts.
			const getPlotsPaneBehavior = (): { surface: boolean; raisePane: boolean } => {
				if (isConsole) {
					return { surface: true, raisePane: true };
				}
				const hasConsole = this._runtimeSessionService.getActiveSession(session.sessionId)?.hasConsole ?? false;
				return { surface: hasConsole, raisePane: false };
			};

			// Listen for static plots being emitted, and register each one with
			// the plots service.
			const handleDidReceiveRuntimeMessageOutput = (message: ILanguageRuntimeMessageOutput) => {
				const { surface, raisePane } = getPlotsPaneBehavior();
				if (!surface) {
					return;
				}

				// Check to see if we we already have a plot client for this
				// message ID. If so, we don't need to do anything.
				if (this.hasPlot(session.sessionId, message.id)) {
					return;
				}

				// Create a plot from the output message.
				const plot = this.createPlot(message, session);
				if (!plot) {
					// If the message does not represent a plot, we don't need to do anything.
					return;
				}

				// Remember the originating message so the plot can be recreated
				// if the user clears the Plots pane and later reselects it from
				// the console (see selectPlot).
				this.rememberSurfacedPlotMessage(plot.id, message, session);

				// If the runtime specified an output ID, update the plot with the given output ID, if one exists.
				if (message.output_id) {
					const existingPlot = this.getPlotForOutput(session.sessionId, message.output_id);
					if (existingPlot) {
						// Evict the replaced plot's entry so it doesn't linger as
						// a stale entry (the replacement was remembered above).
						this._surfacedPlotMessages.delete(existingPlot.id);
						this.replacePlot(existingPlot.id, plot, raisePane, message.parent_id);
						return;
					}
				}

				// This is a new plot, register it with the plots service.
				if (plot instanceof StaticPlotClient) {
					this.registerNewPlotClient(plot, raisePane, message.parent_id);
				} else if (plot instanceof NotebookOutputPlotClient) {
					this.registerWebviewPlotClient(plot, raisePane, message.parent_id);
				}
			};
			sessionListeners.add(session.onDidReceiveRuntimeMessageOutput(handleDidReceiveRuntimeMessageOutput));
			sessionListeners.add(session.onDidReceiveRuntimeMessageResult(handleDidReceiveRuntimeMessageOutput));

			sessionListeners.add(session.onDidReceiveRuntimeMessageUpdateOutput((message) => {
				const { surface, raisePane } = getPlotsPaneBehavior();
				if (!surface) {
					return;
				}

				// Create a plot from the output message.
				const plot = this.createPlot(message, session);
				if (!plot) {
					// If the message does not represent a plot, we don't need to do anything.
					return;
				}

				// Update the plot with the given output ID, if one exists.
				const existingPlot = this.getPlotForOutput(session.sessionId, message.output_id);
				if (existingPlot) {
					// Remember the originating message so the plot can be
					// recreated if the user clears the Plots pane and later
					// reselects it from the console (see selectPlot). The
					// replaced plot's own entry (keyed by existingPlot.id) is
					// evicted here so it doesn't linger as a stale entry.
					this._surfacedPlotMessages.delete(existingPlot.id);
					this.rememberSurfacedPlotMessage(plot.id, message, session);
					this.replacePlot(existingPlot.id, plot, raisePane, message.parent_id);
				}
			}));
		}

		// If this runtime wants plot render settings updates, register handler to
		// send them over via the UI client. This logic should move to an
		// extension-side middleware in the future, see
		// https://github.com/posit-dev/positron/issues/4997.
		if (session.runtimeMetadata.uiSubscriptions?.includes(UiRuntimeNotifications.DidChangePlotsRenderSettings)) {
			const languageId = session.runtimeMetadata.languageId;
			sessionListeners.add(this._runtimeSessionService.watchUiClient(session.sessionId, (uiClient) => {
				const send = () => uiClient.didChangePlotsRenderSettings(
					this.getRenderSettingsForNewPlots(languageId));

				// Send initial settings immediately
				send();

				// Forward future settings updates, including a new default sizing
				// policy, which changes whether new plots have a size of their own.
				const disposables = new DisposableStore();
				disposables.add(this.onDidChangePlotsRenderSettings(send));
				disposables.add(this._configurationService.onDidChangeConfiguration(evt => {
					if (evt.affectsConfiguration(DefaultSizingPolicyConfigKey)) {
						send();
					}
				}));
				return disposables;
			}));
		}
	}

	/**
	 * Creates a plot from a runtime message output.
	 * @param message The runtime message output to create the plot from.
	 * @param session The language runtime session that the message belongs to.
	 * @returns The plot client instance, or undefined if the message does not represent a plot.
	 */
	private createPlot(message: ILanguageRuntimeMessageOutput, session: ILanguageRuntimeSession): IPositronPlotClient | undefined {
		// Get the code that generated this update.
		const code = this._recentExecutions.get(message.parent_id) ?? '';

		// Unlike comm-backed dynamic plots (whose origin comes from the backend
		// via fetchAndUpdateMetadata), plots created directly from an output
		// message carry no origin. Recover it from the code location the session
		// recorded for the originating execution, so the plot can link back to
		// its source (e.g. a Quarto chunk in a .qmd).
		const codeLocation = session.getExecutionCodeLocation?.(message.parent_id);
		const origin = codeLocation ? plotOriginFromCodeLocation(codeLocation) : undefined;

		let plot: IPositronPlotClient | undefined;
		if (message.kind === RuntimeOutputKind.StaticImage) {
			plot = StaticPlotClient.fromMessage(this._storageService, session.sessionId, message, code);
		} else if (message.kind === RuntimeOutputKind.PlotWidget) {
			plot = new NotebookOutputPlotClient(this._notebookOutputWebviewService, session, message, code);
		}

		if (plot && origin) {
			plot.metadata.origin = origin;
		}
		if (plot) {
			plot.metadata.agent = this._recentAgentExecutions.get(message.parent_id);
		}

		return plot;
	}

	/**
	 * Check if the stored metadata has a plot for an editor and restore it.
	 */
	private restoreEditorPlot(plotId: string, sessionId: string, commProxy: PositronPlotCommProxy) {
		const metadataKey = this.generateStorageKey(sessionId, plotId, PlotClientLocation.Editor);
		const storedMetadata = this._storageService.get(metadataKey, StorageScope.WORKSPACE);

		if (storedMetadata) {
			try {
				// Parse the plot metadata. If the metadata doesn't have a suggested file name, generate one.
				const metadata = JSON.parse(storedMetadata) as IPositronPlotMetadata;
				if (!metadata.suggested_file_name) {
					metadata.suggested_file_name = createSuggestedFileNameForPlot(this._storageService);
				}

				if (!metadata.zoom_level) {
					metadata.zoom_level = ZoomLevel.Fit;
				}

				this.createEditorPlot(metadata, commProxy);

				this.openEditor(plotId, this.getPreferredEditorGroup(), metadata);
			} catch (error) {
				console.warn(`Error parsing plot metadata: ${error}`);
			}
		}
	}

	private createEditorPlot(metadata: IPositronPlotMetadata, commProxy: PositronPlotCommProxy) {
		const plot = this.createRuntimePlotClient(commProxy, metadata, PlotClientLocation.Editor);
		this._register(plot.onDidClose(() => {
			this._editorPlots.delete(metadata.id);
			this._storageService.remove(
				this.generateStorageKey(metadata.session_id, metadata.id, metadata.location),
				StorageScope.WORKSPACE);
		}));
		this._register(plot.onDidChangeZoomLevel((zoomLevel) => {
			// Update the stored metadata with the new zoom level
			plot.metadata.zoom_level = zoomLevel;
			this.storePlotMetadata(plot.metadata);
		}));
		// Editor plots aren't in the periodic save, so save a sizing or scale change now to survive a reload.
		this._register(plot.onDidChangeSizingPolicy(() => this.storePlotMetadata(plot.metadata)));
		this._register(plot.onDidChangeScale(() => this.storePlotMetadata(plot.metadata)));
		this._editorPlots.set(metadata.id, plot);
	}

	/**
	 * Save the metadata to storage so that we can restore it when
	 * the plot is reconnected. The pre-render is left out; it's only good until the plot changes.
	 *
	 * @param metadata the plot metadata
	 */
	private storePlotMetadata(metadata: IPositronPlotMetadata) {
		this._storageService.store(
			this.generateStorageKey(metadata.session_id, metadata.id, metadata.location),
			JSON.stringify({ ...metadata, pre_render: undefined }),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE
		);
	}

	/**
	 * Creates a new plot client instance wrapper and registers it with the
	 * service.
	 *
	 * @param plotClient The plot client instance to wrap.
	 * @param fireEvents Whether to fire events for this plot client.
	 */
	private registerPlotClient(plotClient: PlotClientInstance, fireEvents: boolean) {
		// Add to our list of plots
		this._plots.push(plotClient);

		// Fire events for this plot if requested
		if (fireEvents) {
			this._onDidEmitPlot.fire(plotClient);
			this._onDidSelectPlot.fire(plotClient.id);
		}

		// Dispose the plot client when this service is disposed (we own this
		// object)
		const disp = this._register(plotClient);

		// Remove the plot from our list when it is closed. removePlot and
		// removeAllPlots take the plot out of the list before disposing it, so
		// this only finds the plot when its comm closed on its own (e.g. the
		// kernel closed it), and then nothing else has told subscribers.
		plotClient.register({
			dispose: () => {
				const index = this._plots.indexOf(plotClient);
				if (index >= 0) {
					this._plots.splice(index, 1);
					// Same order as removePlot: select a neighbour, then notify.
					if (this._selectedPlotId === plotClient.id) {
						this.selectFallbackPlot(index);
					}
					this._onDidRemovePlot.fire(plotClient.id);
				}

				// Clear the plot's metadata from storage
				this._storageService.remove(
					this.generateStorageKey(plotClient.metadata.session_id, plotClient.metadata.id, plotClient.metadata.location),
					StorageScope.WORKSPACE);

				disp.dispose();
			}
		});

		const selectPlot = () => {
			// Raise the Plots pane so the user can see the updated plot
			this._showPlotsPane(plotClient.lastEventExecutionId ?? this.mostRecentExecutionId(plotClient.metadata.session_id));

			// Select the plot to bring it into view within the history; it's
			// possible that it is not the most recently created plot
			this._onDidSelectPlot.fire(plotClient.id);
		};

		// Raise the plot if it's updated by the runtime
		plotClient.register(plotClient.onDidRenderUpdate((_plot) => {
			selectPlot();
		}));

		// Focus the plot if the runtime requests it
		plotClient.register(plotClient.onDidShowPlot(() => {
			selectPlot();
		}));

		plotClient.register(plotClient.onDidChangeSizingPolicy((policy) => {
			this.selectSizingPolicy(policy.id);
		}));
	}

	onDidEmitPlot: Event<IPositronPlotClient> = this._onDidEmitPlot.event;
	onDidSelectPlot: Event<string> = this._onDidSelectPlot.event;
	onDidRemovePlot: Event<string> = this._onDidRemovePlot.event;
	onDidUpdatePlotMetadata: Event<string> = this._onDidUpdatePlotMetadata.event;
	onDidReplacePlots: Event<IPositronPlotClient[]> = this._onDidReplacePlots.event;
	onDidChangeHistoryPolicy: Event<HistoryPolicy> = this._onDidChangeHistoryPolicy.event;
	onDidChangeDarkFilterMode: Event<DarkFilter> = this._onDidChangeDarkFilterMode.event;
	onDidChangePlotsRenderSettings: Event<PlotRenderSettings> = this._onDidChangePlotsRenderSettings.event;
	onDidChangeSizingPolicy: Event<IPositronPlotSizingPolicy> = this._onDidChangeSizingPolicyEmitter.event;

	// Gets the individual plot instances.
	get positronPlotInstances(): IPositronPlotClient[] {
		return this._plots;
	}

	// Gets the ID of the currently selected plot.
	get selectedPlotId(): string | undefined {
		return this._selectedPlotId;
	}

	/**
	 * Select a plot by ID
	 *
	 * @param index The ID of the plot to select.
	 */
	selectPlot(id: string): void {
		// If the plot is no longer in the pane (e.g. the user cleared the Plots
		// pane after a console or notebook console emitted it, but its preview
		// is still shown in the console), recreate it from the originating
		// message so the click still has somewhere to navigate. Recreating adds
		// it back to the pane and selects it.
		if (!this._plots.some(plot => plot.id === id) && this.recreateSurfacedPlot(id)) {
			return;
		}
		this._onDidSelectPlot.fire(id);
	}

	/**
	 * Remembers the originating message for a surfaced plot so it can be
	 * recreated on demand (see {@link recreateSurfacedPlot}), evicting the oldest
	 * entry when the cache exceeds {@link MaxSurfacedPlotMessages}. Re-inserting
	 * an existing id refreshes its recency.
	 *
	 * @param id The id of the plot (the originating message id).
	 * @param message The runtime message that produced the plot.
	 * @param session The session that emitted the message.
	 */
	private rememberSurfacedPlotMessage(id: string, message: ILanguageRuntimeMessageOutput, session: ILanguageRuntimeSession): void {
		// Delete first so a re-inserted id moves to the end (most recent) of the
		// Map's insertion order, which is what eviction below relies on.
		this._surfacedPlotMessages.delete(id);
		this._surfacedPlotMessages.set(id, { message, session });
		if (this._surfacedPlotMessages.size > MaxSurfacedPlotMessages) {
			const oldest = this._surfacedPlotMessages.keys().next().value;
			if (oldest !== undefined) {
				this._surfacedPlotMessages.delete(oldest);
			}
		}
	}

	/**
	 * Recreates a previously surfaced plot from its originating message and
	 * re-adds it to the Plots pane, selected. Used when a console plot preview
	 * is clicked but the plot has been cleared from the pane.
	 *
	 * @param id The id of the plot to recreate.
	 * @returns true if the plot was recreated; false if there is no cached
	 *   message for the id.
	 */
	private recreateSurfacedPlot(id: string): boolean {
		const cached = this._surfacedPlotMessages.get(id);
		if (!cached) {
			return false;
		}
		const plot = this.createPlot(cached.message, cached.session);
		if (plot instanceof StaticPlotClient) {
			this.registerNewPlotClient(plot);
			return true;
		} else if (plot instanceof NotebookOutputPlotClient) {
			this.registerWebviewPlotClient(plot);
			return true;
		}
		return false;
	}

	/**
	 * Selects the next plot in the list, if there is one.
	 */
	selectNextPlot(): void {
		// Get the index of the currently selected plot
		const index = this._plots.findIndex(plot => plot.id === this._selectedPlotId);

		// If we found a plot and it's not the last one in the list, select the
		// next plot.
		if (index >= 0 && index < (this._plots.length - 1)) {
			this._onDidSelectPlot.fire(this._plots[index + 1].id);
		}
	}

	/**
	 * Selects the previous plot in the list, if there is one.
	 */
	selectPreviousPlot(): void {
		// Get the index of the currently selected plot
		const index = this._plots.findIndex(plot => plot.id === this._selectedPlotId);

		// If we found a plot and it's not the first one in the list, select the
		// previous plot.
		if (index > 0) {
			this._onDidSelectPlot.fire(this._plots[index - 1].id);
		}
	}

	/**
	 * Remove a plot by ID
	 *
	 * @param id The ID of the plot to remove
	 */
	removePlot(id: string): void {
		// Find the plot with the given ID, remove it from the list, and dispose
		// it. We remove the plot from the list *before* disposing it: disposing
		// a PlotClientInstance also removes it from the list (see
		// registerPlotClient), so splicing by index after disposal could remove
		// the wrong plot once the array had shifted.
		const index = this._plots.findIndex(plot => plot.id === id);
		if (index >= 0) {
			const plot = this._plots[index];
			this._plots.splice(index, 1);
			this.unregisterPlotClient(plot);
		}

		// If this plot was selected, select a neighbour
		if (this._selectedPlotId === id) {
			this.selectFallbackPlot(index);
		}

		// Fire the event notifying subscribers
		this._onDidRemovePlot.fire(id);
	}

	/**
	 * Selects a neighbour of the selected plot after it was removed from
	 * `index`: the plot that moved into its slot, as if the user had pressed
	 * Next, or else the one before it, as if they had pressed Previous. Plots
	 * that are about to close are skipped. Clears the selection if no plot is
	 * left.
	 */
	private selectFallbackPlot(index: number): void {
		const plot = this._plots.find((plot, i) => i >= index && !this.isClosing(plot))
			?? this._plots.findLast((plot, i) => i < index && !this.isClosing(plot));
		if (plot) {
			this._onDidSelectPlot.fire(plot.id);
		} else {
			// Tell subscribers nothing is selected, as removeAllPlots does, then
			// clear the ID that the select listener just set to ''.
			this._onDidSelectPlot.fire('');
			this._selectedPlotId = undefined;
		}
	}

	/**
	 * Whether a plot is about to close: it is backed by a comm and its
	 * session is restarting or exiting. A session closes its plots' comms one
	 * at a time as it shuts down, so selecting one of them would only move the
	 * selection again when it closes.
	 */
	private isClosing(plot: IPositronPlotClient): boolean {
		if (!(plot instanceof PlotClientInstance)) {
			return false;
		}
		const state = this._runtimeSessionService.getSession(plot.metadata.session_id)?.getRuntimeState();
		return state === RuntimeState.Restarting
			|| state === RuntimeState.Exiting
			|| state === RuntimeState.Exited;
	}

	removeEditorPlot(id: string): void {
		const plot = this._editorPlots.get(id);
		if (plot) {
			this.unregisterPlotClient(plot);
			this._editorPlots.delete(id);
		}
	}

	/**
	 * Removes the currently selected plot from the service and fires an event
	 * to update the the UI
	 */
	removeSelectedPlot(): void {
		if (this._selectedPlotId) {
			this.removePlot(this._selectedPlotId);
		} else {
			throw new Error('No plot is selected');
		}
	}

	/**
	 * Removes all the plots from the service and fires an event to
	 * update the the UI
	 */
	removeAllPlots(): void {
		// Dispose each plot in the set
		const count = this._plots.length;
		for (let i = count - 1; i >= 0; i--) {
			const plots = this._plots.splice(i, 1);
			this.unregisterPlotClient(plots[0]);
		}

		// Update the front end with the now-empty array of plots
		this._onDidSelectPlot.fire('');
		this._onDidReplacePlots.fire(this._plots);
	}

	/** Gets a plot for a given output identifier. */
	private getPlotForOutput(sessionId: string, outputId: string): IPositronPlotClient | undefined {
		return this._plots.find(plot => plot.metadata.session_id === sessionId && plot.metadata.output_id === outputId);
	}

	/**
	 * Replaces a plot with a new one and fires the appropriate UI events.
	 * @param id The ID of the plot to replace.
	 * @param newPlot The new plot.
	 * @param raisePane Whether to raise the Plots pane. Defaults to true; pass
	 *   false to replace the plot passively (e.g. for notebook consoles).
	 * @param executionId The ID of the execution that produced the plot, if known.
	 */
	private replacePlot(id: string, newPlot: IPositronPlotClient, raisePane: boolean = true, executionId?: string) {
		const index = this._plots.findIndex(plot => plot.id === id);
		if (index < 0) {
			throw new Error(`Could not replace unknown plot: ${id}`);
		}

		// Unregister the old plot.
		this.unregisterPlotClient(this._plots[index]);

		// Add the new plot.
		this._register(newPlot);
		this._plots[index] = newPlot;

		// Notify subscribers of the change.
		this._onDidRemovePlot.fire(id);
		this._onDidEmitPlot.fire(newPlot);
		this._onDidSelectPlot.fire(newPlot.id);
		if (raisePane) {
			this._showPlotsPane(executionId);
		}
	}

	saveViewPlot(): void {
		if (this._selectedPlotId) {
			const plot = this._plots.find(plot => plot.id === this._selectedPlotId);
			this.savePlot(plot);
		}
	}

	saveEditorPlot(plotId: string): void {
		const plot = this._editorPlots.get(plotId);
		this.savePlot(plot);
	}

	private async savePlot(plotClient?: IPositronPlotClient) {
		if (!plotClient) {
			this._notificationService.error(localize('positronPlots.noPlotSelected', 'No plot selected.'));
			return;
		}
		if (plotClient instanceof StaticPlotClient) {
			// if it's a static plot, save the image to disk
			await this.showSavePlotDialog(plotClient.uri, plotClient.metadata.suggested_file_name);
		} else if (plotClient instanceof PlotClientInstance) {
			// if it's a dynamic plot, present options dialog
			const { directory, format, resolution, pdfSize } = await this.getSuggestedSaveLocation();
			showSavePlotModalDialog({
				sizingPolicy: this._selectedSizingPolicy,
				plotClient,
				keepRatio: this._storageService.getBoolean(SaveKeepAspectRatioStorageKey, StorageScope.PROFILE, true),
				onKeepRatioChange: keepRatio => this._storageService.store(SaveKeepAspectRatioStorageKey, keepRatio, StorageScope.PROFILE, StorageTarget.USER),
				onSave: this.savePlotAs,
				suggestedPath: directory,
				suggestedFormat: format,
				suggestedResolution: resolution,
				suggestedPdfSize: pdfSize,
			});
		}
		// webview plots can't be saved
	}

	private async getSuggestedSaveLocation() {
		return this._saveMemory.get(await this._fileDialogService.defaultFilePath());
	}

	/** Writes the plot, throwing on failure so the caller can report it and keep its dialog open. */
	private savePlotAs = async (options: SavePlotOptions) => {
		const htmlFileSystemProvider = this._fileService.getProvider(options.path.scheme) as HTMLFileSystemProvider;
		// Decode both base64 and URL-encoded image data.
		const decoded = decodeImageDataUrl(options.uri);
		if (!decoded) {
			throw new Error(localize('positronPlotsService.savePlotError.unreadable', 'The plot image could not be read.'));
		}
		await htmlFileSystemProvider.writeFile(options.path, decoded.data.buffer, { create: true, overwrite: true, unlock: true, atomic: false });
		try {
			// Only remember a resolution the user picked; a default comes from the current screen.
			await this._saveMemory.remember(dirname(options.path), {
				format: options.format,
				resolution: options.resolutionPicked ? options.resolution : undefined,
				pdfSize: options.pdfSize,
			});
		} catch (error) {
			// The file is saved; failing to remember its folder is not a save failure.
			this._logService.warn(`Could not remember the plot save location: ${error}`);
		}
		const message = localize('positronPlotsService.plotSaved', 'Plot saved to {0}.', this._labelService.getUriLabel(options.path));
		if (this.canRevealInOS(options.path)) {
			const label = isWindows ? localize('positronPlotsService.revealInWindows', 'Reveal in File Explorer')
				: isMacintosh ? localize('positronPlotsService.revealInMac', 'Reveal in Finder')
					: localize('positronPlotsService.openContainer', 'Open Containing Folder');
			this._notificationService.prompt(Severity.Info, message, [{ label, run: () => this._commandService.executeCommand(RevealInOSCommandId, options.path).catch(e => this._logService.error(`Failed to reveal saved plot: ${e}`)) }]);
		} else {
			this._notificationService.info(message);
		}
	};

	/** Whether the OS file manager can show `uri`: desktop only, for a local or WSL file. */
	private canRevealInOS(uri: URI) {
		if (!CommandsRegistry.getCommand(RevealInOSCommandId)) {
			return false;
		}
		return uri.scheme === Schemas.file || (uri.scheme === Schemas.vscodeRemote && getRemoteName(uri.authority) === 'wsl');
	}

	async showSavePlotDialog(uri: string, suggestedFileName?: string) {
		const parsed = parseImageDataUrl(uri);

		if (!parsed) {
			return;
		}

		// Derive the extension from the MIME type; image/svg+xml maps to .svg.
		const extension = getImageExtensionForMimeType(parsed.mimeType).substring(1);

		const defaultUri = joinPath((await this.getSuggestedSaveLocation()).directory, suggestedFileName ?? 'plot');
		const result = await this._fileDialogService.showSaveDialog({
			title: localize('positron.savePlot', "Save Plot"),
			defaultUri,
			filters:
				[
					{
						name: extension.toUpperCase(),
						extensions: [extension],
					},
				],
		});
		if (result) {
			try {
				await this.savePlotAs({ path: result, uri });
			} catch (error) {
				this._notificationService.error(localize('positronPlotsService.savePlotError.unknown', 'Error saving plot: {0}', error.message));
			}
		}
	}

	private async copyPlotToClipboard(plotClient: IPositronPlotClient): Promise<void> {
		let plotUri = undefined;
		if (plotClient instanceof StaticPlotClient) {
			plotUri = plotClient.uri;
		} else if (plotClient instanceof PlotClientInstance) {
			plotUri = plotClient.lastRender?.uri;
		}
		if (plotUri) {
			try {
				// writeImage requires base64, while SVG plot URIs are URL-encoded.
				await this._clipboardService.writeImage(toBase64ImageDataUrl(plotUri));
			} catch (error) {
				throw new Error(error.message);
			}
		} else {
			throw new Error('Plot not found');
		}
	}

	async copyViewPlotToClipboard(): Promise<void> {
		const plotClient = this._plots.find(plot => plot.id === this.selectedPlotId);
		if (plotClient) {
			await this.copyPlotToClipboard(plotClient);
		} else {
			throw new Error('Plot not found');
		}
	}

	async copyEditorPlotToClipboard(plotId: string): Promise<void> {
		const plotClient = this._editorPlots.get(plotId);
		if (plotClient) {
			await this.copyPlotToClipboard(plotClient);
		} else {
			throw new Error('Plot not found');
		}

	}

	copyViewPlotAtCustomSize(container?: HTMLElement): void {
		this.copyPlotAtCustomSize(this._plots.find(plot => plot.id === this.selectedPlotId), container);
	}

	copyEditorPlotAtCustomSize(plotId: string, container?: HTMLElement): void {
		this.copyPlotAtCustomSize(this._editorPlots.get(plotId), container);
	}

	private copyPlotAtCustomSize(plot: IPositronPlotClient | undefined, container: HTMLElement | undefined): void {
		if (!plot) {
			this._notificationService.error(localize('positronPlots.noPlotSelected', 'No plot selected.'));
			return;
		}
		// Only a plot the kernel can redraw can be copied at a new size.
		if (!(plot instanceof PlotClientInstance)) {
			this._notificationService.info(localize('positron.plots.cannotCopyAtCustomSize', "This plot cannot be copied at a custom size."));
			return;
		}
		showCopyPlotModalDialog({
			plotClient: plot,
			keepRatio: this._storageService.getBoolean(CopyKeepAspectRatioStorageKey, StorageScope.PROFILE, true),
			onKeepRatioChange: keepRatio => this._storageService.store(CopyKeepAspectRatioStorageKey, keepRatio, StorageScope.PROFILE, StorageTarget.USER),
			// Only a picked resolution is stored; the default follows the screen the dialog opens on.
			resolution: this._storageService.getNumber(CopyResolutionStorageKey, StorageScope.PROFILE),
			onResolutionChange: resolution => this._storageService.store(CopyResolutionStorageKey, resolution, StorageScope.PROFILE, StorageTarget.USER),
			// writeImage requires base64, while SVG plot URIs are URL-encoded.
			onCopy: async uri => {
				await this._clipboardService.writeImage(toBase64ImageDataUrl(uri));
				this._notificationService.info(localize('positronPlots.plotCopied', 'Plot copied to clipboard.'));
			},
			container,
		});
	}

	/**
	 * Generates a storage key for a plot.
	 *
	 * @param runtimeId The ID of the runtime that owns the plot.
	 * @param plotId The ID of the plot itself.
	 */
	private generateStorageKey(sessionId: string, plotId: string, location = PlotClientLocation.View): string {
		return `positron.plot.${sessionId}.${plotId}.${location}`;
	}

	/**
	 * Checks to see whether the service has a plot with the given ID.
	 *
	 * @param sessionId The session ID that generated the plot.
	 * @param plotId The plot's unique ID.
	 */
	private hasPlot(sessionId: string, plotId: string): boolean {
		return this._plots.some(plot =>
			plot.metadata.session_id === sessionId &&
			plot.metadata.id === plotId);
	}

	private createWebviewPlot(sessionId: string, event: IShowHtmlUriEvent) {
		// Look up the session
		const session = this._runtimeSessionService.getSession(sessionId);

		// Get the ID and code of the execution that showed the plot, if available.
		const executionId = event.executionId ?? this.mostRecentExecutionId(sessionId);
		const code = executionId ? this._recentExecutions.get(executionId) : undefined;

		// Create the plot client.
		const plotClient = new HtmlPlotClient(this._positronPreviewService, this._openerService, session!, event, executionId, code);

		// Register the new plot client
		this.registerWebviewPlotClient(plotClient, true, executionId);

		// Raise the Plots pane so the plot is visible.
		this._showPlotsPane(executionId);
	}

	private registerWebviewPlotClient(plotClient: IPositronPlotClient, raisePane: boolean = true, executionId?: string) {
		if (executionId) {
			plotClient.metadata.agent = this._recentAgentExecutions.get(executionId);
		}

		if (plotClient instanceof WebviewPlotClient) {
			// Ensure that the number of active webview plots does not exceed the maximum.
			this._register(plotClient.onDidActivate(() => {
				// Get the active webview plots.
				const activeWebviewPlots = this._plots.filter(isActiveWebviewPlot);

				// If we haven't exceeded the threshold, do nothing.
				if (activeWebviewPlots.length <= MaxActiveWebviewPlots) {
					return;
				}

				// Get plot IDs sorted by last selected time.
				const sortedPlotIds = Array.from(this._lastSelectedTimeByPlotId.entries())
					.sort((a, b) => a[1] - b[1])
					.map(([plotId,]) => plotId);

				// Find the oldest awake webview plot and hibernate it.
				for (const plotId of sortedPlotIds) {
					const plotClient = activeWebviewPlots.find(plot => plot.id === plotId);
					if (plotClient) {
						this._logService.debug(
							`Deactivating plot '${plotId}'; ` +
							`maximum number of active webview plots reached`
						);
						plotClient.deactivate();
						break;
					}
				}
			}));
		}

		this.registerNewPlotClient(plotClient, raisePane, executionId);
	}

	/**
	 * Register a new plot client with the service, select it, and fire the
	 * appropriate events.
	 *
	 * @param client The plot client to register
	 * @param raisePane Whether to raise the Plots pane. Defaults to true; pass
	 *   false to add the plot passively (e.g. for notebook consoles).
	 * @param executionId The ID of the execution that produced the plot, if known.
	 */
	private registerNewPlotClient(client: IPositronPlotClient, raisePane: boolean = true, executionId?: string) {
		this._plots.push(client);
		this._onDidEmitPlot.fire(client);
		this._onDidSelectPlot.fire(client.id);
		this._register(client);
		if (raisePane) {
			this._showPlotsPane(executionId);
		}
	}

	public async openEditor(plotId: string, groupType?: number, metadata?: IPositronPlotMetadata): Promise<void> {
		const plotClient = this._editorPlots.get(plotId) ?? this._plots.find(plot => plot.id === this.selectedPlotId);


		if (!plotClient && !metadata) {
			throw new Error('Cannot open plot in editor: plot not found');
		}

		if (plotClient instanceof WebviewPlotClient) {
			throw new Error('Cannot open plot in editor: webview plot not supported');
		}

		if (plotClient instanceof StaticPlotClient) {
			// Create a copy of the StaticPlotClient for the editor
			const plotCopy = StaticPlotClient.fromMetadata(this._storageService, plotClient.metadata, plotClient.mimeType, plotClient.data);
			this._editorPlots.set(plotClient.id, plotCopy);
			this._register(plotCopy);
		}

		// Create a new plot client instance for the editor
		if (plotClient instanceof PlotClientInstance && plotClient.metadata.location === PlotClientLocation.View) {
			metadata = metadata ?? plotClient.metadata;
			const commProxy = this._plotCommProxies.get(plotId);
			if (commProxy) {
				this.createEditorPlot(metadata, commProxy);
			} else {
				throw new Error('Cannot open plot in editor: plot comm not found');
			}
		}

		const preferredEditorGroup = this.getPreferredEditorGroup();
		const selectedEditorGroup = groupType ?? preferredEditorGroup;
		const editorPane = await this._editorService.openEditor({
			resource: URI.from({
				scheme: Schemas.positronPlotsEditor,
				path: plotId,
			}),
			options: selectedEditorGroup === AUX_WINDOW_GROUP ? {
				pinned: true,
				auxiliary: {
					compact: true,
					bounds: { width: 900, height: 700 }
				}
			} : undefined
		}, selectedEditorGroup);

		if (!editorPane) {
			throw new Error('Failed to open editor');
		}

		this.setDefaultOpenTarget(this.editorGroupToOpenTarget(selectedEditorGroup));
	}

	public async openImageInEditor(dataUrl: string, options?: IOpenImageInEditorOptions): Promise<void> {
		const { name, scope, code, groupType } = options ?? {};

		// Use content, label, and source scope as the tab identity. Reopening an
		// unchanged output reuses its tab; changed output receives a new one.
		const plotId = getImageContentId(dataUrl, `${scope ?? ''}\n${name ?? ''}`);
		const existing = this._editorPlots.get(plotId);

		if (!existing) {
			const plotClient = StaticPlotClient.fromDataUrl(this._storageService, dataUrl, { name, code, id: plotId });
			if (!plotClient) {
				throw new Error('Cannot open image in editor: malformed image data URL');
			}

			// The editor input disposes the plot client via removeEditorPlot when the
			// tab is closed, so there is nothing to clean up here.
			this._editorPlots.set(plotId, plotClient);
		}

		try {
			const editorPane = await this._editorService.openEditor({
				resource: URI.from({
					scheme: Schemas.positronPlotsEditor,
					path: plotId,
				}),
			}, groupType ?? ACTIVE_GROUP);

			if (!editorPane) {
				throw new Error('Failed to open editor');
			}
		} catch (err) {
			// Only tear down a client this call created; a tab already open keeps its own.
			if (!existing) {
				this.removeEditorPlot(plotId);
			}
			throw err;
		}
	}

	public getPreferredEditorGroup(): number {
		return this.openTargetToEditorGroup(this.getDefaultOpenTarget()) ?? ACTIVE_GROUP;
	}

	public getDefaultOpenTarget(): PlotOpenTarget {
		const target = this._storageService.get(DefaultOpenTargetStorageKey, StorageScope.WORKSPACE);
		switch (target) {
			case PlotOpenTarget.EditorNewWindow:
			case PlotOpenTarget.EditorTab:
			case PlotOpenTarget.EditorTabToSide:
			case PlotOpenTarget.Gallery:
			case PlotOpenTarget.Popout:
				return target;
		}

		// Migrate old persisted values from older builds on first read.
		const legacyEditorGroup = this._storageService.getNumber(LegacyDefaultEditorActionStorageKey, StorageScope.WORKSPACE, ACTIVE_GROUP);
		return this.editorGroupToOpenTarget(legacyEditorGroup);
	}

	public setDefaultOpenTarget(target: PlotOpenTarget): void {
		this._storageService.store(DefaultOpenTargetStorageKey, target, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private editorGroupToOpenTarget(groupType: number): PlotOpenTarget {
		switch (groupType) {
			case AUX_WINDOW_GROUP:
				return PlotOpenTarget.EditorNewWindow;
			case SIDE_GROUP:
				return PlotOpenTarget.EditorTabToSide;
			case ACTIVE_GROUP:
			default:
				return PlotOpenTarget.EditorTab;
		}
	}

	private openTargetToEditorGroup(target: PlotOpenTarget): number | undefined {
		switch (target) {
			case PlotOpenTarget.EditorNewWindow:
				return AUX_WINDOW_GROUP;
			case PlotOpenTarget.EditorTab:
				return ACTIVE_GROUP;
			case PlotOpenTarget.EditorTabToSide:
				return SIDE_GROUP;
			case PlotOpenTarget.Gallery:
			case PlotOpenTarget.Popout:
				return undefined;
		}
	}

	public getEditorInstance(id: string) {
		return this._editorPlots.get(id);
	}

	public unregisterPlotClient(plotClient: IPositronPlotClient) {
		if (plotClient instanceof PlotClientInstance) {
			const plotId = plotClient.id;
			const plotClients = this._plotClientsByComm.get(plotId);
			if (plotClients) {
				const indexToRemove = plotClients.indexOf(plotClient);
				if (indexToRemove >= 0) {
					plotClients.splice(indexToRemove, 1);
				}
				// If, after removing client, the comm's client list is now empty, clean it up.
				if (plotClients.length === 0) {
					const commProxy = this._plotCommProxies.get(plotId);
					commProxy?.dispose();
					this._plotCommProxies.delete(plotId);
					this._plotClientsByComm.delete(plotId);
				}
			}
		}

		plotClient.dispose();

		this._cancelLocatorIfPlotGone();
	}

	/**
	 * Fetches metadata from the backend and updates the metadata object.
	 * The metadata object is updated in place with the fetched values.
	 *
	 * @param commProxy The comm proxy to use for fetching metadata
	 * @param metadata The metadata object to update
	 * @param plotClient Optional plot client to notify when metadata is updated
	 */
	private async fetchAndUpdateMetadata(
		commProxy: PositronPlotCommProxy,
		metadata: IPositronPlotMetadata,
		plotClient?: PlotClientInstance
	): Promise<void> {
		try {
			const backendMetadata = await commProxy.getMetadata();
			// Update the metadata with the fetched values
			metadata.kind = backendMetadata.kind;
			metadata.name = backendMetadata.name;
			metadata.execution_id = backendMetadata.execution_id;
			metadata.origin = backendMetadata.origin;
			metadata.agent ??= this._recentAgentExecutions.get(backendMetadata.execution_id);
			// Only update code if we don't already have it from recent executions
			if (!metadata.code) {
				metadata.code = backendMetadata.code;
			}
			// Store the updated metadata
			this.storePlotMetadata(metadata);
			// Notify the plot client if provided - also update its metadata copy
			if (plotClient) {
				plotClient.metadata.kind = backendMetadata.kind;
				plotClient.metadata.name = backendMetadata.name;
				plotClient.metadata.execution_id = backendMetadata.execution_id;
				plotClient.metadata.origin = backendMetadata.origin;
				plotClient.metadata.agent = metadata.agent;
				if (!plotClient.metadata.code) {
					plotClient.metadata.code = backendMetadata.code;
				}
				plotClient.notifyMetadataUpdated();
			}
			// Fire the service-level event to notify UI components
			this._onDidUpdatePlotMetadata.fire(metadata.id);
		} catch (err) {
			// Log the error but don't fail - we can still use the plot with partial metadata
			this._logService.warn(`Failed to fetch metadata for plot ${metadata.id}: ${err}`);
		}
	}

	/**
	 * Creates a new communication proxy for the given client and metadata.
	 *
	 * @param client
	 * @param metadata
	 * @returns A new PositronPlotCommProxy instance.
	 */
	private createCommProxy(
		client: IRuntimeClientInstance<unknown, unknown>,
		metadata: IPositronPlotMetadata): PositronPlotCommProxy {

		// Get or create the render queue for this session
		let renderQueue = this._renderQueues.get(metadata.session_id);
		if (!renderQueue) {
			const session = this._runtimeSessionService.getSession(metadata.session_id);
			if (session) {
				renderQueue = new PositronPlotRenderQueue(session, this._logService);
				this._register(renderQueue);
				this._renderQueues.set(metadata.session_id, renderQueue);
			} else {
				this._logService.error(`Cannot find session ${metadata.session_id} for plot ${metadata.id}.`);
				throw new Error(`Cannot find session ${metadata.session_id} for plot ${metadata.id}`);
			}
		}

		const commProxy = new PositronPlotCommProxy(client, renderQueue);
		this._plotCommProxies.set(metadata.id, commProxy);

		this._register(commProxy.onDidClose(() => {
			const plotClients = this._plotClientsByComm.get(metadata.id);
			if (plotClients) {
				plotClients.forEach(plotClient => {
					plotClient.dispose();
				});
			}
			this._plotClientsByComm.delete(metadata.id);
		}));

		this._register(commProxy);

		return commProxy;
	}

	/**
	 * Creates a plot client for a plot comm.
	 *
	 * @param comm The plot's comm.
	 * @param metadata The plot's metadata.
	 * @param location Where the plot is shown.
	 * @param preRender The runtime's pre-render from comm_open. Only a new plot has one;
	 *   one saved in metadata (stored, or copied for an editor) can predate later changes.
	 */
	private createRuntimePlotClient(
		comm: PositronPlotCommProxy,
		metadata: IPositronPlotMetadata,
		location: PlotClientLocation = PlotClientLocation.View,
		preRender?: PlotResult,
	) {
		// Get the default sizing policy from configuration
		const defaultSizingPolicy = this.getDefaultSizingPolicyForLanguage(metadata.language);

		// Use existing sizing policy if specified, otherwise use the default
		const sizingPolicy = findStoredSizingPolicy(metadata.sizing_policy, this._sizingPolicies) ?? defaultSizingPolicy;

		metadata.sizing_policy = {
			id: sizingPolicy.id,
			size: sizingPolicy instanceof PlotSizingPolicyCustom ? sizingPolicy.size : undefined
		};
		const plotClient = new PlotClientInstance(comm, this._configurationService, sizingPolicy ?? this._selectedSizingPolicy, { ...metadata, location: location, pre_render: preRender },
			() => this.mostRecentExecutionId(metadata.session_id));

		// For non-Python plots, the intrinsic size is only known after querying
		// the backend. R plots rendered through Quarto report an intrinsic size
		// derived from the chunk's figure options (e.g. fig-width/fig-height).
		// When such a size arrives and the plot is still using the default auto
		// policy, prefer the intrinsic size, matching the Python/matplotlib
		// behavior above.
		if (plotClient.sizingPolicy.id === PlotSizingPolicyAuto.ID) {
			plotClient.register(plotClient.onDidSetIntrinsicSize((intrinsicSize) => {
				if (intrinsicSize && plotClient.sizingPolicy.id === PlotSizingPolicyAuto.ID) {
					plotClient.sizingPolicy = this._intrinsicSizingPolicy;
				}
			}));
		}

		let plotClients = this._plotClientsByComm.get(metadata.id);

		if (!plotClients) {
			plotClients = [];
			this._plotClientsByComm.set(metadata.id, plotClients);
		}

		plotClients.push(plotClient);

		this.storePlotMetadata({ ...metadata, location });

		return plotClient;
	}

	/**
	 * Gets the current plot rendering settings.
	 */
	public getPlotsRenderSettings(): PlotRenderSettings {
		return this._plotsRenderSettings.get();
	}

	/**
	 * Sets the current plot rendering settings.
	 *
	 * @param settings The new settings.
	 */
	setPlotsRenderSettings(settings: PlotRenderSettings): void {
		// Sanitize values in case sizing policies create floating points
		settings.size.height = Math.floor(settings.size.height);
		settings.size.width = Math.floor(settings.size.width);

		this._plotsRenderSettings.set(settings, undefined);
	}

	/**
	 * Placeholder for service initialization.
	 */
	initialize() {
	}

	private setSelectedSizingPolicy(policy: IPositronPlotSizingPolicy) {
		this._selectedSizingPolicy = policy;
		this._onDidChangeSizingPolicyEmitter.fire(policy);
	}
}

function isActiveWebviewPlot(plot: IPositronPlotClient): plot is WebviewPlotClient {
	return plot instanceof WebviewPlotClient && plot.isActive();
}
