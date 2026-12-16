/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';
import { waitForAnyNewWindow } from '../../infra/workbench';

test.use({
	suiteId: __filename,
	extraSettings: {
		'workbench.experimental.newUI': true,
		'workbench.experimental.modernUI': true,
		// Keeps a macOS keychain prompt from blocking local runs.
		'assistant.enabled': false,
	}
});

const MOVE_TO_EDITOR_COMMAND = 'positron.newUI.moveViewGroupToEditor';
const SESSION_GROUP_ID = 'workbench.panel.positronSession';
const TERMINAL_GROUP_ID = 'terminal';
const RUN_AND_DEBUG_GROUP_ID = 'workbench.view.debug';
const OUTLINE_GROUP_ID = 'workbench.panel.positronOutlineContainer';
// Each session has its own Variables content, stacked. The ones behind are inert.
const VARIABLES_EMPTY_MESSAGE = '.view-empty-state-message:not([inert] *):text-is("Variables created in your session appear here.")';
const HELP_GROUP_ID = 'workbench.panel.positronHelp';
const PROBLEMS_GROUP_ID = 'workbench.panel.markers';
const PLOTS_GROUP_ID = 'workbench.panel.positronPlotsContainer';

test.describe('New UI: View Groups in Editor Tabs', {
	tag: [tags.LAYOUTS]
}, () => {

	// The right column's tab row is Console, Session, with Session active, and no editor is open.
	test.beforeEach(async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await app.workbench.quickaccess.runCommand('workbench.action.closeAllEditors');
		await rightColumn.closeAllTabs();
		await rightColumn.openFromViewsList('Console');
		await rightColumn.pickFromOpenViewMenu('Session');
		await rightColumn.expectOpenTabs(['Console', 'Session']);
	});

	test('Session moves to an editor tab from its tab menu and back from the editor tab menu', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await test.step('Move to Editor Area closes the right column tab and opens an editor tab', async () => {
			await app.workbench.contextMenu.triggerAndClick({
				menuTrigger: rightColumn.tab('Session'),
				menuTriggerButton: 'right',
				menuItemLabel: 'Move to Editor Area',
			});
			await rightColumn.expectOpenTabs(['Console']);
			await rightColumn.expectActiveTab('Console');
			await expect(rightColumn.editorTab('Session')).toHaveAttribute('aria-selected', 'true');
		});

		await test.step('The editor tab shows the Session content with its view header, and has focus', async () => {
			await expect(rightColumn.viewGroupInEditorTab.getByRole('heading', { name: 'Variables' })).toBeVisible();
			await expect(rightColumn.viewGroupInEditorTab.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
			await expect(rightColumn.viewGroupInEditorTab.locator(':focus')).toHaveCount(1);
		});

		await test.step('With Modern UI on, the view group draws no card of its own inside the editor', async () => {
			await expect(rightColumn.viewGroupInEditorTab).toHaveCSS('border-top-width', '0px');
			await expect(rightColumn.viewGroupInEditorTab).toHaveCSS('margin-left', '0px');
		});

		await test.step('Move View to Right Column closes the editor tab and opens the right column tab', async () => {
			await app.workbench.contextMenu.triggerAndClick({
				menuTrigger: rightColumn.editorTab('Session'),
				menuTriggerButton: 'right',
				menuItemLabel: 'Move View to Right Column',
			});
			await expect(rightColumn.editorTab('Session')).toHaveCount(0);
			await rightColumn.expectOpenTabs(['Console', 'Session']);
			await rightColumn.expectActiveTab('Session');
			await expect(rightColumn.column.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
			await expect(rightColumn.column.locator(':focus')).toHaveCount(1);
		});
	});

	test('Closing the editor tab closes Session, and the Open View menu shows its editor tab again', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, SESSION_GROUP_ID);
		await expect(rightColumn.editorTab('Session')).toBeVisible();

		await test.step('Picking Session from the Open View menu shows its editor tab and adds no right column tab', async () => {
			await rightColumn.pickFromOpenViewMenu('Session');
			await expect(rightColumn.editorTab('Session')).toHaveAttribute('aria-selected', 'true');
			await rightColumn.expectOpenTabs(['Console']);
		});

		await test.step('Closing the editor tab leaves Session closed', async () => {
			await app.workbench.quickaccess.runCommand('workbench.action.closeActiveEditor');
			await expect(rightColumn.editorTab('Session')).toHaveCount(0);
			await rightColumn.expectOpenTabs(['Console']);
			await rightColumn.openViewButton.click();
			await expect(rightColumn.openViewMenuItem('Session')).not.toBeChecked();
			await page.keyboard.press('Escape');
		});
	});

	test('Session moves to an editor tab and back by drag and drop', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		const editorArea = page.locator('.part.editor .editor-group-container').first();

		await test.step('Dropping the Session tab on the editor area opens it in an editor tab', async () => {
			await rightColumn.dragAndDrop(rightColumn.tab('Session'), editorArea);
			await expect(rightColumn.editorTab('Session')).toHaveAttribute('aria-selected', 'true');
			await rightColumn.expectOpenTabs(['Console']);
			await expect(rightColumn.viewGroupInEditorTab.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
		});

		await test.step('Dropping the editor tab on the right column opens Session there', async () => {
			await rightColumn.dragAndDrop(rightColumn.editorTab('Session'), rightColumn.column);
			await expect(rightColumn.editorTab('Session')).toHaveCount(0);
			await rightColumn.expectOpenTabs(['Console', 'Session']);
			await rightColumn.expectActiveTab('Session');
			await expect(rightColumn.column.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
		});
	});

	test('Session moves to an editor tab when its tab is dropped on the editor tab row', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		const editorTabs = page.locator('.part.editor .tabs-container').getByRole('tab');
		await app.workbench.quickaccess.runCommand('workbench.action.files.newUntitledFile');
		await expect(editorTabs).toHaveCount(1);

		await test.step('Dropping on the left half of an editor tab puts Session before it', async () => {
			await rightColumn.dragAndDrop(rightColumn.tab('Session'), editorTabs.first(), { x: 0.2, y: 0.5 });
			await expect(rightColumn.editorTab('Session')).toHaveAttribute('aria-selected', 'true');
			await expect(editorTabs.first()).toHaveAccessibleName(/^Session/);
			await rightColumn.expectOpenTabs(['Console']);
			await expect(rightColumn.viewGroupInEditorTab.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
		});

		await test.step('Dropping on the empty part of the tab row puts Session last', async () => {
			await rightColumn.dragAndDrop(rightColumn.editorTab('Session'), rightColumn.column);
			await rightColumn.expectOpenTabs(['Console', 'Session']);
			await rightColumn.dragAndDrop(rightColumn.tab('Session'), page.locator('.part.editor .tabs-container'), { x: 0.9, y: 0.5 });
			await expect(rightColumn.editorTab('Session')).toHaveAttribute('aria-selected', 'true');
			await expect(editorTabs.last()).toHaveAccessibleName(/^Session/);
			await rightColumn.expectOpenTabs(['Console']);
			// The editor area's drop highlight is gone. It would block every click.
			await expect(page.locator('#monaco-workbench-editor-drop-overlay')).toHaveCount(0);
		});
	});

	test('Console moves to an editor tab by drag and drop, and running code leaves a file in front', async ({ app, page, python, executeCode, openFile }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await test.step('Console moves to an editor tab and shows the output of code', async () => {
			await rightColumn.dragAndDrop(rightColumn.tab('Console'), page.locator('.part.editor .editor-group-container').first());
			await rightColumn.expectOpenTabs(['Session']);
			await expect(rightColumn.editorTab('Console')).toHaveAttribute('aria-selected', 'true');
			await executeCode('Python', 'print("console tab " + str(40 + 2))', { maximizeConsole: false, waitForReady: false });
			await expect(rightColumn.viewGroupInEditorTab.getByText('console tab 42')).toBeVisible();
		});

		await test.step('Running code does not bring the Console tab in front of a file', async () => {
			await openFile('README.md');
			await expect(rightColumn.editorTab('Console')).toHaveAttribute('aria-selected', 'false');
			await executeCode('Python', 'print("behind the file " + str(40 + 3))', { maximizeConsole: false, waitForReady: false });
			await rightColumn.editorTab('Console').click();
			await expect(rightColumn.viewGroupInEditorTab.getByText('behind the file 43')).toBeVisible();
			await rightColumn.expectOpenTabs(['Session']);
		});
	});

	test('Terminal shows its terminal in an editor tab', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await rightColumn.pickFromOpenViewMenu('Terminal');

		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, TERMINAL_GROUP_ID);

		await rightColumn.expectOpenTabs(['Console', 'Session']);
		await expect(rightColumn.viewGroupInEditorTab.locator('.xterm').first()).toBeVisible();
	});

	test('Focus Terminal shows the Terminal editor tab that is behind a file', async ({ app, openFile }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await rightColumn.pickFromOpenViewMenu('Terminal');
		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, TERMINAL_GROUP_ID);
		await expect(rightColumn.viewGroupInEditorTab.locator('.xterm').first()).toBeVisible();
		await openFile('README.md');
		await expect(rightColumn.editorTab('Terminal')).toHaveAttribute('aria-selected', 'false');

		await app.workbench.quickaccess.runCommand('workbench.action.terminal.focus');

		await expect(rightColumn.editorTab('Terminal')).toHaveAttribute('aria-selected', 'true');
		await expect(rightColumn.viewGroupInEditorTab.locator('.xterm').first()).toBeVisible();
		await expect(rightColumn.viewGroupInEditorTab.locator('.xterm :focus')).toHaveCount(1);
	});

	test('Moving the only tab out of a maximized right column shows the editor area', async ({ app, page }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		const editorArea = page.locator('.part.editor');
		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, SESSION_GROUP_ID);
		await rightColumn.expectOpenTabs(['Console']);

		await app.workbench.quickaccess.runCommand('workbench.action.toggleMaximizedAuxiliaryBar');
		await expect(editorArea).toBeHidden();

		await app.workbench.contextMenu.triggerAndClick({
			menuTrigger: rightColumn.tab('Console'),
			menuTriggerButton: 'right',
			menuItemLabel: 'Move to Editor Area',
		});

		await expect(editorArea).toBeVisible();
		await expect(rightColumn.editorTab('Console')).toHaveAttribute('aria-selected', 'true');
		await rightColumn.expectViewsListShown();
	});

	test('Run and Debug shows its own actions above its views in an editor tab', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await app.code.driver.executeCommand('workbench.view.debug');
		await rightColumn.expectActiveTab('Run and Debug');

		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, RUN_AND_DEBUG_GROUP_ID);

		await expect(rightColumn.editorTab('Run and Debug')).toHaveAttribute('aria-selected', 'true');
		await expect(rightColumn.viewGroupInEditorTab.getByRole('toolbar', { name: 'Run and Debug actions' }).getByRole('button').first()).toBeVisible();
	});

	test('Outline in an editor tab shows the outline of the file beside it', async ({ app, openFile }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await openFile('README.md');
		await rightColumn.pickFromOpenViewMenu('Outline');

		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, OUTLINE_GROUP_ID);
		await app.workbench.quickaccess.runCommand('workbench.action.moveEditorToNextGroup');

		// With two editor groups, a tab's name ends with its editor group.
		await expect(rightColumn.editorTab(/^Outline/)).toHaveAttribute('aria-selected', 'true');
		await expect(rightColumn.viewGroupInEditorTab.getByRole('treeitem', { name: /Contents/ })).toBeVisible();
	});

	test('Hiding the right column keeps a view group in an editor tab on screen', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, SESSION_GROUP_ID);
		await expect(rightColumn.viewGroupInEditorTab.getByRole('heading', { name: 'Variables' })).toBeVisible();

		await rightColumn.toggleColumn();
		await expect(rightColumn.column).toBeHidden();
		await expect(rightColumn.viewGroupInEditorTab.getByRole('heading', { name: 'Variables' })).toBeVisible();

		await rightColumn.toggleColumn();
		await rightColumn.expectOpenTabs(['Console']);
	});

	test('Problems moves to an editor tab and back', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await rightColumn.pickFromOpenViewMenu('Problems');

		await test.step('Problems shows in an editor tab with its filter box', async () => {
			await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, PROBLEMS_GROUP_ID);
			await expect(rightColumn.editorTab('Problems')).toHaveAttribute('aria-selected', 'true');
			await expect(rightColumn.viewGroupInEditorTab.getByText('No problems have been detected in the workspace.')).toBeVisible();
			await expect(rightColumn.viewGroupInEditorTab.getByRole('textbox', { name: /Filter/ })).toBeVisible();
			await rightColumn.expectOpenTabs(['Console', 'Session']);
		});

		await test.step('Move View to Right Column opens Problems there again', async () => {
			await app.workbench.contextMenu.triggerAndClick({
				menuTrigger: rightColumn.editorTab('Problems'),
				menuTriggerButton: 'right',
				menuItemLabel: 'Move View to Right Column',
			});
			await expect(rightColumn.editorTab('Problems')).toHaveCount(0);
			await rightColumn.expectActiveTab('Problems');
			await expect(rightColumn.column.getByText('No problems have been detected in the workspace.')).toBeVisible();
		});
	});

	test('Help in an editor tab keeps its page over the tab when the editor area moves', async ({ app, page, python, executeCode }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		// The Help page is web content that is positioned over the view, not inside it.
		const helpPage = page.locator('.webview').last();

		/** Checks that the Help page lies inside the view group's editor tab. */
		const expectHelpPageInsideEditorTab = async () => {
			await expect(async () => {
				const tab = await rightColumn.viewGroupInEditorTab.boundingBox();
				const content = await helpPage.boundingBox();
				expect(tab).not.toBeNull();
				expect(content).not.toBeNull();
				expect(content!.x).toBeGreaterThanOrEqual(tab!.x - 1);
				expect(content!.y).toBeGreaterThanOrEqual(tab!.y - 1);
				expect(content!.x + content!.width).toBeLessThanOrEqual(tab!.x + tab!.width + 1);
				expect(content!.y + content!.height).toBeLessThanOrEqual(tab!.y + tab!.height + 1);
				expect(content!.width).toBeGreaterThan(50);
			}).toPass({ timeout: 15000 });
		};

		await executeCode('Python', 'help(print)', { maximizeConsole: false });
		await expect(rightColumn.tab('Help')).toBeVisible();

		await test.step('The Help page moves with Help into the editor tab', async () => {
			await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, HELP_GROUP_ID);
			await expect(rightColumn.editorTab('Help')).toHaveAttribute('aria-selected', 'true');
			await expectHelpPageInsideEditorTab();
		});

		await test.step('The Help page follows when the side bar hides and the editor area moves left', async () => {
			await app.workbench.quickaccess.runCommand('workbench.action.toggleSidebarVisibility');
			await expectHelpPageInsideEditorTab();
			await app.workbench.quickaccess.runCommand('workbench.action.toggleSidebarVisibility');
			await expectHelpPageInsideEditorTab();
		});

		await test.step('The Help page hides behind another editor tab and goes back to the right column', async () => {
			await app.workbench.quickaccess.runCommand('workbench.action.files.newUntitledFile');
			await expect(helpPage).toBeHidden();
			await rightColumn.editorTab('Help').click();
			await expectHelpPageInsideEditorTab();
			await app.workbench.quickaccess.runCommand('positron.newUI.moveViewGroupToRightColumn');
			await rightColumn.expectActiveTab('Help');
			await expect(helpPage).toBeVisible();
		});
	});

	test('A view group tab moves to a separate window, and closing the window closes the view group', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, SESSION_GROUP_ID);
		await rightColumn.editorTab(/^Session/).click();

		const separateWindow = await waitForAnyNewWindow(app.code.electronApp!, async () => {
			await app.workbench.quickaccess.runCommand('workbench.action.moveEditorToNewWindow');
		});

		await test.step('Session shows in the separate window and has left the main window', async () => {
			await expect(separateWindow.getByRole('tab', { name: /^Session/ })).toBeVisible();
			await expect(separateWindow.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
			await expect(separateWindow.getByRole('button', { name: 'Move into new window' })).toBeDisabled();
			await expect(rightColumn.editorTab(/^Session/)).toHaveCount(0);
			await rightColumn.expectOpenTabs(['Console']);
		});

		await test.step('Closing the separate window closes Session, and it opens again with its content', async () => {
			await separateWindow.close();
			await rightColumn.expectOpenTabs(['Console']);
			await rightColumn.pickFromOpenViewMenu('Session');
			await rightColumn.expectActiveTab('Session');
			await expect(rightColumn.column.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
		});
	});

	test('Move View to Right Column works from the menu of a view group tab that is not in front', async ({ app, openFile }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, SESSION_GROUP_ID);
		await openFile('README.md');
		await expect(rightColumn.editorTab('Session')).toHaveAttribute('aria-selected', 'false');

		await app.workbench.contextMenu.triggerAndClick({
			menuTrigger: rightColumn.editorTab('Session'),
			menuTriggerButton: 'right',
			menuItemLabel: 'Move View to Right Column',
		});

		await expect(rightColumn.editorTab('Session')).toHaveCount(0);
		await rightColumn.expectOpenTabs(['Console', 'Session']);
		await rightColumn.expectActiveTab('Session');
	});

	test('Copy into New Window moves a view group tab to the new window', async ({ app }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, SESSION_GROUP_ID);
		await rightColumn.editorTab(/^Session/).click();

		const separateWindow = await waitForAnyNewWindow(app.code.electronApp!, async () => {
			await app.workbench.quickaccess.runCommand('workbench.action.copyEditorToNewWindow');
		});

		// A view group has one set of content, so the main window's tab closes.
		await expect(separateWindow.getByRole('tab', { name: /^Session/ })).toBeVisible();
		await expect(separateWindow.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
		await expect(rightColumn.editorTab(/^Session/)).toHaveCount(0);
		await separateWindow.close();
		await rightColumn.expectOpenTabs(['Console']);
	});

	test('Plots alone in a second editor group comes back after a reload', async ({ app, hotKeys }) => {
		const rightColumn = app.workbench.newUIRightColumn;
		await app.workbench.quickaccess.runCommand('workbench.action.files.newUntitledFile');
		await app.workbench.quickaccess.runCommand('workbench.action.newGroupRight');
		await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, PLOTS_GROUP_ID);
		await expect(rightColumn.editorTab(/^Plots, Editor Group 2/)).toBeVisible();

		// Plots gets its view only when the Plots service starts, which can be after the tabs
		// are put back.
		await hotKeys.reloadWindow(true);

		await expect(rightColumn.editorTab(/^Plots, Editor Group 2/)).toHaveAttribute('aria-selected', 'true');
		await app.workbench.editors.expectEditorGroupCount(2);
		await expect(rightColumn.viewGroupInEditorTab.getByRole('heading', { name: 'Plots' })).toBeVisible();
	});

	test('A view group in an editor tab comes back in the same editor group after a reload', async ({ app, hotKeys }) => {
		const rightColumn = app.workbench.newUIRightColumn;

		await test.step('Session is alone in a second editor group', async () => {
			await app.workbench.quickaccess.runCommand('workbench.action.files.newUntitledFile');
			await app.workbench.quickaccess.runCommand('workbench.action.newGroupRight');
			await app.code.driver.executeCommand(MOVE_TO_EDITOR_COMMAND, SESSION_GROUP_ID);
			await expect(rightColumn.editorTab(/^Session, Editor Group 2/)).toBeVisible();
			await app.workbench.editors.expectEditorGroupCount(2);
		});

		await test.step('After a reload Session is in its editor tab again, with its content', async () => {
			await hotKeys.reloadWindow(true);
			await expect(rightColumn.editorTab(/^Session, Editor Group 2/)).toHaveAttribute('aria-selected', 'true');
			await app.workbench.editors.expectEditorGroupCount(2);
			await expect(rightColumn.viewGroupInEditorTab.locator(VARIABLES_EMPTY_MESSAGE)).toBeVisible();
			await rightColumn.expectOpenTabs(['Console']);
		});

		await test.step('Closing the tab and reloading leaves Session closed and one editor group', async () => {
			await rightColumn.editorTab(/^Session, Editor Group 2/).click();
			await app.workbench.quickaccess.runCommand('workbench.action.closeActiveEditor');
			await expect(rightColumn.editorTab(/^Session/)).toHaveCount(0);
			await hotKeys.reloadWindow(true);
			await expect(rightColumn.editorTab(/^Session/)).toHaveCount(0);
			await rightColumn.expectOpenTabs(['Console']);
		});
	});
});
