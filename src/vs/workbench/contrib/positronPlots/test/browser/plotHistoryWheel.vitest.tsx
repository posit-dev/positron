/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, fireEvent, screen } from '@testing-library/react';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { createWheelEvent } from '../../../../../test/vitest/vitestUtils.js';
import { DarkFilter, IPositronPlotClient, IPositronPlotsService, ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';
import { PlotSizingPolicyAuto } from '../../../../services/positronPlots/common/sizingPolicyAuto.js';
import { StaticPlotClient } from '../../../../services/positronPlots/common/staticPlotClient.js';
import { PlotsContainer } from '../../browser/components/plotsContainer.js';
import { PositronPlotsContextProvider } from '../../browser/positronPlotsContext.js';

/**
 * On web, the workbench cancels wheel events that reach it, so the plot history strip keeps
 * them for itself, whichever edge of the pane it sits on.
 */
describe('PlotsContainer plot history wheel', () => {
	const onDidEmitPlot = new Emitter<IPositronPlotClient>();

	const ctx = createTestContainer()
		.withReactServices()
		.stub(IPositronPlotsService, {
			positronPlotInstances: [],
			selectedPlotId: undefined,
			activeLocator: undefined,
			onDidChangeLocator: Event.None,
			onDidEmitPlot: onDidEmitPlot.event,
			onDidSelectPlot: Event.None,
			onDidUpdatePlotMetadata: Event.None,
			onDidRemovePlot: Event.None,
			onDidReplacePlots: Event.None,
			onDidChangeSizingPolicy: Event.None,
			selectedSizingPolicy: new PlotSizingPolicyAuto(),
			setPlotsRenderSettings: vi.fn(),
		})
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	afterAll(() => onDidEmitPlot.dispose());

	function renderWithHistory(width: number, height: number) {
		const plot = ctx.disposables.add(StaticPlotClient.fromMetadata(ctx.get(IStorageService), {
			id: 'plot-1',
			created: Date.now(),
			session_id: 'session-1',
			code: 'plot(1:10)',
			language: 'r',
			name: 'plot 1',
			suggested_file_name: 'plot-1',
			zoom_level: ZoomLevel.Fit,
		}, 'image/png', encodeBase64(VSBuffer.fromString('fake-png-bytes'))));

		rtl.render(
			<PositronPlotsContextProvider>
				<PlotsContainer
					darkFilterMode={DarkFilter.Off}
					height={height}
					showHistory={true}
					visible={true}
					width={width}
					x={0}
					y={0}
				/>
			</PositronPlotsContextProvider>
		);
		act(() => onDidEmitPlot.fire(plot));
		return screen.getByTestId('plot-history-scroller');
	}

	/** Fires a wheel and a Ctrl+wheel on `element` and returns the ctrlKey of each event that reached the body. */
	function ctrlKeysReachingBody(element: HTMLElement) {
		const bodyListener = vi.fn();
		document.body.addEventListener('wheel', bodyListener);
		try {
			fireEvent(element, createWheelEvent({ deltaY: 50 }));
			fireEvent(element, createWheelEvent({ deltaY: 50, ctrlKey: true }));
		} finally {
			document.body.removeEventListener('wheel', bodyListener);
		}
		return bodyListener.mock.calls.map(([e]) => (e as WheelEvent).ctrlKey);
	}

	it('keeps wheel events from the workbench when the history is on the right, except Ctrl+wheel', () => {
		const scroller = renderWithHistory(800, 400);
		expect(ctrlKeysReachingBody(scroller)).toEqual([true]);
	});

	it('keeps wheel events from the workbench when the history is at the bottom, except Ctrl+wheel', () => {
		const scroller = renderWithHistory(400, 800);
		expect(ctrlKeysReachingBody(scroller)).toEqual([true]);
	});
});
