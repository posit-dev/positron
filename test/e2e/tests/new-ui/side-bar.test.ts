/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { basename, join } from 'path';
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

	test('The folder tree lists the folder and its sessions, and folds with the keyboard', async ({ app, page, sessions }) => {
		const sideBar = app.workbench.newUISideBar;
		const rightColumn = app.workbench.newUIRightColumn;
		const folderName = basename(app.workspacePathOrFolder);
		const folderRow = sideBar.treeRow(new RegExp(`^${escapeRegExp(folderName)}`));

		await test.step('The tree shows the folder, its New Session row, and Add Folder to Workspace', async () => {
			await expect(folderRow).toHaveAttribute('aria-expanded', 'true');
			await expect(sideBar.treeRow('Sessions')).toBeVisible();
			await expect(sideBar.treeRow('New Session')).toBeVisible();
			await expect(sideBar.treeRow('Add Folder to Workspace...')).toBeVisible();
		});

		const python = await sessions.start('python');
		const sessionRow = sideBar.treeRow(new RegExp(`^${escapeRegExp(python.name)}, `));

		await test.step('A started session gets a row, selected while it is the foreground session', async () => {
			await expect(sessionRow).toBeVisible();
			await expect(sessionRow).toHaveAttribute('aria-selected', 'true');
			if (process.env.NEW_UI_SHOTS) {
				await page.screenshot({ path: join(process.env.NEW_UI_SHOTS, 'side-bar-folder-tree.png') });
			}
		});

		await test.step('Left folds the folder and its name gives the running count; Right unfolds it', async () => {
			await sideBar.focusFolderTree();
			await page.keyboard.press('Home');
			await expect(sideBar.focusedTreeRow).toHaveAttribute('aria-label', new RegExp(`^${escapeRegExp(folderName)}`));
			await page.keyboard.press('ArrowLeft');
			await expect(folderRow).toHaveAttribute('aria-expanded', 'false');
			await expect(folderRow).toHaveAccessibleName(/1 running$/);
			await expect(sessionRow).toHaveCount(0);
			await page.keyboard.press('ArrowRight');
			await expect(folderRow).toHaveAttribute('aria-expanded', 'true');
			await expect(sessionRow).toBeVisible();
		});

		await test.step('Shift+F10 opens the folder menu under the row, and Escape returns focus to the tree with the folder still expanded', async () => {
			await page.keyboard.press('Shift+F10');
			await expect(sideBar.menuItem('Close Folder')).toBeVisible();
			const rowBox = await folderRow.boundingBox();
			const itemBox = await sideBar.menuItem('Open in New Window').or(sideBar.menuItem('Close Folder')).first().boundingBox();
			expect(itemBox!.y).toBeGreaterThanOrEqual(rowBox!.y + rowBox!.height - 2);
			await page.keyboard.press('Escape');
			await expect(sideBar.menuItems).toHaveCount(0);
			// Read once: a later redraw of the row would put the value back and hide the loss.
			expect(await folderRow.getAttribute('aria-expanded')).toBe('true');
			await expect(sideBar.folderTree).toBeFocused();
			await expect(sideBar.focusedTreeRow).toHaveAttribute('aria-label', new RegExp(`^${escapeRegExp(folderName)}`));
		});

		await test.step('The selected session row shows only its "..." button, and its menu holds the session actions and opens the details card', async () => {
			await expect(sessionRow.getByTitle('Session Actions')).toBeVisible();
			await expect(sessionRow.getByTitle('Restart Session')).toHaveCount(0);
			// Folder line -> Sessions label -> the session row.
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('ArrowDown');
			await expect(sideBar.focusedTreeRow).toHaveAttribute('aria-label', new RegExp(`^${escapeRegExp(python.name)}, `));
			await page.keyboard.press('Shift+F10');
			await expect(sideBar.menuItems).toHaveText(['Session Details', 'Interrupt', 'Restart Session', 'Delete Session']);
			// Toasts can cover the menu, so pick the item with the keyboard.
			await sideBar.menuItem('Session Details').focus();
			await page.keyboard.press('Enter');
			const card = page.getByTestId('session-card');
			await expect(card.getByTestId('session-card-name')).toHaveText(python.name);
			await expect(card.getByTestId('session-card-folder')).toBeVisible();
			await expect(card.getByTestId('session-card-started')).toBeVisible();
			await expect(card.getByRole('button')).toHaveCount(0);
			if (process.env.NEW_UI_SHOTS) {
				await page.screenshot({ path: join(process.env.NEW_UI_SHOTS, 'side-bar-session-details.png') });
			}
			await page.keyboard.press('Escape');
			await expect(card).toHaveCount(0);
			await expect(sideBar.folderTree).toBeFocused();
			await expect(sideBar.focusedTreeRow).toHaveAttribute('aria-label', new RegExp(`^${escapeRegExp(python.name)}, `));
		});

		await test.step('A click on a session row makes it the foreground session, and focus stays in the tree', async () => {
			await sessionRow.click();
			await expect(sessionRow).toHaveAttribute('aria-selected', 'true');
			await expect(sideBar.folderTree).toBeFocused();
		});

		await test.step('Hovering a session row shows its details card, and moving away hides it', async () => {
			// The pointer is still on the row from the click, and a click hides the card until the pointer comes back.
			await page.locator('.part.editor').hover();
			await sessionRow.hover();
			const card = page.getByTestId('session-card');
			await expect(card.getByTestId('session-card-name')).toHaveText(python.name);
			await page.locator('.part.editor').hover();
			await expect(card).toHaveCount(0);
		});

		await test.step('The Console toolbar shows no memory gauge, Restart, Delete or info button, because the side bar has them', async () => {
			await expect(page.locator('.console-resource-monitor')).toHaveCount(0);
			await expect(page.getByTestId('restart-session')).toHaveCount(0);
			await expect(page.getByTestId('trash-session')).toHaveCount(0);
			await expect(page.getByTestId(/^info-/)).toHaveCount(0);
		});

		await test.step('Closing the side bar from the tree moves focus to the editor area, and showing it opens no view', async () => {
			await app.workbench.hotKeys.closePrimarySidebar();
			await expect(sideBar.sideBar).toBeHidden();
			await expect(page.locator('.part.editor:focus-within')).toHaveCount(1);
			// Focus into Primary Side Bar shows the side bar again.
			await sideBar.focusFolderTree();
			await expect(rightColumn.tab('Files')).toHaveCount(0);
		});

		await test.step('The Files shortcut opens Files in the right column and the tree stays', async () => {
			await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+E' : 'Control+Shift+E');
			await rightColumn.expectActiveTab('Files');
			await expect(sideBar.folderTree).toBeVisible();
		});

		await test.step('New Session opens the interpreter picker next to the row; Escape returns to the row, and picking an interpreter starts a session in the folder', async () => {
			await sideBar.focusFolderTree();
			// The last row is Add Folder to Workspace; New Session is just above it.
			await page.keyboard.press('End');
			await page.keyboard.press('ArrowUp');
			await expect(sideBar.focusedTreeRow).toHaveAttribute('aria-label', 'New Session');
			await page.keyboard.press('Enter');
			const picker = page.locator('.quick-input-widget');
			const search = picker.locator('.quick-input-box input');
			await expect(search).toBeFocused();
			await expect(search).toHaveAttribute('placeholder', 'Search interpreters');
			await expect(picker.locator('.quick-input-titlebar')).toBeHidden();
			await expect(picker.locator('.quick-input-list').getByText('Suggested')).toBeVisible();
			// It opens next to the row, not at the top center of the window.
			const rowBox = await sideBar.focusedTreeRow.boundingBox();
			const pickerBox = await picker.boundingBox();
			expect(Math.abs((pickerBox?.x ?? 0) - (rowBox?.x ?? -1000))).toBeLessThan(40);
			if (process.env.NEW_UI_SHOTS) {
				await page.screenshot({ path: join(process.env.NEW_UI_SHOTS, 'side-bar-new-session-picker.png') });
			}
			await page.keyboard.press('Escape');
			await expect(picker).toBeHidden();
			await expect(sideBar.folderTree).toBeFocused();
			await expect(sideBar.focusedTreeRow).toHaveAttribute('aria-label', 'New Session');

			await page.keyboard.press('Enter');
			await expect(search).toBeFocused();
			// The picker matches the label and the environment separately, so type the label: "Python 3.14.7" of "Python 3.14.7 (Global)".
			await page.keyboard.type(python.name.split(' (')[0]);
			await page.keyboard.press('Enter');
			await expect(picker).toBeHidden();
			await expect(sideBar.treeRow(new RegExp(`^${escapeRegExp(python.name)}`))).toHaveCount(2, { timeout: 60000 });
		});

		await test.step('Delete Session in the row menu deletes the session, and focus stays in the tree', async () => {
			const pythonRows = sideBar.treeRow(new RegExp(`^${escapeRegExp(python.name)}, Idle$`));
			await expect(pythonRows).toHaveCount(2, { timeout: 60000 });
			await pythonRows.last().click({ button: 'right' });
			await sideBar.menuItem('Delete Session').click();
			await expect(sideBar.treeRow(new RegExp(`^${escapeRegExp(python.name)}`))).toHaveCount(1, { timeout: 30000 });
			await expect(sideBar.folderTree).toBeFocused();
		});
	});

	test('The Sessions label takes the case of view headers, with Modern UI off and on', async ({ app, settings }) => {
		const label = app.workbench.newUISideBar.treeRow('Sessions').first().locator('.positron-session-list-group');

		await test.step('Modern UI off: uppercase', async () => {
			await expect(label).toHaveCSS('text-transform', 'uppercase');
		});

		await test.step('Modern UI on: capitalized, as Modern UI draws view headers', async () => {
			await settings.set({ 'workbench.experimental.modernUI': true });
			await expect(label).toHaveCSS('text-transform', 'capitalize');
		});

		await test.step('Modern UI on with uppercase view headers: uppercase again', async () => {
			await settings.set({ 'workbench.experimental.modernUIUppercaseViewHeaders': true });
			await expect(label).toHaveCSS('text-transform', 'uppercase');
		});

		await settings.set({ 'workbench.experimental.modernUI': false, 'workbench.experimental.modernUIUppercaseViewHeaders': false });
	});
});

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
