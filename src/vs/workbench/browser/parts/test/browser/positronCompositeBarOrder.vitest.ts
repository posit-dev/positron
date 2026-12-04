/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ViewContainerLocation } from '../../../../common/views.js';
import { Parts } from '../../../../services/layout/browser/layoutService.js';
import { CompositeBar } from '../../compositeBar.js';
import { PaneCompositeBar } from '../../paneCompositeBar.js';
import { getCompositeBarEntries, setCompositeBarOrder } from '../../positronCompositeBarOrder.js';
import { ActivitybarPart } from '../../activitybar/activitybarPart.js';
import { AuxiliaryBarPart } from '../../auxiliarybar/auxiliaryBarPart.js';

const SIDEBAR_KEY = 'workbench.activity.pinnedViewlets2';
const RIGHT_COLUMN_KEY = 'workbench.auxiliarybar.pinnedPanels';

describe('composite bar order helper', () => {
	const disposables = ensureNoLeakedDisposables();
	let storage: InMemoryStorageService;

	beforeEach(() => {
		storage = disposables.add(new InMemoryStorageService());
	});

	afterEach(() => {
		PaneCompositeBar.compositeBarByPart.clear();
	});

	function fakeBar(ids: string[]) {
		const setOrder = vi.fn();
		const bar = stubInterface<CompositeBar>({
			setOrder,
			getCompositeBarItems: () => ids.map(id => ({ id, name: id, pinned: true, visible: true, order: undefined })),
		});
		return { bar, setOrder };
	}

	it.each([
		[ViewContainerLocation.Sidebar, ActivitybarPart.pinnedViewContainersKey],
		[ViewContainerLocation.AuxiliaryBar, AuxiliaryBarPart.pinnedViewsKey],
	])('writes area %s to the key its part reads at startup', (location, key) => {
		storage.store(key, JSON.stringify([{ id: 'a', pinned: true }, { id: 'b', pinned: true }]), StorageScope.PROFILE, StorageTarget.USER);
		setCompositeBarOrder(storage, location, [{ id: 'b' }]);
		expect(JSON.parse(storage.get(key, StorageScope.PROFILE)!).map((item: { id: string }) => item.id)).toEqual(['b', 'a']);
	});

	it('writes the order to storage for an area with no bar, keeping pin state', () => {
		storage.store(RIGHT_COLUMN_KEY, JSON.stringify([{ id: 'a', pinned: true }, { id: 'b', pinned: false }, { id: 'c', pinned: true }]), StorageScope.PROFILE, StorageTarget.USER);

		setCompositeBarOrder(storage, ViewContainerLocation.AuxiliaryBar, [{ id: 'c' }, { id: 'b' }]);

		expect(JSON.parse(storage.get(RIGHT_COLUMN_KEY, StorageScope.PROFILE)!)).toEqual([
			{ id: 'c', pinned: true },
			{ id: 'b', pinned: false },
			{ id: 'a', pinned: true },
		]);
		expect(getCompositeBarEntries(storage, ViewContainerLocation.AuxiliaryBar).map(entry => entry.id)).toEqual(['c', 'b', 'a']);
	});

	it('adds view groups missing from storage, such as one the user made again', () => {
		storage.store(RIGHT_COLUMN_KEY, JSON.stringify([{ id: 'a', pinned: true }]), StorageScope.PROFILE, StorageTarget.USER);

		setCompositeBarOrder(storage, ViewContainerLocation.AuxiliaryBar, [{ id: 'new', pinned: false }, { id: 'a' }]);

		expect(JSON.parse(storage.get(RIGHT_COLUMN_KEY, StorageScope.PROFILE)!)).toEqual([
			{ id: 'new', pinned: false, visible: true },
			{ id: 'a', pinned: true },
		]);
	});

	it('sets the order on the activity bar and the side bar\'s own bar, and reads it from the first', () => {
		const activityBar = fakeBar(['x', 'y']);
		const sidebarBar = fakeBar(['y', 'x']);
		PaneCompositeBar.compositeBarByPart.set(Parts.ACTIVITYBAR_PART, activityBar.bar);
		PaneCompositeBar.compositeBarByPart.set(Parts.SIDEBAR_PART, sidebarBar.bar);

		setCompositeBarOrder(storage, ViewContainerLocation.Sidebar, [{ id: 'y' }, { id: 'x' }]);

		expect(activityBar.setOrder).toHaveBeenCalledWith(['y', 'x']);
		expect(sidebarBar.setOrder).toHaveBeenCalledWith(['y', 'x']);
		expect(getCompositeBarEntries(storage, ViewContainerLocation.Sidebar).map(entry => entry.id)).toEqual(['x', 'y']);
	});

	it('does not write storage when the saved order already matches', () => {
		const saved = JSON.stringify([{ id: 'a', pinned: true }]);
		storage.store(SIDEBAR_KEY, saved, StorageScope.PROFILE, StorageTarget.USER);
		const store = vi.spyOn(storage, 'store');

		setCompositeBarOrder(storage, ViewContainerLocation.Sidebar, [{ id: 'a' }]);

		expect(store).not.toHaveBeenCalled();
	});

	it('hides and shows icons or tabs when an entry says so, in the bars and in storage', () => {
		storage.store(RIGHT_COLUMN_KEY, JSON.stringify([{ id: 'a', pinned: true }, { id: 'b', pinned: false }]), StorageScope.PROFILE, StorageTarget.USER);
		const pinned = new Map([['a', true], ['b', false]]);
		const bar = stubInterface<CompositeBar>({
			setOrder: vi.fn(),
			isPinned: (id: string) => pinned.get(id)!,
			pin: async (id: string) => { pinned.set(id, true); },
			unpin: (id: string) => { pinned.set(id, false); },
		});
		PaneCompositeBar.compositeBarByPart.set(Parts.AUXILIARYBAR_PART, bar);

		setCompositeBarOrder(storage, ViewContainerLocation.AuxiliaryBar, [{ id: 'a', pinned: false }, { id: 'b', pinned: true }]);

		expect(Object.fromEntries(pinned)).toEqual({ a: false, b: true });
		expect(JSON.parse(storage.get(RIGHT_COLUMN_KEY, StorageScope.PROFILE)!)).toEqual([{ id: 'a', pinned: false }, { id: 'b', pinned: true }]);
	});

	it('reads hidden icons or tabs from storage when an area has no bar', () => {
		storage.store(RIGHT_COLUMN_KEY, JSON.stringify([{ id: 'a', pinned: true }, { id: 'b', pinned: false }]), StorageScope.PROFILE, StorageTarget.USER);
		expect(getCompositeBarEntries(storage, ViewContainerLocation.AuxiliaryBar)).toEqual([{ id: 'a', pinned: true }, { id: 'b', pinned: false }]);
	});
});
