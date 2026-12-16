/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { compileExclusionPatterns, isPathExcluded } from './exclusionPatterns.js';

/** Which of `paths` the setting `value` excludes, and what was reported. */
function check(value: unknown, paths: string[]) {
	const { matchers, problems } = compileExclusionPatterns(value);
	return { excluded: paths.filter(p => isPathExcluded(matchers, p)), problems };
}

const PATHS = ['/proj/.env', '/proj/secrets/key.txt', '/proj/src/main.py'];

describe('compileExclusionPatterns', () => {
	it('matches basename-only patterns against the basename and path patterns against the path', () => {
		expect(check(['.env', '**/secrets/**'], PATHS)).toEqual({
			excluded: ['/proj/.env', '/proj/secrets/key.txt'],
			problems: [],
		});
	});

	it('excludes nothing when the setting is unset', () => {
		expect(check(undefined, PATHS)).toEqual({ excluded: [], problems: [] });
	});

	it('treats a lone string as one pattern rather than dropping it', () => {
		expect(check('*.env', PATHS)).toEqual({ excluded: ['/proj/.env'], problems: [] });
	});

	it('skips entries that are not strings and keeps the rest', () => {
		const { excluded, problems } = check([42, null, '.env'], PATHS);
		expect(excluded).toEqual(['/proj/.env']);
		expect(problems).toHaveLength(2);
	});

	it('skips a pattern minimatch rejects and keeps the rest', () => {
		const { excluded, problems } = check(['x'.repeat(70 * 1024), '.env'], PATHS);
		expect(excluded).toEqual(['/proj/.env']);
		expect(problems).toEqual([expect.stringContaining('pattern is too long')]);
	});

	it('reports a value of the wrong type and excludes nothing', () => {
		const { excluded, problems } = check({ '.env': true }, PATHS);
		expect(excluded).toEqual([]);
		expect(problems).toHaveLength(1);
	});
});
