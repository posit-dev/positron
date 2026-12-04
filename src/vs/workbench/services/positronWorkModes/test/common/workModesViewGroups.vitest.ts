/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { SHOW_MOVED_VIEW_MENU_WHEN } from '../../common/workModesViewGroups.js';

/** A context where every key is unset except the ones given. */
function contextWith(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

describe('Show Outline and Show Timeline menu items', () => {
	const files = { viewContainer: 'workbench.view.explorer' };

	it('are absent from the Files menu with work modes off', () => {
		expect(SHOW_MOVED_VIEW_MENU_WHEN?.evaluate(contextWith(files))).toBe(false);
	});

	it('show in the Files menu with work modes on, and in no other view group', () => {
		expect({
			files: SHOW_MOVED_VIEW_MENU_WHEN?.evaluate(contextWith({ ...files, 'positronWorkModes.enabled': true })),
			sourceControl: SHOW_MOVED_VIEW_MENU_WHEN?.evaluate(contextWith({ viewContainer: 'workbench.view.scm', 'positronWorkModes.enabled': true })),
		}).toEqual({ files: true, sourceControl: false });
	});
});
