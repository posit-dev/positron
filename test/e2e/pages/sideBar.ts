/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/


import { Code } from '../infra/code';

const HIDE_SECONDARY_SIDE_BAR = '[aria-label^="Hide Secondary Side Bar"]';

/*
 *  Reuseable Positron sidebar functionality for tests to leverage.
 */
export class SideBar {

	constructor(private code: Code) { }

	async closeSecondarySideBar() {
		this.code.logger.log('Hiding secondary side bar');
		await this.code.driver.currentPage.locator(HIDE_SECONDARY_SIDE_BAR).click();
	}

	async openSession() {
		this.code.logger.log('Opening session');
		// The tab's name can end with its keybinding, for example "Session (Ctrl+Shift+H)".
		await this.code.driver.currentPage.getByLabel('Active View Switcher').getByRole('tab', { name: /^Session\b/ }).click();
	}
}
