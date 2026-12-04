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

/** One icon or tab in an area's composite bar. */
export interface CompositeBarEntry {
	readonly id: string;
	/** False when the user hid the icon or tab. */
	readonly pinned: boolean;
}

/** Reads the saved pin state list for an area. Returns an empty list for a bad value. */
function readPinned(storageService: IStorageService, location: ViewContainerLocation): { id: string; pinned?: boolean }[] {
	try {
		const parsed = JSON.parse(storageService.get(PINNED_KEY_BY_LOCATION[location], StorageScope.PROFILE, '[]'));
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

/** The icons or tabs of an area, in the order its composite bar shows them. */
export function getCompositeBarEntries(storageService: IStorageService, location: ViewContainerLocation): CompositeBarEntry[] {
	const [bar] = barsFor(location);
	if (bar) {
		return bar.getCompositeBarItems().map(item => ({ id: item.id, pinned: item.pinned }));
	}
	return readPinned(storageService, location).map(item => ({ id: item.id, pinned: item.pinned !== false }));
}

/**
 * Puts an area's view groups in this order. An entry with `pinned` set also
 * shows or hides its icon or tab; the others keep their pin state. It sets
 * the order on each live composite bar, and also writes it to the bars'
 * storage key. A bar that was never drawn does not save, and with the
 * activity bar hidden the side bar may have no bar at all. The storage write
 * covers both: a bar reads the key when it is created. View groups missing
 * from the key are added to it.
 */
export function setCompositeBarOrder(storageService: IStorageService, location: ViewContainerLocation, entries: readonly { id: string; pinned?: boolean }[]): void {
	const ids = entries.map(entry => entry.id);
	const pinnedById = new Map(entries.filter(entry => entry.pinned !== undefined).map(entry => [entry.id, entry.pinned!]));

	for (const bar of barsFor(location)) {
		bar.setOrder(ids);
		for (const [id, pinned] of pinnedById) {
			if (bar.isPinned(id) !== undefined && bar.isPinned(id) !== pinned) {
				if (pinned) {
					bar.pin(id);
				} else {
					bar.unpin(id);
				}
			}
		}
	}

	// A view group the user made gets a new id each time it is made again,
	// so the saved list may not have it yet. A bar saves every view group it
	// holds, so add it as the bar would.
	const saved = readPinned(storageService, location);
	const added = ids.filter(id => !saved.some(item => item.id === id)).map(id => ({ id, pinned: true, visible: true }));
	const reordered = reorderCompositeBarItems([...saved, ...added], ids).map(item => {
		const pinned = pinnedById.get(item.id);
		return pinned === undefined || (item.pinned !== false) === pinned ? item : { ...item, pinned };
	});
	if (reordered.some((item, index) => item !== saved[index])) {
		storageService.store(PINNED_KEY_BY_LOCATION[location], JSON.stringify(reordered), StorageScope.PROFILE, StorageTarget.USER);
	}
}
