/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ActionsOrientation } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { IAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { AuxiliaryBarPart } from '../../../browser/parts/auxiliarybar/auxiliaryBarPart.js';
import { PaneCompositeBar } from '../../../browser/parts/paneCompositeBar.js';
import { IPaneCompositePart } from '../../../browser/parts/paneCompositePart.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptorService, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { LayoutSettings, Parts } from '../../../services/layout/browser/layoutService.js';
import { IActivityService } from '../../../services/activity/common/activity.js';
import { IPositronTabFilterService } from '../../../services/positronTabFilter/common/positronTabFilter.js';
import { PositronTabFilterService } from '../../../services/positronTabFilter/common/positronTabFilterService.js';
import { setWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { ViewDescriptorService } from '../../../services/views/browser/viewDescriptorService.js';
import { TestContextMenuService, workbenchInstantiationService } from '../workbenchTestServices.js';

const viewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

const PLOTS = 'positronTabFilterTest.plots';
const HELP = 'positronTabFilterTest.help';

/** Registers a right column view group with one view, so it has active views. */
function registerViewContainer(id: string): ViewContainer {
	const viewContainer = viewContainersRegistry.registerViewContainer({
		id,
		title: localize2('positronTabFilterTest', "{0}", id),
		ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
	}, ViewContainerLocation.AuxiliaryBar);
	viewsRegistry.registerViews([{ id: `${id}.view`, name: localize2('positronTabFilterTestView', "{0}", id), ctorDescriptor: new SyncDescriptor(ViewPaneContainer) }], viewContainer);
	return viewContainer;
}

/** A pane composite part with nothing open. */
const testPaneCompositePart: IPaneCompositePart = {
	partId: Parts.AUXILIARYBAR_PART,
	onDidPaneCompositeOpen: Event.None,
	onDidPaneCompositeClose: Event.None,
	openPaneComposite: async () => undefined,
	getPaneComposites: () => [],
	getPaneComposite: () => undefined,
	getActivePaneComposite: () => undefined,
	getProgressIndicator: () => undefined,
	hideActivePaneComposite: () => { },
	getLastActivePaneCompositeId: () => '',
	getPinnedPaneCompositeIds: () => [],
	getVisiblePaneCompositeIds: () => [],
	getPaneCompositeIds: () => [],
} as unknown as IPaneCompositePart;

suite('Positron tab filter - right column composite bar', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;
	let tabFilter: PositronTabFilterService;
	let viewContainers: ViewContainer[];

	setup(() => {
		viewContainers = [registerViewContainer(PLOTS), registerViewContainer(HELP)];
		instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(IViewDescriptorService, store.add(instantiationService.createInstance(ViewDescriptorService)));
		instantiationService.stub(IActivityService, { onDidChangeActivity: Event.None, getViewContainerActivities: () => [] });
		setWorkModesEnabled(true);
		tabFilter = store.add(new PositronTabFilterService());
		instantiationService.stub(IPositronTabFilterService, tabFilter);
	});

	teardown(() => {
		for (const viewContainer of viewContainers) {
			viewsRegistry.deregisterViews(viewsRegistry.getViews(viewContainer), viewContainer);
			viewContainersRegistry.deregisterViewContainer(viewContainer);
		}
		setWorkModesEnabled(false);
	});

	function createBar(part: Parts = Parts.AUXILIARYBAR_PART): PaneCompositeBar {
		return store.add(instantiationService.createInstance(PaneCompositeBar, ViewContainerLocation.AuxiliaryBar, {
			partContainerClass: 'auxiliarybar',
			pinnedViewContainersKey: 'positronTabFilterTest.pinned',
			placeholderViewContainersKey: 'positronTabFilterTest.placeholders',
			viewContainersWorkspaceStateKey: 'positronTabFilterTest.state',
			icon: false,
			iconSize: 16,
			recomputeSizes: true,
			orientation: ActionsOrientation.HORIZONTAL,
			compositeSize: 0,
			overflowActionSize: 30,
			activityHoverOptions: { position: () => 0 },
			fillExtraContextMenuActions: () => { },
			colors: () => ({ activeForegroundColor: undefined, inactiveForegroundColor: undefined, badgeBackground: undefined, badgeForeground: undefined, dragAndDropBorder: undefined }),
		}, part, testPaneCompositePart));
	}

	/** The view group ids the bar shows, out of the ones this suite registered. */
	function visibleTestIds(bar: PaneCompositeBar): string[] {
		return bar.getVisiblePaneCompositeIds().filter(id => id === PLOTS || id === HELP);
	}

	test('hides a registered view group with active views until the filter shows it', () => {
		const bar = createBar();
		const states = [visibleTestIds(bar)];
		tabFilter.setShown([HELP]);
		states.push(visibleTestIds(bar));
		tabFilter.setShown([HELP, PLOTS]);
		states.push(visibleTestIds(bar));
		tabFilter.setShown([]);
		states.push(visibleTestIds(bar));
		assert.deepStrictEqual(states, [[], [HELP], [PLOTS, HELP], []]);
	});

	test('does not filter with work modes off, or outside the right column', () => {
		setWorkModesEnabled(false);
		instantiationService.stub(IPositronTabFilterService, store.add(new PositronTabFilterService()));
		const offBar = createBar();
		instantiationService.stub(IPositronTabFilterService, tabFilter);
		const panelBar = createBar(Parts.PANEL_PART);
		assert.deepStrictEqual([visibleTestIds(offBar), visibleTestIds(panelBar)], [[PLOTS, HELP], [PLOTS, HELP]]);
	});

	test('draws a shown tab that is unpinned', () => {
		const element = append(mainWindow.document.body, $('.monaco-workbench .part.auxiliarybar'));
		try {
			const bar = createBar();
			bar.create(element);
			tabFilter.setShown([PLOTS, HELP]);
			PaneCompositeBar.compositeBarByPart.get(Parts.AUXILIARYBAR_PART)!.unpin(PLOTS);
			bar.layout(600, 35);
			const drawn = Array.from(element.querySelectorAll('.action-item .action-label'))
				.map(label => label.textContent)
				.filter(text => text === PLOTS || text === HELP);
			assert.deepStrictEqual(drawn.sort(), [HELP, PLOTS]);
		} finally {
			element.remove();
		}
	});

	test('keeps the upstream pin toggle and the tab row pin list while work modes are off', () => {
		setWorkModesEnabled(false);
		instantiationService.stub(IPositronTabFilterService, store.add(new PositronTabFilterService()));
		let menuActions: readonly IAction[] = [];
		instantiationService.stub(IContextMenuService, new class extends TestContextMenuService {
			override showContextMenu(delegate: IContextMenuDelegate): void {
				menuActions = delegate.getActions();
			}
		});
		const element = append(mainWindow.document.body, $('.monaco-workbench .part.auxiliarybar'));
		try {
			const bar = createBar();
			bar.create(element);
			bar.layout(600, 35);
			const plotsTab = Array.from(element.querySelectorAll<HTMLElement>('.action-item'))
				.find(item => item.querySelector('.action-label')?.textContent === PLOTS)!;
			plotsTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
			const tabMenu = menuActions.map(action => action.id).filter(id => id.includes('toggleComposite'));
			const rowMenu = PaneCompositeBar.compositeBarByPart.get(Parts.AUXILIARYBAR_PART)!.getContextMenuActions()
				.filter(action => action.id === PLOTS || action.id === HELP)
				.map(({ id, checked }) => ({ id, checked }));
			assert.deepStrictEqual({ tabMenu, rowMenu }, {
				tabMenu: ['show.toggleCompositePinned', 'show.toggleCompositeBadge'],
				rowMenu: [{ id: PLOTS, checked: true }, { id: HELP, checked: true }],
			});
		} finally {
			element.remove();
		}
	});
});

suite('Positron tab filter - right column tab row', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestAuxiliaryBarPart extends AuxiliaryBarPart {
		showsCompositeBar(): boolean {
			return this.shouldShowCompositeBar();
		}
	}

	teardown(() => setWorkModesEnabled(false));

	function createPart(): TestAuxiliaryBarPart {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ [LayoutSettings.ACTIVITY_BAR_LOCATION]: 'hidden' }),
		}, store);
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		instantiationService.stub(IViewDescriptorService, store.add(instantiationService.createInstance(ViewDescriptorService)));
		assert.strictEqual(instantiationService.get(IConfigurationService).getValue(LayoutSettings.ACTIVITY_BAR_LOCATION), 'hidden');
		return store.add(instantiationService.createInstance(TestAuxiliaryBarPart));
	}

	test('draws the tab row with the activity bar hidden only while work modes are on', () => {
		const off = createPart().showsCompositeBar();
		setWorkModesEnabled(true);
		const on = createPart().showsCompositeBar();
		assert.deepStrictEqual({ off, on }, { off: false, on: true });
	});
});
