/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { PositronRecentSavedValues } from '../../positronRecentSavedValues.js';

describe('PositronRecentSavedValues', () => {
	it('knows a value it saved a moment ago, and forgets it after a while', () => {
		let now = 1000;
		const values = new PositronRecentSavedValues(2000, () => now);
		values.add('first');
		now += 500;
		values.add('second');

		const soon = { first: values.has('first'), second: values.has('second'), other: values.has('other') };
		now += 1600;
		const later = { first: values.has('first'), second: values.has('second') };

		expect({ soon, later }).toEqual({
			soon: { first: true, second: true, other: false },
			later: { first: false, second: true },
		});
	});
});
