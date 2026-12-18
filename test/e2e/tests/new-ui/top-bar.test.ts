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

	test('The title bar holds the top bar controls', async ({ app, page }) => {
		const titleBar = page.locator('.part.titlebar');
		const sideBar = page.locator('.part.sidebar');

		await test.step('The top action bar is not on screen', async () => {
			await expect(page.locator('[id="workbench.parts.positron-top-action-bar"]')).toBeHidden();
		});

		await test.step('The title bar shows the side bar toggle, then Back and Forward, and no interpreter picker, because sessions are in the left column', async () => {
			await expect(titleBar.locator('.positron-title-bar-left').getByRole('button')).toHaveCount(3);
			await expect(titleBar.locator('.positron-title-bar-left').getByRole('button').first()).toHaveAttribute('aria-label', /^Toggle Primary Side Bar/);
			await expect(titleBar.locator('.positron-title-bar-navigation').getByRole('button')).toHaveCount(2);
			await expect(app.workbench.sessions.sessionPicker).toHaveCount(0);
		});

		await test.step('The layout buttons on the right have no primary side bar toggle', async () => {
			await expect(titleBar.locator('.titlebar-right').getByRole('button', { name: /Toggle Primary Side Bar/ })).toHaveCount(0);
		});

		await test.step('The side bar toggle hides and shows the side bar from the keyboard, and focus stays on it', async () => {
			const toggle = titleBar.getByRole('button', { name: /Toggle Primary Side Bar/ });
			await toggle.focus();
			await page.keyboard.press('Enter');
			await expect(sideBar).toBeHidden();
			await expect(toggle).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(sideBar).toBeVisible();
			await expect(toggle).toBeFocused();
		});

		await test.step('The Command Palette button is in the middle of the title bar, not the left column, opens the palette, and Escape returns focus to it', async () => {
			await expect(sideBar.getByRole('button', { name: 'Command Palette' })).toHaveCount(0);
			const button = titleBar.locator('.titlebar-center').getByRole('button', { name: /Command Palette/ });
			await button.click();
			await expect(page.locator('.quick-input-widget')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(page.locator('.quick-input-widget')).toBeHidden();
			await expect(button).toBeFocused();
		});

		await page.screenshot({ path: join(process.env.NEW_UI_SHOTS ?? 'test-results', 'top-bar.png') });
	});
});
