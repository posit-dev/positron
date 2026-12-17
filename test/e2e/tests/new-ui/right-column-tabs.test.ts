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
		'workbench.experimental.modernUI': true,
		// Keeps a macOS keychain prompt from blocking local runs.
		'assistant.enabled': false,
	}
});

const BUILT_IN_VIEW_GROUPS = ['Files', 'Search', 'Source Control', 'Session', 'Help', 'Plots', 'Viewer', 'Data Connections', 'History', 'Outline', 'Timeline', 'Console', 'Terminal', 'Problems', 'Output', 'Debug Console', 'Ports', 'Run and Debug', 'Packages', 'Testing'];

test.describe('New UI: Right Column Tabs', {
	tag: [tags.LAYOUTS]
}, () => {

	// The tab row is Help, Console, with Console active. The row has room for about three tabs
	// at the test window's size, so no test opens more than that.
	test.beforeEach(async ({ app }) => {
		await app.workbench.newUIRightColumn.resetTabs(['Help', 'Console']);
	});

	test('Close button closes the active tab and the neighboring tab takes over', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		// Console is last in the row, so the tab before it takes over.
		await rightColumn.closeTab('Console');
		await rightColumn.expectOpenTabs(['Help']);
		await rightColumn.expectActiveTab('Help');

		// Help is first in the row, so the tab after it takes over.
		await rightColumn.openViewGroup('Console');
		await rightColumn.tab('Help').click();
		await rightColumn.expectActiveTab('Help');
		await rightColumn.closeTab('Help');
		await rightColumn.expectOpenTabs(['Console']);
		await rightColumn.expectActiveTab('Console');
	});

	test('Keyboard closes tabs and moves focus to what takes over', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await test.step('Delete on the focused tab closes it', async () => {
			await rightColumn.tab('Console').focus();
			await page.keyboard.press('Delete');
			await rightColumn.expectOpenTabs(['Help']);
			await rightColumn.expectActiveTab('Help');
			await expect(rightColumn.tab('Help')).toBeFocused();
		});

		await test.step('Tab reaches the close button and Enter closes the last tab', async () => {
			await page.keyboard.press('Tab');
			await expect(rightColumn.closeButton('Help')).toBeFocused();
			await page.keyboard.press('Enter');
			await rightColumn.expectViewsListShown();
			await expect(rightColumn.viewsListRows.first()).toBeFocused();
		});
	});

	test('Views list shows with no open tab and opens a view group', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.closeAllTabs();
		await rightColumn.expectViewsListShown();

		await test.step('The list has a row for each built-in view group, in the Views menu groups', async () => {
			for (const heading of ['Project', 'Run Code', 'Data and Results', 'Find and Fix Problems', 'Get Help']) {
				await expect(rightColumn.viewsList.getByRole('heading', { name: heading })).toBeVisible();
			}
			// Ports gets its view after startup, so its place among the rows is not fixed. Extensions
			// add rows of their own, which differ from one machine to the next.
			await expect.poll(async () => await rightColumn.viewsListRows.allTextContents()).toEqual(expect.arrayContaining(BUILT_IN_VIEW_GROUPS));
		});

		await test.step('Arrow keys, Home and End move between rows', async () => {
			await rightColumn.viewsListRows.first().focus();
			await expect(rightColumn.viewsListRow('Files')).toBeFocused();
			await page.keyboard.press('ArrowDown');
			await expect(rightColumn.viewsListRow('Search')).toBeFocused();
			await page.keyboard.press('End');
			await expect(rightColumn.viewsListRows.last()).toBeFocused();
			await page.keyboard.press('ArrowUp');
			await expect(rightColumn.viewsListRows.nth(-2)).toBeFocused();
			await page.keyboard.press('Home');
			await expect(rightColumn.viewsListRow('Files')).toBeFocused();
		});

		await test.step('Enter opens the focused row as a tab', async () => {
			await page.keyboard.press('Enter');
			await rightColumn.expectOpenTabs(['Files']);
			await rightColumn.expectActiveTab('Files');
			await expect(rightColumn.viewsList).toBeHidden();
		});

		await test.step('A click opens a row as a tab', async () => {
			await rightColumn.closeTab('Files');
			await rightColumn.openFromViewsList('Console');
			await rightColumn.expectOpenTabs(['Console']);
		});
	});

	test('Open tabs and the views list come back after a reload', async ({ app, hotKeys }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.tab('Help').click();
		await rightColumn.expectActiveTab('Help');

		await hotKeys.reloadWindow(true);
		await rightColumn.expectOpenTabs(['Help', 'Console']);
		await rightColumn.expectActiveTab('Help');

		await rightColumn.closeAllTabs();
		await hotKeys.reloadWindow(true);
		await rightColumn.expectViewsListShown();
	});

	test('Hiding the column from the views list moves focus to the editor area', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.closeAllTabs();
		await rightColumn.viewsListRows.first().focus();

		await rightColumn.toggleColumn();
		await expect(rightColumn.column).toBeHidden();
		await rightColumn.expectFocusInEditorArea();

		await rightColumn.toggleColumn();
		await expect(rightColumn.column).toBeVisible();
		await rightColumn.expectViewsListShown();
	});

	test('Views menu checks the open tabs, opens a view group, and shows the tab of an open one', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await expect(rightColumn.column.getByRole('button', { name: 'Open View', exact: true })).toHaveCount(0);
		await rightColumn.joinGroups();
		await rightColumn.expectGroups([['Help', 'Console']]);

		await test.step('The menu groups the view groups and checks the ones with an open tab', async () => {
			await rightColumn.viewsButton.click();
			await expect(rightColumn.viewsButton).toHaveAttribute('aria-expanded', 'true');
			await expect(page.getByRole('group', { name: 'Data and Results' }).getByRole('menuitemcheckbox', { name: 'Plots' })).toBeVisible();
			await expect(rightColumn.viewsMenuItem('Help')).toBeChecked();
			await expect(rightColumn.viewsMenuItem('Console')).toBeChecked();
			await expect(rightColumn.viewsMenuItem('Plots')).not.toBeChecked();
			await page.keyboard.press('Escape');
		});

		await test.step('Escape closes the menu and returns focus to the button', async () => {
			await expect(rightColumn.viewsMenuItem('Help')).toBeHidden();
			await expect(rightColumn.viewsButton).toBeFocused();
			await expect(rightColumn.viewsButton).toHaveAttribute('aria-expanded', 'false');
		});

		await test.step('Picking an unchecked view group opens it as a tab in the same group', async () => {
			await rightColumn.pickFromViewsMenu('Plots');
			await rightColumn.expectGroups([['Help', 'Console', 'Plots']]);
			await rightColumn.expectActiveTab('Plots');
		});

		await test.step('Picking a checked view group shows its tab, and keeps it open', async () => {
			await rightColumn.pickFromViewsMenu('Help');
			await rightColumn.expectOpenTabs(['Help', 'Console', 'Plots']);
			await rightColumn.expectActiveTab('Help');
		});

		await test.step('Picking a checked view group with the column hidden shows the column and the tab', async () => {
			await rightColumn.toggleColumn();
			await expect(rightColumn.column).toBeHidden();
			await rightColumn.pickFromViewsMenu('Plots');
			await expect(rightColumn.column).toBeVisible();
			await rightColumn.expectActiveTab('Plots');
		});

		await test.step('The menu still opens with no tab open, and with the column hidden', async () => {
			await rightColumn.closeAllTabs();
			await rightColumn.toggleColumn();
			await expect(rightColumn.column).toBeHidden();
			await rightColumn.pickFromViewsMenu('Help');
			await expect(rightColumn.column).toBeVisible();
			await rightColumn.expectOpenTabs(['Help']);
		});

		await test.step('Show Views Menu opens the menu from the Command Palette', async () => {
			await app.workbench.quickaccess.runCommand('positron.newUI.showViewsMenu');
			await expect(rightColumn.viewsMenuItem('Help')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(rightColumn.viewsMenuItem('Help')).toBeHidden();
		});
	});

	test('Closing a view group\'s only view closes its tab and keeps the column', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await rightColumn.toggleProblemsFromStatusBar();
		await rightColumn.expectOpenTabs(['Help', 'Console', 'Problems']);
		await rightColumn.expectActiveTab('Problems');

		// The second click closes the Problems view, the only view in its group.
		await rightColumn.toggleProblemsFromStatusBar();
		await rightColumn.expectOpenTabs(['Help', 'Console']);
		await rightColumn.expectActiveTab('Console');
		await expect(rightColumn.column).toBeVisible();
	});

	test('A new plot reopens the closed Plots tab and the tab stays', async ({ app, python, executeCode }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		// Plots has no tab at the start.
		await rightColumn.expectOpenTabs(['Help', 'Console']);

		await executeCode('Python', 'import matplotlib.pyplot as plt; plt.plot([1, 2, 3]); plt.show()', { maximizeConsole: false });
		await rightColumn.expectOpenTabs(['Help', 'Plots', 'Console']);
		await rightColumn.tab('Plots').click();
		await app.workbench.plots.waitForCurrentPlot();

		await rightColumn.tab('Console').click();
		await rightColumn.expectActiveTab('Console');
		await rightColumn.expectOpenTabs(['Help', 'Plots', 'Console']);
	});

	test('Outline and Timeline open in the right column and leave Files', async ({ app, openFile }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await test.step('Files opens as a tab that holds only the folder tree', async () => {
			await rightColumn.closeAllTabs();
			await rightColumn.pickFromViewsMenu('Files');
			await rightColumn.expectOpenTabs(['Files']);
			await expect(rightColumn.columnViewHeaders).toHaveCount(1);
			// The header is hidden while Files holds one view, so read its label, not its accessible name.
			await expect(rightColumn.columnViewHeaders).toHaveAttribute('aria-label', /^Explorer Section/);
		});

		await test.step('Outline opens as a tab and shows the outline of the open file', async () => {
			await openFile('README.md');
			await rightColumn.closeAllTabs();
			await rightColumn.openFromViewsList('Outline');
			await expect(rightColumn.column.getByRole('treeitem', { name: /Contents/ })).toBeVisible();
		});

		await test.step('Timeline opens as a tab', async () => {
			await rightColumn.pickFromViewsMenu('Timeline');
			await rightColumn.expectOpenTabs(['Outline', 'Timeline']);
			await rightColumn.expectActiveTab('Timeline');
		});
	});

	test('Starting a debug session opens Run and Debug in the right column', async ({ app, python, openFile }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await openFile(join('workspaces', 'chinook-db-py', 'chinook-sqlite.py'));
		await app.workbench.debug.setBreakpointOnLine(6);
		await app.workbench.debug.startDebugging();

		await rightColumn.expectActiveTab('Run and Debug');
		await expect(rightColumn.column.getByRole('button', { name: 'Call Stack Section' })).toBeVisible();

		await app.workbench.debug.stop();
		await app.workbench.debug.clearBreakpoints();
	});

	test('With labels off, each tab shows its icon once', async ({ app, settings }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await settings.set({ 'workbench.secondarySideBar.showLabels': false });
		try {
			await rightColumn.expectOpenTabs(['Help', 'Console']);
			for (const name of ['Help', 'Console']) {
				// The setting takes a moment to reach the tab row.
				await expect(rightColumn.tab(name)).toHaveClass(/(^| )icon( |$)/);
				// The tab's name hides, and its icon shows once.
				await expect(rightColumn.tab(name).locator('.positron-rc-tab-label')).toHaveCSS('display', 'none');
				await expect(rightColumn.tab(name).locator('.positron-tab-icon')).toHaveCount(1);
			}
		} finally {
			await settings.remove(['workbench.secondarySideBar.showLabels']);
		}
	});
});
