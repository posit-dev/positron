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
});
