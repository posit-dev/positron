/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContext } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { PositronWorkModesSidebarListFocusContext, WORK_MODES_SIDEBAR_ARROW_KEY_WHEN } from '../../workModesSidebarKeyboard.js';

/** A context where every key is unset except the ones given. */
function contextWith(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

describe('work modes arrow key commands', () => {
	it('do not take the arrow keys in a window without work modes', () => {
		expect(WORK_MODES_SIDEBAR_ARROW_KEY_WHEN?.evaluate(contextWith({}))).toBe(false);
		expect(WORK_MODES_SIDEBAR_ARROW_KEY_WHEN?.evaluate(contextWith({ [PositronWorkModesSidebarListFocusContext.key]: true }))).toBe(false);
	});

	it('take the arrow keys while work modes are on and a list has focus', () => {
		expect(WORK_MODES_SIDEBAR_ARROW_KEY_WHEN?.evaluate(contextWith({ 'positronWorkModes.enabled': true, [PositronWorkModesSidebarListFocusContext.key]: true }))).toBe(true);
	});
});
