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

	test('A view group that is not open yet joins the last focused group, and its content fills the group', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.pickFromViewsMenu('Files');
		await rightColumn.expectGroups([['Help', 'Console', 'Files']]);
		await rightColumn.expectActiveTab('Files');

		// toBeVisible passes for a row clipped by a zero-height parent, so check the row is on screen.
		await expect(rightColumn.column.getByRole('treeitem').first()).toBeInViewport();
	});

	test('Run and Debug shows its start button and configuration picker on one line in the group header', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.pickFromViewsMenu('Run and Debug');
		await rightColumn.expectActiveTab('Run and Debug');

		const startControl = rightColumn.column.locator('.start-debug-action-item');
		const startButton = startControl.locator('.codicon-debug-start');
		const picker = startControl.locator('.configuration');
		await expect(startButton).toBeVisible();
		await expect(picker).toBeVisible();
		const [buttonBox, pickerBox] = [await startButton.boundingBox(), await picker.boundingBox()];
		// On one line, the picker starts to the right of the button and their middles line up.
		expect(pickerBox!.x).toBeGreaterThanOrEqual(buttonBox!.x + buttonBox!.width - 1);
		expect(Math.abs((pickerBox!.y + pickerBox!.height / 2) - (buttonBox!.y + buttonBox!.height / 2))).toBeLessThanOrEqual(2);
	});

	test('Two groups show their content at once, one below the other', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.openViewGroup('Plots');
		await rightColumn.splitGroup('down');
		await rightColumn.expectGroups([['Help', 'Console'], ['Plots']]);

		await expect(rightColumn.groupBodyOf('Console')).toBeVisible();
		await expect(rightColumn.groupBodyOf('Plots')).toBeVisible();
		const consoleBox = await rightColumn.groupBodyOf('Console').boundingBox();
		const plotsBox = await rightColumn.groupBodyOf('Plots').boundingBox();
		expect(plotsBox!.y).toBeGreaterThan(consoleBox!.y);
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

	test('With Modern UI on, the tabs use the connected Modern UI tab style', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.openViewGroup('Plots');
		await rightColumn.splitGroup('down');
		await rightColumn.expectGroups([['Help', 'Console'], ['Plots']]);
		await rightColumn.tab('Console').click();

		await test.step('The shown tab of each group is drawn as active', async () => {
			await expect(app.code.driver.currentPage.locator('.monaco-workbench.modern-ui-connected-editor-tabs')).toHaveCount(1);
			await expect(rightColumn.tab('Console')).toHaveClass(/\bactive\b/);
			await expect(rightColumn.tab('Help')).not.toHaveClass(/\bactive\b/);
			await expect(rightColumn.tab('Plots')).toHaveClass(/\bactive\b/);
		});

		await test.step('Only the group used last is the active group', async () => {
			const activeGroups = app.code.driver.currentPage.locator('.positron-rc-group.modern-ui-editor-tab-group-active');
			await expect(activeGroups).toHaveCount(1);
			await expect(activeGroups.locator('.positron-rc-tab[aria-label="Console"]')).toHaveCount(1);
		});

		await test.step('The tab shape is painted behind the label', async () => {
			const fill = rightColumn.tab('Console').locator('.modern-ui-editor-tab-fill');
			await expect(fill).toHaveCount(1);
			await expect(fill).toHaveCSS('position', 'absolute');
		});
	});

	test('Closing the last tab of a group removes the group', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.openViewGroup('Plots');
		await rightColumn.splitGroup('down');
		await rightColumn.expectGroups([['Help', 'Console'], ['Plots']]);
		await rightColumn.closeTab('Plots');
		await rightColumn.expectGroups([['Help', 'Console']]);
	});

	test('Dragging a tab to the bottom edge of a group makes a new group there', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		// A toast over the bottom of the column would take the drop.
		await app.workbench.toasts.closeAll();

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
