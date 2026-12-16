/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator } from '@playwright/test';
import { Code } from '../infra/code';
import { Workbench } from '../infra/workbench';

const FULL_APP = 'body';
const AUX_BAR = '.part.auxiliarybar';
const PANEL = '.part.panel';
const SIDEBAR = '.part.sidebar';

const CUSTOMIZE_LAYOUT_BUTTON_LABEL = /customize layout/i;
const PANEL_EXPAND_BUTTON_LABEL = /restore panel/i;
const VIEW_TABS_LABEL = /active view switcher/i;

// Known layouts in Positron.
const positronLayoutPresets = {
	stacked: 'workbench.action.positronFourPaneDataScienceLayout',
	side_by_side: 'workbench.action.positronTwoPaneDataScienceLayout',
	notebook: 'workbench.action.positronNotebookLayout',
	assistant: 'workbench.action.positronAssistantLayout',
	agent: 'workbench.action.positronAgentLayout',
	dockedHelp: 'workbench.action.positronHelpPaneDocked',
	fullSizedAuxBar: 'workbench.action.fullSizedAuxiliaryBar',
	fullSizedSidebar: 'workbench.action.fullSizedSidebar',
	fullSizedPanel: 'workbench.action.fullSizedPanel',
};

/**
 * Helper class for testing Positron layouts.
 *
 * Allows for things like getting various locators for parts of the IDE and entering different
 * layouts.
 */
export class Layouts {

	/**
	 * Locator for the entire IDE. This is the "body" of the root page.
	 */
	get fullApp(): Locator { return this.code.driver.currentPage.locator(FULL_APP); }

	/**
	 * Button in upper right of IDE for customizing layout.
	 */
	get customizeLayoutButton(): Locator { return this.fullApp.getByLabel(CUSTOMIZE_LAYOUT_BUTTON_LABEL); }

	/**
	 * Locator for the panel part of the IDE.
	 */
	get panel(): Locator { return this.code.driver.currentPage.locator(PANEL); }

	/**
	 * Locator for the tabs in the panel used to navigate to different views.
	 */
	get panelViewsTab(): Locator { return getPaneViewTabs(this.panel); }

	/**
	 * The content of the panel. This is what should be tested if visible etc because
	 * the panel never is hidden, just collapsed.
	 * E.g. `await expect(positronLayouts.panelContent).not.toBeVisible();`
	 */
	get panelContent(): Locator { return this.panel.locator('.content'); }

	/**
	 * Locator for the button to expand the panel.
	 */
	get panelExpandButton(): Locator { return this.panel.getByLabel(PANEL_EXPAND_BUTTON_LABEL); }

	/**
	 * Locator for the auxiliary bar part of the IDE.
	 */
	get auxBar(): Locator { return this.code.driver.currentPage.locator(AUX_BAR); }

	/**
	 * Locator for the tabs in the auxiliary bar used to navigate to different views.
	 */
	get auxBarViewsTab(): Locator { return getPaneViewTabs(this.auxBar); }

	/**
	 * Locator for the sidebar part of the IDE.
	 */
	get sidebar(): Locator { return this.code.driver.currentPage.locator(SIDEBAR); }

	/**
	 * Locator for a view pane, found by the title in its header. The header can be
	 * hidden (a view alone in its container), but its title is still in the page.
	 * @param title The view's title, e.g. 'Plots'.
	 */
	viewPane(title: string): Locator {
		const page = this.code.driver.currentPage;
		return page.locator('.pane').filter({
			has: page.locator(':scope > .pane-header h3.title', { hasText: new RegExp(`^${title}$`, 'i') })
		});
	}

	constructor(private code: Code, private workbench: Workbench) { }

	/**
	 * Run a view's "Focus on X View" command by its id, without the Command Palette.
	 * The palette can rank another command first when given a command id.
	 * @param focusCommand The command id. Usually `<view id>.focus`, but some views
	 * register their own, e.g. 'positronVariables.focus'.
	 */
	async focusView(focusCommand: string): Promise<void> {
		await test.step(`Run ${focusCommand}`, async () => {
			await this.code.driver.executeCommand(focusCommand);
		});
	}

	/**
	 * Enter a known positron layout.
	 *
	 * Works by calling the command that sets the layout.
	 *
	 * @param layout Known layout to enter.
	 */
	async enterLayout(layout: keyof typeof positronLayoutPresets): Promise<void> {
		const titlebarDragRegion = this.code.driver.currentPage.locator('.titlebar-drag-region');
		if (await titlebarDragRegion.isVisible()) {
			await titlebarDragRegion.click();
		}
		await this.workbench.quickaccess.runCommand(positronLayoutPresets[layout], { keepOpen: true });
	}

	/**
	 * Resize the primary sidebar by dragging its right edge.
	 * Positive x widens the sidebar, negative x narrows it.
	 */
	async resizeSidebar(delta: { x: number }): Promise<void> {
		const sidebar = this.code.driver.currentPage.locator(SIDEBAR);
		const box = await sidebar.boundingBox();
		if (!box) {
			throw new Error('sidebar not found or not visible');
		}
		await this.code.driver.clickAndDrag({
			from: { x: box.x + box.width, y: box.y + box.height / 2 },
			delta: { x: delta.x },
		});
	}

	/**
	 * Resize the secondary sidebar (auxiliary bar / variables-side) by
	 * dragging its left edge. Negative x widens the bar, positive x narrows.
	 */
	async resizeAuxiliaryBar(delta: { x: number }): Promise<void> {
		const auxBar = this.code.driver.currentPage.locator('.part.auxiliarybar');
		const box = await auxBar.boundingBox();
		if (!box) {
			throw new Error('auxiliarybar not found or not visible');
		}
		await this.code.driver.clickAndDrag({
			from: { x: box.x, y: box.y + box.height / 2 },
			delta: { x: delta.x },
		});
	}

	/**
	 * Resize the bottom panel (console / terminal / output area) by dragging
	 * its top edge. Negative y makes the panel taller, positive y shorter.
	 */
	async resizePanel(delta: { y: number }): Promise<void> {
		const panel = this.code.driver.currentPage.locator('.part.panel');
		const box = await panel.boundingBox();
		if (!box) {
			throw new Error('panel not found or not visible');
		}
		await this.code.driver.clickAndDrag({
			from: { x: box.x + box.width / 2, y: box.y },
			delta: { y: delta.y },
		});
	}

	/**
	 * Resize the bottom panel to an exact pixel height, regardless of its
	 * current size. More reliable than resizePanel() across environments where
	 * the default panel height differs.
	 */
	async resizePanelToHeight(targetHeight: number): Promise<void> {
		const panel = this.code.driver.currentPage.locator('.part.panel');
		const box = await panel.boundingBox();
		if (!box) {
			throw new Error('panel not found or not visible');
		}
		await this.resizePanel({ y: box.height - targetHeight });
	}

	/**
	 * A bounding box getting that errors if the element is not found rather than returning null.
	 * @param locator Element locator to get bounding box of. E.g. `this.panelContent`.
	 * @returns Bounding box object
	 */
	async boundingBox(locator: Locator) {
		const boundingBox = await locator.boundingBox();

		if (!boundingBox) {
			throw new Error(`Error finding bounding box of element: element not found`);
		}

		return boundingBox;
	}

	/**
	 * Get just a specific property of the bounding box. Errors if the element is not found.
	 * @param locator Element locator to get bounding box of. E.g. `this.panelContent`.
	 * @param property Which property of the bounding box to return.
	 * @returns A number representing the property of the bounding box.
	 */
	async boundingBoxProperty(locator: Locator, property: 'x' | 'y' | 'width' | 'height') {
		const boundingBox = await this.boundingBox(locator);
		return boundingBox[property];
	}

	/**
	 * Assert which view container is currently active (showing) in the sidebar by
	 * its title. The sidebar can be visible while showing the wrong view, so this
	 * checks the actual active composite rather than mere visibility.
	 * @param title The expected title text of the active sidebar view (e.g. 'Chat').
	 */
	async expectActiveSidebarView(title: string): Promise<void> {
		await test.step(`Expect active sidebar view to be "${title}"`, async () => {
			await expect(this.sidebar.locator('.composite.title h2')).toHaveText(title);
		});
	}

	/**
	 * Assert that the main editor area is visible or not visible.
	 * @param visible Whether the main editor area should be visible.
	 */
	async expectEditorAreaToBeVisible(visible = true): Promise<void> {
		await test.step(`Expect editor area to be ${visible ? 'visible' : 'not visible'}`, async () => {
			const workbench = this.code.driver.currentPage.locator('.monaco-workbench');
			if (visible) {
				await expect(workbench).not.toHaveClass(/nomaineditorarea/);
			} else {
				await expect(workbench).toHaveClass(/nomaineditorarea/);
			}
		});
	}

	/**
	 * Assert that the bottom panel is visible or not visible.
	 * @param visible Whether the panel should be visible.
	 */
	async expectBottomPanelToBeVisible(visible = true): Promise<void> {
		await test.step(`Expect panel to be ${visible ? 'visible' : 'not visible'}`, async () => {
			if (visible) {
				await expect(this.panelContent).toBeVisible();
			} else {
				await expect(this.panelContent).not.toBeVisible();
			}
		});
	}

	/**
	 * Assert that an element has focus and that its focus ring shows on all four edges.
	 *
	 * Takes a screenshot of the focused element and checks that the pixels along each
	 * edge are the theme's focus border color. A child that paints over the edge, an
	 * ancestor that cuts it off, or a webview drawn above it all show up as gaps.
	 * @param focused The element that should have focus.
	 */
	async expectFullFocusRing(focused: Locator): Promise<void> {
		await test.step('Expect a full focus ring on the focused element', async () => {
			const page = this.code.driver.currentPage;
			try {
				await expect(focused).toBeFocused();
			} catch (error) {
				const actual = await page.evaluate(readFocusedElement);
				throw new Error(`Focus is on ${actual.description}\n${error}`);
			}

			// The last screenshot taken, attached to the report if the ring never shows
			let lastScreenshot: Buffer | undefined;
			try {
				await expect(async () => {
					const target = await page.evaluate(readFocusedElement);
					lastScreenshot = await page.screenshot({ clip: target.clip });
					const gaps = await page.evaluate(findFocusRingGaps, {
						png: lastScreenshot.toString('base64'),
						clip: target.clip,
						box: target.box,
						color: target.color,
						cornerSize: FOCUS_RING_CORNER_SIZE,
					});
					expect(gaps, `focus ring gaps on ${target.description}`).toEqual([]);
				}).toPass({ timeout: 15000 });
			} catch (error) {
				if (lastScreenshot) {
					await test.info().attach('focused-element', { body: lastScreenshot, contentType: 'image/png' });
				}
				throw error;
			}
		});
	}

	/**
	 * Assert that content drawn above the page, such as the Viewer's integrated browser,
	 * stays clear of a pane's focus ring. Screenshots of the window leave that content
	 * out, so `expectFullFocusRing` cannot see it cover the ring. This compares boxes
	 * instead: the content must stay 1px in from the pane's left, right, and bottom edges,
	 * and no further, or a strip of the pane's background shows around it.
	 * @param pane The pane whose ring must stay visible.
	 * @param content The element the content is drawn over.
	 */
	async expectClearOfFocusRing(pane: Locator, content: Locator): Promise<void> {
		await test.step('Expect content drawn above the page to leave room for the focus ring', async () => {
			await expect(async () => {
				const paneBox = await this.boundingBox(pane);
				const contentBox = await this.boundingBox(content);
				const space = {
					left: contentBox.x - paneBox.x,
					right: (paneBox.x + paneBox.width) - (contentBox.x + contentBox.width),
					bottom: (paneBox.y + paneBox.height) - (contentBox.y + contentBox.height),
				};
				const message = `space between the content and the pane edges: ${JSON.stringify(space)}`;
				expect(Math.min(space.left, space.right, space.bottom), message).toBeGreaterThanOrEqual(1);
				expect(Math.max(space.left, space.right, space.bottom), message).toBeLessThan(2);
			}).toPass({ timeout: 15000 });
		});
	}
}

/**
 * Pixels at each end of an edge that the ring check skips, in CSS pixels. Corners
 * can be rounded or anti-aliased.
 */
const FOCUS_RING_CORNER_SIZE = 4;

/**
 * Runs in the page. Returns the focused element's box clamped to the window, a
 * screenshot area a little larger than the box, and the theme's focus border color
 * as RGB.
 */
function readFocusedElement() {
	const element = document.activeElement as HTMLElement;
	const rect = element.getBoundingClientRect();
	const box = {
		left: Math.max(0, rect.left),
		top: Math.max(0, rect.top),
		right: Math.min(window.innerWidth, rect.right),
		bottom: Math.min(window.innerHeight, rect.bottom),
	};

	// Whole pixels with a small margin, so rounding never cuts off an edge
	const margin = 2;
	const clipLeft = Math.max(0, Math.floor(box.left) - margin);
	const clipTop = Math.max(0, Math.floor(box.top) - margin);
	const clipRight = Math.min(window.innerWidth, Math.ceil(box.right) + margin);
	const clipBottom = Math.min(window.innerHeight, Math.ceil(box.bottom) + margin);

	const probe = document.createElement('div');
	probe.style.color = 'var(--vscode-focusBorder)';
	(document.querySelector('.monaco-workbench') ?? document.body).appendChild(probe);
	const channels = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
	probe.remove();

	const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/).join('.') : '';
	return {
		box,
		clip: { x: clipLeft, y: clipTop, width: clipRight - clipLeft, height: clipBottom - clipTop },
		color: [channels[0], channels[1], channels[2]],
		description: `${element.tagName.toLowerCase()}${classes ? '.' + classes : ''} at x ${rect.left} y ${rect.top}, ${rect.width} x ${rect.height}, scale ${window.devicePixelRatio}`,
	};
}

/**
 * Runs in the page, so it can only use its arguments. Decodes a screenshot that
 * contains the focused element and returns one entry per edge where the focus ring is
 * not fully visible, e.g. "left: 60% hidden, first gap at 12px". An empty list means
 * the ring is complete.
 */
async function findFocusRingGaps({ png, clip, box, color, cornerSize }: {
	png: string;
	clip: { x: number; y: number; width: number; height: number };
	box: { left: number; top: number; right: number; bottom: number };
	color: number[];
	cornerSize: number;
}) {
	const bytes = Uint8Array.from(atob(png), character => character.charCodeAt(0));
	const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
	const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
	const context = canvas.getContext('2d')!;
	context.drawImage(bitmap, 0, 0);
	const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;

	// Device pixels per CSS pixel. The 1px ring covers about this many pixel rows, and
	// may start part of a row off when the element has a fractional position.
	const scale = bitmap.width / clip.width;
	const depth = Math.ceil(scale) + 2;
	const corner = Math.round(cornerSize * scale);

	// The element's edges in screenshot pixels
	const left = Math.floor((box.left - clip.x) * scale);
	const top = Math.floor((box.top - clip.y) * scale);
	const right = Math.ceil((box.right - clip.x) * scale) - 1;
	const bottom = Math.ceil((box.bottom - clip.y) * scale) - 1;

	const matches = (x: number, y: number) => {
		if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) {
			return false;
		}
		const offset = (y * bitmap.width + x) * 4;
		const distance = Math.abs(pixels[offset] - color[0]) + Math.abs(pixels[offset + 1] - color[1]) + Math.abs(pixels[offset + 2] - color[2]);
		return distance <= 60;
	};

	// Each edge: where it runs, and the direction that steps into the element. The
	// search starts one pixel outside the edge to allow for rounding.
	const edges = [
		{ name: 'top', from: left, to: right, point: (i: number) => [i, top - 1], inward: [0, 1] },
		{ name: 'bottom', from: left, to: right, point: (i: number) => [i, bottom + 1], inward: [0, -1] },
		{ name: 'left', from: top, to: bottom, point: (i: number) => [left - 1, i], inward: [1, 0] },
		{ name: 'right', from: top, to: bottom, point: (i: number) => [right + 1, i], inward: [-1, 0] },
	];

	const gaps: string[] = [];
	for (const edge of edges) {
		let checked = 0;
		let hidden = 0;
		let firstGap = -1;
		for (let i = edge.from + corner; i <= edge.to - corner; i++) {
			const [x, y] = edge.point(i);
			let found = false;
			for (let step = 0; step < depth && !found; step++) {
				found = matches(x + edge.inward[0] * step, y + edge.inward[1] * step);
			}
			checked++;
			if (!found) {
				hidden++;
				if (firstGap < 0) {
					firstGap = i - edge.from;
				}
			}
		}
		if (hidden > 0) {
			gaps.push(`${edge.name}: ${Math.round(100 * hidden / checked)}% hidden, first gap at ${Math.round(firstGap / scale)}px`);
		}
	}
	return gaps;
}

function getPaneViewTabs(locator: Locator) {
	return locator.getByLabel(VIEW_TABS_LABEL).getByRole('tab');
}
