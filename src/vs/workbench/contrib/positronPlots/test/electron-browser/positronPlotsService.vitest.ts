/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { PositronTestServiceAccessor } from '../../../../test/browser/positronWorkbenchTestServices.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { IPositronPlotMetadata, PlotClientInstance, PlotClientLocation } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { HistoryPolicy, IPositronPlotClient, IPositronPlotsService, PlotOpenTarget, PlotsDisplayLocation, POSITRON_PLOTS_VIEW_ID } from '../../../../services/positronPlots/common/positronPlots.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ACTIVE_GROUP, AUX_WINDOW_GROUP, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { ILanguageRuntimeService, LanguageRuntimeSessionMode, UiRuntimeNotifications, RuntimeCodeExecutionMode, RuntimeErrorBehavior, RuntimeOnlineState, RuntimeOutputKind, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { CodeAttributionSource } from '../../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { ICodeLocation } from '../../../../services/positronConsole/common/codeLocation.js';
import { RuntimeClientType } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { TestLanguageRuntimeSession } from '../../../../services/runtimeSession/test/common/testLanguageRuntimeSession.js';
import { createTestLanguageRuntimeMetadata, startTestLanguageRuntimeSession } from '../../../../services/runtimeSession/test/common/testRuntimeSessionService.js';
import { PositronPlotCommProxy } from '../../../../services/languageRuntime/common/positronPlotCommProxy.js';
import { IntrinsicSize, PlotRenderFormat, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { PlotSizingPolicyAuto } from '../../../../services/positronPlots/common/sizingPolicyAuto.js';
import { PlotSizingPolicyFill } from '../../../../services/positronPlots/common/sizingPolicyFill.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { UiClientInstance } from '../../../../services/languageRuntime/common/languageRuntimeUiClient.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { TestRuntimeClientInstance } from '../../../../services/languageRuntime/test/common/testRuntimeClientInstance.js';
import { PositronAssistantService } from '../../../positronAssistant/browser/positronAssistantService.js';
import { findStoredSizingPolicy, PositronPlotsService } from '../../browser/positronPlotsService.js';

describe('Positron - Plots Service', () => {

	const ctx = createTestContainer().withWorkbenchServices().build();
	let plotsService: IPositronPlotsService;

	beforeEach(() => {
		const accessor = ctx.instantiationService.createInstance(PositronTestServiceAccessor);
		plotsService = accessor.positronPlotsService;
	});

	async function createSession() {
		const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);

		const out: {
			session: TestLanguageRuntimeSession;
			plotClient: IPositronPlotClient | undefined;
		} = {
			session, plotClient: undefined,
		};

		ctx.disposables.add(session.onDidCreateClientInstance(client => out.plotClient = {
			id: client.client.getClientId(),
			metadata: {} as IPositronPlotMetadata,
		} as IPositronPlotClient));

		return out;
	}

	it('starts with render settings at the screen\'s pixel density', () => {
		vi.stubGlobal('devicePixelRatio', 2);
		onTestFinished(() => { vi.unstubAllGlobals(); });
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronPlotsService));

		expect(service.getPlotsRenderSettings().pixel_ratio).toBe(2);
	});

	it('history policy: change history policy', () => {
		plotsService.selectHistoryPolicy(HistoryPolicy.AlwaysVisible);
		expect(plotsService.historyPolicy).toBe(HistoryPolicy.AlwaysVisible);

		plotsService.selectHistoryPolicy(HistoryPolicy.Automatic);
		expect(plotsService.historyPolicy).toBe(HistoryPolicy.Automatic);

		plotsService.selectHistoryPolicy(HistoryPolicy.NeverVisible);
		expect(plotsService.historyPolicy).toBe(HistoryPolicy.NeverVisible);
	});

	it('history policy: change event', async () => {
		let historyPolicyChanged = 0;

		const didChangeHistoryPolicy = new Promise<void>((resolve) => {
			const disposable = plotsService.onDidChangeHistoryPolicy((e) => {
				historyPolicyChanged++;
				resolve();
			});
			ctx.disposables.add(disposable);
		});

		// no event since 'Automatic' is the default
		plotsService.selectHistoryPolicy(HistoryPolicy.Automatic);

		// event occurs when changing to 'AlwaysVisible'
		plotsService.selectHistoryPolicy(HistoryPolicy.AlwaysVisible);

		await raceTimeout(didChangeHistoryPolicy, 100, () => expect.unreachable('onDidChangeHistoryPolicy event did not fire'));
		expect(historyPolicyChanged, 'onDidChangeHistoryPolicy event should fire once').toBe(1);
	});

	it('display location: change event', async () => {
		let displayLocationChanged = 0;
		let lastLocation: PlotsDisplayLocation | undefined;

		const didChangeDisplayLocation = new Promise<void>((resolve) => {
			const disposable = plotsService.onDidChangeDisplayLocation((location) => {
				displayLocationChanged++;
				lastLocation = location;
				resolve();
			});
			ctx.disposables.add(disposable);
		});

		// No event since MainWindow is the default
		plotsService.setDisplayLocation(PlotsDisplayLocation.MainWindow);
		expect(displayLocationChanged, 'no event should fire when setting to default value').toBe(0);

		// Event should fire when changing to AuxiliaryWindow
		plotsService.setDisplayLocation(PlotsDisplayLocation.AuxiliaryWindow);

		await raceTimeout(didChangeDisplayLocation, 100, () => expect.unreachable('onDidChangeDisplayLocation event did not fire'));
		expect(displayLocationChanged, 'onDidChangeDisplayLocation event should fire once').toBe(1);
		expect(lastLocation).toBe(PlotsDisplayLocation.AuxiliaryWindow);
	});

	it('display location: no event when setting same location', () => {
		let displayLocationChanged = 0;

		const disposable = plotsService.onDidChangeDisplayLocation(() => {
			displayLocationChanged++;
		});
		ctx.disposables.add(disposable);

		// Change to AuxiliaryWindow
		plotsService.setDisplayLocation(PlotsDisplayLocation.AuxiliaryWindow);
		expect(displayLocationChanged).toBe(1);

		// Set to AuxiliaryWindow again - should not fire event
		plotsService.setDisplayLocation(PlotsDisplayLocation.AuxiliaryWindow);
		expect(displayLocationChanged, 'event should not fire when setting to same location').toBe(1);
	});

	it('sizing policy: check options and change size', () => {
		expect(() => plotsService.selectSizingPolicy('non-existant sizing policy')).toThrow();

		expect(plotsService.sizingPolicies.length).toBe(6);

		plotsService.selectSizingPolicy('auto');
		expect(plotsService.selectedSizingPolicy.id).toBe('auto');

		plotsService.selectSizingPolicy('fill');
		expect(plotsService.selectedSizingPolicy.id).toBe('fill');

		plotsService.selectSizingPolicy('landscape');
		expect(plotsService.selectedSizingPolicy.id).toBe('landscape');

		plotsService.selectSizingPolicy('portrait');
		expect(plotsService.selectedSizingPolicy.id).toBe('portrait');

		plotsService.selectSizingPolicy('square');
		expect(plotsService.selectedSizingPolicy.id).toBe('square');

		plotsService.setCustomPlotSize({ width: 100, height: 100 });
		expect(plotsService.selectedSizingPolicy.id).toBe('custom');
		expect(plotsService.sizingPolicies.length).toBe(7);

		plotsService.clearCustomPlotSize();
		expect(plotsService.selectedSizingPolicy.id).toBe('auto');
		expect(plotsService.sizingPolicies.length).toBe(6);
	});

	it('sizing policy: change event', async () => {
		const plotCommProxyStub = stubInterface<PositronPlotCommProxy>({
			onDidClose: () => ({ dispose: () => { } }),
			onDidRenderUpdate: () => ({ dispose: () => { } }),
			onDidShowPlot: () => ({ dispose: () => { } }),
			onDidSetIntrinsicSize: () => ({ dispose: () => { } }),
			eventParentId: undefined,
			render: vi.fn(),
			getIntrinsicSize: vi.fn(),
			dispose: vi.fn(),
		});

		const plotClientInstance = new PlotClientInstance(plotCommProxyStub, {} as IConfigurationService, new PlotSizingPolicyAuto(), {} as IPositronPlotMetadata);
		ctx.disposables.add(plotClientInstance);

		let sizingPolicyChanged = false;
		const didClosePlot = new Promise<void>((resolve) => {
			const disposable = plotClientInstance.onDidChangeSizingPolicy(() => {
				sizingPolicyChanged = true;
				resolve();
			});
			ctx.disposables.add(disposable);
		});

		plotClientInstance.sizingPolicy = new PlotSizingPolicyFill();

		await raceTimeout(didClosePlot, 100, () => expect.unreachable('onDidChangeSizingPolicy event did not fire'));

		expect(sizingPolicyChanged, 'onDidChangeSizingPolicy event should fire').toBe(true);
	});

	it('sizing policy: prefers the intrinsic size when the backend reports one', async () => {
		const session = await createSession();
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');

		const plotInstance = plotsService.positronPlotInstances[0] as PlotClientInstance;

		// The plot starts out using the default auto sizing policy.
		expect(plotInstance.sizingPolicy.id).toBe('auto');

		// Make the backend report a Quarto intrinsic size (e.g. from fig-width/fig-height).
		// eslint-disable-next-line local/code-no-any-casts -- private field access for stub injection in test only
		const comm = (plotInstance as any)._commProxy._comm;
		comm.getIntrinsicSize = vi.fn().mockResolvedValue({
			width: 10, height: 3, unit: PlotUnit.Inches, source: 'Quarto',
		} satisfies IntrinsicSize);

		// Querying the intrinsic size should upgrade the plot to the intrinsic policy.
		await plotInstance.getIntrinsicSize();

		expect(plotInstance.sizingPolicy.id).toBe('intrinsic');
	});

	it('sizing policy: keeps the auto policy when the backend reports no intrinsic size', async () => {
		const session = await createSession();
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');

		const plotInstance = plotsService.positronPlotInstances[0] as PlotClientInstance;
		expect(plotInstance.sizingPolicy.id).toBe('auto');

		// The backend reports no intrinsic size (e.g. a plain R plot without figure options).
		// eslint-disable-next-line local/code-no-any-casts -- private field access for stub injection in test only
		const comm = (plotInstance as any)._commProxy._comm;
		comm.getIntrinsicSize = vi.fn().mockResolvedValue(undefined);

		await plotInstance.getIntrinsicSize();

		expect(plotInstance.sizingPolicy.id).toBe('auto');
	});

	it('sizing policy: an editor plot saves a sizing change to storage', async () => {
		const { session } = await createSession();
		session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');
		await expect(plotsService.openEditor('plot1')).rejects.toThrow('Failed to open editor');

		plotsService.setEditorSizingPolicy('plot1', 'square');

		const storageService = ctx.instantiationService.get(IStorageService);
		const stored = storageService.get(`positron.plot.${session.sessionId}.plot1.${PlotClientLocation.Editor}`, StorageScope.WORKSPACE);
		plotsService.removeEditorPlot('plot1');
		expect(JSON.parse(stored!).sizing_policy.id).toBe('square');
	});

	it('editor plot: asks the runtime to draw instead of reusing the pre-render from comm_open', async () => {
		const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
		const client = new TestRuntimeClientInstance('plot1', RuntimeClientType.Plot);
		client.rpcHandler = vi.fn(async () => ({ data: { result: {} } }));
		// The pre-render from comm_open is the figure before anything was drawn on it.
		session.receiveClientCreatedMessage(client, {
			data: {
				pre_render: {
					mime_type: 'image/png', data: 'RU1QVFk=',
					settings: { pixel_ratio: 1, format: PlotRenderFormat.Png },
				},
			},
		});
		await expect(plotsService.openEditor('plot1')).rejects.toThrow('Failed to open editor');

		const editorPlot = plotsService.getEditorInstance('plot1') as PlotClientInstance;
		const storageService = ctx.instantiationService.get(IStorageService);
		const stored = storageService.get(`positron.plot.${session.sessionId}.plot1.${PlotClientLocation.View}`, StorageScope.WORKSPACE);
		plotsService.removeEditorPlot('plot1');
		expect(editorPlot.lastRender).toBeUndefined();
		expect(JSON.parse(stored!).pre_render).toBeUndefined();
	});

	it('plot client: takes its name and kind from comm_open before the metadata reply', async () => {
		const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
		const client = new TestRuntimeClientInstance('plot1', RuntimeClientType.Plot);
		// A busy kernel doesn't answer get_metadata until the cell finishes.
		client.rpcHandler = vi.fn(() => new Promise<never>(() => { }));
		session.receiveClientCreatedMessage(client, { data: { name: 'matplotlib 1', kind: 'matplotlib' } });

		const plot = plotsService.positronPlotInstances[0] as PlotClientInstance;
		expect(plot.metadata.name).toBe('matplotlib 1');
		expect(plot.metadata.kind).toBe('matplotlib');
	});

	it('sizing policy: a stored custom size keeps its own width and height', () => {
		plotsService.setCustomPlotSize({ width: 500, height: 200 });

		const policy = findStoredSizingPolicy({ id: 'custom', size: { width: 300, height: 500 } }, plotsService.sizingPolicies);

		expect(policy?.getPlotSize({ width: 800, height: 600 })).toEqual({ width: 300, height: 500 });
		expect(findStoredSizingPolicy({ id: 'square' }, plotsService.sizingPolicies)?.id).toBe('square');
	});

	it('selection: select plot', async () => {
		const session = await createSession();

		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot2');

		expect(plotsService.selectedPlotId).toBe('plot2');

		let selectPlotCalled = false;
		const didSelectPlot = new Promise<void>((resolve) => {
			const disposable = plotsService.onDidSelectPlot((e) => {
				selectPlotCalled = true;
				resolve();
			});
			ctx.disposables.add(disposable);
		});
		plotsService.selectPlot('plot1');

		await raceTimeout(didSelectPlot, 100, () => expect.unreachable('onDidSelectPlot event did not fire'));

		expect(selectPlotCalled, 'onDidSelectPlot event should fire').toBe(true);
		expect(plotsService.selectedPlotId).toBe('plot1');
	});

	it('selection: remove selected plot', async () => {
		const session = await createSession();

		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');

		let removePlotCalled = false;

		const didRemovePlot = new Promise<void>((resolve) => {
			const disposable = plotsService.onDidRemovePlot((e) => {
				removePlotCalled = true;
				resolve();
			});
			ctx.disposables.add(disposable);
		});

		expect(plotsService.selectedPlotId).toBe('plot1');

		plotsService.removeSelectedPlot();

		await raceTimeout(didRemovePlot, 100, () => expect.unreachable('onDidRemovePlot event did not fire'));

		expect(removePlotCalled, 'onDidRemovePlot event should fire').toBe(true);
		expect(plotsService.positronPlotInstances.length).toBe(0);
		expect(plotsService.selectedPlotId).toBe(undefined);
	});

	it('removal: removing a single plot leaves the other plots intact', async () => {
		const session = await createSession();

		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot2');
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot3');

		expect(plotsService.positronPlotInstances.length).toBe(3);

		// Removing one plot should remove only that plot, not its neighbor.
		plotsService.removePlot('plot1');

		expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['plot2', 'plot3']);
	});

	it('selection: expect error removing plot when no plot selected', () => {
		expect(() => plotsService.removeSelectedPlot()).toThrow('No plot is selected');
	});

	describe('render settings sent to runtimes', () => {
		const paneSettings = { size: { width: 400, height: 300 }, pixel_ratio: 2, format: PlotRenderFormat.Png };

		async function startSubscribedSession(languageId: string, defaultSizingPolicy: string) {
			const configurationService = ctx.instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration('plots.defaultSizingPolicy', defaultSizingPolicy);
			plotsService.setPlotsRenderSettings(structuredClone(paneSettings));

			const sent = vi.spyOn(UiClientInstance.prototype, 'didChangePlotsRenderSettings');
			const metadata = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
			const runtime = {
				...metadata,
				runtimeId: `${metadata.runtimeId}-${languageId}`,
				languageId,
				uiSubscriptions: [UiRuntimeNotifications.DidChangePlotsRenderSettings],
			};
			ctx.disposables.add(ctx.instantiationService.get(ILanguageRuntimeService).registerRuntime(runtime));
			await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, { runtime });
			await vi.waitFor(() => expect(sent).toHaveBeenCalled());
			return { sent, configurationService };
		}

		it.each([
			// Python plots default to their intrinsic size, so there's no size to pre-render at.
			{ languageId: 'python', policy: 'auto', size: undefined },
			{ languageId: 'python', policy: 'intrinsic', size: undefined },
			{ languageId: 'python', policy: 'fill', size: paneSettings.size },
			{ languageId: 'r', policy: 'auto', size: paneSettings.size },
			// Ark requires a size.
			{ languageId: 'r', policy: 'intrinsic', size: paneSettings.size },
		])('sends $languageId with default sizing $policy the size $size', async ({ languageId, policy, size }) => {
			const { sent } = await startSubscribedSession(languageId, policy);

			expect(sent).toHaveBeenLastCalledWith(
				size ? { ...paneSettings, size } : { pixel_ratio: paneSettings.pixel_ratio, format: paneSettings.format });
		});

		it('sends the settings again when the default sizing policy changes', async () => {
			const { sent, configurationService } = await startSubscribedSession('python', 'auto');

			await configurationService.setUserConfiguration('plots.defaultSizingPolicy', 'fill');
			configurationService.onDidChangeConfigurationEmitter.fire(stubInterface<IConfigurationChangeEvent>({
				affectsConfiguration: (key: string) => key === 'plots.defaultSizingPolicy',
			}));

			expect(sent).toHaveBeenLastCalledWith(paneSettings);
		});
	});

	describe('default open target', () => {
		const NEW_KEY = 'positronPlots.defaultOpenTarget';
		const LEGACY_KEY = 'positronPlots.defaultEditorAction';

		let storageService: IStorageService;

		beforeEach(() => {
			storageService = ctx.instantiationService.invokeFunction(accessor => accessor.get(IStorageService));
			// Reset both storage keys so each scenario starts from a known state.
			storageService.remove(NEW_KEY, StorageScope.WORKSPACE);
			storageService.remove(LEGACY_KEY, StorageScope.WORKSPACE);
		});

		it('migrates legacy editor-group values when the new key is unset', () => {
			const cases: Array<[number, PlotOpenTarget]> = [
				[ACTIVE_GROUP, PlotOpenTarget.EditorTab],
				[AUX_WINDOW_GROUP, PlotOpenTarget.EditorNewWindow],
				[SIDE_GROUP, PlotOpenTarget.EditorTabToSide],
			];
			for (const [legacyGroup, expected] of cases) {
				storageService.remove(NEW_KEY, StorageScope.WORKSPACE);
				storageService.store(LEGACY_KEY, legacyGroup, StorageScope.WORKSPACE, StorageTarget.MACHINE);
				expect(plotsService.getDefaultOpenTarget()).toBe(expected);
			}
		});

		it('prefers the new key over the legacy key when both are present', () => {
			storageService.store(LEGACY_KEY, AUX_WINDOW_GROUP, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			plotsService.setDefaultOpenTarget(PlotOpenTarget.Gallery);
			expect(plotsService.getDefaultOpenTarget()).toBe(PlotOpenTarget.Gallery);
		});

		it('derives getPreferredEditorGroup from the remembered target', () => {
			const cases: Array<[PlotOpenTarget, number]> = [
				[PlotOpenTarget.EditorNewWindow, AUX_WINDOW_GROUP],
				[PlotOpenTarget.EditorTab, ACTIVE_GROUP],
				[PlotOpenTarget.EditorTabToSide, SIDE_GROUP],
				[PlotOpenTarget.Gallery, ACTIVE_GROUP],
				[PlotOpenTarget.Popout, ACTIVE_GROUP],
			];
			for (const [target, expectedGroup] of cases) {
				plotsService.setDefaultOpenTarget(target);
				expect(plotsService.getPreferredEditorGroup()).toBe(expectedGroup);
			}
		});
	});

	it('selection: select previous/next plot', async () => {
		const session = await createSession();

		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot2');
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot3');

		expect(plotsService.selectedPlotId).toBe('plot3');

		plotsService.selectPreviousPlot();
		expect(plotsService.selectedPlotId).toBe('plot2');

		plotsService.selectPreviousPlot();
		expect(plotsService.selectedPlotId).toBe('plot1');

		plotsService.selectNextPlot();
		expect(plotsService.selectedPlotId).toBe('plot2');

		plotsService.selectNextPlot();
		expect(plotsService.selectedPlotId).toBe('plot3');
	});

	it('plot client: create client event', async () => {
		const session = await createSession();

		expect(plotsService.positronPlotInstances.length).toBe(0);
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');

		expect(plotsService.selectedPlotId).toBe('plot1');
		expect(plotsService.positronPlotInstances.length).toBe(1);
	});

	it('render queue: operation queueing and processing', async () => {
		const session = await createSession();

		// Create a plot to test with
		session.session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');
		expect(plotsService.positronPlotInstances.length).toBe(1);

		const plotInstance = plotsService.positronPlotInstances[0] as PlotClientInstance;

		// Mock the comm's render and getIntrinsicSize methods to track calls
		let renderCallCount = 0;
		let intrinsicSizeCallCount = 0;

		// Create stubs that return promises
		const renderStub = vi.fn().mockImplementation(async () => {
			renderCallCount++;
			await new Promise(resolve => setTimeout(resolve, 10));
			return { mime_type: 'image/png', data: 'base64data' };
		});

		const intrinsicSizeStub = vi.fn().mockImplementation(async () => {
			intrinsicSizeCallCount++;
			await new Promise(resolve => setTimeout(resolve, 10));
			return { width: 100, height: 100 };
		});

		// Replace the live comm's methods to drive the render-concurrency test.
		// Reaching into the private _commProxy/_comm fields keeps the test hook out of
		// production source; exposing them via @internal getters would still surface in
		// IDE autocomplete since stripInternal isn't enabled.
		// eslint-disable-next-line local/code-no-any-casts -- private field access for stub injection in test only
		const comm = (plotInstance as any)._commProxy._comm;
		comm.render = renderStub;
		comm.getIntrinsicSize = intrinsicSizeStub;

		// Start multiple render operations simultaneously
		const render1Promise = plotInstance.render({ width: 100, height: 100 }, 1.0).catch(() => {
			// Render may be cancelled - that's expected
		});
		const render2Promise = plotInstance.render({ width: 200, height: 200 }, 1.0);

		// Wait for render operations to complete
		await Promise.all([render1Promise, render2Promise]);

		// Verify that operations were queued and processed
		// The second render should cancel the first, so we expect only 1 render call
		expect(renderCallCount, 'Should have called render only once due to cancellation').toBe(1);
	});

	// Guard-only coverage for the plot output action buttons (issue #12497). The real
	// clipboard write and auxiliary-window creation are exercised by the plots e2e suite;
	// here we only pin the branching that decides whether those side effects run at all.
	describe('plot actions: copy and open in new window', () => {
		it('open in new window: throws when no plot is selected', () => {
			expect(() => plotsService.openPlotInNewWindow()).toThrow('no plot selected');
		});

		it('copy view plot: rejects when no plot is selected', async () => {
			await expect(plotsService.copyViewPlotToClipboard()).rejects.toThrow('Plot not found');
		});

		it('copy editor plot: rejects when the plot id is unknown', async () => {
			await expect(plotsService.copyEditorPlotToClipboard('missing')).rejects.toThrow('Plot not found');
		});
	});

	// Notebook consoles surface their static image outputs in the Plots pane,
	// but passively -- the plot appears without the pane being raised. Plain
	// notebooks (no attached console) stay out of the pane entirely.
	describe('notebook console plots', () => {
		const SHOW_NOTEBOOK_CONSOLES_KEY = 'console.showNotebookConsoles';

		// A static image output message, of the shape a runtime emits for a plot.
		function staticImageMessage(id: string) {
			return { id, kind: RuntimeOutputKind.StaticImage, data: { 'image/png': 'dGVzdA==' } };
		}

		async function startNotebookSession() {
			return startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, {
				sessionMode: LanguageRuntimeSessionMode.Notebook,
				notebookUri: URI.parse('untitled:notebook.ipynb'),
			});
		}

		it('notebook console: surfaces static plots passively (does not raise the pane)', async () => {
			// A notebook session gets a console when notebook consoles are enabled.
			const configurationService = ctx.instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration(SHOW_NOTEBOOK_CONSOLES_KEY, true);
			const openViewSpy = vi.spyOn(ctx.instantiationService.get(IViewsService), 'openView');

			const session = await startNotebookSession();
			session.receiveOutputMessage(staticImageMessage('notebook-plot-1'));

			// The plot shows up in the Plots pane, but the pane is never raised.
			expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['notebook-plot-1']);
			expect(openViewSpy).not.toHaveBeenCalledWith(POSITRON_PLOTS_VIEW_ID, false);
		});

		it('plain notebook (no console): keeps plots out of the pane', async () => {
			// notebook consoles disabled (the default), so this notebook has no console.
			const session = await startNotebookSession();
			session.receiveOutputMessage(staticImageMessage('notebook-plot-1'));

			expect(plotsService.positronPlotInstances.length).toBe(0);
		});

		it('console: surfaces static plots and raises the pane', async () => {
			const openViewSpy = vi.spyOn(ctx.instantiationService.get(IViewsService), 'openView');

			// startTestLanguageRuntimeSession defaults to a console session.
			const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			session.receiveOutputMessage(staticImageMessage('console-plot-1'));

			expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['console-plot-1']);
			expect(openViewSpy).toHaveBeenCalledWith(POSITRON_PLOTS_VIEW_ID, false);
		});

		describe('executions that preserve the active tab', () => {
			// Another container (e.g. the Assistant) is the active tab where Plots lives.
			function showOtherContainer() {
				const viewDescriptorService = ctx.instantiationService.get(IViewDescriptorService);
				vi.spyOn(viewDescriptorService, 'getViewContainerByViewId')
					.mockReturnValue(stubInterface<ViewContainer>({ id: 'sessionContainer' }));
				vi.spyOn(viewDescriptorService, 'getViewContainerLocation').mockReturnValue(ViewContainerLocation.AuxiliaryBar);
				const viewsService = ctx.instantiationService.get(IViewsService);
				vi.spyOn(viewsService, 'getVisibleViewContainer')
					.mockReturnValue(stubInterface<ViewContainer>({ id: 'otherContainer' }));
				vi.spyOn(ctx.instantiationService.get(IPositronConsoleService), 'shouldPreserveActiveTab')
					.mockImplementation(executionId => executionId === 'exec-preserve');
				return vi.spyOn(viewsService, 'openView');
			}

			it('adds a static plot without switching tabs', async () => {
				const openViewSpy = showOtherContainer();
				const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				session.receiveOutputMessage({ ...staticImageMessage('console-plot-1'), parent_id: 'exec-preserve' });

				expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['console-plot-1']);
				expect(openViewSpy).not.toHaveBeenCalled();
			});

			it('still raises the pane for other executions', async () => {
				const openViewSpy = showOtherContainer();
				const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				session.receiveOutputMessage({ ...staticImageMessage('console-plot-1'), parent_id: 'exec-other' });

				expect(openViewSpy).toHaveBeenCalledWith(POSITRON_PLOTS_VIEW_ID, false);
			});

			it.each([true, false])('captures a first Python plot without revealing Plots (intrinsic size: %s)', async hasIntrinsicSize => {
				const openViewSpy = showOtherContainer();
				const metadata = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
				const runtime = { ...metadata, runtimeId: `${metadata.runtimeId}-python`, languageId: 'python' };
				ctx.disposables.add(ctx.instantiationService.get(ILanguageRuntimeService).registerRuntime(runtime));
				const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, { runtime });
				const assistant = ctx.disposables.add(ctx.instantiationService.createInstance(PositronAssistantService));
				const client = new TestRuntimeClientInstance('python-plot', RuntimeClientType.Plot);
				const rpc = vi.fn(async (request: { method: string }) => {
					switch (request.method) {
						case 'get_metadata':
							return { data: { result: { name: 'Figure 1', kind: 'Matplotlib', execution_id: 'exec-preserve', code: '' } } };
						case 'get_intrinsic_size':
							return { data: { result: hasIntrinsicSize ? { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' } : null } };
						case 'render':
							return { data: { result: { mime_type: 'image/png', data: 'dGVzdA==' } } };
						default:
							throw new Error(`Unexpected plot RPC: ${request.method}`);
					}
				});
				client.rpcHandler = rpc;

				session.setRuntimeState(RuntimeState.Busy);
				session.receiveClientCreatedMessage(client, { parent_id: 'exec-preserve' });
				expect(assistant.getCurrentPlotUri()).toBeUndefined();
				expect(rpc).not.toHaveBeenCalled();

				session.setRuntimeState(RuntimeState.Idle);
				await vi.waitFor(() => expect(assistant.getCurrentPlotUri()).toBe('data:image/png;base64,dGVzdA=='));
				expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
					method: 'render',
					params: { size: hasIntrinsicSize ? undefined : { width: 640, height: 400, unit: PlotUnit.Pixels }, pixel_ratio: 1, format: 'png', preview: false },
				}), expect.any(Number));
				expect(openViewSpy).not.toHaveBeenCalled();
			});

			it('captures an existing pre-render without requesting another render', async () => {
				const openViewSpy = showOtherContainer();
				const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				const assistant = ctx.disposables.add(ctx.instantiationService.createInstance(PositronAssistantService));
				const client = new TestRuntimeClientInstance('pre-rendered-plot', RuntimeClientType.Plot);
				const rpc = vi.fn(async () => ({ data: { result: { name: 'Figure 1', kind: 'Matplotlib', execution_id: 'exec-preserve', code: '' } } }));
				client.rpcHandler = rpc;
				session.receiveClientCreatedMessage(client, {
					parent_id: 'exec-preserve',
					data: {
						pre_render: {
							mime_type: 'image/png', data: 'dGVzdA==',
							settings: { size: { width: 640, height: 400 }, pixel_ratio: 1, format: PlotRenderFormat.Png },
						},
					},
				});
				expect(assistant.getCurrentPlotUri()).toBe('data:image/png;base64,dGVzdA==');
				await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
				expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'get_metadata' }), expect.any(Number));
				expect(openViewSpy).not.toHaveBeenCalled();
			});

			it('updates a dynamic plot without switching tabs', async () => {
				const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				const client = await session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');
				const openViewSpy = showOtherContainer();

				session.receiveInputMessage({ parent_id: 'exec-other', code: 'plot(1)' });
				client.receiveData({ data: { method: 'show', params: {} }, parent_id: 'exec-preserve' });

				expect(plotsService.selectedPlotId).toBe('plot1');
				expect(openViewSpy).not.toHaveBeenCalled();
			});

			// Ark doesn't parent plot events yet, so fall back to the plot's session's latest execution.
			it('attributes an update without a parent ID to its own session', async () => {
				const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				const client = await session.createClient(RuntimeClientType.Plot, {}, {}, 'plot1');
				const otherSession = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				const openViewSpy = showOtherContainer();

				session.receiveInputMessage({ parent_id: 'exec-preserve', code: 'abline(h = 0)' });
				otherSession.receiveInputMessage({ parent_id: 'exec-other', code: '1 + 1' });
				client.receiveData({ data: { method: 'show', params: {} } });

				expect(plotsService.selectedPlotId).toBe('plot1');
				expect(openViewSpy).not.toHaveBeenCalled();
			});

			it('adds a new plot without a parent ID without switching tabs', async () => {
				const openViewSpy = showOtherContainer();
				const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				const client = new TestRuntimeClientInstance('r-plot', RuntimeClientType.Plot);
				client.rpcHandler = async () => ({ data: { result: { name: 'Plot 1', kind: 'plot', execution_id: 'exec-preserve', code: '' } } });

				session.receiveInputMessage({ parent_id: 'exec-preserve', code: 'plot(1)' });
				session.receiveClientCreatedMessage(client);

				expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['r-plot']);
				expect(openViewSpy).not.toHaveBeenCalled();
			});
		});

		// A plot preview stays in the console after the user clears the Plots
		// pane. Clicking it selects the plot by id (see the console's
		// onDidSelectPlot flow); since the plot is gone, the service recreates
		// it from the original message and re-adds it to the pane, selected.
		it('notebook console: reselecting a cleared plot re-adds it to the pane', async () => {
			const configurationService = ctx.instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration(SHOW_NOTEBOOK_CONSOLES_KEY, true);

			const session = await startNotebookSession();
			session.receiveOutputMessage(staticImageMessage('notebook-plot-1'));
			expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['notebook-plot-1']);

			// The user clears the Plots pane.
			plotsService.removeAllPlots();
			expect(plotsService.positronPlotInstances.length).toBe(0);

			// Reselecting the cleared plot restores it.
			plotsService.selectPlot('notebook-plot-1');
			expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['notebook-plot-1']);
			expect(plotsService.selectedPlotId).toBe('notebook-plot-1');
		});

		// A plot generated by a Quarto chunk surfaces as a message-sourced static
		// plot, which carries no backend origin. To let the Plots pane's
		// session-name button navigate to the source location (not just open the
		// file), the service recovers the origin from the code location the
		// session recorded for the originating execution.
		it('notebook console: attaches an origin from the execution code location', async () => {
			const configurationService = ctx.instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration(SHOW_NOTEBOOK_CONSOLES_KEY, true);

			const session = await startNotebookSession();
			session.setRuntimeState(RuntimeState.Ready);

			// Execute a chunk with a source code location (as the Quarto execution
			// manager does), then have the runtime emit a static plot attributed to
			// that execution via its parent id.
			const codeLocation: ICodeLocation = {
				uri: URI.parse('file:///workspace/simple_plot_r.qmd'),
				range: { start: { line: 9, character: 0 }, end: { line: 9, character: 0 } },
			};
			session.execute(
				'plot(1:10)',
				'exec-1',
				RuntimeCodeExecutionMode.Interactive,
				RuntimeErrorBehavior.Continue,
				{ source: CodeAttributionSource.Notebook, metadata: { codeLocation } },
			);
			session.receiveOutputMessage({ ...staticImageMessage('notebook-plot-1'), parent_id: 'exec-1' });

			expect(plotsService.positronPlotInstances[0].metadata.origin).toEqual({
				uri: codeLocation.uri.toString(),
				range: { start_line: 9, start_character: 0, end_line: 9, end_character: 0 },
			});
		});

		it('reselecting a plot that is still in the pane does not duplicate it', async () => {
			const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			session.receiveOutputMessage(staticImageMessage('console-plot-1'));
			expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['console-plot-1']);

			plotsService.selectPlot('console-plot-1');
			expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual(['console-plot-1']);
		});

		// The recreate cache is bounded (see MaxSurfacedPlotMessages), so a
		// long-running session doesn't retain every plot's message and session
		// forever. The oldest entries are evicted once the bound is exceeded.
		it('notebook console: bounds the recreate cache to the most recent plots', async () => {
			const configurationService = ctx.instantiationService.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration(SHOW_NOTEBOOK_CONSOLES_KEY, true);

			const session = await startNotebookSession();

			// Emit more plots than the cache retains (33 exceeds the 32-entry bound).
			const total = 33;
			for (let i = 0; i < total; i++) {
				session.receiveOutputMessage(staticImageMessage(`nb-plot-${i}`));
			}

			// The user clears the Plots pane.
			plotsService.removeAllPlots();
			expect(plotsService.positronPlotInstances.length).toBe(0);

			// The oldest plot was evicted from the cache and can't be recreated.
			plotsService.selectPlot('nb-plot-0');
			expect(plotsService.positronPlotInstances.length).toBe(0);

			// The most recent plot is still cached and is recreated on reselection.
			plotsService.selectPlot(`nb-plot-${total - 1}`);
			expect(plotsService.positronPlotInstances.map(p => p.id)).toEqual([`nb-plot-${total - 1}`]);
		});
	});

	describe('locator', () => {
		const SIZE = { width: 400, height: 300 };

		async function createSessionWithPlots(...plotIds: string[]) {
			const out = await createSession();
			for (const id of plotIds) {
				out.session.createClient(RuntimeClientType.Plot, {}, {}, id);
			}
			return out.session;
		}

		it('waits for a plot that arrives after the request', async () => {
			const session = await createSessionWithPlots('plot1');
			plotsService.selectPlot('plot1');

			const pending = plotsService.locatePlotPoint(session.sessionId, 'plot2', SIZE);
			// Removing another plot while the request waits does not end it.
			plotsService.removePlot('plot1');
			expect(plotsService.activeLocator).toEqual({ sessionId: session.sessionId, plotId: 'plot2', size: SIZE });

			await session.createClient(RuntimeClientType.Plot, {}, {}, 'plot2');

			expect(plotsService.selectedPlotId).toBe('plot2');
			expect(plotsService.activeLocator).toEqual({ sessionId: session.sessionId, plotId: 'plot2', size: SIZE });
			plotsService.resolveLocator({ x: 0.3, y: 0.7 });
			expect(await pending).toEqual({ x: 0.3, y: 0.7 });
		});

		it('ends with no point when the plot never arrives', async () => {
			const session = await createSessionWithPlots('plot1');
			vi.useFakeTimers();
			try {
				const pending = plotsService.locatePlotPoint(session.sessionId, 'nope', SIZE);
				expect(plotsService.activeLocator).toEqual({ sessionId: session.sessionId, plotId: 'nope', size: SIZE });

				vi.advanceTimersByTime(4_999);
				expect(plotsService.activeLocator).toBeDefined();

				vi.advanceTimersByTime(1);
				expect(plotsService.activeLocator).toBeUndefined();
				expect(await pending).toBeUndefined();
			} finally {
				vi.useRealTimers();
			}
		});

		it('selects the plot and resolves with the located point', async () => {
			const session = await createSessionWithPlots('plot1', 'plot2');
			plotsService.selectPlot('plot2');

			const pending = plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			expect(plotsService.selectedPlotId).toBe('plot1');
			expect(plotsService.activeLocator).toEqual({ sessionId: session.sessionId, plotId: 'plot1', size: SIZE });
			plotsService.resolveLocator({ x: 0.1, y: 0.9 });
			expect(await pending).toEqual({ x: 0.1, y: 0.9 });
			expect(plotsService.activeLocator).toBeUndefined();
		});

		it('survives an interrupt and ends when the session goes idle', async () => {
			const session = await createSessionWithPlots('plot1');
			const pending = plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			session.setRuntimeState(RuntimeState.Interrupting);
			expect(plotsService.activeLocator).toBeDefined();

			session.setRuntimeState(RuntimeState.Idle);
			expect(await pending).toBeUndefined();
			expect(plotsService.activeLocator).toBeUndefined();
		});

		it('ends only when its own execute request goes idle', async () => {
			const session = await createSessionWithPlots('plot1');
			const pending = plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE, 'exec1');

			// A comm request answered while R waits in locator() sends busy and idle.
			session.receiveStateMessage({ parent_id: 'comm-request', state: RuntimeOnlineState.Busy });
			session.setRuntimeState(RuntimeState.Busy);
			session.receiveStateMessage({ parent_id: 'comm-request', state: RuntimeOnlineState.Idle });
			session.setRuntimeState(RuntimeState.Idle);
			expect(plotsService.activeLocator).toEqual({ sessionId: session.sessionId, plotId: 'plot1', size: SIZE, executionId: 'exec1' });

			session.receiveStateMessage({ parent_id: 'exec1', state: RuntimeOnlineState.Idle });
			expect(await pending).toBeUndefined();
			expect(plotsService.activeLocator).toBeUndefined();
		});

		it('survives the session going offline and coming back', async () => {
			const session = await createSessionWithPlots('plot1');
			void plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			session.setRuntimeState(RuntimeState.Offline);
			expect(plotsService.activeLocator).toBeDefined();

			session.setRuntimeState(RuntimeState.Busy);
			expect(plotsService.activeLocator).toBeDefined();

			// Idle ends the reconnect wait in the session service (and the locator), so nothing leaks.
			session.setRuntimeState(RuntimeState.Idle);
		});

		it('ends when the session exits', async () => {
			const session = await createSessionWithPlots('plot1');
			const pending = plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			session.setRuntimeState(RuntimeState.Exited);

			expect(await pending).toBeUndefined();
		});

		it('ends when the plot is removed', async () => {
			const session = await createSessionWithPlots('plot1');
			const pending = plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			plotsService.removePlot('plot1');

			expect(await pending).toBeUndefined();
		});

		it('ends when all plots are cleared', async () => {
			const session = await createSessionWithPlots('plot1');
			const pending = plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			plotsService.removeAllPlots();

			expect(await pending).toBeUndefined();
		});

		it('stays active when a different plot is removed', async () => {
			const session = await createSessionWithPlots('plot1', 'plot2');
			void plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			plotsService.removePlot('plot2');

			expect(plotsService.activeLocator).toEqual({ sessionId: session.sessionId, plotId: 'plot1', size: SIZE });
		});

		it('keeps the chosen points until their execute request goes idle', async () => {
			const session = await createSessionWithPlots('plot1');
			const point = { x: 0.1, y: 0.9 };
			void plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE, 'exec1');
			plotsService.resolveLocator(point);
			const expected = { sessionId: session.sessionId, plotId: 'plot1', size: SIZE, points: [point] };

			// A comm request answered between two locator requests sends busy and idle.
			session.receiveStateMessage({ parent_id: 'comm-request', state: RuntimeOnlineState.Idle });
			session.setRuntimeState(RuntimeState.Idle);
			expect(plotsService.locatorPoints).toEqual(expected);

			session.receiveStateMessage({ parent_id: 'exec1', state: RuntimeOnlineState.Idle });
			expect(plotsService.locatorPoints).toBeUndefined();
		});

		it('removes the chosen points when their plot is removed', async () => {
			const session = await createSessionWithPlots('plot1', 'plot2');
			void plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE, 'exec1');
			plotsService.resolveLocator({ x: 0.1, y: 0.9 });

			plotsService.removePlot('plot2');
			expect(plotsService.locatorPoints?.points).toHaveLength(1);

			plotsService.removePlot('plot1');
			expect(plotsService.locatorPoints).toBeUndefined();
		});

		it('stays active when an editor copy of the plot is closed', async () => {
			const session = await createSessionWithPlots('plot1');
			// Opening the editor registers the editor copy even if the test editor service
			// cannot show a pane.
			await plotsService.openEditor('plot1').catch(() => { });
			void plotsService.locatePlotPoint(session.sessionId, 'plot1', SIZE);

			plotsService.removeEditorPlot('plot1');

			expect(plotsService.activeLocator).toEqual({ sessionId: session.sessionId, plotId: 'plot1', size: SIZE });
		});
	});
});
