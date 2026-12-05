/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { ContextKeyValue, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { PositronConsoleInstanceCountContext } from '../../../../common/contextkeys.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPositronConsoleInstance, IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronPlotClient, IPositronPlotsService } from '../../../../services/positronPlots/common/positronPlots.js';
import { POSITRON_HELP_HAS_CONTENT, POSITRON_PLOTS_HAS_PLOTS } from '../../../../services/positronWorkModes/common/workModesContentKeys.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { IHelpEntry } from '../../../positronHelp/browser/helpEntry.js';
import { IPositronHelpService } from '../../../positronHelp/browser/positronHelpService.js';
import { IPositronPackagesService } from '../../../positronPackages/browser/interfaces/positronPackagesService.js';
import { HELP_WELCOME_TARGET_URL, PositronWorkModesContentKeysContribution } from '../../browser/workModesContentKeys.js';

describe('PositronWorkModesContentKeysContribution', () => {
	let plots: IPositronPlotClient[];
	let consoles: IPositronConsoleInstance[];
	let currentHelpEntry: IHelpEntry | undefined;
	let contextKeyService: MockContextKeyService;

	const onDidEmitPlot = new Emitter<IPositronPlotClient>();
	const onDidRemovePlot = new Emitter<string>();
	const onDidReplacePlots = new Emitter<IPositronPlotClient[]>();
	const onDidStartPositronConsoleInstance = new Emitter<IPositronConsoleInstance>();
	const onDidDeletePositronConsoleInstance = new Emitter<IPositronConsoleInstance>();
	const onDidChangeCurrentHelpEntry = new Emitter<IHelpEntry | undefined>();
	const emitters = [
		onDidEmitPlot,
		onDidRemovePlot,
		onDidReplacePlots,
		onDidStartPositronConsoleInstance,
		onDidDeletePositronConsoleInstance,
		onDidChangeCurrentHelpEntry,
	];

	const plot = stubInterface<IPositronPlotClient>({ id: 'plot-1' });
	const consoleInstance = stubInterface<IPositronConsoleInstance>();
	const helpEntry = stubInterface<IHelpEntry>({ targetUrl: 'http://127.0.0.1:1234/library/base/html/mean.html' });
	const welcomeEntry = stubInterface<IHelpEntry>({ targetUrl: HELP_WELCOME_TARGET_URL });
	const readActivePackagesInstance = vi.fn(() => undefined);

	const ctx = createLightTestContainer()
		.stub(IContextKeyService, {
			createKey: <T extends ContextKeyValue>(key: string, defaultValue: T | undefined) => contextKeyService.createKey(key, defaultValue),
		})
		.stub(IPositronPlotsService, {
			get positronPlotInstances() { return plots; },
			onDidEmitPlot: onDidEmitPlot.event,
			onDidRemovePlot: onDidRemovePlot.event,
			onDidReplacePlots: onDidReplacePlots.event,
		})
		.stub(IPositronConsoleService, {
			get positronConsoleInstances() { return consoles; },
			onDidStartPositronConsoleInstance: onDidStartPositronConsoleInstance.event,
			onDidDeletePositronConsoleInstance: onDidDeletePositronConsoleInstance.event,
		})
		.stub(IPositronHelpService, {
			get currentHelpEntry() { return currentHelpEntry; },
			onDidChangeCurrentHelpEntry: onDidChangeCurrentHelpEntry.event,
		})
		.stub(IPositronPackagesService, {
			get activePackagesInstance() { return readActivePackagesInstance(); },
		})
		.build();

	beforeEach(() => {
		contextKeyService = new MockContextKeyService();
		setWorkModesEnabled(true);
		plots = [];
		consoles = [];
		currentHelpEntry = undefined;
	});

	afterEach(() => {
		setWorkModesEnabled(false);
	});

	function create(): void {
		ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModesContentKeysContribution));
	}

	function keys() {
		return {
			hasPlots: contextKeyService.getContextKeyValue(POSITRON_PLOTS_HAS_PLOTS.key),
			consoleInstanceCount: contextKeyService.getContextKeyValue(PositronConsoleInstanceCountContext.key),
			hasContent: contextKeyService.getContextKeyValue(POSITRON_HELP_HAS_CONTENT.key),
		};
	}

	it('sets every key to false when nothing has content', () => {
		create();
		expect(keys()).toEqual({ hasPlots: false, consoleInstanceCount: 0, hasContent: false });
	});

	it('reads content that exists before it starts', () => {
		plots = [plot];
		consoles = [consoleInstance];
		currentHelpEntry = helpEntry;
		create();
		expect(keys()).toEqual({ hasPlots: true, consoleInstanceCount: 1, hasContent: true });
	});

	it('creates the Packages service, which sets the key the Variables tab uses', () => {
		create();
		expect(readActivePackagesInstance).toHaveBeenCalled();
	});

	describe('positronPlots.hasPlots', () => {
		it('turns true when a plot is emitted and false when it is removed', () => {
			create();
			plots = [plot];
			onDidEmitPlot.fire(plot);
			expect(keys().hasPlots).toBe(true);

			plots = [];
			onDidRemovePlot.fire(plot.id);
			expect(keys().hasPlots).toBe(false);
		});

		it('follows a replaced plot list', () => {
			plots = [plot];
			create();
			plots = [];
			onDidReplacePlots.fire(plots);
			expect(keys().hasPlots).toBe(false);
		});
	});

	describe('positronConsoleInstanceCount', () => {
		it('counts consoles as they start and are deleted', () => {
			create();
			consoles = [consoleInstance];
			onDidStartPositronConsoleInstance.fire(consoleInstance);
			expect(keys().consoleInstanceCount).toBe(1);

			consoles = [];
			onDidDeletePositronConsoleInstance.fire(consoleInstance);
			expect(keys().consoleInstanceCount).toBe(0);
		});
	});

	describe('positronHelp.hasContent', () => {
		it('follows the current help topic', () => {
			create();
			currentHelpEntry = helpEntry;
			onDidChangeCurrentHelpEntry.fire(helpEntry);
			expect(keys().hasContent).toBe(true);

			currentHelpEntry = undefined;
			onDidChangeCurrentHelpEntry.fire(undefined);
			expect(keys().hasContent).toBe(false);
		});

		it('does not count the welcome page', () => {
			currentHelpEntry = welcomeEntry;
			create();
			expect(keys().hasContent).toBe(false);

			currentHelpEntry = helpEntry;
			onDidChangeCurrentHelpEntry.fire(helpEntry);
			expect(keys().hasContent).toBe(true);

			currentHelpEntry = welcomeEntry;
			onDidChangeCurrentHelpEntry.fire(welcomeEntry);
			expect(keys().hasContent).toBe(false);
		});
	});


	it('does nothing while work modes are off', () => {
		setWorkModesEnabled(false);
		plots = [plot];
		consoles = [consoleInstance];
		currentHelpEntry = helpEntry;
		create();
		onDidEmitPlot.fire(plot);
		onDidRemovePlot.fire(plot.id);
		onDidReplacePlots.fire(plots);
		onDidStartPositronConsoleInstance.fire(consoleInstance);
		onDidDeletePositronConsoleInstance.fire(consoleInstance);
		onDidChangeCurrentHelpEntry.fire(helpEntry);
		expect(keys()).toEqual({ hasPlots: undefined, consoleInstanceCount: undefined, hasContent: undefined });
		expect(emitters.map(emitter => emitter.hasListeners())).toEqual(emitters.map(() => false));
		expect(readActivePackagesInstance).not.toHaveBeenCalled();
	});
});
