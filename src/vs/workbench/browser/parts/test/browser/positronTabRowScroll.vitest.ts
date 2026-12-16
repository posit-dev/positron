/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { scrollLeftToRevealTab } from '../../positronTabRowScroll.js';

describe('scrollLeftToRevealTab', () => {
	it('scrolls only as far as needed to bring the tab into view', () => {
		// The row shows 200px and is scrolled by 100px, so 100 to 300 is on screen.
		expect({
			inView: scrollLeftToRevealTab(100, 200, 150, 100),
			cutOffAtStart: scrollLeftToRevealTab(100, 200, 40, 100),
			cutOffAtEnd: scrollLeftToRevealTab(100, 200, 250, 100),
			widerThanRow: scrollLeftToRevealTab(0, 200, 300, 250),
		}).toEqual({ inView: 100, cutOffAtStart: 40, cutOffAtEnd: 150, widerThanRow: 300 });
	});
});
