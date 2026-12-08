/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { URI } from '../../../../../base/common/uri.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { IntrinsicSize, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { PositronPlotCommProxy } from '../../../../services/languageRuntime/common/positronPlotCommProxy.js';
import { IPositronPlotClient, IPositronPlotsService } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPositronPlotSizingPolicy } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { PlotSizingPolicyAuto } from '../../../../services/positronPlots/common/sizingPolicyAuto.js';
import { PlotSizingPolicyIntrinsic } from '../../../../services/positronPlots/common/sizingPolicyIntrinsic.js';
import { PositronPlotsEditorInput } from '../../../positronPlotsEditor/browser/positronPlotsEditorInput.js';
import { POSITRON_PLOTS_EDITOR_DYNAMIC_PLOT, POSITRON_PLOTS_EDITOR_SCALE, POSITRON_PLOTS_EDITOR_SCALE_APPLIES } from '../../../positronPlotsEditor/browser/positronPlotsEditor.js';
import { PlotsDecreaseScaleAction, PlotsIncreaseScaleAction, PlotsResetScaleAction, PlotsSizingPolicyAction, registerScaleActions } from '../../browser/positronPlotsActions.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';

/** A quick pick that a test answers by hand. */
class FakeQuickPick {
	items: readonly IQuickPickItem[] = [];
	selectedItems: readonly IQuickPickItem[] = [];
	ignoreFocusOut = false;
	hideInput = false;
	title = '';
	shown = false;
	// AbstractPlotsAction doesn't dispose its listeners, so these are plain, untracked ones.
	private acceptListener: (() => void) | undefined;
	onDidAccept(listener: () => void) {
		this.acceptListener = listener;
		return { dispose: () => this.acceptListener = undefined };
	}
	onDidHide() {
		return { dispose: () => { } };
	}
	show() { this.shown = true; }
	hide() { this.shown = false; }
	dispose() { }
	/** Picks the row with this label. */
	pick(label: string) {
		this.selectedItems = this.items.filter(item => item.label === label);
		this.acceptListener?.();
	}
}

const { status } = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('../../../../../base/browser/ui/aria/aria.js', async importOriginal => ({
	...await importOriginal<typeof import('../../../../../base/browser/ui/aria/aria.js')>(),
	status,
}));

describe('Plot scale commands', () => {
	const notifyInfo = vi.fn();
	const notifyError = vi.fn();
	const setEditorSizingPolicy = vi.fn();
	let quickPick: FakeQuickPick | undefined;
	// Set to make the pane's selected plot a static image, which has no scale.
	let staticPlotOpen = false;
	const staticPlot = stubInterface<IPositronPlotClient>({ id: 'static' });
	// The pane's selected plot, the plot in an editor, and whether the editor area has focus.
	const state = {
		panePlot: undefined as PlotClientInstance | undefined,
		editorPlot: undefined as PlotClientInstance | undefined,
		editorFocused: false,
	};

	const ctx = createLightTestContainer()
		.stub(INotificationService, { info: notifyInfo, error: notifyError })
		.stub(IQuickInputService, { createQuickPick: () => quickPick = new FakeQuickPick() })
		.stub(IPositronPlotsService, {
			get selectedPlotId() { return staticPlotOpen ? staticPlot.id : state.panePlot?.id; },
			get positronPlotInstances() { return staticPlotOpen ? [staticPlot] : state.panePlot ? [state.panePlot] : []; },
			getEditorInstance: (id: string) => id === state.editorPlot?.id ? state.editorPlot : undefined,
			sizingPolicies: [new PlotSizingPolicyAuto(), new PlotSizingPolicyIntrinsic()],
			setEditorSizingPolicy,
		})
		.stub(IEditorService, {
			get activeEditorPane() {
				return state.editorPlot && {
					getId: () => PositronPlotsEditorInput.EditorID,
					input: { resource: URI.from({ scheme: 'positron-plots', path: state.editorPlot.id }) },
				};
			},
			get editors() {
				return state.editorPlot ? [{
					editorId: PositronPlotsEditorInput.EditorID,
					getName: () => 'My plot',
					resource: URI.from({ scheme: 'positron-plots', path: state.editorPlot.id }),
				}] : [];
			},
		})
		.stub(IWorkbenchLayoutService, { hasFocus: () => state.editorFocused })
		.build();

	beforeEach(() => {
		quickPick = undefined;
		staticPlotOpen = false;
		state.panePlot = undefined;
		state.editorPlot = undefined;
		state.editorFocused = false;
	});

	function createPlot(id: string, options: { scale?: number; sizingPolicy?: IPositronPlotSizingPolicy; intrinsicSize?: IntrinsicSize } = {}) {
		const commProxy = stubInterface<PositronPlotCommProxy>({
			onDidClose: Event.None,
			onDidRenderUpdate: Event.None,
			onDidShowPlot: Event.None,
			onDidSetIntrinsicSize: Event.None,
			intrinsicSize: options.intrinsicSize,
		});
		return ctx.disposables.add(new PlotClientInstance(
			commProxy,
			new TestConfigurationService(),
			options.sizingPolicy ?? new PlotSizingPolicyAuto(),
			{ id, created: 0, code: '', session_id: 'session-1', scale: options.scale },
		));
	}

	function run(action: PlotsIncreaseScaleAction | PlotsDecreaseScaleAction | PlotsResetScaleAction, resource?: URI) {
		return ctx.instantiationService.invokeFunction(accessor => action.run(accessor, resource));
	}

	it('steps the pane plot up and down, and resets it', async () => {
		state.panePlot = createPlot('pane');

		await run(new PlotsIncreaseScaleAction());
		await run(new PlotsIncreaseScaleAction());
		const increased = state.panePlot.scale;
		await run(new PlotsDecreaseScaleAction());
		const decreased = state.panePlot.scale;
		await run(new PlotsResetScaleAction());

		expect([increased, decreased, state.panePlot.scale]).toEqual([1.5, 1.25, 1]);
		expect(status.mock.calls.map(call => call[0])).toEqual(['1.25x', '1.5x', '1.25x', '1x']);
	});

	it('announces nothing for a step that changes nothing', async () => {
		state.panePlot = createPlot('pane', { scale: 4 });

		await run(new PlotsIncreaseScaleAction());

		expect({ scale: state.panePlot.scale, announced: status.mock.calls.length }).toEqual({ scale: 4, announced: 0 });
	});

	it('changes the plot editor it is run from, not the pane plot', async () => {
		state.panePlot = createPlot('pane');
		state.editorPlot = createPlot('editor', { scale: 2 });

		await run(new PlotsDecreaseScaleAction(), URI.from({ scheme: 'positron-plots', path: 'editor' }));

		expect([state.panePlot.scale, state.editorPlot.scale]).toEqual([1, 1.75]);
	});

	it('changes the plot editor that has focus, as for a key pressed there', async () => {
		state.panePlot = createPlot('pane');
		state.editorPlot = createPlot('editor');
		state.editorFocused = true;

		await run(new PlotsIncreaseScaleAction());

		expect({ asked: quickPick !== undefined, scales: [state.panePlot.scale, state.editorPlot.scale] }).toEqual({ asked: false, scales: [1, 1.25] });
	});

	it('asks which plot to change when run from the Command Palette with a pane plot and an editor plot', async () => {
		// The Command Palette has the focus, so no plot editor does.
		state.panePlot = createPlot('pane');
		state.editorPlot = createPlot('editor');

		await run(new PlotsIncreaseScaleAction());
		expect(quickPick?.items.map(item => item.label)).toEqual(['From Plots View', 'Editor: My plot']);
		quickPick!.pick('Editor: My plot');

		expect([state.panePlot.scale, state.editorPlot.scale]).toEqual([1, 1.25]);
	});

	it('leaves a plot at its intrinsic size alone and says how to use scale', async () => {
		const intrinsicSize: IntrinsicSize = { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' };
		state.panePlot = createPlot('pane', { sizingPolicy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await run(new PlotsIncreaseScaleAction());

		expect(state.panePlot.scale).toBe(1);
		expect(notifyInfo).toHaveBeenCalledWith(expect.stringContaining('Choose another size from the sizing menu'));
	});

	it('points a plot editor at its intrinsic size to the sizing command, since it has no sizing menu', async () => {
		const intrinsicSize: IntrinsicSize = { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' };
		state.editorPlot = createPlot('editor', { sizingPolicy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await run(new PlotsIncreaseScaleAction(), URI.from({ scheme: 'positron-plots', path: 'editor' }));

		expect({ scale: state.editorPlot.scale, info: notifyInfo.mock.calls[0]?.[0] }).toEqual({
			scale: 1, info: expect.stringContaining('Run Plots: Change Plot Sizing Policy'),
		});
	});

	it('lets Change Plot Sizing Policy, which that message names, size an editor plot with no plot in the pane', async () => {
		const intrinsicSize: IntrinsicSize = { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' };
		state.editorPlot = createPlot('editor', { sizingPolicy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await ctx.instantiationService.invokeFunction(accessor => new PlotsSizingPolicyAction().run(accessor));
		quickPick!.pick('Auto');

		expect(setEditorSizingPolicy.mock.calls).toEqual([['editor', 'auto']]);
	});

	it('says so when there is no plot to scale', async () => {
		await run(new PlotsIncreaseScaleAction());

		expect(notifyInfo).toHaveBeenCalledWith(expect.stringContaining('There is no plot to scale'));
	});

	it('says the selected plot can\'t be scaled, not that there is no plot, when only a static plot is open', async () => {
		staticPlotOpen = true;

		await run(new PlotsIncreaseScaleAction());

		expect({ info: notifyInfo.mock.calls[0]?.[0], error: notifyError.mock.calls.length }).toEqual({
			info: expect.stringContaining('This plot can\'t be scaled.'), error: 0,
		});
	});
});

describe('Plot editor Scale menu', () => {
	let registration: IDisposable;
	beforeAll(() => registration = registerScaleActions());
	afterAll(() => registration.dispose());

	interface EditorState {
		dynamic: boolean;
		scale?: number;
		scaleApplies?: boolean;
	}

	function plotEditorContext({ dynamic, scale = 1, scaleApplies = true }: EditorState): IContext {
		const values: Record<string, unknown> = {
			activeEditor: PositronPlotsEditorInput.EditorID,
			[POSITRON_PLOTS_EDITOR_DYNAMIC_PLOT.key]: dynamic,
			[POSITRON_PLOTS_EDITOR_SCALE.key]: scale,
			[POSITRON_PLOTS_EDITOR_SCALE_APPLIES.key]: scaleApplies,
		};
		return { getValue: <T>(key: string) => values[key] as T };
	}

	/**
	 * The items in the toolbar's Scale menu, in menu order, as "title" or "title (off)", or
	 * undefined if the toolbar has none.
	 */
	function scaleMenu(state: EditorState) {
		const context = plotEditorContext(state);
		const submenu = MenuRegistry.getMenuItems(MenuId.EditorActionsLeft)
			.filter(isISubmenuItem)
			.find(item => item.icon && (item.when?.evaluate(context) ?? true) &&
				MenuRegistry.getMenuItems(item.submenu).some(entry => isIMenuItem(entry) && entry.command.id === PlotsIncreaseScaleAction.ID));
		return submenu && MenuRegistry.getMenuItems(submenu.submenu)
			.filter(isIMenuItem)
			.filter(item => item.when?.evaluate(context) ?? true)
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
			.map(item => {
				const title = typeof item.command.title === 'string' ? item.command.title : item.command.title.value;
				return item.command.precondition?.evaluate(context) === false ? `${title} (off)` : title;
			});
	}

	it('shows the scale and the scale commands for a dynamic plot, and nothing for a static one', () => {
		expect({ dynamic: scaleMenu({ dynamic: true, scale: 2 }), static: scaleMenu({ dynamic: false }) }).toEqual({
			dynamic: ['Scale: 2x (off)', 'Increase Plot Scale', 'Decrease Plot Scale', 'Reset Plot Scale'],
			static: undefined,
		});
	});

	it('turns off the commands that would do nothing at the limits and at 1x', () => {
		expect({
			max: scaleMenu({ dynamic: true, scale: 4 }),
			min: scaleMenu({ dynamic: true, scale: 0.25 }),
			default: scaleMenu({ dynamic: true, scale: 1 }),
		}).toEqual({
			max: ['Scale: 4x (off)', 'Increase Plot Scale (off)', 'Decrease Plot Scale', 'Reset Plot Scale'],
			min: ['Scale: 0.25x (off)', 'Increase Plot Scale', 'Decrease Plot Scale (off)', 'Reset Plot Scale'],
			default: ['Scale: 1x (off)', 'Increase Plot Scale', 'Decrease Plot Scale', 'Reset Plot Scale (off)'],
		});
	});

	it('says why scale is off at the intrinsic size, and turns off every command', () => {
		expect(scaleMenu({ dynamic: true, scale: 2, scaleApplies: false })).toEqual([
			'Scale doesn\'t apply at the intrinsic size. Run Plots: Change Plot Sizing Policy to pick another size. (off)',
			'Increase Plot Scale (off)', 'Decrease Plot Scale (off)', 'Reset Plot Scale (off)',
		]);
	});
});
