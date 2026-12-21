/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isTopActionBarHidden } from '../../common/newUITopBar.js';

describe('New UI top bar', () => {
	it('the top bar stays hidden in the New UI', () => {
		expect([isTopActionBarHidden(false, true), isTopActionBarHidden(true, true)]).toEqual([true, true]);
	});

	it('setting off: the top bar follows its own setting', () => {
		expect([isTopActionBarHidden(false, false), isTopActionBarHidden(true, false)]).toEqual([false, true]);
	});

	it('setting off by default: the top bar follows its own setting', () => {
		expect([isTopActionBarHidden(false), isTopActionBarHidden(true)]).toEqual([false, true]);
	});
});
