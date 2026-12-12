/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronOpenViewButton.css';
import { $, addDisposableListener, append, EventType } from '../../../base/browser/dom.js';
import { IAction, Separator, toAction } from '../../../base/common/actions.js';
import { Codicon } from '../../../base/common/codicons.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { localize } from '../../../nls.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { Parts } from '../../services/layout/browser/layoutService.js';
import { PositronViewsListRow } from './positronViewsList.js';

/** The width the button takes from the tab row, in pixels. Keep in sync with positronOpenViewButton.css. */
export const POSITRON_OPEN_VIEW_BUTTON_WIDTH = 30;

/**
 * Says whether a part's tab row gets the Open View button. Only the right column does, only
 * while the New UI is on, and only when its tabs are in the title row.
 * @param newUI Whether the New UI is on.
 * @param partId The part that owns the tab row.
 * @param tabsInTitle Whether the tab row is in the part's title row.
 */
export function positronShowsOpenViewButton(newUI: boolean, partId: string, tabsInTitle: boolean): boolean {
	return newUI && partId === Parts.AUXILIARYBAR_PART && tabsInTitle;
}

/**
 * Builds the menu of the Open View button: one item for each view group, Positron's own first,
 * then a separator and the ones from extensions. An item is checked when its view group has an
 * open tab. Picking an item opens its view group, or shows it when it is open already. It never
 * closes one.
 * @param rows The view groups, in list order.
 * @param openIds The ids of the view groups with an open tab.
 * @param open Opens a view group and focuses it.
 */
export function positronOpenViewMenuActions(rows: readonly PositronViewsListRow[], openIds: readonly string[], open: (id: string) => void): IAction[] {
	const item = (row: PositronViewsListRow) => toAction({
		id: row.id,
		label: row.title,
		checked: openIds.includes(row.id),
		run: () => open(row.id),
	});
	const builtIn = rows.filter(row => row.builtIn).map(item);
	const fromExtensions = rows.filter(row => !row.builtIn).map(item);
	return builtIn.length && fromExtensions.length ? [...builtIn, new Separator(), ...fromExtensions] : [...builtIn, ...fromExtensions];
}

/**
 * Adds the Open View button after a tab row. It opens a menu of the part's view groups.
 *
 * The button goes next to the tab row, not into it, because every item of a tab row is a tab.
 * When the menu closes without a pick, keyboard focus returns to the button.
 * @param container The element that holds the tab row. The button is added at its end.
 * @param getActions Builds the menu's items.
 */
export function addPositronOpenViewButton(
	container: HTMLElement,
	getActions: () => IAction[],
	contextMenuService: IContextMenuService,
	hoverService: IHoverService,
): IDisposable {
	const disposables = new DisposableStore();
	const label = localize('positron.newUI.openView', "Open View");
	const button = append(container, $<HTMLButtonElement>(`button.positron-open-view-button${ThemeIcon.asCSSSelector(Codicon.add)}`));
	button.type = 'button';
	button.setAttribute('aria-label', label);
	button.setAttribute('aria-haspopup', 'menu');
	button.setAttribute('aria-expanded', 'false');
	disposables.add(hoverService.setupDelayedHover(button, { content: label }));
	disposables.add(addDisposableListener(button, EventType.CLICK, () => {
		button.setAttribute('aria-expanded', 'true');
		contextMenuService.showContextMenu({
			getAnchor: () => button,
			getActions,
			onHide: () => button.setAttribute('aria-expanded', 'false'),
		});
	}));
	disposables.add(toDisposable(() => button.remove()));
	return disposables;
}
