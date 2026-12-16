/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DataExplorerWidthClass, getWidthClass } from '../../common/dataExplorerWidthClass.js';

describe('getWidthClass', () => {
	it('picks a width class from the width when there is no previous one', () => {
		const widths = [1, 300, 449, 450, 700, 899, 900, 2000];
		expect(widths.map(width => [width, getWidthClass(width, undefined)])).toEqual([
			[1, 'narrow'],
			[300, 'narrow'],
			[449, 'narrow'],
			[450, 'medium'],
			[700, 'medium'],
			[899, 'medium'],
			[900, 'wide'],
			[2000, 'wide'],
		]);
	});

	it('keeps the previous width class inside the 16px band around each limit', () => {
		const cases: [number, DataExplorerWidthClass][] = [
			[455, 'narrow'],
			[445, 'medium'],
			[905, 'medium'],
			[895, 'wide'],
		];
		expect(cases.map(([width, previous]) => getWidthClass(width, previous))).toEqual([
			'narrow',
			'medium',
			'medium',
			'wide',
		]);
	});

	it('changes the width class once the width leaves the band', () => {
		const cases: [number, DataExplorerWidthClass][] = [
			[458, 'narrow'],
			[441, 'medium'],
			[908, 'medium'],
			[891, 'wide'],
		];
		expect(cases.map(([width, previous]) => getWidthClass(width, previous))).toEqual([
			'medium',
			'narrow',
			'wide',
			'medium',
		]);
	});

	it('does not keep a previous width class that is not on either side of the limit', () => {
		// A jump from wide to just inside the narrow limit's band picks from the width.
		expect([getWidthClass(445, 'wide'), getWidthClass(455, 'wide')]).toEqual(['narrow', 'medium']);
	});

	it('keeps the previous width class at width 0, while the Data Explorer is hidden', () => {
		expect([
			getWidthClass(0, 'narrow'),
			getWidthClass(0, 'medium'),
			getWidthClass(0, 'wide'),
			getWidthClass(0, undefined),
		]).toEqual(['narrow', 'medium', 'wide', undefined]);
	});
});
