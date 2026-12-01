/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createWheelEvent } from '../../../../../test/vitest/vitestUtils.js';
import { ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';
import { PanZoomImage } from '../../browser/components/panZoomImage.js';

const WIDTH = 400;
const HEIGHT = 200;

describe('PanZoomImage', () => {
	const rtl = setupRTLRenderer();

	function renderImage(zoom: ZoomLevel, onLocate?: () => void) {
		rtl.render(<PanZoomImage description='My plot' height={HEIGHT} imageUri='data:image/png;base64,plot' width={WIDTH} zoom={zoom} onLocate={onLocate} />);
		return {
			img: screen.getByRole('img', { name: 'My plot' }),
			scroller: screen.getByTestId('plot-scroller'),
			imageBox: screen.getByTestId('plot-image-box'),
		};
	}

	/**
	 * Finishes loading the image with a natural size, as a browser would.
	 */
	function loadImage(img: HTMLElement, naturalWidth: number, naturalHeight: number) {
		Object.defineProperty(img, 'naturalWidth', { value: naturalWidth, configurable: true });
		Object.defineProperty(img, 'naturalHeight', { value: naturalHeight, configurable: true });
		fireEvent.load(img);
	}

	/**
	 * Gives the scroller a scroll position it keeps, since jsdom does no layout.
	 */
	function trackScroll(scroller: HTMLElement) {
		const position = { left: 100, top: 100 };
		Object.defineProperty(scroller, 'scrollLeft', { get: () => position.left, set: v => { position.left = v; }, configurable: true });
		Object.defineProperty(scroller, 'scrollTop', { get: () => position.top, set: v => { position.top = v; }, configurable: true });
		return position;
	}

	it('sizes the scroller to the area and the image box to the zoomed image', () => {
		const { img, scroller, imageBox } = renderImage(ZoomLevel.TwoHundred);
		loadImage(img, WIDTH, HEIGHT);

		expect(scroller).toHaveStyle({ width: `${WIDTH}px`, height: `${HEIGHT}px` });
		expect(imageBox).toHaveStyle({ width: `${WIDTH * 2}px`, height: `${HEIGHT * 2}px` });
	});

	it('fits the image box inside the area at Fit zoom', () => {
		const { img, imageBox } = renderImage(ZoomLevel.Fit);
		loadImage(img, 200, 200);

		expect(imageBox).toHaveStyle({ width: '200px', height: '200px' });
	});

	it('pans by the distance the mouse moves while the button is held', async () => {
		const user = userEvent.setup();
		const { img, scroller, imageBox } = renderImage(ZoomLevel.TwoHundred);
		loadImage(img, WIDTH, HEIGHT);
		const position = trackScroll(scroller);
		expect(scroller).toHaveClass('grab');

		await user.pointer({ keys: '[MouseLeft>]', target: imageBox, coords: { clientX: 50, clientY: 50 } });
		expect(scroller).toHaveClass('grabbing');
		// The drag keeps panning when the mouse leaves the plot.
		await user.pointer({ target: document.body, coords: { clientX: 30, clientY: 40 } });
		expect(position).toEqual({ left: 120, top: 110 });

		await user.pointer({ keys: '[/MouseLeft]', target: document.body });
		expect(scroller).toHaveClass('grab');
		await user.pointer({ target: document.body, coords: { clientX: 0, clientY: 0 } });
		expect(position).toEqual({ left: 120, top: 110 });
	});

	/**
	 * Gives the scroller 8px scrollbars on the right and bottom, since jsdom does no layout.
	 */
	function addScrollbars(scroller: HTMLElement) {
		Object.defineProperty(scroller, 'clientWidth', { value: WIDTH - 8, configurable: true });
		Object.defineProperty(scroller, 'clientHeight', { value: HEIGHT - 8, configurable: true });
	}

	it('pans when the drag starts in the empty area beside the image', async () => {
		const user = userEvent.setup();
		const { img, scroller } = renderImage(ZoomLevel.TwoHundred);
		loadImage(img, WIDTH, HEIGHT);
		const position = trackScroll(scroller);
		addScrollbars(scroller);

		await user.pointer([
			{ keys: '[MouseLeft>]', target: scroller, coords: { clientX: 50, clientY: 50 } },
			{ target: document.body, coords: { clientX: 30, clientY: 40 } },
		]);
		expect(position).toEqual({ left: 120, top: 110 });
	});

	it('does not pan when the drag starts on a scrollbar', async () => {
		const user = userEvent.setup();
		const { img, scroller } = renderImage(ZoomLevel.TwoHundred);
		loadImage(img, WIDTH, HEIGHT);
		const position = trackScroll(scroller);
		addScrollbars(scroller);

		await user.pointer([
			{ keys: '[MouseLeft>]', target: scroller, coords: { clientX: WIDTH - 4, clientY: 50 } },
			{ target: document.body, coords: { clientX: WIDTH - 24, clientY: 40 } },
		]);
		expect(position).toEqual({ left: 100, top: 100 });
		expect(scroller).not.toHaveClass('grabbing');
	});

	it('stops panning when the button was released outside the window', async () => {
		const user = userEvent.setup();
		const { img, scroller, imageBox } = renderImage(ZoomLevel.TwoHundred);
		loadImage(img, WIDTH, HEIGHT);
		const position = trackScroll(scroller);

		await user.pointer({ keys: '[MouseLeft>]', target: imageBox, coords: { clientX: 50, clientY: 50 } });
		// user-event cannot release a button outside the window, so send the move that follows directly.
		// eslint-disable-next-line testing-library/prefer-user-event
		fireEvent.mouseMove(document, { buttons: 0, clientX: 30, clientY: 40 });
		expect(position).toEqual({ left: 100, top: 100 });
		expect(scroller).toHaveClass('grab');
	});

	it('does not pan in locator mode', async () => {
		const user = userEvent.setup();
		const { img, scroller, imageBox } = renderImage(ZoomLevel.TwoHundred, () => { });
		loadImage(img, WIDTH, HEIGHT);
		const position = trackScroll(scroller);
		expect(scroller).not.toHaveClass('grab');

		await user.pointer([
			{ keys: '[MouseLeft>]', target: imageBox, coords: { clientX: 50, clientY: 50 } },
			{ target: document.body, coords: { clientX: 30, clientY: 40 } },
		]);
		expect(position).toEqual({ left: 100, top: 100 });
	});

	it('keeps wheel events from the workbench, except Ctrl+wheel', () => {
		const { scroller } = renderImage(ZoomLevel.TwoHundred);
		const ancestorListener = vi.fn();
		document.body.addEventListener('wheel', ancestorListener);
		try {
			fireEvent(scroller, createWheelEvent({ deltaY: 100 }));
			fireEvent(scroller, createWheelEvent({ deltaY: 100, ctrlKey: true }));
		} finally {
			document.body.removeEventListener('wheel', ancestorListener);
		}

		expect(ancestorListener.mock.calls.map(([e]) => (e as WheelEvent).ctrlKey)).toEqual([true]);
	});
});
