/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, ViewContainerLocation } from '../../../common/views.js';
import { isNewUIEnabled } from './newUIStartup.js';
import { newUIViewContainerLocation } from './newUIViewGroups.js';

/**
 * While the New UI is on, the window keeps its own copy of the layout state
 * under these names, so it never reads or writes the user's copy. Turning
 * the New UI off brings the user's layout back as they left it.
 */
const NEW_UI_PREFIX = 'workbench.positronNewUI.';

/** The New UI name for one of the user's layout storage keys. */
export function newUIStorageKey(key: string): string {
	return NEW_UI_PREFIX + key.replace(/^workbench\./, '');
}

/**
 * The storage key this window uses for one of the user's layout keys, such as
 * a part's tab row or a view group's saved view sizes: the New UI name while
 * the New UI is on, otherwise the key itself.
 */
export function windowStorageKey(key: string): string {
	return isNewUIEnabled() ? newUIStorageKey(key) : key;
}

/**
 * The layout model values that the New UI keeps its own copy of, by their
 * name in the model. The others, such as the panel's height, are shared.
 * `auxiliaryBar.empty` decides whether a new window opens the right column,
 * and the New UI's right column holds different tabs.
 */
const NEW_UI_LAYOUT_KEYS: ReadonlySet<string> = new Set([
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
	'auxiliaryBar.empty',
	'zenMode.active',
	'zenMode.exitInfo',
]);

/**
 * The right column's width the first time the New UI is on, in pixels. It
 * fits the Session, Plots, and Console tabs next to Console's toolbar.
 */
const NEW_UI_RIGHT_COLUMN_WIDTH = 460;

/**
 * The right column's width the first time the New UI is on: 460 pixels, or
 * 45% of the window on a narrow window.
 *
 * @param windowWidth The width of the window's main container, in pixels.
 */
export function getNewUIRightColumnStartingWidth(windowWidth: number): number {
	return Math.min(NEW_UI_RIGHT_COLUMN_WIDTH, Math.round(windowWidth * 0.45));
}

/**
 * The storage key the layout model uses for one of its values in this window.
 *
 * @param prefix The model's own prefix for its keys.
 * @param name The value's name in the model.
 */
export function layoutStorageKey(prefix: string, name: string): string {
	return isNewUIEnabled() && NEW_UI_LAYOUT_KEYS.has(name) ? newUIStorageKey(prefix + name) : prefix + name;
}

/** A view group in the right column, as the starting order needs it. */
export interface StartingOrderEntry {
	readonly id: string;
	/** Whether the view group registered into the bottom panel. */
	readonly fromPanel: boolean;
	/** Whether the view group registered into the side bar. */
	readonly fromSideBar?: boolean;
	readonly order?: number;
}

/**
 * The right column's tab order the first time the New UI is on: its own
 * view groups by `order`, then the ones that registered into the bottom panel
 * by `order`, then the ones that registered into the side bar by `order`. The
 * `order` numbers of the three areas overlap, so sorting all of them together
 * would mix them.
 */
export function buildRightColumnStartingOrder(entries: readonly StartingOrderEntry[]): string[] {
	const byOrder = (a: StartingOrderEntry, b: StartingOrderEntry) => (a.order ?? Number.MAX_VALUE) - (b.order ?? Number.MAX_VALUE);
	return [
		...entries.filter(entry => !entry.fromPanel && !entry.fromSideBar).sort(byOrder),
		...entries.filter(entry => entry.fromPanel).sort(byOrder),
		...entries.filter(entry => entry.fromSideBar).sort(byOrder),
	].map(entry => entry.id);
}

/**
 * The right column's starting tab order, built from the view groups
 * registered now. With the New UI on, every view group that registers into
 * the bottom panel shows in the right column, and so do a few side bar view
 * groups.
 */
export function getRightColumnStartingOrder(): string[] {
	const registry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
	const entries: StartingOrderEntry[] = [];
	for (const container of registry.all) {
		const location = registry.getViewContainerLocation(container);
		if (location !== undefined && newUIViewContainerLocation(true, container.id, location) === ViewContainerLocation.AuxiliaryBar) {
			entries.push({ id: container.id, fromPanel: location === ViewContainerLocation.Panel, fromSideBar: location === ViewContainerLocation.Sidebar, order: container.order });
		}
	}
	return buildRightColumnStartingOrder(entries);
}
