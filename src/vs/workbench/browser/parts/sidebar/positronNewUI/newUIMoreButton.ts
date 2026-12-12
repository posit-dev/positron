/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { FileAccess } from '../../../../../base/common/network.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { MoreMenuGroups } from '../../../../services/positronNewUI/common/newUIViewRows.js';
import { CustomContextMenuEntry, showCustomContextMenu } from '../../../positronComponents/customContextMenu/customContextMenu.js';
import { CustomContextMenuItem } from '../../../positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../../positronComponents/customContextMenu/customContextMenuSeparator.js';

/** The width of the More menu, in pixels. */
const MORE_MENU_WIDTH = 220;

/** What a menu or a list shows for one view group. */
export interface ViewGroupLabel {
	readonly title: string;
	readonly icon: ThemeIcon | URI | undefined;
	/** The command that opens the view group, when it has one. The menu shows its shortcut. */
	readonly openCommandId?: string;
}

/** A menu item's icon: a codicon name, or the address of an extension's image. */
function menuIcon(icon: ThemeIcon | URI | undefined): { icon: string } | { iconSrc: string } | {} {
	if (ThemeIcon.isThemeIcon(icon)) {
		return { icon: icon.id };
	}
	if (URI.isUri(icon)) {
		return { iconSrc: FileAccess.uriToBrowserUri(icon).toString(true) };
	}
	return {};
}

/**
 * The entries of the More menu: the top row views the user hid, then the
 * other view groups under an Extensions heading, then Edit Sidebar.
 *
 * A top row view runs its own open command, so the menu can show the
 * command's shortcut. The other view groups open through `openContainer`.
 *
 * @param label Gives the title, icon and open command of a view group.
 * @param openContainer Opens a view group in the side bar and focuses it.
 * @param editSidebar Opens Edit Sidebar.
 */
export function moreMenuEntries(
	groups: MoreMenuGroups,
	label: (containerId: string) => ViewGroupLabel,
	openContainer: (containerId: string) => void,
	editSidebar: () => void,
): CustomContextMenuEntry[] {
	const entries: CustomContextMenuEntry[] = [];
	for (const id of groups.core) {
		const { title, icon, openCommandId } = label(id);
		entries.push(new CustomContextMenuItem({
			...menuIcon(icon),
			label: title,
			commandId: openCommandId,
			onSelected: () => {
				if (openCommandId === undefined) {
					openContainer(id);
				}
			},
		}));
	}
	if (groups.others.length > 0) {
		entries.push(new CustomContextMenuSeparator(localize('positron.newUI.moreExtensions', "Extensions")));
		for (const id of groups.others) {
			const { title, icon } = label(id);
			entries.push(new CustomContextMenuItem({ ...menuIcon(icon), label: title, onSelected: () => openContainer(id) }));
		}
	}
	if (entries.length > 0) {
		entries.push(new CustomContextMenuSeparator());
	}
	entries.push(new CustomContextMenuItem({
		icon: 'edit',
		label: localize('positron.newUI.editSidebar', "Edit Sidebar..."),
		onSelected: editSidebar,
	}));
	return entries;
}

/**
 * Opens the More menu beside its row: to the right, or to the left when the right has no room.
 * Escape or a click outside closes it and focus goes back to the row.
 */
export function showMoreMenu(anchor: HTMLElement, entries: CustomContextMenuEntry[]): void {
	showCustomContextMenu({
		anchorElement: anchor,
		anchorMode: 'avoid',
		popupPosition: 'bottom',
		popupAlignment: 'right',
		width: MORE_MENU_WIDTH,
		entries,
	});
}
