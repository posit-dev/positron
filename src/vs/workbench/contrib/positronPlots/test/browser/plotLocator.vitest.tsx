/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { PLOT_LOCATOR_BANNER_HEIGHT } from '../../browser/components/plotLocatorBanner.js';
import { DynamicPlotInstance } from '../../browser/components/dynamicPlotInstance.js';
import { IPlotPreRender, IPositronPlotMetadata, PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { IRenderedPlot } from '../../../../services/languageRuntime/common/positronPlotRenderQueue.js';
import { IPositronPlotsService, ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize, IPositronPlotSizingPolicy } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { TestPositronPlotsService } from '../../../../services/positronPlots/test/common/testPositronPlotsService.js';

const WIDTH = 400;
const HEIGHT = 200;
const SESSION_ID = 'session-1';
const PLOT_ID = 'plot-1';
const IMAGE_URI = 'data:image/png;base64,abc';

describe('Plot locator mode', () => {
	const plotsService = new TestPositronPlotsService();
	const renderEmitter = new Emitter<IRenderedPlot>();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IPositronPlotsService, plotsService)
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	// The runtime's newest pre-render, drawn at scale 1.
	let lastPreRender: IPlotPreRender | undefined;
	const preRenderEmitter = new Emitter<IPlotPreRender>();

	beforeEach(() => {
		lastPreRender = undefined;
		plotsService.activeLocator = undefined;
		plotsService.locatorPoints = undefined;
		plotsService.resolvedLocatorPoints.length = 0;
	});

	afterAll(() => {
		renderEmitter.dispose();
		preRenderEmitter.dispose();
		plotsService.dispose();
	});

	function makePlotClient(uri = IMAGE_URI): PlotClientInstance {
		return stubInterface<PlotClientInstance>({
			id: PLOT_ID,
			metadata: stubInterface<IPositronPlotMetadata>({ id: PLOT_ID, session_id: SESSION_ID, name: 'My plot' }),
			lastRender: stubInterface<IRenderedPlot>({ uri, size: { width: WIDTH, height: HEIGHT }, scale: 1 }),
			lastRenderStale: false,
			get lastPreRender() { return lastPreRender; },
			onDidReceivePreRender: preRenderEmitter.event,
			sizingPolicy: stubInterface<IPositronPlotSizingPolicy>({ getPlotSize: () => ({ width: WIDTH, height: HEIGHT }) }),
			onDidCompleteRender: renderEmitter.event,
			onDidChangeSizingPolicy: Event.None,
			onDidChangeScale: Event.None,
			scale: 1,
			onDidFailRenderUpdate: Event.None,
			onDidChangeState: Event.None,
			getIntrinsicSize: () => Promise.resolve(undefined),
			renderWithSizingPolicy: () => new Promise(() => { }),
		});
	}

	/**
	 * Renders the plot instance inside a focusable parent, as .plots-container is.
	 */
	function renderPlot(zoom: ZoomLevel = ZoomLevel.Fit, uri = IMAGE_URI, showLocatorBanner?: boolean) {
		rtl.render(
			<div className='plots-container' tabIndex={0}>
				<DynamicPlotInstance height={HEIGHT} plotClient={makePlotClient(uri)} showLocatorBanner={showLocatorBanner} width={WIDTH} zoom={zoom} />
			</div>
		);
		return screen.getByRole('img', { name: 'My plot' });
	}

	function startLocator(plotId = PLOT_ID, size: IPlotSize = { width: WIDTH, height: HEIGHT }, executionId?: string) {
		act(() => plotsService.setActiveLocator({ sessionId: SESSION_ID, plotId, size, executionId }));
	}

	const scaledImage = () => stubInterface<IRenderedPlot>({ uri: 'data:image/png;base64,scaled', size: { width: 300, height: 150 }, scale: 2 });
	const preRenderOf = (data: string, executionId?: string): IPlotPreRender => ({
		plot: stubInterface<IRenderedPlot>({ uri: `data:image/png;base64,${data}`, size: { width: 300, height: 150 } }),
		executionId,
	});

	/**
	 * Gives the image a layout box and natural size, as a browser would.
	 */
	function sizeImage(img: HTMLElement, naturalWidth: number, naturalHeight: number) {
		img.getBoundingClientRect = () => new DOMRect(0, 0, WIDTH, HEIGHT);
		Object.defineProperty(img, 'naturalWidth', { value: naturalWidth, configurable: true });
		Object.defineProperty(img, 'naturalHeight', { value: naturalHeight, configurable: true });
	}

	/**
	 * Gives the image a natural size and finishes loading it, as a browser would.
	 */
	function loadImage(img: HTMLElement, naturalWidth: number, naturalHeight: number) {
		sizeImage(img, naturalWidth, naturalHeight);
		fireEvent.load(img);
	}

	/**
	 * Returns the plot instance wrapper, the closest ancestor of the image that is a plot-instance.
	 */
	function wrapperOf(img: HTMLElement): HTMLElement {
		const wrapper = img.closest<HTMLElement>('.plot-instance');
		if (!wrapper) {
			throw new Error('Plot instance wrapper not found');
		}
		return wrapper;
	}

	it('shows no banner when no locator is active', () => {
		renderPlot();
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});

	it('shows the banner when a locator starts for this plot', () => {
		renderPlot();
		startLocator();
		expect(screen.getByRole('status')).toHaveTextContent('Click the plot to choose a point.');
	});

	it('shows no banner when a locator starts for another plot', () => {
		renderPlot();
		startLocator('other-plot');
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});

	it('removes the banner when the locator is cleared', () => {
		renderPlot();
		startLocator();
		act(() => plotsService.setActiveLocator(undefined));
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});

	it('resolves the locator with undefined when Finish is clicked', async () => {
		const user = userEvent.setup();
		renderPlot();
		startLocator();
		await user.click(screen.getByRole('button', { name: 'Finish' }));
		expect(plotsService.resolvedLocatorPoints).toEqual([undefined]);
	});

	it('finishes on Escape after a click on the plot, even with a focusable ancestor', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		loadImage(img, 200, 200);
		startLocator();

		// A click in the letterbox area sends no point but still moves focus.
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 10, clientY: 100 } });
		expect(wrapperOf(img)).toHaveFocus();

		// The key goes to whatever has focus, as in the real pane.
		await user.keyboard('{Escape}');
		expect(plotsService.resolvedLocatorPoints).toEqual([undefined]);
	});

	it('keeps Escape working for the next request after a click on a point', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		loadImage(img, 400, 200);
		startLocator();
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }]);

		// The service ends the mode after the click. The focus goes back to the Plots pane,
		// not to the document body.
		act(() => plotsService.setActiveLocator(undefined));
		const container = img.closest<HTMLElement>('.plots-container');
		expect(container).toHaveFocus();

		// The next request (the next point of locator()) takes the focus back.
		startLocator();
		expect(wrapperOf(img)).toHaveFocus();

		// The key goes to whatever has focus, as in the real pane.
		act(() => {
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		});
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }, undefined]);
	});

	it('hands the focus to a focusable ancestor outside the Plots pane, as in an editor tab', async () => {
		const user = userEvent.setup();
		rtl.render(
			<div data-testid='editor-container' tabIndex={-1}>
				<DynamicPlotInstance height={HEIGHT} plotClient={makePlotClient()} width={WIDTH} zoom={ZoomLevel.Fit} />
			</div>
		);
		const img = screen.getByRole('img', { name: 'My plot' });
		loadImage(img, 400, 200);
		startLocator();
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(wrapperOf(img)).toHaveFocus();

		act(() => plotsService.setActiveLocator(undefined));
		expect(screen.getByTestId('editor-container')).toHaveFocus();

		// The next request (the next point of identify()) takes the focus back.
		startLocator();
		expect(wrapperOf(img)).toHaveFocus();
	});

	it('has no tab index and does not take focus on mouse down outside locator mode', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		await user.pointer({ keys: '[MouseLeft>]', target: img });
		expect(wrapperOf(img)).not.toHaveAttribute('tabindex');
		expect(wrapperOf(img)).not.toHaveFocus();
	});

	it('reserves space for the banner so the whole plot stays visible', () => {
		renderPlot();
		// The scroller is sized to the image area.
		expect(screen.getByTestId('plot-scroller')).toHaveStyle({ height: `${HEIGHT}px` });

		startLocator();
		expect(screen.getByTestId('plot-scroller')).toHaveStyle({ height: `${HEIGHT - PLOT_LOCATOR_BANNER_HEIGHT}px` });

		act(() => plotsService.setActiveLocator(undefined));
		expect(screen.getByTestId('plot-scroller')).toHaveStyle({ height: `${HEIGHT}px` });
	});

	it('shows no banner and keeps the full height when the banner is turned off', async () => {
		const user = userEvent.setup();
		const img = renderPlot(ZoomLevel.Fit, IMAGE_URI, false);
		loadImage(img, 400, 200);
		startLocator();

		expect(screen.queryByRole('status')).not.toBeInTheDocument();
		expect(screen.getByTestId('plot-scroller')).toHaveStyle({ height: `${HEIGHT}px` });

		// Clicks still choose a point.
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }]);
	});

	it('resolves the locator with the clicked point', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		loadImage(img, 400, 200);
		startLocator();
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }]);
	});

	it('reads the natural size at click time', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		loadImage(img, 400, 200);
		startLocator();
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toHaveLength(1);

		// The element now reports a different natural size.
		sizeImage(img, 200, 200);
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 10, clientY: 100 } });
		expect(plotsService.resolvedLocatorPoints).toHaveLength(1);
	});

	it('ignores a click in the letterbox at Fit zoom and stays in locator mode', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		loadImage(img, 200, 200);
		startLocator();
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 10, clientY: 100 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([]);
		expect(screen.getByRole('status')).toBeInTheDocument();
	});

	it('takes clicks only on the image of the requested size', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		loadImage(img, 400, 200);
		startLocator(PLOT_ID, { width: 300, height: 150 });

		// The image shown is from an earlier render at another size.
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([]);
		expect(img).not.toHaveStyle({ cursor: 'crosshair' });

		// The image the kernel sent for the request arrives and loads.
		const uri = 'data:image/png;base64,def';
		act(() => renderEmitter.fire(stubInterface<IRenderedPlot>({ uri, size: { width: 300, height: 150 }, scale: 1 })));
		expect(img).toHaveAttribute('src', uri);
		loadImage(img, 400, 200);
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }]);
	});

	it('shows a scaled plot at scale 1 for the click, as R drew it, and its scaled image after', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		act(() => renderEmitter.fire(scaledImage()));
		// R pre-renders at scale 1 at the size it asks for the point on.
		act(() => preRenderEmitter.fire(preRenderOf('prerender', 'exec-1')));
		startLocator(PLOT_ID, { width: 300, height: 150 }, 'exec-1');

		expect(img).toHaveAttribute('src', 'data:image/png;base64,prerender');
		loadImage(img, 400, 200);
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }]);

		act(() => plotsService.setActiveLocator(undefined));
		expect(img).toHaveAttribute('src', 'data:image/png;base64,scaled');
	});

	it('shows the pre-render when it arrives after the locator request', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		act(() => renderEmitter.fire(scaledImage()));
		startLocator(PLOT_ID, { width: 300, height: 150 }, 'exec-1');
		expect(img).toHaveAttribute('src', 'data:image/png;base64,scaled');

		act(() => preRenderEmitter.fire(preRenderOf('late', 'exec-1')));

		expect(img).toHaveAttribute('src', 'data:image/png;base64,late');
		loadImage(img, 400, 200);
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }]);
	});

	it('takes no clicks on an older pre-render of the same size from another execution', async () => {
		const user = userEvent.setup();
		lastPreRender = preRenderOf('old', 'exec-0');
		const img = renderPlot();
		act(() => renderEmitter.fire(scaledImage()));
		startLocator(PLOT_ID, { width: 300, height: 150 }, 'exec-1');
		loadImage(img, 400, 200);

		expect(img).toHaveAttribute('src', 'data:image/png;base64,scaled');
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([]);
	});

	it('takes no clicks on a pre-render it cannot match to a locator request with no execution', async () => {
		const user = userEvent.setup();
		lastPreRender = preRenderOf('unknown');
		const img = renderPlot();
		act(() => renderEmitter.fire(scaledImage()));
		startLocator(PLOT_ID, { width: 300, height: 150 });
		loadImage(img, 400, 200);

		expect(img).toHaveAttribute('src', 'data:image/png;base64,scaled');
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([]);
	});

	it('takes no clicks on a scaled image when no pre-render fits the request', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		act(() => renderEmitter.fire(scaledImage()));
		startLocator(PLOT_ID, { width: 300, height: 150 });
		loadImage(img, 400, 200);

		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([]);
	});

	it('takes no clicks until the image has loaded', async () => {
		const user = userEvent.setup();
		// The test DOM loads data URIs at once but never loads other URLs.
		const img = renderPlot(ZoomLevel.Fit, 'https://example.com/plot.png');
		sizeImage(img, 400, 200);
		startLocator();
		expect(img).not.toHaveStyle({ cursor: 'crosshair' });

		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([]);

		fireEvent.load(img);
		expect(img).toHaveStyle({ cursor: 'crosshair' });
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([{ x: 0.25, y: 0.25 }]);
	});

	function choosePoints(points: { x: number; y: number }[], plotId = PLOT_ID, size: IPlotSize = { width: WIDTH, height: HEIGHT }) {
		act(() => plotsService.setLocatorPoints({ sessionId: SESSION_ID, plotId, size, points }));
	}

	it('marks the chosen points on the image and removes the markers with the points', () => {
		// The bitmap is 200 x 200 in a 400 x 200 area at Fit zoom, so it is drawn at 200 x 200.
		// The markers are placed relative to the drawn image.
		const img = renderPlot();
		loadImage(img, 200, 200);
		choosePoints([{ x: 0.25, y: 0.5 }, { x: 1, y: 0 }]);

		const markers = screen.getAllByTestId('plot-locator-point');
		expect(markers).toHaveLength(2);
		expect(markers.map(marker => [marker.getAttribute('cx'), marker.getAttribute('cy')])).toEqual([['50', '100'], ['200', '0']]);

		act(() => plotsService.setLocatorPoints(undefined));
		expect(screen.queryByTestId('plot-locator-point')).not.toBeInTheDocument();
	});

	it('keeps the markers between the requests of one call', () => {
		const img = renderPlot();
		loadImage(img, 400, 200);
		startLocator();
		choosePoints([{ x: 0.5, y: 0.5 }]);
		act(() => plotsService.setActiveLocator(undefined));
		expect(screen.getByTestId('plot-locator-point')).toBeInTheDocument();
	});

	it('shows no markers for the points of another plot', () => {
		const img = renderPlot();
		loadImage(img, 400, 200);
		choosePoints([{ x: 0.5, y: 0.5 }], 'other-plot');
		expect(screen.queryByTestId('plot-locator-point')).not.toBeInTheDocument();
	});

	it('shows no markers on an image of another size than the points were chosen on', () => {
		const img = renderPlot();
		loadImage(img, 400, 200);
		choosePoints([{ x: 0.5, y: 0.5 }], PLOT_ID, { width: 300, height: 150 });
		expect(screen.queryByTestId('plot-locator-point')).not.toBeInTheDocument();
	});

	it('ignores clicks on the image when no locator is active', async () => {
		const user = userEvent.setup();
		const img = renderPlot();
		loadImage(img, 400, 200);
		await user.pointer({ keys: '[MouseLeft]', target: img, coords: { clientX: 100, clientY: 50 } });
		expect(plotsService.resolvedLocatorPoints).toEqual([]);
	});
});
