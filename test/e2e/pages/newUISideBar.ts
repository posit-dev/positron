/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator } from '@playwright/test';
import { Code } from '../infra/code';

const SIDE_BAR = '.part.sidebar';
const MENU_ITEM = '.custom-context-menu-item';

/**
 * The primary side bar of the New UI (`workbench.experimental.newUI`): the Command Palette row,
 * the tree of folders and their sessions, and the footer with Setup, Manage, and Accounts.
 */
export class NewUISideBar {

	/** The side bar. */
	get sideBar(): Locator { return this.code.driver.currentPage.locator(SIDE_BAR); }

	/** The row that opens the Command Palette. */
	get commandPaletteRow(): Locator { return this.sideBar.getByRole('button', { name: 'Command Palette' }); }

	/** The tree of folders and their sessions. */
	get folderTree(): Locator { return this.sideBar.getByRole('tree', { name: 'Folders and Sessions' }); }

	/** The row of the folder tree that has keyboard focus. */
	get focusedTreeRow(): Locator { return this.folderTree.locator('.monaco-list-row.focused'); }

	/** The footer row at the bottom of the side bar. */
	get footer(): Locator { return this.sideBar.locator('.positron-new-ui-footer-row'); }

	/** The footer button that opens the Setup menu. */
	get setupButton(): Locator { return this.footer.getByRole('button', { name: 'Setup', exact: true }); }

	/** The items of the menu that is open, in order. */
	get menuItems(): Locator { return this.code.driver.currentPage.locator(MENU_ITEM); }

	constructor(private code: Code) { }

	/**
	 * Locator: An item of the menu that is open.
	 * @param label The item's label.
	 */
	menuItem(label: string): Locator {
		return this.menuItems.filter({ hasText: label });
	}

	/**
	 * Locator: A row of the folder tree.
	 * @param name The row's accessible name, or a pattern for it. A session row's name ends with its state,
	 * and a folded folder's name ends with its running count.
	 */
	treeRow(name: string | RegExp): Locator {
		return this.folderTree.getByRole('treeitem', { name, exact: typeof name === 'string' });
	}

	/**
	 * Action: Move keyboard focus into the folder tree with Focus into Primary Side Bar.
	 */
	async focusFolderTree(): Promise<void> {
		await test.step('Focus the folder tree', async () => {
			await this.code.driver.currentPage.keyboard.press(process.platform === 'darwin' ? 'Meta+0' : 'Control+0');
			await expect(this.folderTree).toBeFocused();
		});
	}

	/**
	 * Action: Open the Setup menu from its footer button.
	 */
	async openSetupMenu(): Promise<void> {
		await test.step('Open the Setup menu', async () => {
			await this.setupButton.click();
			await expect(this.setupButton).toHaveAttribute('aria-expanded', 'true');
		});
	}
}
