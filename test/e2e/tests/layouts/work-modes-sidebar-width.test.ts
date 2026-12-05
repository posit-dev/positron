/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename
});

test.describe('Work Modes: Left Column Width', {
	tag: [tags.LAYOUTS]
}, () => {

	test.afterAll(async function ({ settingsFile }) {
		await settingsFile.append({ 'workbench.experimental.workModes': false });
	});

	test('Turning work modes on and off keeps the user\'s side bar width', async function ({ app, settingsFile }) {
		// Work modes keep their own copy of the side bar width. Widening the
		// left column for the mode list, or resizing it, changes only that copy.
		// The window reloads rather than restarts: a reload saves the layout on
		// the way out and reads the setting again on the way in. It also replaces
		// the page objects, so look them up each time.
		const layouts = () => app.workbench.layouts;
		const sidebarWidth = () => layouts().boundingBoxProperty(layouts().sidebar, 'width');
		const reloadWindow = () => app.workbench.hotKeys.reloadWindow(true);

		await test.step('With work modes off, narrow the side bar', async () => {
			await app.workbench.quickaccess.runCommand('workbench.view.explorer');
			await layouts().resizeSidebar({ x: 200 - await sidebarWidth() });
		});
		const userWidth = await sidebarWidth();
		expect(userWidth).toBeLessThan(260);

		await test.step('Turn work modes on: the left column is at least 260px wide', async () => {
			await settingsFile.append({ 'workbench.experimental.workModes': true });
			await reloadWindow();
			await expect(app.code.driver.currentPage.getByRole('tablist', { name: 'Mode' })).toBeVisible();
			await expect.poll(sidebarWidth).toBeGreaterThanOrEqual(260);
			await layouts().resizeSidebar({ x: 80 });
		});

		await test.step('Turn work modes off: the side bar is back at the user\'s width', async () => {
			await settingsFile.append({ 'workbench.experimental.workModes': false });
			await reloadWindow();
			await app.workbench.quickaccess.runCommand('workbench.view.explorer');
			await expect.poll(async () => Math.abs(await sidebarWidth() - userWidth)).toBeLessThanOrEqual(1);
		});
	});
});
