/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isNewUIEnabled } from './newUIStartup.js';

/**
 * Whether the top action bar is hidden. The New UI has no top action bar: the
 * title bar and the left column hold its controls. With the New UI off, the
 * bar follows its own setting.
 *
 * @param hiddenBySetting Whether the `workbench.topActionBar.visible` setting hides the bar.
 */
export function isTopActionBarHidden(hiddenBySetting: boolean, newUI = isNewUIEnabled()): boolean {
	return newUI || hiddenBySetting;
}
