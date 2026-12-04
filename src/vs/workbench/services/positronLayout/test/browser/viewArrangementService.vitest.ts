/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IViewContainerModel, IViewDescriptor, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IViewsService } from '../../../views/common/viewsService.js';
import { PositronViewArrangementService } from '../../browser/viewArrangementService.js';
import { ViewArrangement } from '../../common/viewArrangement.js';

/**
 * An in-memory stand-in for the view descriptor service. It keeps each view
 * group's location and view list, and records every move.
 */
class FakeViewDescriptorService {
	readonly moves: string[] = [];
	private readonly locations = new Map<string, ViewContainerLocation>();
	private readonly defaultLocations = new Map<string, ViewContainerLocation>();
	private readonly viewsByContainer = new Map<string, IViewDescriptor[]>();
	private readonly defaultContainerByView = new Map<string, ViewContainer>();
	private readonly containers: ViewContainer[] = [];
	private generatedCount = 0;

	addContainer(id: string, location: ViewContainerLocation, viewIds: string[], order?: number): void {
		const container = stubInterface<ViewContainer>({ id, order });
		this.containers.push(container);
		this.locations.set(id, location);
		this.defaultLocations.set(id, location);
		const views = viewIds.map(viewId => stubInterface<IViewDescriptor>({ id: viewId }));
		this.viewsByContainer.set(id, views);
		views.forEach(view => this.defaultContainerByView.set(view.id, container));
	}

	get viewContainers(): readonly ViewContainer[] {
		return this.containers;
	}

	getViewContainerById(id: string): ViewContainer | null {
		return this.containers.find(container => container.id === id) ?? null;
	}

	getViewContainerLocation(container: ViewContainer): ViewContainerLocation {
		return this.locations.get(container.id)!;
	}

	getDefaultViewContainerLocation(container: ViewContainer): ViewContainerLocation {
		return this.defaultLocations.get(container.id)!;
	}

	getViewContainersByLocation(location: ViewContainerLocation): ViewContainer[] {
		return this.containers.filter(container => this.locations.get(container.id) === location);
	}

	getViewDescriptorById(viewId: string): IViewDescriptor | null {
		for (const views of this.viewsByContainer.values()) {
			const view = views.find(view => view.id === viewId);
			if (view) {
				return view;
			}
		}
		return null;
	}

	getViewContainerByViewId(viewId: string): ViewContainer | null {
		for (const [containerId, views] of this.viewsByContainer) {
			if (views.some(view => view.id === viewId)) {
				return this.getViewContainerById(containerId);
			}
		}
		return null;
	}

	getDefaultContainerById(viewId: string): ViewContainer | null {
		return this.defaultContainerByView.get(viewId) ?? null;
	}

	getViewContainerModel(container: ViewContainer): IViewContainerModel {
		const views = this.viewsByContainer.get(container.id)!;
		return stubInterface<IViewContainerModel>({
			get allViewDescriptors() {
				return [...views];
			},
			move: (from: string, to: string) => {
				const fromIndex = views.findIndex(view => view.id === from);
				const toIndex = views.findIndex(view => view.id === to);
				const [view] = views.splice(fromIndex, 1);
				views.splice(toIndex, 0, view);
			},
		});
	}

	moveViewContainerToLocation(container: ViewContainer, location: ViewContainerLocation): void {
		this.moves.push(`container ${container.id} -> ${location}`);
		this.locations.set(container.id, location);
	}

	moveViewsToContainer(views: IViewDescriptor[], container: ViewContainer): void {
		this.moves.push(`views ${views.map(view => view.id).join(',')} -> ${container.id}`);
		for (const view of views) {
			this.removeView(view.id);
			this.viewsByContainer.get(container.id)!.push(view);
		}
	}

	moveViewToLocation(view: IViewDescriptor, location: ViewContainerLocation): void {
		const id = `workbench.views.service.generated.${this.generatedCount++}`;
		this.moves.push(`view ${view.id} -> new ${location}`);
		this.removeView(view.id);
		this.containers.push(stubInterface<ViewContainer>({ id, order: undefined }));
		this.locations.set(id, location);
		this.viewsByContainer.set(id, [view]);
	}

	private removeView(viewId: string): void {
		for (const views of this.viewsByContainer.values()) {
			const index = views.findIndex(view => view.id === viewId);
			if (index !== -1) {
				views.splice(index, 1);
			}
		}
	}
}

describe('PositronViewArrangementService', () => {
	let fake: FakeViewDescriptorService;
	const ctx = createLightTestContainer()
		.stub(IViewDescriptorService, new Proxy({}, { get: (_target, key) => Reflect.get(fake, key, fake)?.bind?.(fake) ?? Reflect.get(fake, key, fake) }) as IViewDescriptorService)
		.stub(IViewsService, { getActiveViewPaneContainerWithId: () => null })
		.build();

	beforeEach(() => {
		fake = new FakeViewDescriptorService();
		fake.addContainer('explorer', ViewContainerLocation.Sidebar, ['files', 'outline'], 0);
		fake.addContainer('console', ViewContainerLocation.Panel, ['consoleView'], 1);
		fake.addContainer('terminal', ViewContainerLocation.Panel, ['terminalView'], 2);
		fake.addContainer('session', ViewContainerLocation.AuxiliaryBar, ['variables', 'connections']);
		ctx.instantiationService.stub(IStorageService, ctx.disposables.add(new InMemoryStorageService()));
	});

	function createService(): PositronViewArrangementService {
		return ctx.instantiationService.createInstance(PositronViewArrangementService);
	}

	it('captures the window, ordering each area by the saved bar order', () => {
		ctx.get(IStorageService).store('workbench.panel.pinnedPanels', JSON.stringify([{ id: 'terminal' }, { id: 'console' }]), StorageScope.PROFILE, StorageTarget.USER);

		expect(createService().capture()).toEqual({
			version: 1,
			areas: {
				sidebar: [{ containerId: 'explorer', views: ['files', 'outline'], hidden: false }],
				panel: [{ containerId: 'terminal', views: ['terminalView'], hidden: false }, { containerId: 'console', views: ['consoleView'], hidden: false }],
				auxiliarybar: [{ containerId: 'session', views: ['variables', 'connections'], hidden: false }],
			},
		});
	});

	it('moves view groups, then views, then sets bar order and view order', async () => {
		const target: ViewArrangement = {
			version: 1,
			areas: {
				sidebar: [{ containerId: 'explorer', views: ['outline', 'files'], hidden: false }],
				panel: [],
				auxiliarybar: [
					{ containerId: 'session', views: ['connections', 'variables'], hidden: false },
					{ containerId: 'terminal', views: ['terminalView'], hidden: false },
					{ containerId: 'console', views: ['consoleView'], hidden: false },
				],
			},
		};
		// The live bar lists every view group it holds. Start in the wrong order.
		ctx.get(IStorageService).store('workbench.auxiliarybar.pinnedPanels', JSON.stringify([{ id: 'console' }, { id: 'session' }, { id: 'terminal' }]), StorageScope.PROFILE, StorageTarget.USER);
		const service = createService();

		await service.apply(target);

		expect(fake.moves).toEqual([
			`container terminal -> ${ViewContainerLocation.AuxiliaryBar}`,
			`container console -> ${ViewContainerLocation.AuxiliaryBar}`,
		]);
		expect(service.capture()).toEqual(target);
	});

	it('writes the bar order to storage, keeping pin state', async () => {
		const storage = ctx.get(IStorageService);
		storage.store('workbench.panel.pinnedPanels', JSON.stringify([{ id: 'console', pinned: true }, { id: 'terminal', pinned: false }]), StorageScope.PROFILE, StorageTarget.USER);

		await createService().apply({
			version: 1,
			areas: {
				sidebar: [{ containerId: 'explorer', views: ['files', 'outline'] }],
				panel: [{ containerId: 'terminal', views: ['terminalView'] }, { containerId: 'console', views: ['consoleView'] }],
				auxiliarybar: [{ containerId: 'session', views: ['variables', 'connections'] }],
			},
		});

		expect(JSON.parse(storage.get('workbench.panel.pinnedPanels', StorageScope.PROFILE)!)).toEqual([
			{ id: 'terminal', pinned: false },
			{ id: 'console', pinned: true },
		]);
	});

	it('creates a view group for a user-made group and moves its other views into it', async () => {
		await createService().apply({
			version: 1,
			areas: {
				sidebar: [{ containerId: 'explorer', views: ['files'] }, { views: ['outline', 'variables'] }],
				panel: [{ containerId: 'console', views: ['consoleView'] }, { containerId: 'terminal', views: ['terminalView'] }],
				auxiliarybar: [{ containerId: 'session', views: ['connections'] }],
			},
		});

		expect(fake.moves).toEqual([
			`view outline -> new ${ViewContainerLocation.Sidebar}`,
			'views variables -> workbench.views.service.generated.0',
		]);
	});

	it('captures a user-made view group by its views only', async () => {
		const service = createService();
		await service.apply({
			version: 1,
			areas: {
				sidebar: [{ containerId: 'explorer', views: ['files'] }, { views: ['outline'] }],
				panel: [{ containerId: 'console', views: ['consoleView'] }, { containerId: 'terminal', views: ['terminalView'] }],
				auxiliarybar: [{ containerId: 'session', views: ['variables', 'connections'] }],
			},
		});

		expect(service.capture().areas.sidebar).toEqual([{ containerId: 'explorer', views: ['files'], hidden: false }, { views: ['outline'], hidden: false }]);
	});

	it('captures hidden tabs and hides them again on apply, after a move showed them', async () => {
		const storage = ctx.get(IStorageService);
		storage.store('workbench.panel.pinnedPanels', JSON.stringify([{ id: 'console', pinned: true }, { id: 'terminal', pinned: false }]), StorageScope.PROFILE, StorageTarget.USER);
		const service = createService();
		const before = service.capture();
		expect(before.areas.panel.map(group => group.hidden)).toEqual([false, true]);

		// Moving Terminal out of the panel and back shows its tab as new.
		storage.store('workbench.panel.pinnedPanels', JSON.stringify([{ id: 'console', pinned: true }, { id: 'terminal', pinned: true }]), StorageScope.PROFILE, StorageTarget.USER);
		await service.apply(before);

		expect(JSON.parse(storage.get('workbench.panel.pinnedPanels', StorageScope.PROFILE)!)).toEqual([
			{ id: 'console', pinned: true },
			{ id: 'terminal', pinned: false },
		]);
	});

	it('starts a second apply only after the first finishes', async () => {
		const service = createService();
		const toRightColumn: ViewArrangement = {
			version: 1,
			areas: {
				sidebar: [{ containerId: 'explorer', views: ['files', 'outline'] }],
				panel: [{ containerId: 'terminal', views: ['terminalView'] }],
				auxiliarybar: [{ containerId: 'session', views: ['variables', 'connections'] }, { containerId: 'console', views: ['consoleView'] }],
			},
		};
		const toPanel: ViewArrangement = {
			...toRightColumn,
			areas: { ...toRightColumn.areas, panel: [{ containerId: 'console', views: ['consoleView'] }, { containerId: 'terminal', views: ['terminalView'] }], auxiliarybar: [{ containerId: 'session', views: ['variables', 'connections'] }] },
		};

		await Promise.all([service.apply(toRightColumn), service.apply(toPanel)]);

		expect(fake.moves).toEqual([
			`container console -> ${ViewContainerLocation.AuxiliaryBar}`,
			`container console -> ${ViewContainerLocation.Panel}`,
		]);
	});

	it('stops at a step that throws, and passes the error to the caller', async () => {
		const storage = ctx.get(IStorageService);
		// Step 3 would write this key, since the order differs.
		storage.store('workbench.panel.pinnedPanels', JSON.stringify([{ id: 'terminal' }, { id: 'console' }]), StorageScope.PROFILE, StorageTarget.USER);
		const store = vi.spyOn(storage, 'store');
		fake.moveViewsToContainer = () => { throw new Error('boom'); };

		await expect(createService().apply({
			version: 1,
			areas: {
				sidebar: [{ containerId: 'explorer', views: ['files', 'outline', 'variables'] }],
				panel: [{ containerId: 'console', views: ['consoleView'] }, { containerId: 'terminal', views: ['terminalView'] }],
				auxiliarybar: [{ containerId: 'session', views: ['connections'] }],
			},
		})).rejects.toThrow('boom');
		expect(store).not.toHaveBeenCalled();
	});
});
