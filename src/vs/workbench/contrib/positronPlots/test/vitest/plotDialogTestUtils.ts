/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { UserEvent } from '@testing-library/user-event';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { IntrinsicSize, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { IOneTimeRender, IRenderedPlot } from '../../../../services/languageRuntime/common/positronPlotRenderQueue.js';
import { PlotRenderFormat, ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';

/** A one-time render that tests settle by hand. */
export class FakeRender implements IOneTimeRender {
	readonly result = new DeferredPromise<IRenderedPlot>();
	readonly startedDeferred = new DeferredPromise<void>();
	readonly cancel = vi.fn();
	get promise() { return this.result.p; }
	get started() { return this.startedDeferred.p; }
}

export const rendered = (size: IPlotSize, uri: string, scale?: number): IRenderedPlot => ({ size, pixel_ratio: 1, uri, renderTimeMs: 0, scale });

export const plot = (width: number, height: number): IRenderedPlot => rendered({ width, height }, `u${width}`);

export interface FakePlotOptions {
	/** The last render's size; undefined for a plot that has not rendered at a size. */
	lastRenderSize?: IPlotSize;
	intrinsicSize?: IntrinsicSize;
	/** The plot's scale; defaults to 1. */
	scale?: number;
	/** The scale the last render was drawn at; defaults to the plot's scale. */
	lastRenderScale?: number;
	/** The plot's language; defaults to R. */
	language?: string;
	/** The pixels per inch the kernel reported with the last render; undefined for none. */
	pixelsPerInch?: number;
}

/**
 * Sets up a Copy or Save Plot dialog test: the React services, cleanup of the dialog's own
 * renderer, and a fake plot client whose one-time renders land in `state.renders`.
 */
export function setupPlotDialog(getServices: () => PositronReactServices) {
	// The dialog renders through its own PositronModalReactRenderer; this only sets up the services.
	setupRTLRenderer(getServices);

	const state = {
		closeEmitter: new Emitter<void>(),
		renders: [] as FakeRender[],
	};

	beforeEach(() => {
		state.closeEmitter = new Emitter<void>();
		// PositronModalReactRenderer reads the services singleton to find its container.
		PositronReactServices.services = getServices();
		state.renders = [];
	});

	afterEach(() => {
		PositronModalReactRenderer.disposeAll();
		state.closeEmitter.dispose();
	});

	function createClient({ lastRenderSize, intrinsicSize, scale = 1, lastRenderScale = scale, language = 'r', pixelsPerInch }: FakePlotOptions) {
		const renderOnce = vi.fn((_size: IPlotSize | undefined, _pixelRatio: number, _format?: PlotRenderFormat, _options?: { unit?: PlotUnit; scale?: number }) => {
			const render = new FakeRender();
			state.renders.push(render);
			return render;
		});
		const client = stubInterface<PlotClientInstance>({
			metadata: { id: 'plot-1', created: 0, session_id: 'session-1', code: 'plot()', language, name: 'plot', zoom_level: ZoomLevel.Fit },
			// A plot drawn at its intrinsic size has a last render with no size.
			lastRender: lastRenderSize ? { ...rendered(lastRenderSize, 'last', lastRenderScale), pixelsPerInch }
				: pixelsPerInch !== undefined ? { pixel_ratio: 1, uri: 'last', renderTimeMs: 0, pixelsPerInch } : undefined,
			intrinsicSize,
			scale,
			renderOnce,
			onDidClose: state.closeEmitter.event,
		});
		return { client, renderOnce };
	}

	return { state, createClient };
}

export const widthInput = () => screen.getByRole('spinbutton', { name: 'Width' });
export const heightInput = () => screen.getByRole('spinbutton', { name: 'Height' });
export const resolutionButton = () => screen.getByRole('button', { name: 'Resolution' });

export async function retype(user: UserEvent, input: HTMLElement, text: string) {
	await user.clear(input);
	await user.type(input, text);
}

/** Picks an entry from the drop down list box with the given label. */
export async function pick(user: UserEvent, label: string, entry: string) {
	await user.click(screen.getByRole('button', { name: label }));
	await user.click(await screen.findByRole('button', { name: entry }));
}
