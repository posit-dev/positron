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
import { PlotRenderFormat, PlotResult, PlotSize, PlotUnit, ShowEvent, UpdateEvent, IntrinsicSize } from '../../common/positronPlotComm.js';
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

	/** Build the runtime's answer to a render. */
	function rendered(data: string, size: PlotSize = { width: 100, height: 100 }): IRenderedPlot {
		return { uri: `data:image/png;base64,${data}`, size, pixel_ratio: 1, format: PlotRenderFormat.Png, renderTimeMs: 0 };
	}

	function createPlotClient(
		metadata: Partial<IPositronPlotMetadata>,
		sizingPolicy = stubInterface<IPositronPlotSizingPolicy>(),
		execution: { eventParentId?: string; currentExecutionId?: () => string | undefined } = {},
	): PlotClientInstance {
		const intrinsicSizeEmitter = disposables.add(new Emitter<IntrinsicSize | undefined>());
		const commProxy = stubInterface<PositronPlotCommProxy>({
			onDidClose: closeEmitter.event,
			onDidRenderUpdate: renderUpdateEmitter.event,
			onDidShowPlot: showPlotEmitter.event,
			onDidSetIntrinsicSize: intrinsicSizeEmitter.event,
			eventParentId: execution.eventParentId,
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
			execution.currentExecutionId,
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

	it('carries the pre-render\'s pixels per inch onto lastRender', () => {
		const client = createPlotClient({ pre_render: { ...preRender('AAAA'), pixels_per_inch: 200 } });
		expect(client.lastRender?.pixelsPerInch).toBe(200);
	});

	it('leaves pixels per inch unset when the pre-render has none', () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });
		expect(client.lastRender?.pixelsPerInch).toBeUndefined();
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
			size: { width: 640, height: 480 }, unit: PlotUnit.Pixels, pixel_ratio: 2, format: PlotRenderFormat.Png, scale: 1,
		});
	});

	it('renderOnce sends an inch size as given, with its unit', () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });

		client.renderOnce({ width: 7.25, height: 5.5 }, 1, PlotRenderFormat.Pdf, { unit: PlotUnit.Inches });

		expect(renderOnceSpy).toHaveBeenCalledWith({
			size: { width: 7.25, height: 5.5 }, unit: PlotUnit.Inches, pixel_ratio: 1, format: PlotRenderFormat.Pdf, scale: 1,
		});
	});

	it('renderOnce sends no size for an intrinsic draw', () => {
		const client = createPlotClient({ pre_render: preRender('AAAA') });

		client.renderOnce(undefined, 1, PlotRenderFormat.Svg);

		expect(renderOnceSpy).toHaveBeenCalledWith({ size: undefined, unit: PlotUnit.Pixels, pixel_ratio: 1, format: PlotRenderFormat.Svg, scale: 1 });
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

		const result = await client.render(undefined, 1);

		expect(result.uri).toBe('data:image/png;base64,AAAA');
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

	// The show must not settle the render in flight with its own image.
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

	it('does not send a render cancelled while it waits to be sent', async () => {
		const client = createPlotClient({});
		const pending = client.render({ width: 400, height: 300 }, 1);

		// The plot closes before the render's timer fires.
		closeEmitter.fire();

		await expect(pending).rejects.toThrow('Canceled');
		await timeout(0);
		expect(renderSpy).not.toHaveBeenCalled();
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
		const current = rendered('CCCC');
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
		renderSpy.mock.calls[0][0].complete(rendered('BBBB', { width: 200, height: 200 }));
		await render;

		const emitter = event === 'show' ? showPlotEmitter : renderUpdateEmitter;
		emitter.fire({ pre_render: preRender('CCCC', size) });

		expect(client.lastRenderIsPreRender).toBe(isPreRender);
	});

	it('clears the mark when a render at a new size succeeds', async () => {
		const client = createPlotClient({ pre_render: preRender('AAAA', { width: 100, height: 100 }) });

		const render = client.render({ width: 200, height: 200 }, 1);
		await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
		renderSpy.mock.calls[0][0].complete(rendered('BBBB', { width: 200, height: 200 }));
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

	describe('scale', () => {
		const rendered = (scale: number): IRenderedPlot => ({
			uri: `data:image/png;base64,S${scale}`, size: { width: 100, height: 100 },
			pixel_ratio: 1, format: PlotRenderFormat.Png, scale, renderTimeMs: 0,
		});

		it('starts at 1 and reads a stored scale, ignoring an invalid one', () => {
			expect([
				createPlotClient({}).scale,
				createPlotClient({ scale: 1.5 }).scale,
				createPlotClient({ scale: 99 }).scale,
			]).toEqual([1, 1.5, 1]);
		});

		it('stores a new scale in the metadata and fires once', () => {
			const client = createPlotClient({});
			const fired: number[] = [];
			disposables.add(client.onDidChangeScale(scale => fired.push(scale)));

			client.scale = 2;
			client.scale = 2;

			expect({ fired, stored: client.metadata.scale }).toEqual({ fired: [2], stored: 2 });
		});

		it('rejects an invalid scale', () => {
			const client = createPlotClient({});
			expect(() => client.scale = 0).toThrow('Invalid plot scale 0');
		});

		it('renders at the plot scale, and reuses the last render only at the same scale', async () => {
			const client = createPlotClient({ pre_render: preRender('AAAA') });

			// The pre-render was drawn at scale 1, so it is reused at scale 1.
			await client.render({ width: 100, height: 100 }, 1);
			expect(renderSpy).not.toHaveBeenCalled();

			client.scale = 2;
			const render = client.render({ width: 100, height: 100 }, 1);
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
			expect(renderSpy.mock.calls[0][0].renderRequest.scale).toBe(2);
			renderSpy.mock.calls[0][0].complete(rendered(2));
			await render;

			await expect(client.render({ width: 100, height: 100 }, 1)).resolves.toEqual(rendered(2));
			expect(renderSpy).toHaveBeenCalledTimes(1);
		});

		it('does not scale a render at the intrinsic size', async () => {
			const client = createPlotClient({ scale: 2 });

			client.render(undefined, 1);

			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
			expect(renderSpy.mock.calls[0][0].renderRequest.scale).toBe(1);
		});

		it('passes the scale to renderOnce', () => {
			const client = createPlotClient({});

			client.renderOnce({ width: 300, height: 200 }, 1, PlotRenderFormat.Png, { scale: 1.5 });

			expect(renderOnceSpy).toHaveBeenCalledWith({
				size: { width: 300, height: 200 }, unit: PlotUnit.Pixels, pixel_ratio: 1, format: PlotRenderFormat.Png, scale: 1.5,
			});
		});

		it('draws a scaled plot again when a show event brings new content', async () => {
			const client = createPlotClient({ scale: 2 });
			const first = client.render({ width: 100, height: 100 }, 1);
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
			renderSpy.mock.calls[0][0].complete(rendered(2));
			await first;

			showPlotEmitter.fire({ pre_render: preRender('BBBB') });

			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));
			expect(renderSpy.mock.calls[1][0].renderRequest).toEqual({
				size: { width: 100, height: 100 }, pixel_ratio: 1, format: PlotRenderFormat.Png, scale: 2,
			});
		});

		it('does not show a pre-render on a scaled plot; it draws again at its scale', async () => {
			const client = createPlotClient({ scale: 2, pre_render: preRender('AAAA') });
			expect(client.lastRender).toBeUndefined();

			// Draw once so an update has a size and scale to draw again at.
			const first = client.render({ width: 100, height: 100 }, 1);
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
			renderSpy.mock.calls[0][0].complete(rendered(2));
			await first;

			const completed: string[] = [];
			disposables.add(client.onDidCompleteRender(plot => completed.push(plot.uri)));
			renderUpdateEmitter.fire({ pre_render: preRender('BBBB') });
			showPlotEmitter.fire({ pre_render: preRender('CCCC') });

			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));
			expect({ completed, scale: renderSpy.mock.calls[1][0].renderRequest.scale }).toEqual({ completed: [], scale: 2 });
		});

		it('keeps the newest pre-render of a scaled plot without showing it', async () => {
			// R sends one at scale 1 before locator() asks for a point; the plot view shows it then.
			const client = createPlotClient({ scale: 2, pre_render: preRender('AAAA') });
			const first = client.render({ width: 100, height: 100 }, 1);
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
			renderSpy.mock.calls[0][0].complete(rendered(2));
			await first;

			const kept = [client.lastPreRender?.plot.uri];
			const received: string[] = [];
			disposables.add(client.onDidReceivePreRender(preRender => received.push(preRender.plot.uri)));
			renderUpdateEmitter.fire({ pre_render: preRender('BBBB', { width: 80, height: 60 }) });

			expect({ kept: [...kept, client.lastPreRender?.plot.uri], received, size: client.lastPreRender?.plot.size, shown: client.lastRender?.uri }).toEqual({
				kept: ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'],
				received: ['data:image/png;base64,BBBB'],
				size: { width: 80, height: 60 },
				shown: 'data:image/png;base64,S2',
			});
		});

		it('ties a pre-render to its event\'s parent, or to the current execution when the event has none', () => {
			// Ark sends plot events with no parent header; locator() matches a pre-render to its request.
			const withParent = createPlotClient({ scale: 2 }, undefined, { eventParentId: 'exec-1', currentExecutionId: () => 'exec-2' });
			const withoutParent = createPlotClient({ scale: 2 }, undefined, { currentExecutionId: () => 'exec-2' });
			renderUpdateEmitter.fire({ pre_render: preRender('BBBB') });

			expect([withParent.lastPreRender?.executionId, withoutParent.lastPreRender?.executionId]).toEqual(['exec-1', 'exec-2']);
		});

		it('draws a scaled plot again only once for a show event that repeats the same content', async () => {
			const client = createPlotClient({ scale: 2 });
			const first = client.render({ width: 100, height: 100 }, 1);
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
			renderSpy.mock.calls[0][0].complete(rendered(2));
			await first;

			showPlotEmitter.fire({ pre_render: preRender('BBBB') });
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));
			renderSpy.mock.calls[1][0].complete(rendered(2));
			showPlotEmitter.fire({ pre_render: preRender('BBBB') });
			await timeout(0);

			expect(renderSpy).toHaveBeenCalledTimes(2);
		});

		it('draws a scaled plot again when a show event brings back content an update replaced', async () => {
			const client = createPlotClient({ scale: 2 });
			const first = client.render({ width: 100, height: 100 }, 1);
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
			renderSpy.mock.calls[0][0].complete(rendered(2));
			await first;

			showPlotEmitter.fire({ pre_render: preRender('BBBB') });
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2));
			renderSpy.mock.calls[1][0].complete(rendered(2));
			renderUpdateEmitter.fire({ pre_render: preRender('CCCC') });
			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(3));
			renderSpy.mock.calls[2][0].complete(rendered(3));
			showPlotEmitter.fire({ pre_render: preRender('BBBB') });

			await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(4));
		});
	});
});
