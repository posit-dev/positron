/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/


import test, { expect, Locator } from '@playwright/test';
import { Code } from '../infra/code';
import { fail } from 'assert';
import { ContextMenu } from './dialog-contextMenu.js';

interface SavePlotOptions {
	name: string;
	format: 'JPEG' | 'PNG' | 'SVG' | 'PDF' | 'TIFF';
	overwrite?: boolean;
	/** A custom size in pixels, typed into the Width and Height boxes. */
	size?: { width: number; height: number };
	/** A resolution multiplier picked from the Resolution dropdown, such as 1 for "1x". */
	resolution?: number;
}

const CURRENT_PLOT = '.plot-instance img';
const CURRENT_STATIC_PLOT = '.plot-instance.static-plot-instance img';
const CLEAR_PLOTS = '.positron-plots-container .positron-dynamic-action-bar .codicon-trash';
const NEXT_PLOT_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button[aria-label="Show Next Plot"]';
const PREVIOUS_PLOT_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button[aria-label="Show Previous Plot"]';
const CLEAR_PLOTS_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button[aria-label="Clear All Plots"]';
const PLOT_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button';
const SAVE_PLOT_FROM_PLOTS_PANE_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button[aria-label="Save Plot"]';
const COPY_PLOT_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button[aria-label="Copy Plot to Clipboard"]';
const COPY_PLOT_DROPDOWN_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .action-bar-button-drop-down-button[aria-label="Select how to copy plot"]';
const ZOOM_PLOT_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button[aria-label="Fit"]';
const OPEN_IN_EDITOR_DROPDOWN_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .action-bar-button-drop-down-button[aria-label="Select where to open plot"]';
const OPEN_IN_EDITOR_PRIMARY_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .action-bar-button-action-button[aria-label="Select where to open plot"]';
const OVERFLOW_MENU_BUTTON = '.positron-plots-container .positron-dynamic-action-bar .positron-button[aria-label="overflow"]';
// The Plots pane shows the locator prompt in its plot info header.
const LOCATOR_PROMPT = '.plots-container .plot-info-header .plot-locator-prompt';
const LOCATOR_FINISH_BUTTON = '.plots-container .plot-info-header .plot-locator-finish';
const LOCATOR_POINT = '.plots-container .plot-instance .plot-locator-point';
const PLOTS_SECTION = '.part.auxiliarybar [aria-label="Plots Section"]';
const SESSION_NAME_BUTTON = '.plot-session-name';
const ORIGIN_FILE_BUTTON = '.plot-origin-file';
const OUTER_WEBVIEW_FRAME = '.webview';
const INNER_WEBVIEW_FRAME = '#active-frame';


/*
 *  Reuseable Positron plots functionality for tests to leverage.
 */
export class Plots {
	plotButton: Locator;
	nextPlotButton: Locator;
	previousPlotButton: Locator;
	clearPlotsButton: Locator;
	plotSizeButton: Locator;
	savePlotFromPlotsPaneButton: Locator;
	savePlotFromEditorButton: Locator;
	copyPlotButton: Locator;
	zoomPlotButton: Locator;
	currentPlot: Locator;
	sessionNameButton: Locator;
	originFileButton: Locator;
	savePlotModal: Locator;
	overwriteModal: Locator;
	copyPlotModal: Locator;

	constructor(private code: Code, private contextMenu: ContextMenu) {
		this.plotButton = this.code.driver.currentPage.locator(PLOT_BUTTON);
		this.nextPlotButton = this.code.driver.currentPage.locator(NEXT_PLOT_BUTTON);
		this.previousPlotButton = this.code.driver.currentPage.locator(PREVIOUS_PLOT_BUTTON);
		this.clearPlotsButton = this.code.driver.currentPage.locator(CLEAR_PLOTS_BUTTON);
		this.plotSizeButton = this.plotButton.filter({ hasText: /Auto|Square|Portrait|Landscape|Fill|matplotlib|Auto|Intrinsic/ });
		this.savePlotFromPlotsPaneButton = this.code.driver.currentPage.locator(SAVE_PLOT_FROM_PLOTS_PANE_BUTTON);
		this.savePlotFromEditorButton = this.code.driver.currentPage.getByRole('button', { name: 'Save Plot From Active Editor' });
		this.copyPlotButton = this.code.driver.currentPage.locator(COPY_PLOT_BUTTON);
		this.zoomPlotButton = this.code.driver.currentPage.locator(ZOOM_PLOT_BUTTON);
		this.currentPlot = this.code.driver.currentPage.locator(CURRENT_PLOT);
		this.sessionNameButton = this.code.driver.currentPage.locator(SESSION_NAME_BUTTON);
		this.originFileButton = this.code.driver.currentPage.locator(ORIGIN_FILE_BUTTON);
		this.savePlotModal = this.code.driver.currentPage.locator('.positron-modal-dialog-box').filter({ hasText: 'Save Plot' });
		this.overwriteModal = this.code.driver.currentPage.locator('.positron-modal-dialog-box').filter({ hasText: 'The file already exists' });
		this.copyPlotModal = this.code.driver.currentPage.locator('.positron-modal-dialog-box').filter({ hasText: 'Copy Plot' });
	}

	async clickSessionNameButton() {
		await test.step('Click session name button on plot', async () => {
			await this.sessionNameButton.click();
		});
	}

	async clickOriginFileButton() {
		await test.step('Click origin file button', async () => {
			await this.originFileButton.click();
		});
	}

	async collapsePlotsPane() {
		await test.step('Collapse the Plots pane', async () => {
			const plotsSection = this.code.driver.currentPage.locator(PLOTS_SECTION);
			// The header click is a toggle, so only click when expanded; otherwise a run
			// that already left it collapsed would get re-expanded. Assert the final state.
			if (await plotsSection.getAttribute('aria-expanded') !== 'false') {
				await plotsSection.click();
			}
			await expect(plotsSection).toHaveAttribute('aria-expanded', 'false');
		});
	}

	async waitForCurrentPlot({ timeout = 30000 }: { timeout?: number } = {}) {
		await test.step('Wait for current plot to be visible', async () => {
			await expect(this.code.driver.currentPage.locator(CURRENT_PLOT)).toBeVisible({ timeout });
		});
	}

	async waitForCurrentStaticPlot() {
		await test.step('Wait for current static plot to be visible', async () => {
			await expect(this.code.driver.currentPage.locator(CURRENT_STATIC_PLOT)).toBeVisible({ timeout: 30000 });
		});
	}

	async expectOriginButtonVisible() {
		await test.step('Expect origin file button to be visible', async () => {
			await expect(this.originFileButton).toBeVisible({ timeout: 30000 });
		});
	}

	async expectOriginButtonContain(text: string) {
		await test.step(`Expect origin file button to contain text: ${text}`, async () => {
			await expect(this.originFileButton).toContainText(text);
		});
	}

	async expectSessionNameButtonVisible() {
		await test.step('Expect session name button to be visible', async () => {
			await expect(this.sessionNameButton).toBeVisible({ timeout: 30000 });
		});
	}

	async expectSessionNameButtonContain(text: string) {
		await test.step(`Expect session name button to contain text: ${text}`, async () => {
			await expect(this.sessionNameButton).toContainText(text);
		});
	}

	getWebviewPlotLocator(selector: string): Locator {
		return this.code.driver.currentPage
			.locator(OUTER_WEBVIEW_FRAME).last().contentFrame()
			.locator(INNER_WEBVIEW_FRAME).last().contentFrame()
			.locator(selector);
	}

	getDeepWebWebviewPlotLocator(selector: string): Locator {
		return this.code.driver.currentPage
			.locator(OUTER_WEBVIEW_FRAME).last().contentFrame()
			.locator(INNER_WEBVIEW_FRAME).last().contentFrame()
			.locator('//iframe').last().contentFrame()
			.locator(selector);
	}

	async waitForWebviewPlot(selector: string, state: 'attached' | 'visible' = 'visible', RWeb = false) {
		const locator = RWeb ? this.getDeepWebWebviewPlotLocator(selector) : this.getWebviewPlotLocator(selector);

		if (state === 'attached') {
			await expect(locator).toBeAttached({ timeout: 15000 });
		} else {
			await expect(locator).toBeVisible({ timeout: 15000 });
		}
	}

	async clearPlots() {
		const clearPlotsButton = this.code.driver.currentPage.locator(CLEAR_PLOTS);

		if (await clearPlotsButton.isVisible() && await clearPlotsButton.isEnabled()) {
			await clearPlotsButton.click();
		}
	}

	async expectLocatorActive(active: boolean) {
		await test.step(`Expect plot locator prompt to be ${active ? 'visible' : 'hidden'}`, async () => {
			const banner = this.code.driver.currentPage.locator(LOCATOR_PROMPT);
			if (active) {
				await expect(banner).toBeVisible();
			} else {
				await expect(banner).toBeHidden();
			}
		});
	}

	/**
	 * Waits until the plot in locator mode has the focus. After a click, the plot gets the focus
	 * back only when the next locator request starts, so this also waits for that request.
	 */
	async expectLocatorFocused() {
		await test.step('Expect the plot in locator mode to have focus', async () => {
			await expect(this.code.driver.currentPage.locator('.plot-instance.locator-active')).toBeFocused();
		});
	}

	async clickPlotAt(xFraction: number, yFraction: number) {
		await test.step(`Click current plot at (${xFraction}, ${yFraction})`, async () => {
			const plot = this.code.driver.currentPage.locator(CURRENT_PLOT);
			await expect(plot).toBeVisible();
			// The plot takes clicks, and shows a crosshair, only once the image the kernel sent
			// for the request has loaded
			await expect(plot).toHaveCSS('cursor', 'crosshair');
			const box = await plot.boundingBox();
			if (!box) {
				fail('Current plot has no bounding box');
			}
			await this.code.driver.currentPage.mouse.click(
				box.x + box.width * xFraction,
				box.y + box.height * yFraction
			);
		});
	}

	/**
	 * Waits until the plot shows this number of markers for the points chosen with locator().
	 */
	async expectLocatorMarkers(count: number) {
		await test.step(`Expect ${count} plot locator markers`, async () => {
			await expect(this.code.driver.currentPage.locator(LOCATOR_POINT)).toHaveCount(count);
		});
	}

	/**
	 * Expects the current plot's scroll area to have nothing to scroll in either direction.
	 */
	async expectPlotNotScrollable() {
		await test.step('Expect the current plot to have nothing to scroll', async () => {
			const scroller = this.code.driver.currentPage.locator('.plot-instance [data-testid="plot-scroller"]');
			await expect.poll(() => scroller.evaluate(element => ({
				horizontal: element.scrollWidth - element.clientWidth,
				vertical: element.scrollHeight - element.clientHeight,
			}))).toEqual({ horizontal: 0, vertical: 0 });
		});
	}

	async finishLocator() {
		await test.step('Click Finish in the plot locator prompt', async () => {
			await this.code.driver.currentPage.locator(LOCATOR_FINISH_BUTTON).click();
		});
	}

	async waitForNoPlots({ timeout = 15000 }: { timeout?: number } = {}) {
		await expect(this.code.driver.currentPage.locator(CURRENT_PLOT)).not.toBeVisible({ timeout });
	}

	// Clears every plot (all sessions) via the action-bar button and asserts the pane is empty.
	// The "Clear All Plots" button works headlessly where the Cmd+L C keybinding does not, so this
	// guarantees an empty history (no filmstrip) that image-comparison tests rely on. Requires the
	// Plots view to be visible (e.g. after stackedLayout()) so the button is actionable.
	async clearAllPlots({ timeout = 15000 }: { timeout?: number } = {}) {
		await expect(async () => {
			if (await this.clearPlotsButton.isVisible() && await this.clearPlotsButton.isEnabled()) {
				await this.clearPlotsButton.click();
			}
			await this.waitForNoPlots({ timeout: 3000 });
		}).toPass({ timeout });
	}

	async getCurrentPlotAsBuffer(): Promise<Buffer> {
		return this.currentPlot.screenshot();
	}

	async getCurrentStaticPlotAsBuffer(): Promise<Buffer> {
		return this.code.driver.currentPage.locator(CURRENT_STATIC_PLOT).screenshot();
	}

	async copyCurrentPlotToClipboard() {
		await this.code.driver.currentPage.locator('.codicon-copy').click();

		// wait for clipboard to be populated
		await this.code.wait(500);
	}

	/** Copies the current plot at a custom size using the Copy Plot at Custom Size dialog. */
	async copyCurrentPlotAtCustomSize({ width, height }: { width: number; height: number }) {
		await test.step(`Copy current plot at ${width} x ${height}`, async () => {
			await this.contextMenu.triggerAndClick({
				menuTrigger: this.code.driver.currentPage.locator(COPY_PLOT_DROPDOWN_BUTTON),
				menuItemLabel: 'Copy Plot at Custom Size...'
			});
			await expect(this.copyPlotModal).toBeVisible();
			// The aspect ratio lock is on by default and would change the other box.
			await this.copyPlotModal.getByRole('checkbox', { name: 'Maintain aspect ratio' }).uncheck();
			await this.copyPlotModal.getByLabel('Width').fill(String(width));
			await this.copyPlotModal.getByLabel('Height').fill(String(height));
			await this.copyPlotModal.getByRole('button', { name: 'Copy', exact: true }).click();
			await expect(this.copyPlotModal).not.toBeVisible();
		});
	}

	async getCurrentPlotSrc(): Promise<string | null> {
		return this.currentPlot.getAttribute('src');
	}

	async getDevicePixelRatio(): Promise<number> {
		return this.code.driver.currentPage.evaluate(() => window.devicePixelRatio);
	}

	async savePlotFromPlotsPane(options: SavePlotOptions) {
		// click save and wait for save plot modal
		await this.savePlotFromPlotsPaneButton.click();
		await this.savePlot(options);
	}

	async savePlotFromEditor(options: SavePlotOptions) {
		// click save and wait for save plot modal
		await this.savePlotFromEditorButton.click();
		await this.savePlot(options);
	}

	private async savePlot({ name, format, overwrite = true, size, resolution }: SavePlotOptions) {
		await expect(this.savePlotModal).toBeVisible();

		// enter new name and select format
		await this.savePlotModal.getByLabel('Name', { exact: true }).fill(name);
		await this.savePlotModal.getByLabel('Format').click();
		await this.code.driver.currentPage.getByRole('button', { name: format }).click();

		// ensure dropdown value has updated
		await expect(this.savePlotModal.getByLabel(`Format${format}`)).toBeVisible();

		if (size) {
			await this.savePlotModal.getByRole('checkbox', { name: 'Maintain aspect ratio' }).uncheck();
			await this.savePlotModal.getByLabel('Width').fill(String(size.width));
			await this.savePlotModal.getByLabel('Height').fill(String(size.height));
		}
		if (resolution) {
			await this.savePlotModal.getByLabel('Resolution').click();
			await this.code.driver.currentPage.getByRole('button', { name: `${resolution}x`, exact: true }).click();
			await expect(this.savePlotModal.getByLabel(`Resolution${resolution}x`)).toBeVisible();
		}
		// bug workaround related to RPC timeout
		await this.code.driver.currentPage.waitForTimeout(1000);

		// save plot
		await this.savePlotModal.getByRole('button', { name: 'Save' }).click();

		// handle overwrite dialog
		if (await this.overwriteModal.isVisible()) {
			if (overwrite) {
				await this.overwriteModal.getByRole('button', { name: 'Overwrite' }).click();
				await expect(this.savePlotModal).not.toBeVisible();
			} else {
				await this.overwriteModal.getByRole('button', { name: 'Cancel' }).click();
			}
		} else {
			await expect(this.savePlotModal).not.toBeVisible();
		}
	}

	async setThePlotZoom(zoomLevel: ZoomLevels) {
		await test.step(`Set plot zoom to: ${zoomLevel}`, async () => {
			await this.contextMenu.triggerAndClick({
				menuTrigger: this.code.driver.currentPage.getByRole('button', { name: /Fit|%/ }),
				menuItemLabel: zoomLevel,
				menuItemType: 'menuitemcheckbox'
			});
		});
	}

	async openPlotIn(plotLocation: PlotLocations) {
		const menuItemRegex = {
			'editor': /Open in Editor Tab$/,
			'new window': /Open in New Window$/,
			'editor tab to the side': /Open in Editor Tab to the Side$/
		};
		await test.step(`Open plot in: ${plotLocation}`, async () => {
			// The "Open in Editor" button may be visible in the action bar or overflowed into the overflow menu.
			// First check if the dropdown button is visible, otherwise use the overflow menu.

			const openInEditorButton = this.code.driver.currentPage.locator(OPEN_IN_EDITOR_DROPDOWN_BUTTON);
			const overflowButton = this.code.driver.currentPage.locator(OVERFLOW_MENU_BUTTON);

			if (await openInEditorButton.isVisible()) {
				// Button is visible in action bar - use the dropdown
				await this.contextMenu.triggerAndClick({
					menuTrigger: openInEditorButton,
					menuItemLabel: menuItemRegex[plotLocation],
					menuItemType: 'menuitemcheckbox'
				});
			} else if (await overflowButton.isVisible()) {
				// Button overflowed - use the overflow menu and its submenu
				await overflowButton.click();
				const overflowMenu = this.code.driver.currentPage.locator('.custom-context-menu-items');
				await expect(overflowMenu).toBeVisible();

				// Click on the "Open in Editor" menu option to see submenu entries
				const openInEditorSubmenu = overflowMenu.getByText('Open in Editor');
				await openInEditorSubmenu.click();

				// Wait for submenu to appear and click the appropriate item
				const submenuItem = this.code.driver.currentPage.locator('.custom-context-menu-items').last().getByText(menuItemRegex[plotLocation]);
				await expect(submenuItem).toBeVisible();
				await submenuItem.click();
			} else {
				throw new Error('Could not find "Open in Editor" button in action bar or overflow menu');
			}
		});
	}

	async clickOpenInEditorButton() {
		await test.step('Click the primary half of the Open-in split button', async () => {
			const primaryButton = this.code.driver.currentPage.locator(OPEN_IN_EDITOR_PRIMARY_BUTTON);
			await primaryButton.click();
		});
	}

	async verifyOpenPlotDropdownCheckedOption(expectedOption: PlotLocations) {
		const menuItemLabels: Record<PlotLocations, string> = {
			'editor': 'Open in Editor Tab',
			'new window': 'Open in New Window',
			'editor tab to the side': 'Open in Editor Tab to the Side'
		};
		await test.step(`Verify dropdown checked option is: ${expectedOption}`, async () => {
			const openInEditorButton = this.code.driver.currentPage.locator(OPEN_IN_EDITOR_DROPDOWN_BUTTON);
			await this.contextMenu.triggerAndVerifyMenuItems({
				menuTrigger: openInEditorButton,
				menuItemStates: Object.entries(menuItemLabels).map(([key, label]) => ({
					label,
					checked: key === expectedOption
				}))
			});
		});
	}

	async waitForPlotInEditor() {
		await expect(this.code.driver.currentPage.locator('.editor-container img')).toBeVisible({ timeout: 30000 });
	}

	async expectPlotThumbnailsCountToBe(count: number) {
		await expect(this.code.driver.currentPage.locator('.plot-thumbnail')).toHaveCount(count);
	}

	async enlargePlotArea() {
		await this.alterPlotArea(-150, -150);
	}

	async restorePlotArea() {
		await this.alterPlotArea(150, 150);
	}

	async alterPlotArea(xDelta: number, yDelta: number) {

		const vericalSashLocator = this.code.driver.currentPage.locator('.monaco-sash.vertical').nth(2);
		const verticalSashBoundingBox = await vericalSashLocator.boundingBox();

		if (verticalSashBoundingBox) {

			await this.code.driver.clickAndDrag({
				from: {
					x: verticalSashBoundingBox.x,
					y: verticalSashBoundingBox.y + 10
				},
				to: {
					x: verticalSashBoundingBox.x + xDelta,
					y: verticalSashBoundingBox.y + 10
				}
			});
		} else {
			fail('Vertical sash bounding box not found');
		}

		const horizontalSashLocator = this.code.driver.currentPage.locator('.auxiliarybar .monaco-sash.horizontal').nth(0);
		const horizontalSashBoundingBox = await horizontalSashLocator.boundingBox();

		if (horizontalSashBoundingBox) {

			await this.code.driver.clickAndDrag({
				from: {
					x: horizontalSashBoundingBox.x + 10,
					y: horizontalSashBoundingBox.y
				},
				to: {
					x: horizontalSashBoundingBox.x + 10,
					y: horizontalSashBoundingBox.y + yDelta
				}
			});
		} else {
			fail('Horizontal sash bounding box not found');
		}

	}
}

type ZoomLevels = 'Fit' | '50%' | '75%' | '100%' | '200%';
type PlotLocations = 'editor' | 'new window' | 'editor tab to the side';
