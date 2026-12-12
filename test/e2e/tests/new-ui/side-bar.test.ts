/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { join } from 'path';
import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename,
	extraSettings: {
		'workbench.experimental.newUI': true,
		// Keeps a macOS keychain prompt from blocking local runs.
		'assistant.enabled': false,
	}
});

test.describe('New UI: Side Bar', {
	tag: [tags.LAYOUTS]
}, () => {

	test('Setup is a footer button whose menu opens the setup pages', async ({ app, page }) => {
		const sideBar = app.workbench.newUISideBar;

		await test.step('The footer holds Setup and no profile name', async () => {
			await expect(sideBar.setupButton).toBeVisible();
			// A badge on Manage or Accounts can add a number, so the check is for the profile's name.
			await expect(sideBar.footer).not.toContainText('Default');
		});

		await test.step('Escape closes the menu and returns focus to Setup', async () => {
			await sideBar.openSetupMenu();
			await expect(sideBar.menuItem('Extensions')).toBeVisible();
			if (process.env.NEW_UI_SHOTS) {
				await page.screenshot({ path: join(process.env.NEW_UI_SHOTS, 'side-bar-setup.png') });
			}
			await page.keyboard.press('Escape');
			await expect(sideBar.menuItems).toHaveCount(0);
			await expect(sideBar.setupButton).toBeFocused();
			await expect(sideBar.setupButton).toHaveAttribute('aria-expanded', 'false');
		});

		await test.step('Extensions in the menu opens the Extensions page in the editor area', async () => {
			await sideBar.openSetupMenu();
			await sideBar.menuItem('Extensions').click();
			await expect(sideBar.menuItems).toHaveCount(0);
			await expect(page.locator('.part.editor .tabs-container').getByRole('tab', { name: /Extensions/ })).toBeVisible();
		});
	});

	test('Edit Sidebar chooses which views get a row in the card', async ({ app, page }) => {
		const sideBar = app.workbench.newUISideBar;
		const shot = async (name: string) => {
			if (process.env.NEW_UI_SHOTS) {
				await page.screenshot({ path: join(process.env.NEW_UI_SHOTS, name) });
			}
		};

		await test.step('Escape closes the More menu and returns focus to More', async () => {
			await expect(sideBar.viewRow('Files')).toBeVisible();
			await sideBar.openMoreMenu();
			await shot('side-bar-more.png');
			await page.keyboard.press('Escape');
			await expect(sideBar.menuItems).toHaveCount(0);
			await expect(sideBar.moreRow).toBeFocused();
		});

		await test.step('Edit Sidebar opens with focus on the first checkbox', async () => {
			await sideBar.openEditSidebar();
			await expect(sideBar.editSidebarCheckbox('Files')).toBeFocused();
			await expect(sideBar.editSidebarCheckbox('Files')).toBeChecked();
			await shot('side-bar-edit.png');
		});

		await test.step('Unchecking Files removes its row and keeps the side bar open', async () => {
			await page.keyboard.press('Space');
			await expect(sideBar.editSidebarCheckbox('Files')).not.toBeChecked();
			await expect(sideBar.viewRow('Files')).toHaveCount(0);
			await expect(sideBar.viewRow('Search')).toBeVisible();
			await expect(sideBar.sideBar).toBeVisible();
			await shot('side-bar-edit-unchecked.png');
		});

		await test.step('Escape closes the list and returns focus to More', async () => {
			await page.keyboard.press('Escape');
			await expect(sideBar.editSidebarList).toHaveCount(0);
			await expect(sideBar.moreRow).toBeFocused();
		});

		await test.step('The hidden view moves into the More menu and opens from it', async () => {
			await sideBar.openMoreMenu();
			await sideBar.menuItem('Files').click();
			await expect(sideBar.viewRow('Files')).toHaveAttribute('aria-selected', 'true');
		});

		await test.step('Checking Files again restores its row', async () => {
			await sideBar.openEditSidebar();
			await sideBar.editSidebarCheckbox('Files').check();
			await page.keyboard.press('Escape');
			await expect(sideBar.viewRow('Files')).toBeVisible();
			await sideBar.openMoreMenu();
			await expect(sideBar.menuItem('Files')).toHaveCount(0);
			await page.keyboard.press('Escape');
		});

		await test.step('A checked extension view gets a row under a line', async () => {
			await sideBar.openEditSidebar();
			await sideBar.editSidebarCheckbox('Posit Publisher').check();
			await page.keyboard.press('Escape');
			await expect(sideBar.viewRow('Posit Publisher')).toBeVisible();
			await shot('side-bar-pinned.png');
			await sideBar.openEditSidebar();
			await sideBar.editSidebarCheckbox('Posit Publisher').uncheck();
			await page.keyboard.press('Escape');
			await expect(sideBar.viewRow('Posit Publisher')).toHaveCount(0);
		});
	});
});
