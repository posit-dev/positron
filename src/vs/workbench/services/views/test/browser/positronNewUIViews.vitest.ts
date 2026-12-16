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
import { ViewDescriptorService } from '../../browser/viewDescriptorService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setNewUIEnabled } from '../../../positronNewUI/common/newUIStartup.js';
import { newUIStorageKey } from '../../../positronNewUI/common/newUIStorageKeys.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';

const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const ViewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
const VIEWS_CUSTOMIZATIONS = 'views.customizations';

describe('ViewDescriptorService with the New UI', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.build();

	let sidebarContainer: ViewContainer;
	let panelContainer: ViewContainer;
	let view: IViewDescriptor;

	function registerContainer(location: ViewContainerLocation): ViewContainer {
		return ViewContainersRegistry.registerViewContainer({
			id: `testNewUI-${generateUuid()}`,
			title: localize2('test', 'Test'),
			// The pane container is never created in this test.
			// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
			ctorDescriptor: new SyncDescriptor(<any>{}),
		}, location);
	}

	beforeEach(() => {
		sidebarContainer = registerContainer(ViewContainerLocation.Sidebar);
		panelContainer = registerContainer(ViewContainerLocation.Panel);
		view = { id: `testNewUIView-${generateUuid()}`, ctorDescriptor: null!, name: localize2('test', 'Test'), canMoveView: true };
		ViewsRegistry.registerViews([view], sidebarContainer);
	});

	afterEach(() => {
		setNewUIEnabled(false);
		ViewsRegistry.deregisterViews([view], sidebarContainer);
		ViewContainersRegistry.deregisterViewContainer(sidebarContainer);
		if (ViewContainersRegistry.get(panelContainer.id)) {
			ViewContainersRegistry.deregisterViewContainer(panelContainer);
		}
	});

	function createService(newUI: boolean): ViewDescriptorService {
		setNewUIEnabled(newUI);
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

	describe('with the New UI off, as on main', () => {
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

		it('saves badge states to the user\'s value, and writes no New UI key', () => {
			const service = createService(false);
			service.setViewContainerBadgeEnablementState(panelContainer.id, false);

			expect({
				userBadges: JSON.parse(storage().get(VIEWS_CUSTOMIZATIONS, StorageScope.PROFILE)!).viewContainerBadgeEnablementStates,
				newUIValue: storage().get(newUIStorageKey(VIEWS_CUSTOMIZATIONS), StorageScope.PROFILE),
			}).toEqual({ userBadges: { [panelContainer.id]: false }, newUIValue: undefined });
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

	describe('the right column\'s default tab', () => {
		let defaults: ViewContainer[];

		/** A default view group with a low order, so it sorts before the real ones. */
		function registerDefault(name: string, location: ViewContainerLocation, order: number): ViewContainer {
			const container = ViewContainersRegistry.registerViewContainer({
				id: `testNewUIDefault-${name}-${generateUuid()}`,
				title: localize2('test', 'Test'),
				order,
				// The pane container is never created in this test.
				// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
				ctorDescriptor: new SyncDescriptor(<any>{}),
			}, location, { isDefault: true });
			defaults.push(container);
			return container;
		}

		beforeEach(() => {
			defaults = [];
		});

		afterEach(() => {
			defaults.forEach(container => ViewContainersRegistry.deregisterViewContainer(container));
		});

		it('new window opens on Console', () => {
			const rightColumnOwn = registerDefault('session', ViewContainerLocation.AuxiliaryBar, -100);
			registerDefault('terminal', ViewContainerLocation.Panel, -99);
			const console = registerDefault('console', ViewContainerLocation.Panel, -100);

			const windowOff = createService(false);
			const off = windowOff.getDefaultViewContainer(ViewContainerLocation.AuxiliaryBar)?.id;
			windowOff.dispose();
			const on = createService(true).getDefaultViewContainer(ViewContainerLocation.AuxiliaryBar)?.id;

			expect({ off, on }).toEqual({ off: rightColumnOwn.id, on: console.id });
		});

		it('the side bar has a default view group only with the setting off', () => {
			const files = registerDefault('files', ViewContainerLocation.Sidebar, -100);

			const windowOff = createService(false);
			const off = windowOff.getDefaultViewContainer(ViewContainerLocation.Sidebar)?.id;
			windowOff.dispose();
			const on = createService(true).getDefaultViewContainer(ViewContainerLocation.Sidebar)?.id;

			expect({ off, on }).toEqual({ off: files.id, on: undefined });
		});
	});

	describe('with the New UI on', () => {
		it('shows a side bar view group in the right column', () => {
			const service = createService(true);

			expect({
				location: service.getViewContainerLocation(sidebarContainer),
				inRightColumn: service.getViewContainersByLocation(ViewContainerLocation.AuxiliaryBar).includes(sidebarContainer),
				inSideBar: service.getViewContainersByLocation(ViewContainerLocation.Sidebar).includes(sidebarContainer),
			}).toEqual({ location: ViewContainerLocation.AuxiliaryBar, inRightColumn: true, inSideBar: false });
		});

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

		it('keeps badge states under a New UI key across a reload, and nothing else', () => {
			const stored = storeUserPlacement();
			const firstWindow = createService(true);
			tryMoves(firstWindow);
			firstWindow.setViewContainerBadgeEnablementState(panelContainer.id, false);
			firstWindow.dispose();

			const reloaded = createService(true);

			expect({
				badgesEnabled: reloaded.getViewContainerBadgeEnablementState(panelContainer.id),
				newUIValue: JSON.parse(storage().get(newUIStorageKey(VIEWS_CUSTOMIZATIONS), StorageScope.PROFILE)!),
				userValue: storage().get(VIEWS_CUSTOMIZATIONS, StorageScope.PROFILE),
			}).toEqual({
				badgesEnabled: false,
				newUIValue: { viewContainerBadgeEnablementStates: { [panelContainer.id]: false } },
				userValue: stored,
			});
		});

		it('leaves the user\'s placement as it was for the next window with the New UI off', () => {
			const stored = storeUserPlacement();
			const windowOn = createService(true);
			tryMoves(windowOn);
			windowOn.dispose();

			const windowOff = createService(false);

			expect(storage().get(VIEWS_CUSTOMIZATIONS, StorageScope.PROFILE)).toBe(stored);
			expect(placement(windowOff)).toEqual({ containerLocation: ViewContainerLocation.Sidebar, viewContainer: panelContainer.id });
		});
	});

	it('ignores the New UI in the sessions window', () => {
		const environment = ctx.get(IWorkbenchEnvironmentService);
		ctx.instantiationService.stub(IWorkbenchEnvironmentService, Object.create(environment, { isSessionsWindow: { value: true } }));
		try {
			const service = createService(true);
			expect(service.getDefaultViewContainerLocation(panelContainer)).toBe(ViewContainerLocation.Panel);
		} finally {
			ctx.instantiationService.stub(IWorkbenchEnvironmentService, environment);
		}
	});

	/** Saves a size for the view, then says which keys hold the view group's state. */
	function viewGroupStateKeys(newUI: boolean): { user: boolean; newUI: boolean } {
		const service = createService(newUI);
		const stateKey = `${sidebarContainer.id}.state`;
		storage().remove(stateKey, StorageScope.WORKSPACE);
		storage().remove(newUIStorageKey(stateKey), StorageScope.WORKSPACE);
		service.getViewContainerModel(sidebarContainer).setSizes([{ id: view.id, size: 123 }]);
		return {
			user: storage().get(stateKey, StorageScope.WORKSPACE) !== undefined,
			newUI: storage().get(newUIStorageKey(stateKey), StorageScope.WORKSPACE) !== undefined,
		};
	}

	test('with the New UI on, a view group saves its view sizes under a New UI key', () => {
		expect(viewGroupStateKeys(true)).toEqual({ user: false, newUI: true });
	});

	test('with the New UI off, a view group saves its view sizes under its own key, as on main', () => {
		expect(viewGroupStateKeys(false)).toEqual({ user: true, newUI: false });
	});

	/** Creates the view group's pane container, then says which key it read its visible view count from. */
	function visibleViewCountKey(newUI: boolean): string | undefined {
		ctx.instantiationService.stub(IViewDescriptorService, createService(newUI));
		const getNumber = vi.spyOn(storage(), 'getNumber');
		try {
			ctx.disposables.add(ctx.instantiationService.createInstance(ViewPaneContainer, sidebarContainer.id, { mergeViewWithContainerWhenSingleView: false }));
			return getNumber.mock.calls.map(call => call[0]).find(key => key.endsWith('.numberOfVisibleViews'));
		} finally {
			getNumber.mockRestore();
		}
	}

	test('with the New UI on, a view group keeps its visible view count under a New UI key', () => {
		expect(visibleViewCountKey(true)).toBe(newUIStorageKey(`${sidebarContainer.id}.numberOfVisibleViews`));
	});

	test('with the New UI off, a view group keeps its visible view count under its own key, as on main', () => {
		expect(visibleViewCountKey(false)).toBe(`${sidebarContainer.id}.numberOfVisibleViews`);
	});
});
