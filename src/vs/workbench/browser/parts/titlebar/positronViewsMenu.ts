/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronViewsMenu.css';
import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { PositronReactServices } from '../../../../base/browser/positronReactServices.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { positronHostedViewGroups } from '../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { positronRightColumnGroups } from '../../../services/positronNewUI/browser/newUIRightColumnGroups.js';
import { PositronNewUIEnabledContext } from '../../../services/positronNewUI/common/newUIContextKeys.js';
import { isAIEnabled } from '../../../services/positronNewUI/common/newUISetup.js';
import { groupViewsMenuItems } from '../../../services/positronNewUI/common/newUIViewsMenuGroups.js';
import { CustomContextMenuEntry, showCustomContextMenu } from '../../positronComponents/customContextMenu/customContextMenu.js';
import { CustomContextMenuItem } from '../../positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../positronComponents/customContextMenu/customContextMenuSeparator.js';
import { PositronViewsListRow, positronViewsListRows } from '../positronViewsList.js';

/** The id of the command that opens the Views menu. */
export const SHOW_VIEWS_MENU_COMMAND_ID = 'positron.newUI.showViewsMenu';

/** The main window's Views button, while the title bar shows it. */
let viewsButton: HTMLButtonElement | undefined;

/** How the Views menu reaches the rest of the workbench. */
export interface PositronViewsMenuServices {
	/** Whether the view group has a tab in the right column. */
	isInRightColumn(id: string): boolean;
	/** Whether the view group has an editor tab. */
	isInEditorTab(id: string): boolean;
	/** Closes the view group's right column tab. */
	close(id: string): void;
	/** Opens the view group and focuses it. A view group in an editor tab shows that tab. */
	open(id: string): Promise<unknown>;
	/** Shows an error. */
	showError(error: unknown): void;
}

/**
 * Builds the Views menu: a titled group for each kind of view, and an item for each view group.
 * An item is checked while its view group is open, in the right column or in an editor tab.
 * Picking a view group that has a right column tab closes that tab. Picking any other opens it.
 * @param rows The view groups that have views to show.
 * @param aiEnabled Whether AI features are on.
 * @param services How the menu reaches the rest of the workbench.
 * @param onPicked Called when an item is picked, before its view group opens or closes.
 */
export function positronViewsMenuEntries(rows: readonly PositronViewsListRow[], aiEnabled: boolean, services: PositronViewsMenuServices, onPicked: () => void): CustomContextMenuEntry[] {
	const entries: CustomContextMenuEntry[] = [];
	for (const group of groupViewsMenuItems(rows, aiEnabled)) {
		entries.push(new CustomContextMenuSeparator(group.label));
		for (const row of group.items) {
			const icon = ThemeIcon.isThemeIcon(row.icon) ? { icon: row.icon.id } : row.icon ? { iconSrc: FileAccess.uriToBrowserUri(row.icon).toString(true) } : {};
			entries.push(new CustomContextMenuItem({
				...icon,
				label: row.title,
				checked: services.isInRightColumn(row.id) || services.isInEditorTab(row.id),
				onSelected: () => {
					onPicked();
					if (services.isInRightColumn(row.id)) {
						services.close(row.id);
						return;
					}
					services.open(row.id).catch(error => services.showError(error));
				},
			}));
		}
	}
	return entries;
}

/**
 * Shows the Views menu. From the Views button, the menu hangs below it, and when it closes with no
 * pick, focus returns to the button. With no button, as when the title bar is hidden, the menu
 * opens in the middle of the main window, and focus returns to where it was.
 * @param anchor The Views button, if the title bar shows it.
 */
function showPositronViewsMenu(anchor: HTMLButtonElement | undefined): void {
	const services = PositronReactServices.services;
	const layoutService = services.workbenchLayoutService;
	const rows = positronViewsListRows(services.viewDescriptorService, ViewContainerLocation.AuxiliaryBar);
	let picked = false;
	const menuServices: PositronViewsMenuServices = {
		isInRightColumn: id => positronRightColumnGroups.isGrouped(id),
		isInEditorTab: id => positronHostedViewGroups.isHosted(id),
		close: id => positronRightColumnGroups.host?.close(id),
		open: id => services.viewsService.openViewContainer(id, true),
		showError: error => services.notificationService.error(error instanceof Error ? error : String(error)),
	};
	const container = layoutService.mainContainer;
	const dimension = layoutService.mainContainerDimension;
	showCustomContextMenu({
		anchorElement: anchor ?? container,
		anchorPoint: anchor ? undefined : { clientX: dimension.width / 2, clientY: dimension.height / 3 },
		popupPosition: 'auto',
		popupAlignment: anchor ? 'right' : 'auto',
		entries: positronViewsMenuEntries(rows, isAIEnabled(services.configurationService), menuServices, () => picked = true),
		onClose: () => {
			// In Safari a click does not focus a button, so focus would not come back to it.
			if (!picked && anchor?.isConnected) {
				anchor.focus();
			}
		},
	});
}

/**
 * Adds the Views button to the main window's title bar. It opens the Views menu.
 * @param container The element the button is added to.
 */
export function addPositronViewsButton(container: HTMLElement): IDisposable {
	const disposables = new DisposableStore();
	const label = localize('positron.newUI.views', "Views");
	const button = append(container, $<HTMLButtonElement>('button.positron-title-bar-views-button'));
	button.type = 'button';
	button.setAttribute('aria-haspopup', 'menu');
	button.setAttribute('aria-expanded', 'false');
	append(button, $('span.positron-title-bar-views-label')).textContent = label;
	append(button, $(`span${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true' }));
	disposables.add(addDisposableListener(button, EventType.CLICK, () => showPositronViewsMenu(button)));
	viewsButton = button;
	disposables.add(toDisposable(() => {
		if (viewsButton === button) {
			viewsButton = undefined;
		}
		button.remove();
	}));
	return disposables;
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SHOW_VIEWS_MENU_COMMAND_ID,
			title: localize2('positron.newUI.showViewsMenu', "Show Views Menu"),
			category: Categories.View,
			precondition: PositronNewUIEnabledContext,
			f1: true,
		});
	}

	run(): void {
		// The button is in the main window only, so the menu always opens there.
		showPositronViewsMenu(viewsButton?.isConnected ? viewsButton : undefined);
	}
});
