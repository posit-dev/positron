/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { rightColumnTabsToRestore } from '../../common/newUIRightColumn.js';

describe('rightColumnTabsToRestore', () => {
	it('puts the last active tab first when it is still open', () => {
		expect(rightColumnTabsToRestore('plots', ['console', 'plots', 'help'])).toEqual(['plots', 'console', 'help']);
	});

	it('a new workspace opens the first open tab, not a last active tab the user closed', () => {
		// The last active tab is saved per workspace and falls back to Console. Open tabs are saved per profile.
		expect(rightColumnTabsToRestore('console', ['plots', 'help'])).toEqual(['plots', 'help']);
	});

	it('opens nothing when no tab is open, so the views list shows', () => {
		expect({
			firstStart: rightColumnTabsToRestore('console', []),
			noLastActive: rightColumnTabsToRestore(undefined, []),
		}).toEqual({ firstStart: [], noLastActive: [] });
	});
});
