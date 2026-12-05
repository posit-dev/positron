/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, ViewContainerLocation } from '../../../common/views.js';
import { isWorkModesEnabled } from './workModesStartup.js';

/**
 * While work modes are on, the window keeps its own copy of the layout state
 * under these names, so it never reads or writes the user's copy. Turning
 * work modes off brings the user's layout back as they left it.
 */
const WORK_MODES_PREFIX = 'workbench.positronWorkModes.';

/** The work modes name for one of the user's layout storage keys. */
export function workModesStorageKey(key: string): string {
	return WORK_MODES_PREFIX + key.replace(/^workbench\./, '');
}

/**
 * The storage key a part's tab row uses in this window: the work modes name
 * while work modes are on, otherwise the key itself.
 */
export function compositeBarStorageKey(key: string): string {
	return isWorkModesEnabled() ? workModesStorageKey(key) : key;
}

/**
 * The layout model values that work modes keep their own copy of, by their
 * name in the model. The others, such as the panel's height, are shared.
 */
export const WORK_MODES_LAYOUT_KEYS: ReadonlySet<string> = new Set([
	'sideBar.hidden',
	'sideBar.size',
	'panel.hidden',
	'panel.wasLastMaximized',
	'editor.hidden',
	'auxiliaryBar.hidden',
	'auxiliaryBar.size',
	'auxiliaryBar.wasLastMaximized',
	'auxiliaryBar.lastNonMaximizedSize',
	'auxiliaryBar.lastNonMaximizedVisibility',
]);

/**
 * The right column's width the first time work modes are on, in pixels. It
 * fits the Session, Plots, and Console tabs next to Console's toolbar.
 */
export const WORK_MODES_RIGHT_COLUMN_WIDTH = 460;

/**
 * The storage key the layout model uses for one of its values in this window.
 *
 * @param prefix The model's own prefix for its keys.
 * @param name The value's name in the model.
 */
export function layoutStorageKey(prefix: string, name: string): string {
	return isWorkModesEnabled() && WORK_MODES_LAYOUT_KEYS.has(name) ? workModesStorageKey(prefix + name) : prefix + name;
}

/** A view group in the right column, as the starting order needs it. */
export interface StartingOrderEntry {
	readonly id: string;
	/** Whether the view group registered into the bottom panel. */
	readonly fromPanel: boolean;
	readonly order?: number;
}

/**
 * The right column's tab order the first time work modes are on: its own
 * view groups by `order`, then the ones that registered into the bottom panel
 * by `order`. Panel and right column `order` numbers overlap, so sorting all
 * of them together would mix the two.
 */
export function buildRightColumnStartingOrder(entries: readonly StartingOrderEntry[]): string[] {
	const byOrder = (a: StartingOrderEntry, b: StartingOrderEntry) => (a.order ?? Number.MAX_VALUE) - (b.order ?? Number.MAX_VALUE);
	return [
		...entries.filter(entry => !entry.fromPanel).sort(byOrder),
		...entries.filter(entry => entry.fromPanel).sort(byOrder),
	].map(entry => entry.id);
}

/**
 * The right column's starting tab order, built from the view groups
 * registered now. With work modes on, every view group that registers into
 * the bottom panel shows in the right column.
 */
export function getRightColumnStartingOrder(): string[] {
	const registry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
	const entries: StartingOrderEntry[] = [];
	for (const container of registry.all) {
		const location = registry.getViewContainerLocation(container);
		if (location === ViewContainerLocation.AuxiliaryBar || location === ViewContainerLocation.Panel) {
			entries.push({ id: container.id, fromPanel: location === ViewContainerLocation.Panel, order: container.order });
		}
	}
	return buildRightColumnStartingOrder(entries);
}
