/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Page } from '@playwright/test';

/**
 * Whether the app's test driver can run a command by id (`code.driver.executeCommand`).
 * The driver (`window.driver`) ships inside the app: Workbench builds don't include it,
 * and releases before 2026.08 have it without `executeCommand`. Fall back to the command
 * palette where this is false.
 */
export async function driverCanExecuteCommands(page: Page): Promise<boolean> {
	return await page.evaluate(() => {
		const driver: { executeCommand?: unknown } | undefined = Reflect.get(window, 'driver');
		return typeof driver?.executeCommand === 'function';
	});
}
