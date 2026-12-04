/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../../../platform/registry/common/platform.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize2 } from '../../../../../nls.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptor, IViewDescriptorService, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { ViewDescriptorService } from '../../../views/browser/viewDescriptorService.js';
import { IViewsService } from '../../../views/common/viewsService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { PositronViewArrangementService } from '../../browser/viewArrangementService.js';
import { AREA_IDS, mergeViewGroupInto, ViewArrangement } from '../../common/viewArrangement.js';

const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const ViewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

/**
 * Runs the arrangement service against the real `ViewDescriptorService`, as
 * work modes do when they save the user's placement and later put it back.
 */
describe('PositronViewArrangementService round trip', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.build();

	const registered: { container: ViewContainer; views: IViewDescriptor[] }[] = [];

	function registerContainer(name: string, location: ViewContainerLocation, viewNames: string[]): { container: ViewContainer; views: IViewDescriptor[] } {
		const container = ViewContainersRegistry.registerViewContainer({
			id: `roundTrip-${name}-${generateUuid()}`,
			title: localize2('test', 'Test'),
			// The pane container is never created in this test.
			// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
			ctorDescriptor: new SyncDescriptor(<any>{}),
		}, location);
		const views = viewNames.map(viewName => ({ id: `roundTrip-${viewName}-${generateUuid()}`, ctorDescriptor: null!, name: localize2('test', 'Test'), canMoveView: true }));
		ViewsRegistry.registerViews(views, container);
		const entry = { container, views };
		registered.push(entry);
		return entry;
	}

	afterEach(() => {
		for (const { container, views } of registered.splice(0)) {
			ViewsRegistry.deregisterViews(views, container);
			ViewContainersRegistry.deregisterViewContainer(container);
		}
	});

	function createServices() {
		const viewDescriptorService = ctx.disposables.add(ctx.instantiationService.createInstance(ViewDescriptorService));
		ctx.instantiationService.stub(IViewDescriptorService, viewDescriptorService);
		ctx.instantiationService.stub(IViewsService, { getActiveViewPaneContainerWithId: () => null });
		return { viewDescriptorService, arrangementService: ctx.instantiationService.createInstance(PositronViewArrangementService) };
	}

	/** Keeps only the test's own view groups, so groups other modules register do not matter. */
	function ownGroups(arrangement: ViewArrangement, ownViews: string[]) {
		return Object.fromEntries(AREA_IDS.map(area => [area, arrangement.areas[area].filter(group => group.views.some(view => ownViews.includes(view)))]));
	}

	it('puts back moved views, a view group the user made, view order, and hidden tabs', async () => {
		const sidebar = registerContainer('sidebar', ViewContainerLocation.Sidebar, ['first', 'second', 'third']);
		const panelA = registerContainer('panelA', ViewContainerLocation.Panel, ['a']);
		const panelB = registerContainer('panelB', ViewContainerLocation.Panel, ['b']);
		const ownViews = [...sidebar.views, ...panelA.views, ...panelB.views].map(view => view.id);
		const { viewDescriptorService, arrangementService } = createServices();

		// The user's own placement: a view dragged to the panel makes a new
		// view group, a view group moved to the right column, a view moved
		// up, and a hidden panel tab.
		viewDescriptorService.moveViewToLocation(sidebar.views[2], ViewContainerLocation.Panel);
		viewDescriptorService.moveViewContainerToLocation(panelB.container, ViewContainerLocation.AuxiliaryBar);
		viewDescriptorService.getViewContainerModel(sidebar.container).move(sidebar.views[1].id, sidebar.views[0].id);
		const userMade = viewDescriptorService.getViewContainerByViewId(sidebar.views[2].id)!;
		ctx.get(IStorageService).store('workbench.panel.pinnedPanels', JSON.stringify([{ id: userMade.id, pinned: true }, { id: panelA.container.id, pinned: false }]), StorageScope.PROFILE, StorageTarget.USER);

		const saved = arrangementService.capture();
		expect(ownGroups(saved, ownViews)).toEqual({
			sidebar: [{ containerId: sidebar.container.id, views: [sidebar.views[1].id, sidebar.views[0].id], hidden: false }],
			panel: [
				{ containerId: undefined, views: [sidebar.views[2].id], hidden: false },
				{ containerId: panelA.container.id, views: [panelA.views[0].id], hidden: true },
			],
			auxiliarybar: [{ containerId: panelB.container.id, views: [panelB.views[0].id], hidden: false }],
		});

		// A mode puts everything in its own place and shows every tab.
		await arrangementService.apply({
			version: 1,
			areas: {
				sidebar: [{ containerId: sidebar.container.id, views: sidebar.views.map(view => view.id), hidden: false }],
				panel: [
					{ containerId: panelA.container.id, views: [panelA.views[0].id], hidden: false },
					{ containerId: panelB.container.id, views: [panelB.views[0].id], hidden: false },
				],
				auxiliarybar: [],
			},
		});
		expect(viewDescriptorService.getViewContainerByViewId(sidebar.views[2].id)).toBe(sidebar.container);
		expect(arrangementService.capture().areas.panel.find(group => group.containerId === panelA.container.id)?.hidden).toBe(false);

		// Turning work modes off puts the saved placement back.
		await arrangementService.apply(saved);
		expect(ownGroups(arrangementService.capture(), ownViews)).toEqual(ownGroups(saved, ownViews));
	});

	it('puts the views of a view group that was folded into another back in that group, last', async () => {
		const session = registerContainer('session', ViewContainerLocation.AuxiliaryBar, ['variables', 'connections']);
		const plots = registerContainer('plots', ViewContainerLocation.AuxiliaryBar, ['plotsView']);
		const ownViews = [...session.views, ...plots.views].map(view => view.id);
		const { viewDescriptorService, arrangementService } = createServices();
		viewDescriptorService.getViewContainerModel(session.container).move(session.views[1].id, session.views[0].id);

		// Work modes save the plots view inside the session view group,
		// because that is where it registers with the setting off.
		const saved = mergeViewGroupInto(arrangementService.capture(), plots.container.id, session.container.id);

		// With the setting off the plots view registers into the session view group.
		ViewsRegistry.moveViews(plots.views, session.container);
		await arrangementService.apply(saved);

		expect(ownGroups(arrangementService.capture(), ownViews)).toEqual({
			sidebar: [],
			panel: [],
			auxiliarybar: [{ containerId: session.container.id, views: [session.views[1].id, session.views[0].id, plots.views[0].id], hidden: false }],
		});
	});
});
