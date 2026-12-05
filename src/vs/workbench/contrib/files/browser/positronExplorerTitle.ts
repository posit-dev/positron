/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILocalizedString } from '../../../../nls.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';

/**
 * A title that reads as `files` with work modes on and as `explorer` otherwise.
 * It reads the flag each time, so registering it at file load is fine.
 */
export function workModesExplorerTitle(explorer: ILocalizedString, files: ILocalizedString): ILocalizedString {
	return {
		get value() { return isWorkModesEnabled() ? files.value : explorer.value; },
		get original() { return isWorkModesEnabled() ? files.original : explorer.original; },
	};
}

/** Picks the View menu label: `files` with work modes on, `explorer` otherwise. */
export function workModesExplorerMnemonic(explorer: string, files: string): string {
	return isWorkModesEnabled() ? files : explorer;
}
