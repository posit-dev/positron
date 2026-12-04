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

const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const ViewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
const VIEWS_CUSTOMIZATIONS = 'views.customizations';

describe('ViewDescriptorService move lock with work modes', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.build();

	let sidebarContainer: ViewContainer;
	let panelContainer: ViewContainer;
	let view: IViewDescriptor;

	function registerContainer(location: ViewContainerLocation): ViewContainer {
		return ViewContainersRegistry.registerViewContainer({
			id: `testMoveLock-${generateUuid()}`,
			title: localize2('test', 'Test'),
			// The pane container is never created in this test.
			// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
			ctorDescriptor: new SyncDescriptor(<any>{}),
		}, location);
	}

	beforeEach(() => {
		sidebarContainer = registerContainer(ViewContainerLocation.Sidebar);
		panelContainer = registerContainer(ViewContainerLocation.Panel);
		view = { id: `testMoveLockView-${generateUuid()}`, ctorDescriptor: null!, name: localize2('test', 'Test'), canMoveView: true };
		ViewsRegistry.registerViews([view], sidebarContainer);
	});

	afterEach(() => {
		setWorkModesEnabled(false);
		ViewsRegistry.deregisterViews([view], sidebarContainer);
		ViewContainersRegistry.deregisterViewContainer(sidebarContainer);
		ViewContainersRegistry.deregisterViewContainer(panelContainer);
	});

	function createService(workModes: boolean): ViewDescriptorService {
		setWorkModesEnabled(workModes);
		return ctx.disposables.add(ctx.instantiationService.createInstance(ViewDescriptorService));
	}

	function placement(service: ViewDescriptorService) {
		return {
			containerLocation: service.getViewContainerLocation(panelContainer),
			viewContainer: service.getViewContainerByViewId(view.id)?.id,
		};
	}

	/** Tries all three move methods. */
	function tryMoves(service: ViewDescriptorService): void {
		service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.AuxiliaryBar);
		service.moveViewsToContainer([view], panelContainer);
		service.moveViewToLocation(view, ViewContainerLocation.AuxiliaryBar);
	}

	it('lets views move with work modes off', () => {
		const service = createService(false);
		service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.AuxiliaryBar);
		service.moveViewsToContainer([view], panelContainer);

		expect(service.canMoveViews()).toBe(true);
		expect(placement(service)).toEqual({ containerLocation: ViewContainerLocation.AuxiliaryBar, viewContainer: panelContainer.id });
	});

	it('ignores every move method with work modes on', () => {
		const service = createService(true);
		tryMoves(service);

		expect(service.canMoveViews()).toBe(false);
		expect(placement(service)).toEqual({ containerLocation: ViewContainerLocation.Panel, viewContainer: sidebarContainer.id });
	});

	it('lets moves through inside positronAllowMoves, and locks again after', () => {
		const service = createService(true);
		service.positronAllowMoves(() => {
			service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.AuxiliaryBar);
			service.moveViewsToContainer([view], panelContainer);
		});

		expect(service.canMoveViews()).toBe(false);
		expect(placement(service)).toEqual({ containerLocation: ViewContainerLocation.AuxiliaryBar, viewContainer: panelContainer.id });
	});

	it('locks again after an async callback settles, or after a callback throws', async () => {
		const service = createService(true);
		let resolve!: () => void;
		const done = service.positronAllowMoves(() => new Promise<void>(r => resolve = r));
		expect(service.canMoveViews()).toBe(true);
		resolve();
		await done;
		expect(service.canMoveViews()).toBe(false);

		expect(() => service.positronAllowMoves(() => { throw new Error('boom'); })).toThrow('boom');
		expect(service.canMoveViews()).toBe(false);
	});

	it('makes Reset View Locations do nothing with work modes on', () => {
		const service = createService(true);
		service.positronAllowMoves(() => service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.AuxiliaryBar));

		service.reset();

		expect(placement(service).containerLocation).toBe(ViewContainerLocation.AuxiliaryBar);
	});

	it('ignores placement saved by another window with work modes on', () => {
		const service = createService(true);
		ctx.get(IStorageService).store(VIEWS_CUSTOMIZATIONS, JSON.stringify({
			viewContainerLocations: { [panelContainer.id]: ViewContainerLocation.AuxiliaryBar },
			viewLocations: {},
			viewContainerBadgeEnablementStates: {},
		}), StorageScope.PROFILE, StorageTarget.USER);

		expect(placement(service).containerLocation).toBe(ViewContainerLocation.Panel);
	});

	it('follows placement saved by another window with work modes off', () => {
		const service = createService(false);
		ctx.get(IStorageService).store(VIEWS_CUSTOMIZATIONS, JSON.stringify({
			viewContainerLocations: { [panelContainer.id]: ViewContainerLocation.AuxiliaryBar },
			viewLocations: {},
			viewContainerBadgeEnablementStates: {},
		}), StorageScope.PROFILE, StorageTarget.USER);

		expect(placement(service).containerLocation).toBe(ViewContainerLocation.AuxiliaryBar);
	});

	it.each([
		[true, StorageTarget.MACHINE],
		[false, StorageTarget.USER],
	])('saves placement with work modes %s under target %s, so Settings Sync skips it while on', (workModes, target) => {
		const service = createService(workModes);
		service.positronAllowMoves(() => service.moveViewContainerToLocation(panelContainer, ViewContainerLocation.AuxiliaryBar));

		expect(ctx.get(IStorageService).keys(StorageScope.PROFILE, target)).toContain(VIEWS_CUSTOMIZATIONS);
	});
});
