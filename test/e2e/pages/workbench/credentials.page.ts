/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator } from '@playwright/test';
import { Code } from '../../infra/code.js';
import { QuickAccess } from '../quickaccess.js';
import { Toasts } from '../dialog-toasts.js';
import { completeWorkbenchSnowflakeSignIn } from '../../utils/snowflakeOAuth.js';

/**
 * The Available Credentials view (contributed by the rstudio.rstudio-workbench extension), where
 * the user activates a managed credential or a Snowflake role in a session that is already open.
 */
export class CredentialsPage {
	private get page() { return this.code.driver.currentPage; }

	get tree(): Locator { return this.page.getByRole('tree', { name: 'Available Credentials' }); }

	constructor(private code: Code, private quickaccess: QuickAccess, private toasts: Toasts) { }

	async openView(): Promise<void> {
		await test.step('Open Available Credentials view', async () => {
			await this.quickaccess.runCommand('availableCredentials.focus');
			await expect(this.tree).toBeVisible();
		});
	}

	/**
	 * Activate a Snowflake role in the session. Each activation is a new sign-in to Snowflake, which
	 * Positron opens in a new tab after the user accepts the external website prompt.
	 *
	 * @param account The Snowflake account row, for example 'POSIT_SOFTWARE_PBC_DEV'.
	 * @param role The role row under the account, for example 'Default Role'.
	 */
	async activateSnowflakeRole(account: string, role: string): Promise<void> {
		await test.step(`Activate Snowflake role: ${role}`, async () => {
			const accountRow = this.tree.getByRole('treeitem', { name: account });
			const roleRow = this.tree.getByRole('treeitem', { name: role });
			if (await accountRow.getAttribute('aria-expanded') !== 'true') {
				await accountRow.click();
			}
			// Soon after the session starts the action can fail with "This credential cannot be
			// activated", so retry until the external website prompt shows.
			const openButton = this.page.getByRole('dialog').getByRole('button', { name: 'Open', exact: true });
			await expect(async () => {
				if (await openButton.isVisible()) {
					return;
				}
				// The row's action bar renders only while the row is selected or hovered.
				await roleRow.click();
				await roleRow.getByRole('button', { name: 'Activate in Session' }).click();
				await expect(openButton).toBeVisible({ timeout: 5000 });
			}).toPass({ timeout: 60000 });

			const [oauthPage] = await Promise.all([
				this.page.context().waitForEvent('page'),
				openButton.click(),
			]);
			await completeWorkbenchSnowflakeSignIn(oauthPage, this.code.logger, 'Workbench/Snowflake role');

			await this.toasts.waitForAppear(new RegExp(`${account}.*credentials have been activated`), { timeout: 30000 });
		});
	}
}
