/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { ContextKeyValue, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPositronConsoleInstance, IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronPlotClient, IPositronPlotsService } from '../../../../services/positronPlots/common/positronPlots.js';
import { POSITRON_CONSOLE_HAS_INSTANCES, POSITRON_HELP_HAS_CONTENT, POSITRON_PLOTS_HAS_PLOTS, POSITRON_VARIABLES_HAS_SESSION } from '../../../../services/positronWorkModes/common/workModesContentKeys.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IHelpEntry } from '../../../positronHelp/browser/helpEntry.js';
import { IPositronHelpService } from '../../../positronHelp/browser/positronHelpService.js';
import { PositronWorkModesContentKeysContribution } from '../../browser/workModesContentKeys.js';

describe('PositronWorkModesContentKeysContribution', () => {
	let plots: IPositronPlotClient[];
	let consoles: IPositronConsoleInstance[];
	let currentHelpEntry: IHelpEntry | undefined;
	let foregroundSession: ILanguageRuntimeSession | undefined;
	let contextKeyService: MockContextKeyService;

	const onDidEmitPlot = new Emitter<IPositronPlotClient>();
	const onDidRemovePlot = new Emitter<string>();
	const onDidReplacePlots = new Emitter<IPositronPlotClient[]>();
	const onDidStartPositronConsoleInstance = new Emitter<IPositronConsoleInstance>();
	const onDidDeletePositronConsoleInstance = new Emitter<IPositronConsoleInstance>();
	const onDidChangeCurrentHelpEntry = new Emitter<IHelpEntry | undefined>();
	const onDidChangeForegroundSession = new Emitter<ILanguageRuntimeSession | undefined>();
	const emitters = [
		onDidEmitPlot,
		onDidRemovePlot,
		onDidReplacePlots,
		onDidStartPositronConsoleInstance,
		onDidDeletePositronConsoleInstance,
		onDidChangeCurrentHelpEntry,
		onDidChangeForegroundSession,
	];

	const plot = stubInterface<IPositronPlotClient>({ id: 'plot-1' });
	const consoleInstance = stubInterface<IPositronConsoleInstance>();
	const helpEntry = stubInterface<IHelpEntry>();
	const session = stubInterface<ILanguageRuntimeSession>();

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
		.stub(IRuntimeSessionService, {
			get foregroundSession() { return foregroundSession; },
			onDidChangeForegroundSession: onDidChangeForegroundSession.event,
		})
		.build();

	beforeEach(() => {
		contextKeyService = new MockContextKeyService();
		setWorkModesEnabled(true);
		plots = [];
		consoles = [];
		currentHelpEntry = undefined;
		foregroundSession = undefined;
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
			hasInstances: contextKeyService.getContextKeyValue(POSITRON_CONSOLE_HAS_INSTANCES.key),
			hasContent: contextKeyService.getContextKeyValue(POSITRON_HELP_HAS_CONTENT.key),
			hasSession: contextKeyService.getContextKeyValue(POSITRON_VARIABLES_HAS_SESSION.key),
		};
	}

	it('sets every key to false when nothing has content', () => {
		create();
		expect(keys()).toEqual({ hasPlots: false, hasInstances: false, hasContent: false, hasSession: false });
	});

	it('reads content that exists before it starts', () => {
		plots = [plot];
		consoles = [consoleInstance];
		currentHelpEntry = helpEntry;
		foregroundSession = session;
		create();
		expect(keys()).toEqual({ hasPlots: true, hasInstances: true, hasContent: true, hasSession: true });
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

	describe('positronConsole.hasInstances', () => {
		it('turns true when a console starts and false when the last one is deleted', () => {
			create();
			consoles = [consoleInstance];
			onDidStartPositronConsoleInstance.fire(consoleInstance);
			expect(keys().hasInstances).toBe(true);

			consoles = [];
			onDidDeletePositronConsoleInstance.fire(consoleInstance);
			expect(keys().hasInstances).toBe(false);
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
	});

	describe('positronVariables.hasSession', () => {
		it('follows the foreground session', () => {
			create();
			foregroundSession = session;
			onDidChangeForegroundSession.fire(session);
			expect(keys().hasSession).toBe(true);

			foregroundSession = undefined;
			onDidChangeForegroundSession.fire(undefined);
			expect(keys().hasSession).toBe(false);
		});
	});

	it('does nothing while work modes are off', () => {
		setWorkModesEnabled(false);
		plots = [plot];
		consoles = [consoleInstance];
		currentHelpEntry = helpEntry;
		foregroundSession = session;
		create();
		onDidEmitPlot.fire(plot);
		onDidRemovePlot.fire(plot.id);
		onDidReplacePlots.fire(plots);
		onDidStartPositronConsoleInstance.fire(consoleInstance);
		onDidDeletePositronConsoleInstance.fire(consoleInstance);
		onDidChangeCurrentHelpEntry.fire(helpEntry);
		onDidChangeForegroundSession.fire(session);
		expect(keys()).toEqual({ hasPlots: undefined, hasInstances: undefined, hasContent: undefined, hasSession: undefined });
		expect(emitters.map(emitter => emitter.hasListeners())).toEqual(emitters.map(() => false));
	});
});
