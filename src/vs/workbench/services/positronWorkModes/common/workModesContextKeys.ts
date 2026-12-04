/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

/**
 * Whether work modes are on in this window. Set once at startup from the
 * setting, so a `when` clause does not change until the window reloads.
 * Kept free of other imports so upstream files can read it cheaply.
 */
export const PositronWorkModesEnabledContext = new RawContextKey<boolean>('positronWorkModes.enabled', false, localize('positron.workModes.enabledContext', "Whether work modes are on in this window."));

/** True while work modes are off. Hides commands that would open the bottom panel or move views. */
export const PositronWorkModesDisabledContext = PositronWorkModesEnabledContext.negate();

/** The current mode of this window. Set only while work modes are on. */
export const PositronWorkModeContext = new RawContextKey<string | undefined>('positronWorkMode', undefined, localize('positron.workModes.currentContext', "The current work mode of the window."));
