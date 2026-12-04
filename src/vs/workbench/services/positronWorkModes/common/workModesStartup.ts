/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Whether work modes are on in this window, as read from the setting when the
 * window started. Set once by the desktop and web entry points right after the
 * settings service loads, before any workbench service is created. Code that
 * runs before services exist, or that cannot depend on the work mode service,
 * reads it here.
 */
let workModesEnabled = false;

/** Whether work modes are on in this window. False until the settings service loads. */
export function isWorkModesEnabled(): boolean {
	return workModesEnabled;
}

/** Records whether work modes are on. Called once, at startup. */
export function setWorkModesEnabled(value: boolean): void {
	workModesEnabled = value;
}
