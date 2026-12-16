/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { SetupRowDefinition } from '../../../../services/positronNewUI/common/newUISetup.js';
import { CustomContextMenuEntry, showCustomContextMenu } from '../../../positronComponents/customContextMenu/customContextMenu.js';
import { CustomContextMenuItem } from '../../../positronComponents/customContextMenu/customContextMenuItem.js';

/** The width of the Setup menu, in pixels. */
const SETUP_MENU_WIDTH = 200;

/**
 * The items of the Setup menu, one per Setup row, in the rows' order.
 * @param openRow Opens what a row stands for.
 */
export function setupMenuEntries(rows: readonly SetupRowDefinition[], openRow: (row: SetupRowDefinition) => void): CustomContextMenuEntry[] {
	return rows.map(row => new CustomContextMenuItem({
		icon: row.icon.id,
		label: row.label.value,
		onSelected: () => openRow(row),
	}));
}

/**
 * Opens the Setup menu above its button. Escape or a click outside closes it
 * and focus goes back to the button.
 * @param onClose Runs when the menu closes, with or without a pick.
 */
export function showSetupMenu(
	anchor: HTMLElement,
	rows: readonly SetupRowDefinition[],
	openRow: (row: SetupRowDefinition) => void,
	onClose: () => void,
): void {
	showCustomContextMenu({
		anchorElement: anchor,
		popupPosition: 'top',
		popupAlignment: 'left',
		width: SETUP_MENU_WIDTH,
		entries: setupMenuEntries(rows, openRow),
		onClose,
	});
}
