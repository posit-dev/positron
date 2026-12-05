/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../../../platform/registry/common/platform.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize2 } from '../../../../../nls.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptor, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { ViewDescriptorService } from '../../browser/viewDescriptorService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setWorkModesEnabled } from '../../../positronWorkModes/common/workModesStartup.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';

const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const ViewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
const VIEWS_CUSTOMIZATIONS = 'views.customizations';

describe('ViewDescriptorService with work modes', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.build();

	let sidebarContainer: ViewContainer;
	let panelContainer: ViewContainer;
	let view: IViewDescriptor;

	function registerContainer(location: ViewContainerLocation): ViewContainer {
		return ViewContainersRegistry.registerViewContainer({
			id: `testWorkModes-${generateUuid()}`,
			title: localize2('test', 'Test'),
			// The pane container is never created in this test.
			// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
			ctorDescriptor: new SyncDescriptor(<any>{}),
		}, location);
	}

	beforeEach(() => {
		sidebarContainer = registerContainer(ViewContainerLocation.Sidebar);
		panelContainer = registerContainer(ViewContainerLocation.Panel);
		view = { id: `testWorkModesView-${generateUuid()}`, ctorDescriptor: null!, name: localize2('test', 'Test'), canMoveView: true };
		ViewsRegistry.registerViews([view], sidebarContainer);
	});

	afterEach(() => {
		setWorkModesEnabled(false);
		ViewsRegistry.deregisterViews([view], sidebarContainer);
		ViewContainersRegistry.deregisterViewContainer(sidebarContainer);
		if (ViewContainersRegistry.get(panelContainer.id)) {
			ViewContainersRegistry.deregisterViewContainer(panelContainer);
		}
	});

	function createService(workModes: boolean): ViewDescriptorService {
		setWorkModesEnabled(workModes);
		return ctx.disposables.add(ctx.instantiationService.createInstance(ViewDescriptorService));
	}

	function storage(): IStorageService {
		return ctx.get(IStorageService);
	}

	/** A placement of the user's own: the panel view group in the left column, the view in the panel view group. */
	function storeUserPlacement(): string {
		const value = JSON.stringify({
			viewContainerLocations: { [panelContainer.id]: ViewContainerLocation.Sidebar },
			viewLocations: { [view.id]: panelContainer.id },
			viewContainerBadgeEnablementStates: {},
		});
		storage().store(VIEWS_CUSTOMIZATIONS, value, StorageScope.PROFILE, StorageTarget.USER);
		return value;
	}

	function placement(service: ViewDescriptorService) {
		return {
			containerLocation: service.getViewContainerLocation(panelContainer),
			viewContainer: service.getViewContainerByViewId(view.id)?.id,
		};
	}

	/** Tries all three move methods, and Reset View Locations. */
	function tryMoves(service: ViewDescriptorService): void {
		service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.Sidebar);
		service.moveViewsToContainer([view], panelContainer);
		service.moveViewToLocation(view, ViewContainerLocation.Panel);
		service.reset();
	}

	describe('with work modes off, as on main', () => {
		it('reads the user\'s placement and saves moves to it', () => {
			const stored = storeUserPlacement();
			const service = createService(false);
			expect(placement(service)).toEqual({ containerLocation: ViewContainerLocation.Sidebar, viewContainer: panelContainer.id });
			expect(service.getDefaultViewContainerLocation(panelContainer)).toBe(ViewContainerLocation.Panel);

			service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.AuxiliaryBar);

			expect(service.canMoveViews()).toBe(true);
			expect(storage().get(VIEWS_CUSTOMIZATIONS, StorageScope.PROFILE)).not.toBe(stored);
			expect(storage().keys(StorageScope.PROFILE, StorageTarget.USER)).toContain(VIEWS_CUSTOMIZATIONS);
		});

		it('follows placement saved by another window', () => {
			const service = createService(false);
			storeUserPlacement();

			expect(placement(service)).toEqual({ containerLocation: ViewContainerLocation.Sidebar, viewContainer: panelContainer.id });
		});

		it('keeps Reset View Locations working', () => {
			const service = createService(false);
			service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.AuxiliaryBar);

			service.reset();

			expect(placement(service).containerLocation).toBe(ViewContainerLocation.Panel);
		});
	});

	describe('with work modes on', () => {
		it('shows a bottom panel view group in the right column', () => {
			const service = createService(true);

			expect(service.getDefaultViewContainerLocation(panelContainer)).toBe(ViewContainerLocation.AuxiliaryBar);
			expect(service.getViewContainersByLocation(ViewContainerLocation.AuxiliaryBar)).toContain(panelContainer);
			expect(service.getViewContainersByLocation(ViewContainerLocation.Panel)).not.toContain(panelContainer);
			expect(service.getDefaultViewContainer(ViewContainerLocation.Panel)).toBeUndefined();
		});

		it('puts a bottom panel view group registered later in the right column', () => {
			const service = createService(true);
			const late = registerContainer(ViewContainerLocation.Panel);
			try {
				expect(service.getViewContainerLocation(late)).toBe(ViewContainerLocation.AuxiliaryBar);
			} finally {
				ViewContainersRegistry.deregisterViewContainer(late);
			}
		});

		it('reports the right column when a bottom panel view group goes away', () => {
			const service = createService(true);
			const removed: ViewContainerLocation[] = [];
			ctx.disposables.add(service.onDidChangeViewContainers(e => removed.push(...e.removed.filter(r => r.container === panelContainer).map(r => r.location))));

			ViewContainersRegistry.deregisterViewContainer(panelContainer);

			expect(removed).toEqual([ViewContainerLocation.AuxiliaryBar]);
		});

		it('ignores the user\'s placement, and every move', () => {
			storeUserPlacement();
			const service = createService(true);
			tryMoves(service);

			expect(service.canMoveViews()).toBe(false);
			expect(placement(service)).toEqual({ containerLocation: ViewContainerLocation.AuxiliaryBar, viewContainer: sidebarContainer.id });
		});

		it('never writes the user\'s placement, and ignores changes other windows or a profile switch make to it', () => {
			const stored = storeUserPlacement();
			const service = createService(true);
			tryMoves(service);
			service.setViewContainerBadgeEnablementState(panelContainer.id, false);
			expect(storage().get(VIEWS_CUSTOMIZATIONS, StorageScope.PROFILE)).toBe(stored);

			// A profile switch swaps the stored value in place.
			const otherProfile = JSON.stringify({ viewContainerLocations: { [panelContainer.id]: ViewContainerLocation.Panel }, viewLocations: {}, viewContainerBadgeEnablementStates: {} });
			storage().store(VIEWS_CUSTOMIZATIONS, otherProfile, StorageScope.PROFILE, StorageTarget.USER);

			expect(placement(service).containerLocation).toBe(ViewContainerLocation.AuxiliaryBar);
			expect(storage().get(VIEWS_CUSTOMIZATIONS, StorageScope.PROFILE)).toBe(otherProfile);
		});

		it('leaves the user\'s placement as it was for the next window with work modes off', () => {
			const stored = storeUserPlacement();
			const windowOn = createService(true);
			tryMoves(windowOn);
			windowOn.dispose();

			const windowOff = createService(false);

			expect(storage().get(VIEWS_CUSTOMIZATIONS, StorageScope.PROFILE)).toBe(stored);
			expect(placement(windowOff)).toEqual({ containerLocation: ViewContainerLocation.Sidebar, viewContainer: panelContainer.id });
		});
	});

	it('ignores work modes in the sessions window', () => {
		const environment = ctx.get(IWorkbenchEnvironmentService);
		ctx.instantiationService.stub(IWorkbenchEnvironmentService, Object.create(environment, { isSessionsWindow: { value: true } }));
		try {
			const service = createService(true);
			expect(service.getDefaultViewContainerLocation(panelContainer)).toBe(ViewContainerLocation.Panel);
		} finally {
			ctx.instantiationService.stub(IWorkbenchEnvironmentService, environment);
		}
	});
});
