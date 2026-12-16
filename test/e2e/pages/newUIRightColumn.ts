/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator } from '@playwright/test';
import { Code } from '../infra/code';
import { QuickAccess } from './quickaccess';

const RIGHT_COLUMN = '[id="workbench.parts.auxiliarybar"]';
const TAB = '.positron-rc-tab[role="tab"]';
const GROUP = '.positron-rc-group';
const GROUP_BODY = '.positron-rc-group-body';
const SPLIT_DOWN_COMMAND = 'positron.newUI.splitRightColumnGroupDown';
const SPLIT_RIGHT_COMMAND = 'positron.newUI.splitRightColumnGroupRight';
const JOIN_COMMAND = 'positron.newUI.joinRightColumnGroups';
const VIEWS_LIST = '.positron-views-list';
const VIEW_GROUP_IN_EDITOR_TAB = '.positron-view-group-editor';
const EDITOR_AREA = '[id="workbench.parts.editor"]';
const TITLE_BAR = '[id="workbench.parts.titlebar"]';
const SIDE_BAR_VIEW_HEADER = '.part.sidebar .pane-header';
const EDITOR_AREA_WITH_FOCUS = '.part.editor:focus-within';

const PROBLEMS_STATUS_BAR_ENTRY = '[id="status.problems"]';

const TOGGLE_COLUMN_COMMAND = 'workbench.action.toggleAuxiliaryBar';

/** The command that opens each view group the tests open without the views list. */
const OPEN_VIEW_GROUP_COMMANDS = {
	Console: 'workbench.panel.positronConsole.focus',
	Help: 'workbench.panel.positronHelp.focus',
	Plots: 'workbench.panel.positronPlots.focus',
	Terminal: 'workbench.action.terminal.focus',
};

export type RightColumnViewGroup = keyof typeof OPEN_VIEW_GROUP_COMMANDS;

/**
 * The right column of the New UI (`workbench.experimental.newUI`). It is the secondary side bar.
 * Its tabs are view groups, each tab can be closed, and it shows a list of view groups when no
 * tab is open.
 */
export class NewUIRightColumn {

	/** The right column. */
	get column(): Locator { return this.code.driver.currentPage.locator(RIGHT_COLUMN); }

	/** The open tabs, in tab row order. */
	get tabs(): Locator { return this.column.locator(TAB); }

	/** The tab groups, in the order they were made. */
	get groups(): Locator { return this.column.locator(GROUP); }

	/** The tabs of the group that holds a view group's tab. */
	groupTabsOf(name: string): Locator {
		return this.groups.filter({ has: this.code.driver.currentPage.getByRole('tab', { name, exact: true }) }).locator(TAB);
	}

	/** The content area of the group that holds a view group's tab. */
	groupBodyOf(name: string): Locator {
		return this.groups.filter({ has: this.code.driver.currentPage.getByRole('tab', { name, exact: true }) }).locator(GROUP_BODY);
	}

	/** The list of view groups the column shows when no tab is open. */
	get viewsList(): Locator { return this.column.locator(VIEWS_LIST); }

	/** The rows of the views list, in order. */
	get viewsListRows(): Locator { return this.viewsList.getByRole('button'); }

	/** The Views button in the title bar. It opens the Views menu. */
	get viewsButton(): Locator { return this.code.driver.currentPage.locator(TITLE_BAR).getByRole('button', { name: 'Views', exact: true }); }

	/** The headers of the views in the side bar's open view group. */
	get sideBarViewHeaders(): Locator { return this.code.driver.currentPage.locator(SIDE_BAR_VIEW_HEADER); }

	/** The content of a view group that shows in an editor tab. */
	get viewGroupInEditorTab(): Locator { return this.code.driver.currentPage.locator(VIEW_GROUP_IN_EDITOR_TAB); }

	/** The editor tab of a view group. */
	editorTab(name: string | RegExp): Locator {
		return this.code.driver.currentPage.locator(EDITOR_AREA).getByRole('tab', { name, exact: true });
	}

	constructor(private code: Code, private quickaccess: QuickAccess) { }

	/** A view group's item in the open Views menu. */
	viewsMenuItem(name: string): Locator {
		return this.code.driver.currentPage.getByRole('menuitemcheckbox', { name, exact: true });
	}

	/** The tab of a view group. */
	tab(name: string): Locator {
		return this.column.getByRole('tab', { name, exact: true });
	}

	/** The close button on a view group's tab. */
	closeButton(name: string): Locator {
		return this.tab(name).getByRole('button', { name: `Close ${name}`, exact: true });
	}

	/** The row of a view group in the views list. */
	viewsListRow(name: string): Locator {
		return this.viewsList.getByRole('button', { name, exact: true });
	}

	/**
	 * Action: Open a view group as a tab with its command.
	 * @param name The view group to open.
	 */
	async openViewGroup(name: RightColumnViewGroup): Promise<void> {
		await test.step(`Open the ${name} tab in the right column`, async () => {
			await this.quickaccess.runCommand(OPEN_VIEW_GROUP_COMMANDS[name]);
			await this.expectActiveTab(name);
		});
	}

	/**
	 * Action: Close a tab with its close button.
	 * @param name The view group whose tab closes.
	 */
	async closeTab(name: string): Promise<void> {
		await test.step(`Close the ${name} tab in the right column`, async () => {
			// The button shows on hover when the tab is not the active one.
			await this.tab(name).hover();
			await this.closeButton(name).click();
			await expect(this.tab(name)).toHaveCount(0);
		});
	}

	/**
	 * Action: Close every open tab, so that the column shows its views list.
	 */
	async closeAllTabs(): Promise<void> {
		await test.step('Close every tab in the right column', async () => {
			// A tab row that is too narrow keeps some open tabs out of the row until others close,
			// so close the first tab until none is left.
			await expect(async () => {
				while (await this.tabs.count() > 0) {
					const remaining = await this.tabs.count();
					await this.tabs.first().hover();
					await this.tabs.first().getByRole('button', { name: /^Close / }).click({ timeout: 2000 });
					await expect(this.tabs).not.toHaveCount(remaining, { timeout: 2000 });
				}
				await expect(this.tabs).toHaveCount(0, { timeout: 1000 });
			}).toPass({ timeout: 30000 });
			await expect(this.viewsList).toBeVisible();
		});
	}

	/**
	 * Action: Close every open tab, then open the given view groups, leaving the last one active.
	 * @param names The view groups to open.
	 */
	async resetTabs(names: RightColumnViewGroup[]): Promise<void> {
		await this.closeAllTabs();
		for (const name of names) {
			await this.openViewGroup(name);
		}
	}

	/**
	 * Action: Open a view group as a tab from its row in the views list.
	 * @param name The view group to open.
	 */
	async openFromViewsList(name: string): Promise<void> {
		await test.step(`Open ${name} from the right column's views list`, async () => {
			await this.viewsListRow(name).click();
			await this.expectActiveTab(name);
		});
	}

	/**
	 * Action: Pick a view group from the Views menu.
	 * @param name The view group to pick.
	 */
	async pickFromViewsMenu(name: string): Promise<void> {
		await test.step(`Pick ${name} from the Views menu`, async () => {
			await this.viewsButton.click();
			// A mouse click on a menu item does not reach it reliably, and a toast can cover the
			// item, so pick with the keyboard.
			await this.viewsMenuItem(name).focus();
			await this.viewsMenuItem(name).press('Enter');
			await expect(this.viewsMenuItem(name)).toBeHidden();
		});
	}

	/**
	 * Action: Click the Problems entry in the status bar. It opens the Problems view, or closes
	 * the view when it already shows.
	 */
	async toggleProblemsFromStatusBar(): Promise<void> {
		await test.step('Click the Problems entry in the status bar', async () => {
			await this.code.driver.currentPage.locator(PROBLEMS_STATUS_BAR_ENTRY).click();
		});
	}

	/**
	 * Action: Move the shown tab of the last focused group into a new group.
	 * @param direction Below the group, or to its right.
	 */
	async splitGroup(direction: 'down' | 'right'): Promise<void> {
		await test.step(`Split the right column group ${direction}`, async () => {
			await this.quickaccess.runCommand(direction === 'down' ? SPLIT_DOWN_COMMAND : SPLIT_RIGHT_COMMAND);
		});
	}

	/**
	 * Action: Put every tab in one group.
	 */
	async joinGroups(): Promise<void> {
		await test.step('Join all right column groups', async () => {
			await this.quickaccess.runCommand(JOIN_COMMAND);
		});
	}

	/**
	 * Verify: The column has these groups, each with these tabs in this order. Groups can be in
	 * any order.
	 * @param groups The tabs of each group.
	 */
	async expectGroups(groups: string[][]): Promise<void> {
		await test.step(`Expect right column groups: ${groups.map(tabs => `[${tabs.join(', ')}]`).join(' ')}`, async () => {
			await expect(this.groups).toHaveCount(groups.length);
			for (const tabs of groups) {
				await expect(async () => {
					const names = await this.groupTabsOf(tabs[0]).evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
					expect(names).toEqual(tabs);
				}).toPass({ timeout: 10000 });
			}
		});
	}

	/**
	 * Action: Hide the right column when it shows, or show it when it is hidden.
	 */
	async toggleColumn(): Promise<void> {
		await test.step('Toggle the right column', async () => {
			await this.quickaccess.runCommand(TOGGLE_COLUMN_COMMAND);
		});
	}

	/**
	 * Verify: The open tabs are exactly these view groups. Order does not matter.
	 * @param names The view groups expected to have a tab.
	 */
	async expectOpenTabs(names: string[]): Promise<void> {
		await test.step(`Expect right column tabs: ${names.join(', ') || 'none'}`, async () => {
			await expect(this.tabs).toHaveCount(names.length);
			for (const name of names) {
				await expect(this.tab(name)).toBeVisible();
			}
		});
	}

	/**
	 * Verify: A view group's tab is the active one.
	 * @param name The view group expected to be active.
	 */
	async expectActiveTab(name: string): Promise<void> {
		await test.step(`Expect the ${name} tab to be active in the right column`, async () => {
			await expect(this.tab(name)).toHaveAttribute('aria-selected', 'true');
		});
	}

	/**
	 * Verify: The column shows its views list and no tab.
	 */
	async expectViewsListShown(): Promise<void> {
		await test.step('Expect the right column to show its views list', async () => {
			await expect(this.viewsList).toBeVisible();
			await expect(this.tabs).toHaveCount(0);
		});
	}

	/**
	 * Verify: Keyboard focus is in the editor area.
	 */
	async expectFocusInEditorArea(): Promise<void> {
		await test.step('Expect keyboard focus in the editor area', async () => {
			await expect(this.code.driver.currentPage.locator(EDITOR_AREA_WITH_FOCUS)).toBeVisible();
		});
	}

	/**
	 * Action: Drag an element and drop it on another one. The pointer moves in
	 * small steps, because a drop target in the workbench accepts a drop only
	 * after it saw the pointer move over it.
	 * @param at Where on the target to drop, as fractions of its width and height. The middle by default.
	 */
	async dragAndDrop(source: Locator, target: Locator, at: { x: number; y: number } = { x: 0.5, y: 0.5 }): Promise<void> {
		await test.step('Drag and drop', async () => {
			const page = this.code.driver.currentPage;
			const box = await target.boundingBox();
			if (!box) {
				throw new Error('The drop target is not visible');
			}
			await source.hover();
			await page.mouse.down();
			await page.mouse.move(box.x + box.width * at.x, box.y + box.height * at.y, { steps: 20 });
			await page.mouse.up();
		});
	}
}
