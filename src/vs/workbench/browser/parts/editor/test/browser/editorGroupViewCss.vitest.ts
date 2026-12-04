/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/* eslint-disable local/code-import-patterns -- this test reads a CSS file with Node APIs. */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const CSS_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../media/editorgroupview.css');

/** The Positron block in editorgroupview.css that styles the work modes empty state. */
function emptyStateBlock(): string {
	const css = fs.readFileSync(CSS_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, match =>
		// Keep the block markers, drop every other comment.
		match.includes('Start Positron') || match.includes('End Positron') ? match : '');
	const blocks = css.split('/* --- Start Positron --- */').map(block => block.split('/* --- End Positron --- */')[0]);
	const block = blocks.find(candidate => candidate.includes('.positron-empty-state-container'));
	if (!block) {
		throw new Error('No Positron block styles .positron-empty-state-container');
	}
	return block;
}

describe('editorgroupview.css work modes empty state', () => {
	it('hides the letterpress and shortcuts only while the empty state is active', () => {
		const hidingSelectors = Array.from(emptyStateBlock().matchAll(/(?<selectors>[^{}]+)\{(?<body>[^}]*)\}/g))
			.filter(rule => /display:\s*none/.test(rule.groups!.body))
			.flatMap(rule => rule.groups!.selectors.split(',').map(selector => selector.trim()))
			.filter(selector => /\.(letterpress|shortcuts)\b/.test(selector));

		expect(hidingSelectors.length).toBeGreaterThan(0);
		for (const selector of hidingSelectors) {
			expect(selector).toContain('.positron-empty-state-active');
		}
	});
});
