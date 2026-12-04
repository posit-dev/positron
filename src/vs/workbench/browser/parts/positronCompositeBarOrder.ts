/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { ViewContainerLocation } from '../../common/views.js';
import { Parts } from '../../services/layout/browser/layoutService.js';
import { PaneCompositeBar } from './paneCompositeBar.js';
import { reorderCompositeBarItems } from './positronCompositeBarReorder.js';

/**
 * The storage keys each area's composite bar reads its pin state and order
 * from at startup. Copied from `ActivitybarPart`, `PanelPart`, and
 * `AuxiliaryBarPart`, which this file does not import to stay small.
 */
const PINNED_KEY_BY_LOCATION: Record<ViewContainerLocation, string> = {
	[ViewContainerLocation.Sidebar]: 'workbench.activity.pinnedViewlets2',
	[ViewContainerLocation.Panel]: 'workbench.panel.pinnedPanels',
	[ViewContainerLocation.AuxiliaryBar]: 'workbench.auxiliarybar.pinnedPanels',
};

/**
 * The parts whose composite bars show each area's view groups. The side
 * bar's view groups show in the activity bar, and in the side bar's own bar
 * when the activity bar is at the top or bottom. Both read one storage key.
 */
const PARTS_BY_LOCATION: Record<ViewContainerLocation, readonly Parts[]> = {
	[ViewContainerLocation.Sidebar]: [Parts.ACTIVITYBAR_PART, Parts.SIDEBAR_PART],
	[ViewContainerLocation.Panel]: [Parts.PANEL_PART],
	[ViewContainerLocation.AuxiliaryBar]: [Parts.AUXILIARYBAR_PART],
};

/** The composite bars that exist for an area. */
function barsFor(location: ViewContainerLocation) {
	return PARTS_BY_LOCATION[location]
		.map(part => PaneCompositeBar.compositeBarByPart.get(part))
		.filter(bar => bar !== undefined);
}

/** Reads the saved pin state list for an area. Returns an empty list for a bad value. */
function readPinned(storageService: IStorageService, location: ViewContainerLocation): { id: string }[] {
	try {
		const parsed = JSON.parse(storageService.get(PINNED_KEY_BY_LOCATION[location], StorageScope.PROFILE, '[]'));
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

/** The ids in an area's icon or tab order, as its composite bar shows them. */
export function getCompositeBarOrder(storageService: IStorageService, location: ViewContainerLocation): string[] {
	const [bar] = barsFor(location);
	if (bar) {
		return bar.getCompositeBarItems().map(item => item.id);
	}
	return readPinned(storageService, location).map(item => item.id);
}

/**
 * Puts an area's view groups in this order, keeping their pin state. It sets
 * the order on each live composite bar, and also writes it to the bars'
 * storage key. A bar that was never drawn does not save, and with the
 * activity bar hidden the side bar may have no bar at all. The storage write
 * covers both: a bar reads the key when it is created.
 */
export function setCompositeBarOrder(storageService: IStorageService, location: ViewContainerLocation, ids: readonly string[]): void {
	for (const bar of barsFor(location)) {
		bar.setOrder(ids);
	}

	const pinned = readPinned(storageService, location);
	const reordered = reorderCompositeBarItems(pinned, ids);
	if (reordered.some((item, index) => item !== pinned[index])) {
		storageService.store(PINNED_KEY_BY_LOCATION[location], JSON.stringify(reordered), StorageScope.PROFILE, StorageTarget.USER);
	}
}
