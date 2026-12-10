/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction, toAction } from '../../../../../base/common/actions.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { moreMenuContainerIds } from '../../../../services/positronNewUI/common/newUIViewRows.js';

/** The parts of the view descriptor service the More menu reads. */
export interface IMoreMenuViewSource {
	getViewContainersByLocation(location: ViewContainerLocation): readonly { readonly id: string }[];
	getViewContainerById(id: string): { readonly id: string } | null;
	getViewContainerModel(container: { readonly id: string }): { readonly title: string; readonly activeViewDescriptors: readonly unknown[] };
}

/**
 * The items in the More menu: one per side bar view group that has views to
 * show and no row of its own. The menu reads the view groups each time it
 * opens. A hidden activity bar never builds its tab bar, so the part's list of
 * visible groups is always empty and cannot be used here.
 *
 * @param openContainer Opens a view group in the side bar and focuses it.
 */
export function moreMenuActions(viewDescriptorService: IMoreMenuViewSource, openContainer: (id: string) => void): IAction[] {
	const containers = viewDescriptorService.getViewContainersByLocation(ViewContainerLocation.Sidebar).map(container => ({
		id: container.id,
		hasViews: viewDescriptorService.getViewContainerModel(container).activeViewDescriptors.length > 0,
	}));
	const actions = moreMenuContainerIds(containers).map(id => {
		const container = viewDescriptorService.getViewContainerById(id);
		const title = container ? viewDescriptorService.getViewContainerModel(container).title : id;
		return toAction({ id, label: title, run: () => openContainer(id) });
	});
	if (actions.length === 0) {
		return [toAction({ id: 'positron.newUI.moreEmpty', label: localize('positron.newUI.moreEmpty', "No Other Views"), enabled: false, run: () => { } })];
	}
	return actions;
}

/** Opens the More menu under its button. Escape or a click outside closes it and focus goes back to the button. */
export function showMoreMenu(
	anchor: HTMLElement,
	contextMenuService: IContextMenuService,
	viewDescriptorService: IViewDescriptorService,
	openContainer: (id: string) => void,
): void {
	contextMenuService.showContextMenu({
		getAnchor: () => anchor,
		getActions: () => moreMenuActions(viewDescriptorService, openContainer),
	});
}
