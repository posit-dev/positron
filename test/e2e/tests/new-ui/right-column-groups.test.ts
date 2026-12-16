/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename,
	extraSettings: {
		'workbench.experimental.newUI': true,
		'workbench.experimental.modernUI': true,
		// Keeps a macOS keychain prompt from blocking local runs.
		'assistant.enabled': false,
	}
});

test.describe('New UI: Right Column Groups', {
	tag: [tags.LAYOUTS]
}, () => {

	// Each test starts with one group that holds Help and Console, with Console shown.
	test.beforeEach(async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await rightColumn.resetTabs(['Help', 'Console']);
		await rightColumn.joinGroups();
		await rightColumn.expectGroups([['Help', 'Console']]);
	});

	test('A view group that is not open yet opens in a new group below', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.openViewGroup('Plots');
		await rightColumn.expectGroups([['Help', 'Console'], ['Plots']]);

		await test.step('Both groups show their content at once', async () => {
			await expect(rightColumn.groupBodyOf('Console')).toBeVisible();
			await expect(rightColumn.groupBodyOf('Plots')).toBeVisible();
			const consoleBox = await rightColumn.groupBodyOf('Console').boundingBox();
			const plotsBox = await rightColumn.groupBodyOf('Plots').boundingBox();
			expect(plotsBox!.y).toBeGreaterThan(consoleBox!.y);
		});
	});

	test('Split moves the shown tab into a new group, and Join puts it back', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.tab('Console').click();
		await rightColumn.splitGroup('right');
		await rightColumn.expectGroups([['Help'], ['Console']]);

		await test.step('The new group is to the right of the first one', async () => {
			const helpBox = await rightColumn.groupBodyOf('Help').boundingBox();
			const consoleBox = await rightColumn.groupBodyOf('Console').boundingBox();
			expect(consoleBox!.x).toBeGreaterThan(helpBox!.x);
		});

		await rightColumn.joinGroups();
		await rightColumn.expectGroups([['Help', 'Console']]);
	});

	test('Closing the last tab of a group removes the group', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.openViewGroup('Plots');
		await rightColumn.expectGroups([['Help', 'Console'], ['Plots']]);
		await rightColumn.closeTab('Plots');
		await rightColumn.expectGroups([['Help', 'Console']]);
	});

	test('Dragging a tab to the bottom edge of a group makes a new group there', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.dragAndDrop(rightColumn.tab('Help'), rightColumn.groupBodyOf('Console'), { x: 0.5, y: 0.95 });
		await rightColumn.expectGroups([['Console'], ['Help']]);

		await test.step('Dragging it to the other group\'s tab row moves it back', async () => {
			await rightColumn.dragAndDrop(rightColumn.tab('Help'), rightColumn.tab('Console'), { x: 0.9, y: 0.5 });
			await rightColumn.expectGroups([['Console', 'Help']]);
		});
	});

	test('An editor tab dropped on a group\'s right edge comes back in a new group there', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		const editorArea = page.locator('.part.editor .editor-group-container').first();

		await rightColumn.dragAndDrop(rightColumn.tab('Help'), editorArea);
		await expect(rightColumn.editorTab('Help')).toHaveAttribute('aria-selected', 'true');
		await rightColumn.expectGroups([['Console']]);

		await rightColumn.dragAndDrop(rightColumn.editorTab('Help'), rightColumn.groupBodyOf('Console'), { x: 0.95, y: 0.5 });
		await expect(rightColumn.editorTab('Help')).toHaveCount(0);
		await rightColumn.expectGroups([['Console'], ['Help']]);
		const consoleBox = await rightColumn.groupBodyOf('Console').boundingBox();
		const helpBox = await rightColumn.groupBodyOf('Help').boundingBox();
		expect(helpBox!.x).toBeGreaterThan(consoleBox!.x);
	});

	test('Groups and their tabs come back after a reload', async ({ app, hotKeys }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.tab('Console').click();
		await rightColumn.splitGroup('down');
		await rightColumn.expectGroups([['Help'], ['Console']]);

		await hotKeys.reloadWindow(true);
		await rightColumn.expectGroups([['Help'], ['Console']]);
	});
});
