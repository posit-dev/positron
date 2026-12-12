/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { IPositronPlotClient, IZoomablePlotClient, ZoomLevel } from '../../positronPlots/common/positronPlots.js';
import { IntrinsicSize, PlotOrigin, PlotResult, PlotRenderFormat, PlotSize, PlotUnit } from './positronPlotComm.js';
import { IPlotSize, IPositronPlotSizingPolicy } from '../../positronPlots/common/sizingPolicy.js';
import { PositronPlotCommProxy } from './positronPlotCommProxy.js';
import { PlotSizingPolicyCustom } from '../../positronPlots/common/sizingPolicyCustom.js';
import { PlotSizingPolicyAuto } from '../../positronPlots/common/sizingPolicyAuto.js';
import { PlotSizingPolicyIntrinsic } from '../../positronPlots/common/sizingPolicyIntrinsic.js';
import { DeferredRender, IOneTimeRender, IRenderedPlot, RenderRequest, reportedPixelsPerInch } from './positronPlotRenderQueue.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IAgentAttribution } from '../../positronConsole/common/positronConsoleCodeExecution.js';
import { canScalePlot, DEFAULT_PLOT_SCALE, MAX_PLOT_SCALE, MIN_PLOT_SCALE, normalizePlotScale } from '../../positronPlots/common/plotScale.js';

/**
 * The settings a plot is rendered at.
 */
interface RenderSettings {
	size?: PlotSize;
	pixel_ratio: number;
	format?: PlotRenderFormat;
	/** The scale its text, points, and lines are drawn at; undefined is 1. See plotScale.ts. */
	scale?: number;
}

/**
 * Convert a PlotResult with settings to an IRenderedPlot.
 */
function plotResultToRenderedPlot(preRender: PlotResult & { settings: NonNullable<PlotResult['settings']> }): IRenderedPlot {
	const uri = `data:${preRender.mime_type};base64,${preRender.data}`;
	return {
		uri,
		size: preRender.settings.size,
		pixel_ratio: preRender.settings.pixel_ratio,
		format: preRender.settings.format,
		renderTimeMs: 0,
		pixelsPerInch: reportedPixelsPerInch(preRender),
	};
}

/**
 * A runtime's pre-render, which is drawn at scale 1 whatever the plot's scale.
 */
export interface IPlotPreRender {
	readonly plot: IRenderedPlot;
	/** The ID of the execute request whose output it is, if known. */
	readonly executionId?: string;
}

export const OldFreezeSlowPlotsConfigKey = 'positron.plots.freezeSlowPlots';
export const FreezeSlowPlotsConfigKey = 'plots.freezeSlowPlots';

export enum PlotClientLocation {
	/** The plot is in the editor */
	Editor,

	/** The plot is in the Plots view */
	View
}
/**
 * The possible states for the plot client instance
 */
export enum PlotClientState {
	/** The plot client has never rendered a plot */
	Unrendered = 'unrendered',

	/** The plot client has been requested to render a plot, but hasn't done it yet. */
	RenderPending = 'render_pending',

	/** The plot client is currently rendering a plot */
	Rendering = 'rendering',

	/** The plot client has rendered a plot */
	Rendered = 'rendered',

	/** The plot client is closed (disconnected); it cannot render any further plots */
	Closed = 'closed',
}

/** The metadata associated with a Positron plot */
export interface IPositronPlotMetadata {
	/** The plot's unique ID, as supplied by the language runtime */
	id: string;

	/** The plot's moment of creation, in milliseconds since the Epoch */
	created: number;

	/** The kind of the plot (e.g. 'Matplotlib', 'ggplot2', etc.) */
	kind?: string;

	/** A unique, human-readable name for the plot */
	name?: string;

	/** The execution ID that created the plot */
	execution_id?: string;

	/** The code that created the plot, if known. */
	code: string;

	/** The ID of the runtime session that created the plot */
	session_id: string;

	/** The sizing policy for the plot. This may not be present with older metadata. */
	sizing_policy?: {
		id: string;
		size?: IPlotSize;
	};

	/** The plot's location for display. */
	location?: PlotClientLocation;

	/** The pre-rendering of the plot for initial display, if any. */
	pre_render?: PlotResult;

	/** The suggested file name of the plot. */
	suggested_file_name?: string;

	/** The optional output identifier of the plot. */
	output_id?: string;

	/** The language of the session */
	language?: string;

	/** The zoom level for displaying the plot */
	zoom_level?: ZoomLevel;

	/** The scale the plot's text, points, and lines are drawn at; undefined is 1. See plotScale.ts. */
	scale?: number;

	/** The origin (source file location) of the plot, if known. */
	origin?: PlotOrigin;

	/** The AI agent that ran the code that created the plot, if any. */
	agent?: IAgentAttribution;
}

/**
 * An instance of a plot client widget generated by a language runtime. A plot can be rendered
 * by calling the `render` method, which returns a promise that resolves to the rendered plot.
 */
export class PlotClientInstance extends Disposable implements IPositronPlotClient, IZoomablePlotClient {
	/**
	 * The currently active render request, if any.
	 */
	private _currentRender?: DeferredRender;

	/**
	 * The queued render request, if any.
	 */
	private _queuedRender?: DeferredRender;

	/**
	 * The last rendered plot, if any.
	 */
	private _lastRender?: IRenderedPlot;

	/**
	 * Set when an update from the runtime failed to render, so _lastRender no
	 * longer shows the plot's current state and must not be reused.
	 */
	private _lastRenderStale = false;

	/**
	 * Set while _lastRender is the runtime's pre-render, drawn at a size no view asked for.
	 */
	private _lastRenderIsPreRender = false;

	/**
	 * The data of the last pre-render a scaled plot couldn't show, so a show event that brings
	 * the same content again doesn't draw the plot again. An update sets it too, since it
	 * changes the content, so a later show event that brings back older content draws again.
	 */
	private _lastUnusedPreRenderData: string | undefined;

	/** The runtime's newest pre-render; see {@link lastPreRender}. */
	private _lastPreRender: IPlotPreRender | undefined;

	/**
	 * Event that fires when the runtime sends a pre-render, whether or not it is shown.
	 */
	readonly onDidReceivePreRender: Event<IPlotPreRender>;
	private readonly _preRenderEmitter = this._register(new Emitter<IPlotPreRender>());

	/**
	 * The timer used to throttle plot rendering requests.
	 */
	private _renderThrottleTimer?: Timeout;

	/**
	 * The current state of the plot client.
	 */
	private _state: PlotClientState = PlotClientState.Unrendered;

	private _lastEventExecutionId?: string;

	/**
	 * The time it took to render the plot the last time it was rendered, in milliseconds.
	 */
	private _lastRenderTimeMs: number = 0;

	/**
	 * Event that fires when the plot is closed on the runtime side, typically
	 * because the runtime exited and doesn't preserve plot state.
	 */
	onDidClose: Event<void>;
	private readonly _closeEmitter = new Emitter<void>();

	/**
	 * Event that fires when the state of the plot client changes.
	 */
	onDidChangeState: Event<PlotClientState>;
	private readonly _stateEmitter = new Emitter<PlotClientState>();

	/**
	 * Event that fires when the plot has finished rendering.
	 */
	onDidCompleteRender: Event<IRenderedPlot>;
	private readonly _completeRenderEmitter = new Emitter<IRenderedPlot>();

	/**
	 * Event that fires when the plot has been updated by the runtime and
	 * re-rendered. Note that this complements rather than replaces the
	 * `onDidCompleteRender` event, which fires for every render (user-initiated
	 * or runtime-initiated)
	 */
	onDidRenderUpdate: Event<IRenderedPlot>;
	private readonly _renderUpdateEmitter = new Emitter<IRenderedPlot>();

	/**
	 * Event that fires when re-rendering a plot the runtime updated fails. That
	 * render replaces any render still in flight, so its requester sees only this.
	 */
	onDidFailRenderUpdate: Event<Error>;
	private readonly _failRenderUpdateEmitter = this._register(new Emitter<Error>());

	/**
	 * Event that fires when the runtime sent a show event.
	 */
	onDidShowPlot: Event<void>;
	private readonly _didShowPlotEmitter = new Emitter<void>();

	/**
	 * Event that fires when the intrinsic size of the plot is set.
	 */
	onDidSetIntrinsicSize: Event<IntrinsicSize | undefined>;
	private readonly _didSetIntrinsicSizeEmitter = new Emitter<IntrinsicSize | undefined>();

	/**
	 * Event that fires when the sizing policy is changed.
	 */
	onDidChangeSizingPolicy: Event<IPositronPlotSizingPolicy>;
	private readonly _sizingPolicyEmitter = new Emitter<IPositronPlotSizingPolicy>;

	/**
	 * Event that fires when the zoom level is changed.
	 */
	onDidChangeZoomLevel: Event<ZoomLevel>;
	private readonly _zoomLevelEmitter = new Emitter<ZoomLevel>();

	/**
	 * Event that fires when the scale is changed.
	 */
	readonly onDidChangeScale: Event<number>;
	private readonly _scaleEmitter = this._register(new Emitter<number>());

	/**
	 * Event that fires when the plot's metadata is updated.
	 */
	onDidUpdateMetadata: Event<IPositronPlotMetadata>;
	private readonly _updateMetadataEmitter = new Emitter<IPositronPlotMetadata>();

	/**
	 * Creates a new plot client instance.
	 *
	 * @param _commProxy The proxy than handles comm requests
	 * @param metadata The plot's metadata
	 */
	constructor(
		private readonly _commProxy: PositronPlotCommProxy,
		private readonly _configurationService: IConfigurationService,
		private _sizingPolicy: IPositronPlotSizingPolicy,
		public readonly metadata: IPositronPlotMetadata,
		// The execute request the session runs now. Ark sends plot events with no parent
		// header, so this stands in for the event's own execution.
		private readonly _currentExecutionId?: () => string | undefined,
	) {
		super();
		// If the plot comes with a pre-rendering, set it as the last render. This
		// will be picked up automatically by the plot instance component. This is
		// also used to bypass render request if the pre-rendering render policy
		// (size, pixel ratio, and format) matches.
		if (metadata.pre_render?.settings) {
			this._lastPreRender = { plot: plotResultToRenderedPlot(metadata.pre_render as PlotResult & { settings: NonNullable<PlotResult['settings']> }) };
		}
		if (this._lastPreRender && this.scale === DEFAULT_PLOT_SCALE) {
			this._lastRender = this._lastPreRender.plot;
			this._lastRenderIsPreRender = true;
		}

		// Connect close emitter event
		this.onDidClose = this._closeEmitter.event;
		this._register(this._commProxy.onDidClose((state) => {
			this._closeEmitter.fire();

			// Silently cancel any pending render requests
			this._currentRender?.cancel();
			this._stateEmitter.fire(PlotClientState.Closed);
		}));

		// Connect the state emitter event
		this.onDidChangeState = this._stateEmitter.event;

		// Connect the complete render emitter event
		this.onDidCompleteRender = this._completeRenderEmitter.event;

		// Connect the render update emitter event
		this.onDidRenderUpdate = this._renderUpdateEmitter.event;
		this.onDidFailRenderUpdate = this._failRenderUpdateEmitter.event;

		// Connect the show plot emitter event
		this.onDidShowPlot = this._didShowPlotEmitter.event;

		// Connect the intrinsic size emitter event, forwarding the comm proxy's
		// event so consumers of the plot client are notified when the backend
		// reports the plot's intrinsic size.
		this.onDidSetIntrinsicSize = this._didSetIntrinsicSizeEmitter.event;
		this._register(this._commProxy.onDidSetIntrinsicSize((size) => {
			this._didSetIntrinsicSizeEmitter.fire(size);
		}));

		// Connect the sizing policy emitter event
		this.onDidChangeSizingPolicy = this._sizingPolicyEmitter.event;

		// Connect the zoom level emitter event
		this.onDidChangeZoomLevel = this._zoomLevelEmitter.event;

		// Connect the scale emitter event
		this.onDidChangeScale = this._scaleEmitter.event;
		this.onDidReceivePreRender = this._preRenderEmitter.event;

		// Connect the metadata update emitter event
		this.onDidUpdateMetadata = this._updateMetadataEmitter.event;

		// Listen to our own state changes
		this._register(this.onDidChangeState((state) => {
			this._state = state;
		}));

		let needsSelect = true;

		// Listen for plot updates
		this._register(this._commProxy.onDidRenderUpdate(async (evt) => {
			this._lastEventExecutionId = this.eventExecutionId();
			const preRender = evt.pre_render;
			this._lastUnusedPreRenderData = preRender?.data;

			// What a view last asked for, before a pre-render below replaces the last render.
			const viewRequest = this._lastRenderIsPreRender ?
				this.viewRenderRequest(false) : this.viewRenderRequest();

			const preRenderPlot = preRender?.settings && plotResultToRenderedPlot(preRender as PlotResult & { settings: NonNullable<PlotResult['settings']> });
			if (preRenderPlot) {
				this.receivePreRender(preRenderPlot);
			}

			// If there's a pre-rendering, check if we can use it for immediate display.
			// Runtimes pre-render at scale 1, so a scaled plot draws itself again instead.
			if (preRender?.settings && preRenderPlot && this.scale === DEFAULT_PLOT_SCALE) {
				// Capture the view's request BEFORE updating _lastRender; otherwise the
				// fallback to _lastRender would compare against the pre-render itself and
				// always short-circuit, never queuing a full re-render.
				const currentRenderRequest = this.viewRenderRequest();

				// Store the pre-rendering as the last render
				this._lastRender = preRenderPlot;
				this._lastRenderStale = false;
				// The pre-render is a view's render only if it's at the settings the view asked for.
				this._lastRenderIsPreRender = !viewRequest ||
					!this.settingsEqual(preRender.settings, viewRequest);

				// Fire the complete render event to actually update the plot instance
				this._completeRenderEmitter.fire(preRenderPlot);

				// Fire the render update event to select the updated plot in the UI
				this._renderUpdateEmitter.fire(preRenderPlot);

				// Check if the current render settings match
				if (currentRenderRequest && this.settingsEqual(
					preRender.settings,
					currentRenderRequest
				)) {
					// The settings match, return without queueing a render request
					return;
				}

				// Otherwise fallthrough. But don't select plot again to avoid
				// unexpected jerkiness.
				needsSelect = false;
			}

			// No pre-rendering or settings mismatch: Queue a render request
			let rendered: IRenderedPlot;
			try {
				rendered = await this.queuePlotUpdateRequest(viewRequest ?? this._lastRender);
			} catch (err) {
				if (!isCancellationError(err)) {
					this._lastRenderStale = true;
					this._failRenderUpdateEmitter.fire(err);
				}
				return;
			}

			// Fire the update event to select it in the UI
			if (needsSelect) {
				this._renderUpdateEmitter.fire(rendered);
			}
		}));

		// Listen for plot show events
		this._register(this._commProxy.onDidShowPlot(async (evt) => {
			this._lastEventExecutionId = this.eventExecutionId();
			const preRender = evt.pre_render;

			// If there's a pre-rendering with new content, use it for immediate display.
			// For brand-new plots, comm_open already placed the same pre-render in _lastRender
			// via the constructor, so the URIs match and we skip the redundant DOM update.
			const preRenderPlot = preRender?.settings && plotResultToRenderedPlot(preRender as PlotResult & { settings: NonNullable<PlotResult['settings']> });
			if (preRenderPlot) {
				this.receivePreRender(preRenderPlot);
			}
			if (preRender?.settings && preRenderPlot && this.scale === DEFAULT_PLOT_SCALE) {
				// What the view last asked for. Until a view asks, the last render is
				// itself a pre-render, and the view checks it when it first renders.
				const viewRequest = this._lastRenderIsPreRender ?
					this.viewRenderRequest(false) : this.viewRenderRequest();

				if (preRenderPlot.uri !== this._lastRender?.uri) {
					// Store the pre-rendering as the last render
					this._lastRender = preRenderPlot;
					this._lastRenderStale = false;
					// The pre-render is a view's render only if it's at the settings the view asked for.
					this._lastRenderIsPreRender = !viewRequest ||
						!this.settingsEqual(preRender.settings, viewRequest);

					// Fire the complete render event to update the plot display
					this._completeRenderEmitter.fire(preRenderPlot);
				}

				// Show the pre-render now, but if the view asked for other settings
				// (e.g. the plot has its own sizing policy), render again at those.
				if (viewRequest && !this.settingsEqual(preRender.settings, viewRequest)) {
					this.queuePlotUpdateRequest(viewRequest).catch(err => {
						if (!isCancellationError(err)) {
							this._lastRenderStale = true;
							this._failRenderUpdateEmitter.fire(err);
						}
					});
				}
			} else if (preRender?.settings && this._lastRender && preRender.data !== this._lastUnusedPreRenderData) {
				// A scaled plot can't use the pre-render, which is drawn at scale 1, so it
				// draws the new content again at its own scale.
				this._lastUnusedPreRenderData = preRender.data;
				this.queuePlotUpdateRequest().catch(err => {
					if (!isCancellationError(err)) {
						this._lastRenderStale = true;
						this._failRenderUpdateEmitter.fire(err);
					}
				});
			}

			this._didShowPlotEmitter.fire();
		}));
	}

	/**
	 * Get the intrinsic size of the plot, if known.
	 *
	 * @returns A promise that resolves to the intrinsic size of the plot, if known.
	 */
	public getIntrinsicSize(): Promise<IntrinsicSize | undefined> {
		return this._commProxy.getIntrinsicSize();
	}

	/**
	 * Notifies listeners that the plot's metadata has been updated.
	 * This should be called after the metadata object has been modified.
	 */
	public notifyMetadataUpdated(): void {
		this._updateMetadataEmitter.fire(this.metadata);
	}

	get sizingPolicy() {
		return this._sizingPolicy;
	}

	set sizingPolicy(newSizingPolicy: IPositronPlotSizingPolicy) {
		this._sizingPolicy = newSizingPolicy;
		this.metadata.sizing_policy = {
			id: newSizingPolicy.id,
			size: newSizingPolicy instanceof PlotSizingPolicyCustom ? newSizingPolicy.size : undefined
		};
		this._sizingPolicyEmitter.fire(newSizingPolicy);
	}

	/**
	 * The scale the plot's text, points, and lines are drawn at in the Plots pane and editors.
	 * It doesn't apply to the intrinsic size. See plotScale.ts.
	 */
	get scale(): number {
		return normalizePlotScale(this.metadata.scale);
	}

	set scale(scale: number) {
		const normalized = normalizePlotScale(scale);
		if (normalized !== scale) {
			throw new Error(`Invalid plot scale ${scale}; it must be a number from ${MIN_PLOT_SCALE} to ${MAX_PLOT_SCALE}.`);
		}
		if (this.scale !== scale) {
			this.metadata.scale = scale;
			this._scaleEmitter.fire(scale);
		}
	}

	/**
	 * Whether the scale applies to the plot as shown. It doesn't on Intrinsic, unless the plot has
	 * no intrinsic size of its own and so draws at the Auto size.
	 */
	get scaleApplies(): boolean {
		return !(this._sizingPolicy instanceof PlotSizingPolicyIntrinsic && this.intrinsicSize);
	}

	/**
	 * The runtime's newest pre-render, which is drawn at scale 1 whatever the plot's scale. R
	 * sends one before `locator()` asks for a point, at the size the point maps to.
	 */
	get lastPreRender(): IPlotPreRender | undefined {
		return this._lastPreRender;
	}

	/**
	 * The execution that caused the event being dispatched: its parent, or the session's current
	 * execute request when the runtime sent the event with no parent. Read it synchronously.
	 */
	private eventExecutionId(): string | undefined {
		return this._commProxy.eventParentId || this._currentExecutionId?.();
	}

	private receivePreRender(plot: IRenderedPlot): void {
		this._lastPreRender = { plot, executionId: this._lastEventExecutionId };
		this._preRenderEmitter.fire(this._lastPreRender);
	}

	/**
	 * Renders the plot once at an exact size. Does not touch the plot's render state or fire events.
	 *
	 * @param size The size (pixel fractions are floored; inches are sent as given). If undefined, the plot is drawn at its intrinsic size.
	 * @param pixelRatio The device pixel ratio
	 * @param format The image format
	 * @param options `unit`: the unit of `size`. Inches are valid only for vector formats, and the
	 *   pixel ratio doesn't scale them. `scale`: the scale to draw text, points, and lines at;
	 *   ignored where it can't apply (see `canScalePlot`).
	 */
	public renderOnce(
		size: IPlotSize | undefined,
		pixelRatio: number,
		format = PlotRenderFormat.Png,
		{ unit = PlotUnit.Pixels, scale = DEFAULT_PLOT_SCALE }: { unit?: PlotUnit; scale?: number } = {},
	): IOneTimeRender {
		return this._commProxy.renderOnce({
			size: size && (unit === PlotUnit.Pixels ? { width: Math.floor(size.width), height: Math.floor(size.height) } : size),
			unit,
			pixel_ratio: pixelRatio,
			format,
			scale,
		});
	}

	public async renderWithSizingPolicy(size: IPlotSize | undefined, pixel_ratio: number, format = PlotRenderFormat.Png, preview = false): Promise<IRenderedPlot> {
		// Fetch the intrinsic size on every render (it's cached), so the sizing menu can offer Intrinsic.
		const intrinsicSize = await this.getIntrinsicSize();
		// A plot with no intrinsic size of its own draws at the Auto size, without changing its setting.
		const policy = this._sizingPolicy instanceof PlotSizingPolicyIntrinsic && !intrinsicSize ?
			new PlotSizingPolicyAuto() : this._sizingPolicy;
		return this.render(size ? policy.getPlotSize(size) : size, pixel_ratio, format, preview);
	}

	/**
	 * Gets the settings a view last asked for: the current render request, else the last
	 * render. A preview (e.g. for Save Plot) is skipped, since no view displays it.
	 *
	 * @param includeLastRender Whether to fall back to the last render.
	 */
	private viewRenderRequest(includeLastRender = true): RenderSettings | undefined {
		const current = this._currentRender?.preview ? undefined : this._currentRender?.renderRequest;
		return current ?? (includeLastRender ? this._lastRender : undefined);
	}

	/**
	 * Check if the render settings match
	 */
	private settingsEqual(left: RenderSettings, right: RenderSettings): boolean {
		if ((left.scale ?? DEFAULT_PLOT_SCALE) !== (right.scale ?? DEFAULT_PLOT_SCALE)) {
			return false;
		}
		if (left.size?.height !== right.size?.height) {
			return false;
		}
		if (left.size?.width !== right.size?.width) {
			return false;
		}
		if (left.pixel_ratio !== right.pixel_ratio) {
			return false;
		}
		if (left.format !== right.format) {
			return false;
		}
		return true;
	}

	/**
	 * Gets the freeze slow plots setting value, checking both new and old settings.
	 * @returns The boolean value indicating whether to freeze slow plots
	 */
	private getFreezeSlowPlotsSetting(): boolean {
		// First check the new setting
		const newValue = this._configurationService.getValue<boolean>(FreezeSlowPlotsConfigKey);
		if (newValue !== undefined) {
			return newValue;
		}

		// Fall back to the old setting
		return this._configurationService.getValue<boolean>(OldFreezeSlowPlotsConfigKey) ?? true;
	}

	/**
	 * Requests that the plot be rendered at a specific size.
	 *
	 * @param size The plot size, in pixels. If undefined, the plot will be rendered at its intrinsic size.
	 * @param pixel_ratio The device pixel ratio (e.g. 1 for standard displays, 2 for retina displays)
	 * @param format The format of the plot ('png', 'svg')
	 * @param preview If true, the plot will be rendered but not stored and no events are emitted.
	 * @returns A promise that resolves to a rendered image, or rejects with an error.
	 */
	public render(size: IPlotSize | undefined, pixel_ratio: number, format = PlotRenderFormat.Png, preview = false): Promise<IRenderedPlot> {
		// Deal with whole pixels only
		const sizeInt = size && {
			height: Math.floor(size.height),
			width: Math.floor(size.width)
		};
		const scale = canScalePlot(format, sizeInt) ? this.scale : DEFAULT_PLOT_SCALE;

		// Compare against the last render request. It is normal for the same
		// render request to be made multiple times, e.g. when the UI component
		// is redrawn without changing the plot size. A render with no size is at
		// the plot's intrinsic size, and matches a last render with no size.
		if (this._lastRender && !this._lastRenderStale && this.settingsEqual(
			{ size: sizeInt, pixel_ratio, format, scale },
			this._lastRender
		)) {
			// The last render request was the same size; return the last render
			// result without performing another render.
			this._lastRenderIsPreRender = false;
			return Promise.resolve(this._lastRender);
		}

		// Create a new deferred promise to track the render request
		const request: RenderRequest = {
			size: sizeInt,
			pixel_ratio,
			format,
			scale,
		};
		const deferred = new DeferredRender(request, preview);

		// Check which render request is currently pending. If we are currently
		// rendering, then it's the queued render request. Otherwise, it's the
		// current render request.
		const pending = this._state === PlotClientState.Rendering ?
			this._queuedRender : this._currentRender;

		// If there is already a render request in flight, cancel it; this
		// request supercedes it.
		if (pending && !pending.isComplete) {
			pending.cancel();
		}

		if (this._state === PlotClientState.Rendering) {
			// We are currently rendering; don't start another render until we're done.
			this._queuedRender = deferred;
		} else {
			// We are not currently rendering; start a new render. Render
			// immediately if we have never rendered before; otherwise, throttle
			// (debounce) the render.
			this._currentRender = deferred;
			this.scheduleRender(deferred, this._state === PlotClientState.Unrendered ? 0 : 500);
		}

		return deferred.promise;
	}

	/**
	 * Schedules the render request to be performed after a short delay.
	 *
	 * @param request The render request to schedule
	 * @param delay The delay, in milliseconds
	 */
	private scheduleRender(request: DeferredRender, delay: number) {

		// If there is a render throttle timer, clear it
		if (this._renderThrottleTimer) {
			clearTimeout(this._renderThrottleTimer);
		}

		// If this is the first render request, perform it immediately. Otherwise,
		// throttle the request.
		this._stateEmitter.fire(PlotClientState.RenderPending);
		this._renderThrottleTimer = setTimeout(() => {
			this._stateEmitter.fire(PlotClientState.Rendering);

			request.promise.then((rendered) => {
				const frozen = this.getFreezeSlowPlotsSetting();

				if (rendered.renderTimeMs > 3000 && rendered.size && !this._lastRender && frozen) {
					// Set sizing policy to the current size to avoid redraws

					this.sizingPolicy = new PlotSizingPolicyCustom(rendered.size, true);
				}
				this._stateEmitter.fire(PlotClientState.Rendered);
				if (!request.preview) {
					this._lastRender = rendered;
					this._lastRenderStale = false;
					this._lastRenderIsPreRender = false;
					this._lastRenderTimeMs = rendered.renderTimeMs;
					this._completeRenderEmitter.fire(rendered);
				}
				this.startQueuedRenderIfNeeded();
			}).catch((_err) => {
				this._stateEmitter.fire(PlotClientState.Rendered);
				this.startQueuedRenderIfNeeded();
			});

			// The request may have been cancelled while it waited.
			if (!request.isComplete) {
				this._commProxy.render(request);
			}
		}, delay);
	}

	private startQueuedRenderIfNeeded(): void {
		if (this._queuedRender && !this._queuedRender.isComplete) {
			const queued = this._queuedRender;
			this._queuedRender = undefined;
			this._currentRender = queued;
			this.scheduleRender(queued, 0);
		}
	}

	/**
	 * Returns the last rendered plot, if any.
	 */
	get lastRender(): IRenderedPlot | undefined {
		return this._lastRender;
	}

	/**
	 * Whether the last render is out of date: it is from before an update from
	 * the runtime that failed to render, so it lacks the runtime's last change.
	 */
	get lastRenderStale(): boolean {
		return this._lastRenderStale;
	}

	/**
	 * Whether the last render is only the runtime's pre-render, drawn at a size
	 * no view asked for, so a failed render can't fall back to it.
	 */
	get lastRenderIsPreRender(): boolean {
		return this._lastRenderIsPreRender;
	}

	/** The current rendering state. */
	get state(): PlotClientState {
		return this._state;
	}

	/**
	 * The ID of the execution that caused the most recent show or update
	 * event, if the runtime reported one.
	 */
	get lastEventExecutionId(): string | undefined {
		return this._lastEventExecutionId;
	}

	/**
	 * Returns the plot's unique ID.
	 */
	get id(): string {
		return this.metadata.id;
	}

	/**
	 * Returns an estimate for the time it will take to render the plot, in milliseconds.
	 *
	 * Currently, this is just the time it took for the last succesful render to
	 * complete. In the future, we may want to use a more sophisticated
	 * algorithm to estimate the render time.
	 */
	get renderEstimateMs(): number {
		return this._lastRenderTimeMs;
	}

	/**
	 * Returns the intrinsic size of the plot, if known.
	 */
	get intrinsicSize(): IntrinsicSize | undefined {
		return this._commProxy.intrinsicSize;
	}

	/**
	 * Returns a boolean indicating whether this plot has a known intrinsic size.
	 */
	get receivedIntrinsicSize(): boolean {
		return this._commProxy.receivedIntrinsicSize;
	}

	/**
	 * Queues a plot update request, if necessary. Returns a promise that
	 * resolves with the rendered plot.
	 *
	 * @param render The settings to render at. Defaults to what the view last asked for.
	 */
	private queuePlotUpdateRequest(
		render: RenderSettings | undefined = this.viewRenderRequest(),
	): Promise<IRenderedPlot> {
		if (this._queuedRender) {
			// There is already a queued render request; it will take care of
			// updating the plot.
			return this._queuedRender.promise;
		}

		// If we have never rendered this plot, we can't process any updates
		// yet.
		if (!render) {
			return Promise.reject(new Error('Cannot update plot before it has been rendered'));
		}

		// Use the dimensions of the last or current render request to determine
		// the size and DPI of the plot to update.
		const sizeInt = render.size && {
			height: Math.floor(render.size.height),
			width: Math.floor(render.size.width)
		};
		const pixel_ratio = render.pixel_ratio;

		// If there is already a render request in flight, cancel it. This
		// should be exceedingly rare since if the kernel is busy processing a
		// render request, it is unlikely that it will also -- simultaneously --
		// be processing a request from the user that changes the plot.
		if (this._currentRender && !this._currentRender.isComplete) {
			this._currentRender.cancel();
			this._currentRender = undefined;
		}

		// Create and schedule a render request to update the plot, and execute
		// it right away. `scheduleRender` takes care of cancelling the render
		// timer for any previously deferred render requests.
		const req = new DeferredRender({
			size: sizeInt,
			pixel_ratio: pixel_ratio,
			format: render.format ?? PlotRenderFormat.Png,
			scale: render.scale,
		});

		this.scheduleRender(req, 0);
		return req.promise;
	}

	set zoomLevel(level: ZoomLevel) {
		if (this.metadata.zoom_level !== level) {
			this.metadata.zoom_level = level;
			this._zoomLevelEmitter.fire(level);
		}
	}

	get zoomLevel(): ZoomLevel {
		return this.metadata.zoom_level ?? ZoomLevel.Fit;
	}

	override dispose(): void {
		this._closeEmitter.fire();
		super.dispose();
	}

	/**
	 * Register a resource for cleanup on disposal.
	 */
	public register<T extends IDisposable>(o: T): T {
		return this._register(o);
	}
}
