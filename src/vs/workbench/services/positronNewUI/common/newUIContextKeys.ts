/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

/**
 * Whether the New UI is on in this window. Set once at startup from the
 * setting, so a `when` clause does not change until the window reloads.
 * Kept free of other imports so upstream files can read it cheaply.
 */
export const PositronNewUIEnabledContext = new RawContextKey<boolean>('positronNewUI.enabled', false, localize('positron.newUI.enabledContext', "Whether the New UI is on in this window."));

/** True while the New UI is off. Hides commands that would open the bottom panel or move views. */
export const PositronNewUIDisabledContext = PositronNewUIEnabledContext.negate();

/** Whether keyboard focus is in the right column's tab row. Set only while the New UI is on. */
export const PositronRightColumnTabFocusedContext = new RawContextKey<boolean>('positronNewUI.rightColumnTabFocused', false, localize('positron.newUI.rightColumnTabFocusedContext', "Whether keyboard focus is in the right column's tab row."));
