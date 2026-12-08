/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { NEW_UI_ENABLED_KEY } from './newUIConfiguration.js';

/**
 * Whether the New UI is on in this window, as read from the setting when the
 * window started. Set once by the desktop and web entry points right after the
 * settings service loads, before any workbench service is created. Code that
 * runs before services exist reads it here.
 */
let newUIEnabled = false;

/** Whether the New UI is on in this window. False until the settings service loads. */
export function isNewUIEnabled(): boolean {
	return newUIEnabled;
}

/** Records whether the New UI is on. Called once, at startup. */
export function setNewUIEnabled(value: boolean): void {
	newUIEnabled = value;
}

/** Records whether the New UI is on, from the setting. Called once by the desktop and web entry points. */
export function initNewUIFromConfiguration(configurationService: IConfigurationService): void {
	setNewUIEnabled(configurationService.getValue<boolean>(NEW_UI_ENABLED_KEY) === true);
}
