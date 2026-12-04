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
import { getCompositeBarOrder, setCompositeBarOrder } from '../../positronCompositeBarOrder.js';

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

	it('writes the order to storage for an area with no bar, keeping pin state', () => {
		storage.store(RIGHT_COLUMN_KEY, JSON.stringify([{ id: 'a', pinned: true }, { id: 'b', pinned: false }, { id: 'c', pinned: true }]), StorageScope.PROFILE, StorageTarget.USER);

		setCompositeBarOrder(storage, ViewContainerLocation.AuxiliaryBar, ['c', 'b']);

		expect(JSON.parse(storage.get(RIGHT_COLUMN_KEY, StorageScope.PROFILE)!)).toEqual([
			{ id: 'c', pinned: true },
			{ id: 'b', pinned: false },
			{ id: 'a', pinned: true },
		]);
		expect(getCompositeBarOrder(storage, ViewContainerLocation.AuxiliaryBar)).toEqual(['c', 'b', 'a']);
	});

	it('sets the order on the activity bar and the side bar\'s own bar, and reads it from the first', () => {
		const activityBar = fakeBar(['x', 'y']);
		const sidebarBar = fakeBar(['y', 'x']);
		PaneCompositeBar.compositeBarByPart.set(Parts.ACTIVITYBAR_PART, activityBar.bar);
		PaneCompositeBar.compositeBarByPart.set(Parts.SIDEBAR_PART, sidebarBar.bar);

		setCompositeBarOrder(storage, ViewContainerLocation.Sidebar, ['y', 'x']);

		expect(activityBar.setOrder).toHaveBeenCalledWith(['y', 'x']);
		expect(sidebarBar.setOrder).toHaveBeenCalledWith(['y', 'x']);
		expect(getCompositeBarOrder(storage, ViewContainerLocation.Sidebar)).toEqual(['x', 'y']);
	});

	it('does not write storage when the saved order already matches', () => {
		const saved = JSON.stringify([{ id: 'a', pinned: true }]);
		storage.store(SIDEBAR_KEY, saved, StorageScope.PROFILE, StorageTarget.USER);
		const store = vi.spyOn(storage, 'store');

		setCompositeBarOrder(storage, ViewContainerLocation.Sidebar, ['a']);

		expect(store).not.toHaveBeenCalled();
	});
});
