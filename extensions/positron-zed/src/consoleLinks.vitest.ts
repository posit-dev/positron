/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { findFileLocations } from './consoleLinks';

describe('findFileLocations', () => {
	it('finds an absolute path with a line', () => {
		expect(findFileLocations('see /home/u/_targets.R:12 for details')).toEqual([
			{ startIndex: 4, length: 21, path: '/home/u/_targets.R', line: 12, column: undefined },
		]);
	});

	it('finds a column after the line', () => {
		expect(findFileLocations('/a/b.txt:3:7')).toEqual([
			{ startIndex: 0, length: 12, path: '/a/b.txt', line: 3, column: 7 },
		]);
	});

	it('finds a Windows path', () => {
		expect(findFileLocations('at C:\\Users\\u\\a.R:4')).toEqual([
			{ startIndex: 3, length: 16, path: 'C:\\Users\\u\\a.R', line: 4, column: undefined },
		]);
	});

	it('finds every location in a line', () => {
		expect(findFileLocations('/a.R:1 and /b.R:2').map(location => location.path)).toEqual(['/a.R', '/b.R']);
	});

	it('ignores paths without a line, relative paths, and URLs', () => {
		expect(findFileLocations('/a/b.txt foo.R:3 http://host:80/x:5')).toEqual([]);
	});
});
