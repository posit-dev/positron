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
 * the card of view rows with More, and the footer with Setup, Manage, and Accounts.
 */
export class NewUISideBar {

	/** The side bar. */
	get sideBar(): Locator { return this.code.driver.currentPage.locator(SIDE_BAR); }

	/** The row that opens the Command Palette. */
	get commandPaletteRow(): Locator { return this.sideBar.getByRole('button', { name: 'Command Palette' }); }

	/** The footer row at the bottom of the side bar. */
	get footer(): Locator { return this.sideBar.locator('.positron-new-ui-footer-row'); }

	/** The footer button that opens the Setup menu. */
	get setupButton(): Locator { return this.footer.getByRole('button', { name: 'Setup', exact: true }); }

	/** The More row at the end of the card of view rows. */
	get moreRow(): Locator { return this.sideBar.getByRole('button', { name: 'More', exact: true }); }

	/** The Edit Sidebar list of checkboxes, one per view group. */
	get editSidebarList(): Locator { return this.code.driver.currentPage.getByRole('group', { name: 'Show in Sidebar' }); }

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
	 * Locator: A view's row in the card.
	 * @param name The view's name, for example "Files".
	 */
	viewRow(name: string): Locator {
		return this.sideBar.getByRole('tab', { name, exact: true });
	}

	/**
	 * Locator: A view group's checkbox in the Edit Sidebar list.
	 * @param name The view group's name, for example "Files".
	 */
	editSidebarCheckbox(name: string): Locator {
		return this.editSidebarList.getByRole('checkbox', { name, exact: true });
	}

	/**
	 * Action: Open the More menu from the More row.
	 */
	async openMoreMenu(): Promise<void> {
		await test.step('Open the More menu', async () => {
			await this.moreRow.click();
			await expect(this.menuItem('Edit Sidebar...')).toBeVisible();
		});
	}

	/**
	 * Action: Open the Edit Sidebar list from the More menu.
	 */
	async openEditSidebar(): Promise<void> {
		await test.step('Open Edit Sidebar', async () => {
			await this.openMoreMenu();
			await this.menuItem('Edit Sidebar...').click();
			await expect(this.editSidebarList).toBeVisible();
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
