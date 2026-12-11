/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILocalizedString } from '../../../../nls.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';

/**
 * A title that reads as `files` with the New UI on and as `explorer` otherwise.
 * It reads the flag each time, so registering it at file load is fine.
 */
export function newUIExplorerTitle(explorer: ILocalizedString, files: ILocalizedString): ILocalizedString {
	return {
		get value() { return isNewUIEnabled() ? files.value : explorer.value; },
		get original() { return isNewUIEnabled() ? files.original : explorer.original; },
	};
}

/** Picks the View menu label: `files` with the New UI on, `explorer` otherwise. */
export function newUIExplorerMnemonic(explorer: string, files: string): string {
	return isNewUIEnabled() ? files : explorer;
}
