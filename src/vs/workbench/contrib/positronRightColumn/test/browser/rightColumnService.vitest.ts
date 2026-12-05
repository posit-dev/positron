/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Mock } from 'vitest';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IContextKeyChangeEvent, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPaneComposite } from '../../../../common/panecomposite.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IVisibleEditorPane } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { IPositronPlotClient, IPositronPlotsService, PlotsDisplayLocation } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPositronTabFilterService } from '../../../../services/positronTabFilter/common/positronTabFilter.js';
import { PositronTabFilterService } from '../../../../services/positronTabFilter/common/positronTabFilterService.js';
import { IPositronWorkModeService, WorkModeId } from '../../../../services/positronWorkModes/common/workModes.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IHelpEntry } from '../../../positronHelp/browser/helpEntry.js';
import { IPositronHelpService } from '../../../positronHelp/browser/positronHelpService.js';
import { IPositronPreviewService } from '../../../positronPreview/browser/positronPreviewSevice.js';
import { PreviewWebview } from '../../../positronPreview/browser/previewWebview.js';
import { PositronRightColumnService } from '../../browser/rightColumnService.js';

/** The right column view groups, by the view each one holds, in tab order. */
const VIEW_GROUPS = {
	'workbench.panel.positronPlots': 'plots',
	'workbench.panel.positronPreview': 'viewer',
	'workbench.panel.positronHelp': 'help',
	'workbench.panel.positronConsole': 'console',
	'workbench.panel.positronVariables': 'variables',
	'terminal': 'terminal',
	'workbench.panel.markers': 'problems',
} as const;

const KEYS = {
	plots: 'positronPlots.hasPlots',
	viewer: 'positronViewer.hasContent',
	help: 'positronHelp.hasContent',
	console: 'positronConsoleInstanceCount',
	variables: 'positronPackages.hasActiveSession',
};

const { mockStatus } = vi.hoisted(() => ({ mockStatus: vi.fn() }));
vi.mock('../../../../../base/browser/ui/aria/aria.js', () => ({ status: mockStatus, alert: vi.fn() }));

describe('PositronRightColumnService', () => {
	const ctx = createLightTestContainer().build();

	let mode: WorkModeId;
	let keys: Map<string, boolean>;
	let front: string | undefined;
	let rightColumnFocused: boolean;
	let visibleParts: Set<Parts>;
	let tabFilter: PositronTabFilterService;
	let plotsLocation: PlotsDisplayLocation;
	let focusEditor: Mock<() => void>;
	let openPaneComposite: Mock<IPaneCompositePartService['openPaneComposite']>;
	let lastActive: string;
	const modeEmitter = new Emitter<WorkModeId>();
	const contextEmitter = new Emitter<IContextKeyChangeEvent>();
	const visibilityEmitter = new Emitter<{ id: string; visible: boolean; location: ViewContainerLocation }>();
	const plotEmitter = new Emitter<IPositronPlotClient>();
	const helpEmitter = new Emitter<IHelpEntry | undefined>();
	const previewEmitter = new Emitter<string>();
	const partVisibilityEmitter = new Emitter<IPartVisibilityChangeEvent>();

	beforeEach(() => {
		mode = 'exploreData';
		keys = new Map();
		front = undefined;
		rightColumnFocused = false;
		visibleParts = new Set([Parts.EDITOR_PART, Parts.AUXILIARYBAR_PART]);
		plotsLocation = PlotsDisplayLocation.MainWindow;
		focusEditor = vi.fn<() => void>();
		lastActive = '';
		openPaneComposite = vi.fn<IPaneCompositePartService['openPaneComposite']>(async (id, _location, focus) => {
			front = id!;
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			rightColumnFocused = !!focus;
			visibilityEmitter.fire({ id: id!, visible: true, location: ViewContainerLocation.AuxiliaryBar });
			return stubInterface<IPaneComposite>({ getId: () => id! });
		});
		setWorkModesEnabled(true);
		tabFilter = new PositronTabFilterService();

		const inst = ctx.instantiationService;
		inst.stub(ILogService, new NullLogService());
		inst.stub(IPositronTabFilterService, tabFilter);
		inst.stub(IPositronWorkModeService, {
			get current() { return mode; },
			onDidChangeMode: modeEmitter.event,
		});
		// `keys` says whether each view has content. Console's key is a count, and the
		// Plots rule also reads where plots are shown.
		const contextValue = (key: string) => {
			if (key === KEYS.console) {
				return keys.get(key) ? 1 : 0;
			}
			return key === 'positronPlotsLocation' ? plotsLocation : keys.get(key);
		};
		inst.stub(IContextKeyService, {
			contextMatchesRules: rules => !rules || rules.evaluate({ getValue: <T>(key: string) => contextValue(key) as T }),
			onDidChangeContext: contextEmitter.event,
		});
		inst.stub(IViewDescriptorService, {
			getViewContainerByViewId: (viewId: string) => {
				const id = VIEW_GROUPS[viewId as keyof typeof VIEW_GROUPS];
				return id ? stubInterface<ViewContainer>({ id }) : null;
			},
			getViewContainerLocation: () => ViewContainerLocation.AuxiliaryBar,
			getViewContainersByLocation: () => Object.values(VIEW_GROUPS).map(id => stubInterface<ViewContainer>({ id })),
			onDidChangeViewContainers: new Emitter<never>().event,
			onDidChangeContainerLocation: new Emitter<never>().event,
		});
		inst.stub(IViewsService, { onDidChangeViewContainerVisibility: visibilityEmitter.event });
		inst.stub(IPaneCompositePartService, {
			openPaneComposite,
			getLastActivePaneCompositeId: () => lastActive,
			getActivePaneComposite: (location: ViewContainerLocation) => location === ViewContainerLocation.AuxiliaryBar && front && visibleParts.has(Parts.AUXILIARYBAR_PART)
				? stubInterface<IPaneComposite>({ getId: () => front! })
				: undefined,
		});
		inst.stub(IWorkbenchLayoutService, {
			hasFocus: (part: Parts) => part === Parts.AUXILIARYBAR_PART && rightColumnFocused,
			isVisible: ((part: Parts) => visibleParts.has(part)) as IWorkbenchLayoutService['isVisible'],
			setPartHidden: (hidden: boolean, part: Parts) => {
				if (hidden) {
					visibleParts.delete(part);
					if (part === Parts.AUXILIARYBAR_PART) {
						rightColumnFocused = false;
					}
				} else {
					visibleParts.add(part);
				}
			},
			onDidChangePartVisibility: partVisibilityEmitter.event,
			whenRestored: Promise.resolve(),
		});
		inst.stub(IEditorService, stubInterface<IEditorService>({ activeEditorPane: stubInterface<IVisibleEditorPane>({ focus: focusEditor }) }));
		inst.stub(IPositronPlotsService, {
			onDidEmitPlot: plotEmitter.event,
			get displayLocation() { return plotsLocation; },
		});
		inst.stub(IPositronHelpService, { onDidChangeCurrentHelpEntry: helpEmitter.event });
		inst.stub(IPositronPreviewService, {
			onDidChangeActivePreviewWebview: previewEmitter.event,
			activePreviewWebview: stubInterface<PreviewWebview>({}),
		});
	});

	afterEach(() => {
		tabFilter.dispose();
		setWorkModesEnabled(false);
	});

	/** Creates the service and lets its first sync run. */
	async function createService(): Promise<PositronRightColumnService> {
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronRightColumnService));
		await settle();
		return service;
	}

	/** Lets queued syncs finish. */
	function settle(): Promise<void> {
		return timeout(0);
	}

	function setKey(viewGroup: keyof typeof KEYS, value: boolean): void {
		keys.set(KEYS[viewGroup], value);
		contextEmitter.fire(stubInterface<IContextKeyChangeEvent>({ affectsSome: changed => changed.has(KEYS[viewGroup]) }));
	}

	function switchMode(id: WorkModeId): void {
		mode = id;
		modeEmitter.fire(id);
	}

	it('builds the set from the mode at startup: allowed views with content, and allowed views with no signal', async () => {
		keys.set(KEYS.plots, true);
		keys.set(KEYS.variables, true);
		const exploreData = await createService();
		mode = 'createApp';
		const createApp = await createService();
		expect({ exploreData: exploreData.shown, createApp: createApp.shown, filter: tabFilter.shown })
			.toEqual({ exploreData: ['plots', 'variables'], createApp: ['terminal'], filter: ['terminal'] });
	});

	it('shows an allowed view once its content key turns true, and hides it when the key turns false', async () => {
		const service = await createService();
		const states = [service.shown];
		setKey('console', true);
		await settle();
		states.push(service.shown);
		// The user closes the column, so Console is no longer in front.
		visibleParts.delete(Parts.AUXILIARYBAR_PART);
		setKey('console', false);
		await settle();
		states.push(service.shown);
		expect(states).toEqual([[], ['console'], []]);
	});

	describe('opening and closing the column', () => {
		it('closes a column that restored with no tab to show, without announcing it', async () => {
			mode = 'reviewChanges';
			await createService();
			expect({ column: visibleParts.has(Parts.AUXILIARYBAR_PART), announced: mockStatus.mock.calls }).toEqual({ column: false, announced: [] });
		});

		it('opens the closed column without focus when a tab joins the set', async () => {
			visibleParts.delete(Parts.AUXILIARYBAR_PART);
			await createService();
			setKey('console', true);
			await settle();
			expect({ column: visibleParts.has(Parts.AUXILIARYBAR_PART), front, focused: rightColumnFocused })
				.toEqual({ column: true, front: 'console', focused: false });
		});

		it('keeps the front tab in front when a tab joins the open column', async () => {
			keys.set(KEYS.plots, true);
			await createService();
			front = 'plots';
			openPaneComposite.mockClear();
			setKey('console', true);
			await settle();
			expect({ front, opens: openPaneComposite.mock.calls.length, filter: tabFilter.shown })
				.toEqual({ front: 'plots', opens: 0, filter: ['plots', 'console'] });
		});

		it('closes the column and announces it when the set becomes empty', async () => {
			keys.set(KEYS.console, true);
			await createService();
			front = 'console';
			switchMode('reviewChanges');
			await settle();
			expect({ column: visibleParts.has(Parts.AUXILIARYBAR_PART), announced: mockStatus.mock.calls.map(([text]) => text) })
				.toEqual({ column: false, announced: ['Right column closed'] });
		});

		it('opens the column on a mode switch, bringing back the tab last in front', async () => {
			keys.set(KEYS.plots, true);
			keys.set(KEYS.help, true);
			mode = 'reviewChanges';
			await createService();
			lastActive = 'help';
			switchMode('exploreData');
			await settle();
			expect({ column: visibleParts.has(Parts.AUXILIARYBAR_PART), front, focused: rightColumnFocused })
				.toEqual({ column: true, front: 'help', focused: false });
		});

		it('closes the column again when something opens it with no tab to show', async () => {
			mode = 'reviewChanges';
			await createService();
			visibleParts.add(Parts.AUXILIARYBAR_PART);
			partVisibilityEmitter.fire({ partId: Parts.AUXILIARYBAR_PART, visible: true });
			await settle();
			expect({ column: visibleParts.has(Parts.AUXILIARYBAR_PART), announced: mockStatus.mock.calls.map(([text]) => text) })
				.toEqual({ column: false, announced: ['No views to show'] });
		});
	});

	it('ignores content in a view the mode does not allow', async () => {
		const service = await createService();
		setKey('viewer', true);
		await settle();
		expect(service.shown).toEqual([]);
	});

	it('keeps a view in front when its content key turns false', async () => {
		keys.set(KEYS.plots, true);
		const service = await createService();
		front = 'plots';
		setKey('plots', false);
		await settle();
		expect(service.shown).toEqual(['plots']);
	});

	it('shows a view group that something opens, in a mode that does not allow it', async () => {
		mode = 'reviewChanges';
		const service = await createService();
		visibilityEmitter.fire({ id: 'terminal', visible: true, location: ViewContainerLocation.AuxiliaryBar });
		visibilityEmitter.fire({ id: 'workbench.view.explorer', visible: true, location: ViewContainerLocation.Sidebar });
		await settle();
		expect(service.shown).toEqual(['terminal']);
	});

	it('shows new plots, help topics, and previews in any mode', async () => {
		mode = 'reviewChanges';
		const service = await createService();
		plotEmitter.fire(stubInterface<IPositronPlotClient>({}));
		helpEmitter.fire(stubInterface<IHelpEntry>({ targetUrl: 'http://localhost:1234/doc/plot.html' }));
		helpEmitter.fire(undefined);
		previewEmitter.fire('preview');
		await settle();
		expect(service.shown).toEqual(['plots', 'viewer', 'help']);
	});

	it('does not show Help for the welcome page Help loads at startup', async () => {
		const service = await createService();
		helpEmitter.fire(stubInterface<IHelpEntry>({ targetUrl: 'welcome.html' }));
		await settle();
		expect(service.shown).toEqual([]);
	});

	it('does not count plots shown in a separate window as Plots content', async () => {
		plotsLocation = PlotsDisplayLocation.AuxiliaryWindow;
		keys.set(KEYS.plots, true);
		const service = await createService();
		expect(service.shown).toEqual([]);
	});

	it('does not show Plots for a plot that goes to a separate window', async () => {
		plotsLocation = PlotsDisplayLocation.AuxiliaryWindow;
		const service = await createService();
		plotEmitter.fire(stubInterface<IPositronPlotClient>({}));
		await settle();
		expect(service.shown).toEqual([]);
	});

	it('replaces the set on a mode switch, and brings the next tab to front when the front tab hides', async () => {
		keys.set(KEYS.plots, true);
		keys.set(KEYS.console, true);
		const service = await createService();
		front = 'console';
		switchMode('chat');
		await settle();
		expect({ shown: service.shown, front, column: visibleParts.has(Parts.AUXILIARYBAR_PART) })
			.toEqual({ shown: ['plots'], front: 'plots', column: true });
	});

	it('moves focus to the editor when a mode switch hides the focused front tab', async () => {
		keys.set(KEYS.console, true);
		const service = await createService();
		front = 'console';
		rightColumnFocused = true;
		switchMode('reviewChanges');
		await settle();
		expect({ shown: service.shown, column: visibleParts.has(Parts.AUXILIARYBAR_PART), editorFocused: focusEditor.mock.calls.length })
			.toEqual({ shown: [], column: false, editorFocused: 1 });
	});

	it('drops a view group from the set when it cannot be opened', async () => {
		keys.set(KEYS.plots, true);
		keys.set(KEYS.console, true);
		const service = await createService();
		front = 'console';
		openPaneComposite.mockResolvedValueOnce(undefined);
		switchMode('chat');
		await settle();
		expect({ shown: service.shown, column: visibleParts.has(Parts.AUXILIARYBAR_PART) }).toEqual({ shown: [], column: false });
	});

	describe('hideFrontView', () => {
		beforeEach(() => {
			keys.set(KEYS.plots, true);
			keys.set(KEYS.help, true);
			keys.set(KEYS.console, true);
		});

		it('brings the next tab to front with focus when focus was in the column', async () => {
			const service = await createService();
			front = 'help';
			rightColumnFocused = true;
			await service.hideFrontView();
			expect({ shown: service.shown, filter: tabFilter.shown, front, focused: rightColumnFocused, editorFocused: focusEditor.mock.calls.length })
				.toEqual({ shown: ['plots', 'console'], filter: ['plots', 'console'], front: 'console', focused: true, editorFocused: 0 });
		});

		it('leaves focus where it was when run from outside the column', async () => {
			const service = await createService();
			front = 'console';
			await service.hideFrontView();
			expect({ front, focused: rightColumnFocused, editorFocused: focusEditor.mock.calls.length })
				.toEqual({ front: 'help', focused: false, editorFocused: 0 });
		});

		it('closes the column and focuses the editor after the last tab hides', async () => {
			keys.clear();
			keys.set(KEYS.plots, true);
			const service = await createService();
			front = 'plots';
			rightColumnFocused = true;
			await service.hideFrontView();
			expect({ shown: service.shown, column: visibleParts.has(Parts.AUXILIARYBAR_PART), editorFocused: focusEditor.mock.calls.length })
				.toEqual({ shown: [], column: false, editorFocused: 1 });
		});

		it('shows Plots again for the next plot after the X hid it', async () => {
			const service = await createService();
			front = 'plots';
			await service.hideFrontView();
			const afterHide = service.shown;
			plotEmitter.fire(stubInterface<IPositronPlotClient>({}));
			await settle();
			expect({ afterHide, afterPlot: service.shown }).toEqual({ afterHide: ['help', 'console'], afterPlot: ['plots', 'help', 'console'] });
		});

		it('opens no other view group by itself', async () => {
			const service = await createService();
			front = 'help';
			openPaneComposite.mockClear();
			await service.hideFrontView();
			expect(openPaneComposite.mock.calls.map(([id]) => id)).toEqual(['console']);
		});
	});

	it('does nothing with work modes off', async () => {
		tabFilter.dispose();
		setWorkModesEnabled(false);
		tabFilter = new PositronTabFilterService();
		ctx.instantiationService.stub(IPositronTabFilterService, tabFilter);
		keys.set(KEYS.plots, true);
		const service = await createService();
		plotEmitter.fire(stubInterface<IPositronPlotClient>({}));
		await settle();
		expect({ shown: service.shown, hidden: tabFilter.isHidden('terminal') }).toEqual({ shown: [], hidden: false });
	});
});
