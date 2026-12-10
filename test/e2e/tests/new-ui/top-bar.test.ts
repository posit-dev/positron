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

test.describe('New UI: Top Bar', {
	tag: [tags.LAYOUTS]
}, () => {

	test('The title bar and the left column hold the top bar controls', async ({ app, page }) => {
		const titleBar = page.locator('.part.titlebar');
		const sideBar = page.locator('.part.sidebar');

		await test.step('The top action bar is not on screen', async () => {
			await expect(page.locator('[id="workbench.parts.positron-top-action-bar"]')).toBeHidden();
		});

		await test.step('The title bar shows Back, Forward, and the interpreter picker', async () => {
			await expect(titleBar.locator('.positron-title-bar-navigation').getByRole('button')).toHaveCount(2);
			await expect(app.workbench.sessions.sessionPicker).toBeVisible();
		});

		await test.step('The left column shows the folder name above the view rows', async () => {
			// Which folder is open depends on the tests that ran before this one.
			await expect(sideBar.locator('.positron-new-ui-folder-name')).toHaveText(/\S/);
			await expect(sideBar.locator('.positron-new-ui-folder-name')).not.toHaveText('No Folder Opened');
		});

		await test.step('The Command Palette button opens the palette, and Escape returns focus to it', async () => {
			const button = sideBar.getByRole('button', { name: 'Command Palette' });
			await button.click();
			await expect(page.locator('.quick-input-widget')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(page.locator('.quick-input-widget')).toBeHidden();
			await expect(button).toBeFocused();
		});

		await test.step('The interpreter picker opens the session quick pick', async () => {
			await app.workbench.sessions.sessionPicker.click();
			await expect(page.locator('.quick-input-widget')).toBeVisible();
			await page.keyboard.press('Escape');
		});

		await page.screenshot({ path: join(process.env.NEW_UI_SHOTS ?? 'test-results', 'top-bar.png') });
	});
});
