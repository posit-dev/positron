/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize2 } from '../../../../../nls.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPaneComposite } from '../../../../common/panecomposite.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { Parts } from '../../../../services/layout/browser/layoutService.js';
import { ViewDescriptorService } from '../../../../services/views/browser/viewDescriptorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IPaneCompositePart } from '../../paneCompositePart.js';
import { IPaneCompositeBarOptions, PaneCompositeBar } from '../../paneCompositeBar.js';

const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const PINNED_KEY = 'test.positronDefaultOrder.pinned';

/**
 * The right column's tab row starts from a default order when it has no
 * saved state, as it does the first time the New UI is on.
 */
describe('PaneCompositeBar positronDefaultOrder', () => {
	const extensionsRegistered = new Emitter<void>();
	let whenRegistered: Promise<boolean>;
	let resolveRegistered: () => void;
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IExtensionService, {
			whenInstalledExtensionsRegistered: () => whenRegistered,
			onDidRegisterExtensions: extensionsRegistered.event,
			onDidChangeExtensions: Event.None,
		})
		.stub(IViewsService, { getActiveViewPaneContainerWithId: () => null })
		.stub(IActivityService, { getViewContainerActivities: () => [], onDidChangeActivity: Event.None })
		.build();

	let containers: ViewContainer[];

	beforeEach(() => {
		whenRegistered = new Promise<boolean>(resolve => resolveRegistered = () => resolve(true));
		containers = ['a', 'b', 'c'].map((name, index) => ViewContainersRegistry.registerViewContainer({
			id: `defaultOrder-${name}-${generateUuid()}`,
			title: localize2('test', 'Test'),
			order: index,
			// The pane container is never created in this test.
			// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
			ctorDescriptor: new SyncDescriptor(<any>{}),
		}, ViewContainerLocation.AuxiliaryBar));
		ctx.instantiationService.stub(IViewDescriptorService, ctx.disposables.add(ctx.instantiationService.createInstance(ViewDescriptorService)));
	});

	afterEach(() => {
		containers.forEach(container => ViewContainersRegistry.deregisterViewContainer(container));
		ctx.get(IStorageService).remove(PINNED_KEY, StorageScope.PROFILE);
	});

	function ids(): string[] {
		return [...containers].map(container => container.id);
	}

	async function createBar(defaultOrder?: () => string[], closableTabs?: boolean): Promise<PaneCompositeBar> {
		const options: IPaneCompositeBarOptions = {
			partContainerClass: 'test',
			pinnedViewContainersKey: PINNED_KEY,
			placeholderViewContainersKey: 'test.positronDefaultOrder.placeholder',
			viewContainersWorkspaceStateKey: 'test.positronDefaultOrder.workspaceState',
			icon: false,
			iconSize: 16,
			recomputeSizes: false,
			orientation: ActionsOrientation.HORIZONTAL,
			compositeSize: 0,
			overflowActionSize: 0,
			activityHoverOptions: { position: () => 0 },
			fillExtraContextMenuActions: () => { },
			colors: () => ({}),
			positronDefaultOrder: defaultOrder,
			positronClosableTabs: closableTabs,
		};
		const part = stubInterface<IPaneCompositePart>({
			onDidPaneCompositeOpen: Event.None as Event<IPaneComposite>,
			onDidPaneCompositeClose: Event.None as Event<IPaneComposite>,
			getActivePaneComposite: () => undefined,
		});
		const bar = ctx.disposables.add(ctx.instantiationService.createInstance(PaneCompositeBar, ViewContainerLocation.AuxiliaryBar, options, Parts.AUXILIARYBAR_PART, part));
		resolveRegistered();
		await whenRegistered;
		await Promise.resolve();
		return bar;
	}

	function savedOrder(): string[] {
		const value = ctx.get(IStorageService).get(PINNED_KEY, StorageScope.PROFILE);
		return value ? (JSON.parse(value) as { id: string }[]).map(item => item.id).filter(id => ids().includes(id)) : [];
	}

	function shownOrder(bar: PaneCompositeBar): string[] {
		return bar.getPinnedPaneCompositeIds().filter(id => ids().includes(id));
	}

	it('applies the default order when the tab row has no saved state, and saves it', async () => {
		const [a, b, c] = ids();
		const bar = await createBar(() => [c, a, b]);

		expect({ shown: shownOrder(bar), saved: savedOrder() }).toEqual({ shown: [c, a, b], saved: [c, a, b] });
	});

	it('keeps the saved order when there is one', async () => {
		const [a, b, c] = ids();
		ctx.get(IStorageService).store(PINNED_KEY, JSON.stringify([b, c, a].map(id => ({ id, pinned: true, visible: true }))), StorageScope.PROFILE, StorageTarget.USER);
		const bar = await createBar(() => [c, a, b]);

		expect(shownOrder(bar)).toEqual([b, c, a]);
	});

	it('applies the default order again after a profile switch to a profile with no saved state', async () => {
		const [a, b, c] = ids();
		ctx.get(IStorageService).store(PINNED_KEY, JSON.stringify([b, c, a].map(id => ({ id, pinned: true, visible: true }))), StorageScope.PROFILE, StorageTarget.USER);
		const bar = await createBar(() => [c, a, b]);

		ctx.get(IStorageService).remove(PINNED_KEY, StorageScope.PROFILE);

		expect({ shown: shownOrder(bar), saved: savedOrder() }).toEqual({ shown: [c, a, b], saved: [c, a, b] });
	});

	it('changes nothing without a default order, as on main', async () => {
		const [a, b, c] = ids();
		const bar = await createBar();

		expect(shownOrder(bar)).toEqual([a, b, c]);
	});

	describe('with closable tabs, as in the right column with the New UI on', () => {
		it('first start has no tabs, and still saves the default order', async () => {
			const [a, b, c] = ids();
			const bar = await createBar(() => [c, a, b], true);

			expect({ tabs: shownOrder(bar), saved: savedOrder() }).toEqual({ tabs: [], saved: [c, a, b] });
		});

		it('restores the tabs the user left open', async () => {
			const [a, b, c] = ids();
			ctx.get(IStorageService).store(PINNED_KEY, JSON.stringify([b, c, a].map(id => ({ id, pinned: id !== c, visible: true }))), StorageScope.PROFILE, StorageTarget.USER);
			const bar = await createBar(() => [c, a, b], true);

			expect(shownOrder(bar)).toEqual([b, a]);
		});

		it('keeps the newer tabs when its own earlier save arrives late', async () => {
			const [a, b, c] = ids();
			const storage = ctx.get(IStorageService);
			const saved = (pinned: string[]) => JSON.stringify([a, b, c].map(id => ({ id, pinned: pinned.includes(id), visible: true })));
			storage.store(PINNED_KEY, saved([a, b]), StorageScope.PROFILE, StorageTarget.USER);
			const bar = await createBar(undefined, true);
			// The tab row saves its state only once it is drawn.
			const parent = document.createElement('div');
			document.body.appendChild(parent);
			ctx.disposables.add({ dispose: () => parent.remove() });
			bar.create(parent);
			bar.layout(500, 30);
			// Two quick changes: close a, then close b.
			const close = (id: string) => bar.getContextMenuActions().find(action => action.id === id)?.run();
			close(a);
			const firstSave = storage.get(PINNED_KEY, StorageScope.PROFILE)!;
			close(b);
			const secondSave = storage.get(PINNED_KEY, StorageScope.PROFILE)!;

			// The main process reports the first save back after the second was made.
			storage.store(PINNED_KEY, firstSave, StorageScope.PROFILE, StorageTarget.USER);

			expect({ differ: firstSave !== secondSave, tabs: shownOrder(bar), restored: storage.get(PINNED_KEY, StorageScope.PROFILE) === secondSave })
				.toEqual({ differ: true, tabs: [], restored: true });
		});

		it('takes a change that another window saved', async () => {
			const [a, b, c] = ids();
			const storage = ctx.get(IStorageService);
			storage.store(PINNED_KEY, JSON.stringify([a, b, c].map(id => ({ id, pinned: id === a, visible: true }))), StorageScope.PROFILE, StorageTarget.USER);
			const bar = await createBar(undefined, true);

			storage.store(PINNED_KEY, JSON.stringify([a, b, c].map(id => ({ id, pinned: id !== a, visible: true }))), StorageScope.PROFILE, StorageTarget.USER);

			expect(shownOrder(bar)).toEqual([b, c]);
		});

		it('profile switch does not pin tabs', async () => {
			const [a, b, c] = ids();
			ctx.get(IStorageService).store(PINNED_KEY, JSON.stringify([b, c, a].map(id => ({ id, pinned: true, visible: true }))), StorageScope.PROFILE, StorageTarget.USER);
			const bar = await createBar(() => [c, a, b], true);

			ctx.get(IStorageService).remove(PINNED_KEY, StorageScope.PROFILE);

			expect({ tabs: shownOrder(bar), saved: savedOrder() }).toEqual({ tabs: [], saved: [c, a, b] });
		});
	});
});
