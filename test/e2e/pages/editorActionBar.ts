/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator, Page } from '@playwright/test';
import { Viewer } from './viewer';
import { QuickAccess } from './quickaccess';

type EditorActionBarButton =
	| 'Split Editor Right'
	| 'Split Editor Down'
	| 'Preview'
	| 'Open Changes'
	| 'Open in Viewer'
	| 'Move into new window'
	| 'Open as Plain Text File'
	| 'Open as Spreadsheet'
	| 'Deploy with Posit Publisher'
	| 'Convert to Code'
	| 'Import Data'
	| 'Clear Column Sorting'
	| 'Refresh'
	| 'Save';


export class EditorActionBar {
	get actionBar(): Locator { return this.page.locator('.editor-action-bar > .positron-action-bar > .action-bar-region'); }
	// Tab lookups are scoped here: a console session tab is also role="tab" and
	// carries the session's display name, which for a notebook session is the
	// notebook's filename.
	get editorPane(): Locator { return this.page.locator('[id="workbench.parts.editor"]'); }

	constructor(private page: Page, private viewer: Viewer, private quickaccess: QuickAccess) { }

	// --- Actions ---

	/**
	 * Action: Click a specified button in the editor action bar.
	 * Note: Adds hover before click to prevent test flakes in CI.
	 * Special handling is included for the "Split Editor Down" action (requires holding Alt key).
	 *
	 * @param button - Name of the button to click in the editor action bar.
	 */
	async clickButton(button: EditorActionBarButton): Promise<void> {
		// Use `.first()` so split buttons resolve to their primary action: the
		// primary renders before the dropdown chevron, and both carry the same
		// aria-label (e.g. the Quarto "Preview" split button). For single-element
		// buttons this is a no-op.
		const buttonLocator = this.page.getByLabel(button, { exact: true }).first();

		if (button === 'Split Editor Down') {
			// Special case: "Split Editor Down" requires holding Alt key
			await this.page.keyboard.down('Alt');
			await buttonLocator.hover();
			await buttonLocator.click();
			await this.page.keyboard.up('Alt');
		} else {
			// General case: Hover and click the button
			await buttonLocator.hover();
			await buttonLocator.click();
		}
	}

	/**
	 * Action: Set the summary position to the specified side.
	 * @param isWeb whether the test is running in the web or desktop app
	 * @param position select 'Left' or 'Right' to position the summary
	 */
	async selectSummaryOn(isWeb: boolean, position: 'Left' | 'Right') {
		if (isWeb) {
			await this.page.getByLabel('More actions', { exact: true }).click();
			await this.page.getByRole('menuitemcheckbox', { name: `Summary on ${position}` }).hover();
			await this.page.keyboard.press('Enter');
		}
		else {
			await this.quickaccess.runCommand(`workbench.action.positronDataExplorer.summaryOn${position}`);
		}
	}

	/**
	 * Action: Click a menu item in the "Customize Notebook" dropdown.
	 * @param menuItem a menu item to click in the "Customize Notebook" dropdown
	 */
	async clickCustomizeNotebookMenuItem(menuItem: string) {
		const role = menuItem.includes('Line Numbers') ? 'menuitemcheckbox' : 'menuitem';
		const dropdownButton = this.page.getByLabel('Customize Notebook...');
		await dropdownButton.evaluate((button) => {
			(button as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		});

		const toggleMenuItem = this.page.getByRole(role, { name: menuItem });
		await toggleMenuItem.hover();
		await this.page.waitForTimeout(500);
		await toggleMenuItem.click();
	}

	// --- Verifications ---

	/**
	 * Verify: Check that the editor is split in the specified direction (on the correct plane)
	 * @param direction the direction the editor was split
	 * @param tabName the name of the tab to verify
	 */
	async verifySplitEditor(direction: 'down' | 'right', tabName: string,) {
		await test.step(`Verify split editor: ${direction}`, async () => {
			// Verify 2 tabs
			const splitTabs = this.editorPane.getByRole('tab', { name: tabName });
			await expect(splitTabs).toHaveCount(2, { timeout: 10000 });
			const firstTabBox = await splitTabs.nth(0).boundingBox();
			const secondTabBox = await splitTabs.nth(1).boundingBox();

			if (direction === 'right') {
				// Verify tabs are on the same X plane
				expect(firstTabBox).not.toBeNull();
				expect(secondTabBox).not.toBeNull();
				expect(firstTabBox!.y).toBeCloseTo(secondTabBox!.y, 1);
				expect(firstTabBox!.x).not.toBeCloseTo(secondTabBox!.x, 1);
			}
			else {
				// Verify tabs are on the same Y plane
				expect(firstTabBox).not.toBeNull();
				expect(secondTabBox).not.toBeNull();
				expect(firstTabBox!.x).toBeCloseTo(secondTabBox!.x, 1);
				expect(firstTabBox!.y).not.toBeCloseTo(secondTabBox!.y, 1);
			}

			// Close one tab
			await splitTabs.first().getByLabel('Close').click();
		});
	}

	/**
	 * Verify: Check that the "open in new window" contains the specified text
	 * @param isWeb whether the test is running in the web or desktop app
	 * @param text the text to verify in the new window
	 * @param exact whether the text must match exactly
	 * @param keepOpen leave the new window open and return it; the caller must close it
	 * @returns the new window when `keepOpen` is set
	 */
	async verifyOpenInNewWindow(isWeb: boolean, text: string | RegExp, exact = true, keepOpen = false): Promise<Page | undefined> {
		if (isWeb) {
			return undefined;
		}
		return await test.step(`Verify "open new window" contains: ${text}`, async () => {
			const [newPage] = await Promise.all([
				this.page.context().waitForEvent('page'),
				this.clickButton('Move into new window')
			]);
			await newPage.waitForLoadState('load');
			exact
				? await expect(newPage.getByText(text, { exact: true })).toBeVisible()
				: await expect(newPage.getByText(text)).toBeVisible();
			if (keepOpen) {
				return newPage;
			}
			// While an auxiliary window is open, the workbench treats it as the active
			// window, so the command palette and other quick inputs open there instead
			// of in the main window that the tests drive.
			await newPage.close();
			return undefined;
		});
	}

	/**
	 * Verify: Check that the preview renders the specified heading
	 * @param heading the heading to verify in the preview
	 */
	async verifyPreviewRendersHtml(heading: string) {
		await test.step('Verify "preview" renders html', async () => {
			await this.page.getByLabel('Preview', { exact: true }).nth(0).click();
			await this.viewer.expectContentVisible(content => content.getByRole('heading', { name: heading }), { useIframe: true });
		});
	}

	/**
	 * Verify: Check that the "open in viewer" renders the specified title
	 * @param title the title to verify in the viewer
	 */
	async verifyOpenViewerRendersHtml(title: string) {
		await test.step('verify "open in viewer" renders html', async () => {
			await this.viewer.expectContentVisible(content => content.getByRole('cell', { name: title }), { timeout: 30000 });
		});
	}

	/**
	 * Verify: Check that the summary is positioned on the specified side
	 * @param position the side to verify the summary is positioned
	 */
	async verifySummaryPosition(position: 'Left' | 'Right') {
		await test.step(`Verify summary position: ${position}`, async () => {
			// Get the summary and table locators.
			const summaryLocator = this.page.locator('div.column-summary').first();
			const tableLocator = this.page.locator('div.data-grid-column-headers');

			// Ensure both the summary and table elements are visible
			await expect(summaryLocator).toBeVisible();
			await expect(tableLocator).toBeVisible();

			// Get the bounding boxes for both elements
			const summaryBox = await summaryLocator.boundingBox();
			const tableBox = await tableLocator.boundingBox();

			// Validate bounding boxes are available
			if (!summaryBox || !tableBox) {
				throw new Error('Bounding boxes could not be retrieved for summary or table.');
			}

			// Validate positions based on the expected position
			position === 'Left'
				? expect(summaryBox.x).toBeLessThan(tableBox.x)
				: expect(summaryBox.x).toBeGreaterThan(tableBox.x);
		});
	}

	/**
	 * Verify: the visibility of the editor action bar
	 *
	 * @param isVisible whether the editor action bar is expected to be visible
	 */
	async verifyIsVisible(isVisible: boolean) {
		await test.step(`Verify editor action bar is ${isVisible ? 'visible' : 'not visible'}`, async () => {
			isVisible
				? await expect(this.actionBar).toBeVisible()
				: await expect(this.actionBar).not.toBeVisible();
		});
	}

	/**
	 * Verify: a specific button on the editor action bar is visible (or not).
	 *
	 * @param button the button to verify
	 * @param isVisible whether the button is expected to be visible
	 */
	async verifyButtonVisible(button: EditorActionBarButton, isVisible: boolean) {
		await test.step(`Verify "${button}" button is ${isVisible ? 'visible' : 'not visible'}`, async () => {
			const buttonLocator = this.actionBar.getByLabel(button, { exact: true });
			isVisible
				? await expect(buttonLocator).toBeVisible()
				: await expect(buttonLocator).not.toBeVisible();
		});
	}

	/**
	 * Verify: a specific button on the editor action bar is enabled (or disabled).
	 *
	 * @param button the button to verify
	 * @param isEnabled whether the button is expected to be enabled
	 */
	async verifyButtonEnabled(button: EditorActionBarButton, isEnabled: boolean) {
		await test.step(`Verify "${button}" button is ${isEnabled ? 'enabled' : 'disabled'}`, async () => {
			const buttonLocator = this.actionBar.getByLabel(button, { exact: true });
			isEnabled
				? await expect(buttonLocator).toBeEnabled()
				: await expect(buttonLocator).toBeDisabled();
		});
	}
}
