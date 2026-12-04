/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { ContextKeyValue, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPositronPlotClient, IPositronPlotsService, PlotsDisplayLocation } from '../../../../services/positronPlots/common/positronPlots.js';
import { POSITRON_PLOTS_HAS_PLOTS, PositronPlotsContextKeysContribution } from '../../browser/positronPlotsContextKeys.js';

describe('PositronPlotsContextKeysContribution', () => {
	let plots: IPositronPlotClient[];
	let displayLocation: PlotsDisplayLocation;

	const onDidEmitPlot = new Emitter<IPositronPlotClient>();
	const onDidRemovePlot = new Emitter<string>();
	const onDidReplacePlots = new Emitter<IPositronPlotClient[]>();
	const onDidChangeDisplayLocation = new Emitter<PlotsDisplayLocation>();
	const plot = stubInterface<IPositronPlotClient>({ id: 'plot-1' });

	let contextKeyService: MockContextKeyService;

	const ctx = createLightTestContainer()
		.stub(IContextKeyService, {
			createKey: <T extends ContextKeyValue>(key: string, defaultValue: T | undefined) => contextKeyService.createKey(key, defaultValue),
		})
		.stub(IPositronPlotsService, {
			get positronPlotInstances() { return plots; },
			get displayLocation() { return displayLocation; },
			onDidEmitPlot: onDidEmitPlot.event,
			onDidRemovePlot: onDidRemovePlot.event,
			onDidReplacePlots: onDidReplacePlots.event,
			onDidChangeDisplayLocation: onDidChangeDisplayLocation.event,
		})
		.build();

	beforeEach(() => {
		contextKeyService = new MockContextKeyService();
		setWorkModesEnabled(true);
		plots = [];
		displayLocation = PlotsDisplayLocation.MainWindow;
	});

	afterEach(() => {
		setWorkModesEnabled(false);
	});

	function create(): void {
		ctx.disposables.add(ctx.instantiationService.createInstance(PositronPlotsContextKeysContribution));
	}

	function hasPlots(): boolean | undefined {
		return contextKeyService.getContextKeyValue(POSITRON_PLOTS_HAS_PLOTS.key);
	}

	it('is false with no plots', () => {
		create();
		expect(hasPlots()).toBe(false);
	});

	it('reads plots that exist before it starts', () => {
		plots = [plot];
		create();
		expect(hasPlots()).toBe(true);
	});

	it('turns true when a plot is emitted and false when it is removed', () => {
		create();
		plots = [plot];
		onDidEmitPlot.fire(plot);
		expect(hasPlots()).toBe(true);

		plots = [];
		onDidRemovePlot.fire(plot.id);
		expect(hasPlots()).toBe(false);
	});

	it('follows a replaced plot list', () => {
		plots = [plot];
		create();
		plots = [];
		onDidReplacePlots.fire(plots);
		expect(hasPlots()).toBe(false);
	});

	it('is false while plots show in a separate window', () => {
		plots = [plot];
		create();
		displayLocation = PlotsDisplayLocation.AuxiliaryWindow;
		onDidChangeDisplayLocation.fire(displayLocation);
		expect(hasPlots()).toBe(false);

		displayLocation = PlotsDisplayLocation.MainWindow;
		onDidChangeDisplayLocation.fire(displayLocation);
		expect(hasPlots()).toBe(true);
	});

	it('does nothing while work modes are off', () => {
		setWorkModesEnabled(false);
		plots = [plot];
		create();
		onDidEmitPlot.fire(plot);
		onDidRemovePlot.fire(plot.id);
		onDidReplacePlots.fire(plots);
		onDidChangeDisplayLocation.fire(displayLocation);
		expect(hasPlots()).toBeUndefined();
		expect([onDidEmitPlot.hasListeners(), onDidRemovePlot.hasListeners(), onDidReplacePlots.hasListeners(), onDidChangeDisplayLocation.hasListeners()]).toEqual([false, false, false, false]);
	});
});
