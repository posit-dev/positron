/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import minimatch from 'minimatch';

/** One compiled exclusion pattern. */
export interface ExclusionMatcher {
	/** Patterns without a '/' match the basename only. */
	basenameOnly: boolean;
	matcher: minimatch.IMinimatch;
}

/** The result of {@link compileExclusionPatterns}. */
export interface CompiledExclusions {
	matchers: ExclusionMatcher[];
	/** Why parts of the setting were skipped, for the log. */
	problems: string[];
}

/**
 * Compile an exclusions setting value. The value comes straight from the
 * user's settings, so it is not trusted to match the schema: a lone string is
 * treated as one pattern rather than dropped (it is meant to exclude
 * something), and entries that aren't strings or don't compile are skipped
 * and reported.
 */
export function compileExclusionPatterns(value: unknown): CompiledExclusions {
	const problems: string[] = [];
	let patterns: unknown[];
	if (value === undefined || value === null) {
		patterns = [];
	} else if (typeof value === 'string') {
		patterns = [value];
	} else if (Array.isArray(value)) {
		patterns = value;
	} else {
		problems.push(`expected an array of glob patterns, got ${JSON.stringify(value)}`);
		patterns = [];
	}

	const matchers: ExclusionMatcher[] = [];
	for (const pattern of patterns) {
		if (typeof pattern !== 'string') {
			problems.push(`skipping ${JSON.stringify(pattern)}: not a string`);
			continue;
		}
		if (pattern.trim() === '') {
			continue;
		}
		try {
			matchers.push({
				basenameOnly: !pattern.includes('/'),
				matcher: new minimatch.Minimatch(pattern, { dot: true }),
			});
		} catch (err) {
			problems.push(`skipping ${JSON.stringify(pattern.length > 100 ? `${pattern.slice(0, 100)}...` : pattern)}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	return { matchers, problems };
}

/** Whether a URI path (always '/'-separated) matches any of the matchers. */
export function isPathExcluded(matchers: readonly ExclusionMatcher[], uriPath: string): boolean {
	if (matchers.length === 0) {
		return false;
	}
	const basename = path.posix.basename(uriPath);
	return matchers.some(({ basenameOnly, matcher }) => matcher.match(basenameOnly ? basename : uriPath));
}
