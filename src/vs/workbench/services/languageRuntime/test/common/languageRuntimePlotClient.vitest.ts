/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IPositronPlotMetadata, PlotClientInstance } from '../../common/languageRuntimePlotClient.js';
import { PositronPlotCommProxy } from '../../common/positronPlotCommProxy.js';
import { IPositronPlotSizingPolicy } from '../../../positronPlots/common/sizingPolicy.js';
import { PlotSizingPolicyAuto } from '../../../positronPlots/common/sizingPolicyAuto.js';
import { PlotSizingPolicyFill } from '../../../positronPlots/common/sizingPolicyFill.js';
import { PlotSizingPolicyIntrinsic } from '../../../positronPlots/common/sizingPolicyIntrinsic.js';
import { PlotRenderFormat, PlotResult, PlotSize, ShowEvent, UpdateEvent, IntrinsicSize } from '../../common/positronPlotComm.js';
import { DeferredRender, IOneTimeRender, IRenderedPlot, RenderRequest } from '../../common/positronPlotRenderQueue.js';

describe('Positron - PlotClientInstance', () => {
	const disposables = ensureNoLeakedDisposables();

	let renderUpdateEmitter: Emitter<UpdateEvent>;
	let showPlotEmitter: Emitter<ShowEvent>;
	let closeEmitter: Emitter<void>;
	let renderSpy: ReturnType<typeof vi.fn<(request: DeferredRender) => void>>;
	let renderOnceSpy: ReturnType<typeof vi.fn<(request: RenderRequest) => IOneTimeRender>>;
	let getIntrinsicSize: ReturnType<typeof vi.fn<() => Promise<IntrinsicSize | undefined>>>;

	/** Build a pre-render whose data (and therefore URI) and settings are controllable. */
	function preRender(data: string, size: PlotSize = { width: 100, height: 100 }): PlotResult {
		return {
			data,
			mime_type: 'image/png',
			settings: { size, pixel_ratio: 1, format: PlotRenderFormat.Png },
		};
	}

	function createPlotClient(
		metadata: Partial<IPositronPlotMetadata>,
		sizingPolicy = stubInterface<IPositronPlotSizingPolicy>(),
	): PlotClientInstance {
		const intrinsicSizeEmitter = disposables.add(new Emitter<IntrinsicSize | undefined>());
		const commProxy = stubInterface<PositronPlotCommProxy>({
			onDidClose: closeEmitter.event,
			onDidRenderUpdate: renderUpdateEmitter.event,
			onDidShowPlot: showPlotEmitter.event,
			onDidSetIntrinsicSize: intrinsicSizeEmitter.event,
			eventParentId: undefined,
			render: renderSpy,
			renderOnce: renderOnceSpy,
			getIntrinsicSize,
		});
		const fullMetadata: IPositronPlotMetadata = {
			id: 'plot-1', created: 0, code: '', session_id: 'session-1', ...metadata,
		};
		return disposables.add(new PlotClientInstance(
			commProxy,
			new TestConfigurationService(),
			sizingPolicy,
			fullMetadata,
		));
	}

	beforeEach(() => {
		renderUpdateEmitter = disposables.add(new Emitter<UpdateEvent>());
		showPlotEmitter = disposables.add(new Emitter<ShowEvent>());
		closeEmitter = disposables.add(new Emitter<void>());
		renderSpy = vi.fn<(request: DeferredRender) => void>();
		renderOnceSpy = vi.fn<(request: RenderRequest) => IOneTimeRender>();
		getIntrinsicSize = vi.fn(() => Promise.resolve(undefined));
	});

	it('renderOnce does not change lastRender or fire events', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });
		const before = client.lastRender;
		renderOnceSpy.mockReturnValue(stubInterface<IOneTimeRender>({ promise: Promise.resolve(before!) }));
		const onComplete = vi.fn();
		const onState = vi.fn();
		disposables.add(client.onDidCompleteRender(onComplete));
		disposables.add(client.onDidChangeState(onState));

		await client.renderOnce({ width: 300, height: 200 }, 1).promise;

		expect(client.lastRender).toBe(before);
		expect(onComplete).not.toHaveBeenCalled();
		expect(onState).not.toHaveBeenCalled();
	});

	it('renderOnce floors the size', () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });

		client.renderOnce({ width: 640.7, height: 480.2 }, 2);

		expect(renderOnceSpy).toHaveBeenCalledWith({
			size: { width: 640, height: 480 }, pixel_ratio: 2, format: PlotRenderFormat.Png,
		});
	});

	it('renderOnce sends no size for an intrinsic draw', () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });

		client.renderOnce(undefined, 1, PlotRenderFormat.Svg);

		expect(renderOnceSpy).toHaveBeenCalledWith({ size: undefined, pixel_ratio: 1, format: PlotRenderFormat.Svg });
	});

	it('onDidShowPlot only fires a complete render when the pre-render URI changed', () => {
		// comm_open already placed this pre-render in _lastRender (via the constructor).
		const client = createPlotClient({ pre_render: preRender('AAAA') });
		const completed: IRenderedPlot[] = [];
		disposables.add(client.onDidCompleteRender(plot => completed.push(plot)));

		// A show event carrying the same pre-render (matching URI) must not re-fire.
		showPlotEmitter.fire({ pre_render: preRender('AAAA') });
		expect(completed).toEqual([]);

		// A show event carrying new content (different URI) must fire once.
		showPlotEmitter.fire({ pre_render: preRender('BBBB') });
		expect(completed.map(p => p.uri)).toEqual(['data:image/png;base64,BBBB']);
	});

	it('serves a render at the intrinsic size from a pre-render at the intrinsic size', async () => {
		const intrinsic: PlotResult = {
			data: 'AAAA', mime_type: 'image/png', settings: { pixel_ratio: 1, format: PlotRenderFormat.Png },
		};
		const client = createPlotClient({ pre_render: intrinsic });

		const rendered = await client.render(undefined, 1);

		expect(rendered.uri).toBe('data:image/png;base64,AAAA');
		expect(renderSpy).not.toHaveBeenCalled();
	});

	it('renders again at the view\'s size after a show event pre-rendered at another size', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });
		// The view asks for the size the plot was pre-rendered at.
		await client.render({ width: 100, height: 100 }, 1);

		// The runtime pre-rendered the shown plot at a size this view didn't ask for, e.g.
		// because the plot has its own sizing policy.
		showPlotEmitter.fire({ pre_render: preRender('BBBB', { width: 200, height: 200 }) });

		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		expect(renderSpy.mock.calls[0][0].renderRequest.size).toEqual({ width: 100, height: 100 });
	});

	it('does not render again after a show event pre-rendered at the view\'s size', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });
		await client.render({ width: 100, height: 100 }, 1);

		showPlotEmitter.fire({ pre_render: preRender('BBBB', { width: 100, height: 100 }) });
		await timeout(0);

		expect(renderSpy).not.toHaveBeenCalled();
		expect(client.lastRender?.uri).toBe('data:image/png;base64,BBBB');
	});

	/** Build the runtime's answer to a render. */
	function rendered(data: string, size: PlotSize = { width: 100, height: 100 }): IRenderedPlot {
		return { uri: `data:image/png;base64,${data}`, size, pixel_ratio: 1, format: PlotRenderFormat.Png, renderTimeMs: 0 };
	}

	it('does not replace a show event\'s image with the same image from a render in flight', async () => {
		// No pre-render on comm_open, so the view's first render waits for the runtime.
		const client = createPlotClient({});
		const completed: string[] = [];
		disposables.add(client.onDidCompleteRender(plot => completed.push(plot.uri)));
		const viewRender = client.render({ width: 100, height: 100 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));

		showPlotEmitter.fire({ pre_render: preRender('BBBB') });
		// The runtime answers the view's render after the show, with the same figure.
		renderSpy.mock.calls[0][0].complete(rendered('BBBB'));

		expect((await viewRender).uri).toBe('data:image/png;base64,BBBB');
		await timeout(0);
		expect(completed.length).toBeGreaterThan(0);
		expect(completed.every(uri => uri === 'data:image/png;base64,BBBB')).toBe(true);
	});

	it('shows the runtime\'s answer to a render in flight when the figure changed after a show event', async () => {
		const client = createPlotClient({});
		const viewRender = client.render({ width: 100, height: 100 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));

		showPlotEmitter.fire({ pre_render: preRender('BBBB') });
		// The cell drew more after the show, and nothing else redraws the figure (plt.ioff()).
		renderSpy.mock.calls[0][0].complete(rendered('CCCC'));

		expect((await viewRender).uri).toBe('data:image/png;base64,CCCC');
		expect(client.lastRender?.uri).toBe('data:image/png;base64,CCCC');
	});

	/**
	 * Start a render at one size, queue one at another, then show the plot pre-rendered at
	 * the queued size.
	 */
	async function showAtQueuedSize(client: PlotClientInstance): Promise<void> {
		client.render({ width: 400, height: 300 }, 1).catch(() => { });
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		client.render({ width: 600, height: 400 }, 1).catch(() => { });
		showPlotEmitter.fire({ pre_render: preRender('SHOW', { width: 600, height: 400 }) });
		// The runtime answers the render at the older size.
		renderSpy.mock.calls[0][0].complete(rendered('OLD', { width: 400, height: 300 }));
		await timeout(0);
	}

	it('does not show a render at older settings after a show event pre-rendered at the queued settings', async () => {
		const client = createPlotClient({});
		const completed: string[] = [];
		disposables.add(client.onDidCompleteRender(plot => completed.push(plot.uri)));

		await showAtQueuedSize(client);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));
		renderSpy.mock.calls[1][0].complete(rendered('SHOW', { width: 600, height: 400 }));
		await timeout(0);

		expect(completed.length).toBeGreaterThan(0);
		expect(completed.every(uri => uri === 'data:image/png;base64,SHOW')).toBe(true);
		expect(client.lastRender?.uri).toBe('data:image/png;base64,SHOW');
	});

	it('renders an update after a show event pre-rendered at a queued render\'s settings', async () => {
		const client = createPlotClient({});
		await showAtQueuedSize(client);
		const calls = renderSpy.mock.calls.length;

		// The figure changes again, and the runtime sends no image with the update.
		renderUpdateEmitter.fire({});

		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(calls + 1));
		expect(renderSpy.mock.lastCall?.[0].renderRequest.size).toEqual({ width: 600, height: 400 });
	});

	/** Render a Save Plot preview that finishes, as the save dialog does. */
	async function savePreview(client: PlotClientInstance, call: number): Promise<void> {
		const preview = client.render({ width: 1200, height: 900 }, 2, PlotRenderFormat.Jpeg, true);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(call));
		renderSpy.mock.calls[call - 1][0].complete({
			uri: 'data:image/jpeg;base64,SAVE', size: { width: 1200, height: 900 },
			pixel_ratio: 2, format: PlotRenderFormat.Jpeg, renderTimeMs: 0,
		});
		await preview;
	}

	it('does not render a show event at the settings of a finished Save Plot preview', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });
		await client.render({ width: 100, height: 100 }, 1);
		await savePreview(client, 1);

		showPlotEmitter.fire({ pre_render: preRender('BBBB') });
		await timeout(0);

		expect(renderSpy).toHaveBeenCalledTimes(1);
		expect(client.lastRender?.uri).toBe('data:image/png;base64,BBBB');
	});

	it('renders an update at the view\'s settings, not a finished Save Plot preview\'s', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });
		await client.render({ width: 100, height: 100 }, 1);
		await savePreview(client, 1);

		renderUpdateEmitter.fire({ pre_render: preRender('BBBB', { width: 200, height: 200 }) });

		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));
		const { size, pixel_ratio, format } = renderSpy.mock.calls[1][0].renderRequest;
		expect({ size, pixel_ratio, format }).toEqual({
			size: { width: 100, height: 100 }, pixel_ratio: 1, format: PlotRenderFormat.Png,
		});
	});

	it('onDidRenderUpdate queues a full re-render when pre-render settings differ', async () => {
		// _lastRender is the pre-render at 100x100; no render is in flight.
		createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });

		// An update with different settings (200x200) must fall through to a full
		// re-render rather than short-circuiting on a self-comparison.
		renderUpdateEmitter.fire({ pre_render: preRender('BBBB', { width: 200, height: 200 }) });

		// scheduleRender debounces via a 0ms timer before calling the comm.
		await timeout(0);

		expect(renderSpy).toHaveBeenCalledTimes(1);
		const queued = renderSpy.mock.calls[0][0] as DeferredRender;
		expect(queued.renderRequest.size).toEqual({ width: 200, height: 200 });
	});

	it('does not take an earlier update\'s pre-render as a view\'s request', async () => {
		// No view has rendered the plot, e.g. it isn't selected.
		createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });
		renderUpdateEmitter.fire({ pre_render: preRender('BBBB', { width: 100, height: 100 }) });
		await timeout(0);

		// The render settings change, then the plot updates again.
		renderUpdateEmitter.fire({ pre_render: preRender('CCCC', { width: 200, height: 200 }) });
		await timeout(0);

		expect(renderSpy).toHaveBeenCalledTimes(1);
		expect(renderSpy.mock.calls[0][0].renderRequest.size).toEqual({ width: 200, height: 200 });
	});

	it('reports a failed update that replaced a render still in flight', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });
		const failures: string[] = [];
		disposables.add(client.onDidFailRenderUpdate(err => failures.push(err.message)));

		// The pane asks for a size, then R redraws the plot before that render returns.
		const paneRender = client.render({ width: 300, height: 50 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		renderUpdateEmitter.fire({});
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));

		// The update replaces the pane's render, so the pane hears about it only through the event.
		await expect(paneRender).rejects.toThrow('Canceled');
		renderSpy.mock.calls[1][0].error(new Error('figure margins too large'));

		await vi.waitFor(() => expect(failures).toEqual(['figure margins too large']));
	});

	it('draws again at the last size after an update from R fails, until a draw succeeds', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });
		// The pane reads the flag in its listener, so it must be set before the event fires.
		const staleWhenFailed: boolean[] = [];
		disposables.add(client.onDidFailRenderUpdate(() => staleWhenFailed.push(client.lastRenderStale)));

		// R redraws the plot and that render fails, so the saved image is out of date.
		renderUpdateEmitter.fire({});
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		renderSpy.mock.calls[0][0].error(new Error('figure margins too large'));
		await vi.waitFor(() => expect(staleWhenFailed).toEqual([true]));

		// Asking for the saved image's size must ask R again, not reuse the old image.
		const redraw = client.render({ width: 100, height: 100 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));
		const current: IRenderedPlot = {
			uri: 'data:image/png;base64,CCCC', size: { width: 100, height: 100 },
			pixel_ratio: 1, format: PlotRenderFormat.Png, renderTimeMs: 0,
		};
		renderSpy.mock.calls[1][0].complete(current);
		await redraw;

		// Once a draw succeeds, the same size is served from the saved image again.
		expect(client.lastRenderStale).toBe(false);
		await expect(client.render({ width: 100, height: 100 }, 1)).resolves.toBe(current);
		expect(renderSpy).toHaveBeenCalledTimes(2);
	});

	it('marks R\'s first image until a view gets a render at its own size', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });
		expect(client.lastRenderIsPreRender).toBe(true);

		// A failed render at another size leaves only R's first image.
		const small = client.render({ width: 100, height: 20 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		renderSpy.mock.calls[0][0].error(new Error('figure margins too large'));
		await expect(small).rejects.toThrow('figure margins too large');
		expect(client.lastRenderIsPreRender).toBe(true);

		// The first image at the asked size is the view's own render.
		await client.render({ width: 100, height: 100 }, 1);
		expect(client.lastRenderIsPreRender).toBe(false);
	});

	it.each([
		{ event: 'show', size: { width: 200, height: 200 }, isPreRender: false },
		{ event: 'show', size: { width: 300, height: 300 }, isPreRender: true },
		{ event: 'update', size: { width: 200, height: 200 }, isPreRender: false },
		{ event: 'update', size: { width: 300, height: 300 }, isPreRender: true },
	])('marks a $event pre-render at $size.width px as a view\'s render only at the view\'s size', async ({ event, size, isPreRender }) => {
		const client = createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });
		const render = client.render({ width: 200, height: 200 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		renderSpy.mock.calls[0][0].complete({
			uri: 'data:image/png;base64,BBBB', size: { width: 200, height: 200 },
			pixel_ratio: 1, format: PlotRenderFormat.Png, renderTimeMs: 0,
		});
		await render;

		const emitter = event === 'show' ? showPlotEmitter : renderUpdateEmitter;
		emitter.fire({ pre_render: preRender('CCCC', size) });

		expect(client.lastRenderIsPreRender).toBe(isPreRender);
	});

	it('clears the mark when a render at a new size succeeds', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });

		const render = client.render({ width: 200, height: 200 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		renderSpy.mock.calls[0][0].complete({
			uri: 'data:image/png;base64,BBBB', size: { width: 200, height: 200 },
			pixel_ratio: 1, format: PlotRenderFormat.Png, renderTimeMs: 0,
		});
		await render;

		expect(client.lastRenderIsPreRender).toBe(false);
	});

	it('draws a plot on Intrinsic with no intrinsic size at the Auto size', async () => {
		const client = createPlotClient({}, new PlotSizingPolicyIntrinsic());

		client.renderWithSizingPolicy({ width: 800, height: 200 }, 1);

		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		expect(renderSpy.mock.calls[0][0].renderRequest.size)
			.toEqual(new PlotSizingPolicyAuto().getPlotSize({ width: 800, height: 200 }));
	});

	it('asks for the intrinsic size on a render at another size, so the sizing menu can offer Intrinsic', async () => {
		const client = createPlotClient({}, new PlotSizingPolicyFill());

		client.renderWithSizingPolicy({ width: 800, height: 200 }, 1);

		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		expect(getIntrinsicSize).toHaveBeenCalled();
	});
});
