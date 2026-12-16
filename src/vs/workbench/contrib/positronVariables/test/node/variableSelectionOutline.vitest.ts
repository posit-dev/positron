/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from '../../../../../base/common/path.js';

const componentsDir = join(dirname(fileURLToPath(import.meta.url)), '../../browser/components');

/**
 * Returns the outline declarations a row with the given classes gets from a stylesheet,
 * applying the matching rules in order. The rules are read from the file text because
 * happy-dom drops an outline shorthand that contains var().
 */
function outlineFor(cssFile: string, className: string): Record<string, string> {
	const css = readFileSync(join(componentsDir, cssFile), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
	const row = document.createElement('div');
	row.className = className;
	const declarations: Record<string, string> = {};
	for (const match of css.matchAll(/(?<selector>[^{}]+)\{(?<body>[^{}]*)\}/g)) {
		const selector = match.groups!.selector.trim();
		if (selector.startsWith('@') || /^\d+%$|^(from|to)$/.test(selector) || !row.matches(selector)) {
			continue;
		}
		for (const declaration of match.groups!.body.split(';')) {
			const [property, ...value] = declaration.split(':');
			if (property.trim().startsWith('outline')) {
				declarations[property.trim()] = value.join(':').trim();
			}
		}
	}
	return declarations;
}

describe('Variables selection outline', () => {
	// The selected row in a focused list gets the list focus outline in every theme. High
	// contrast themes leave the selection backgrounds undefined, so they also outline the
	// selected row while the list does not have focus.
	test.each([
		['variableItem.css', 'variable-item'],
		['variableGroup.css', 'variable-group'],
		['variableOverflow.css', 'variable-overflow'],
	])('%s outlines the focused row and, in high contrast, the selected row', (cssFile, rowClass) => {
		expect({
			selected: outlineFor(cssFile, `${rowClass} selected`),
			focusedSelected: outlineFor(cssFile, `${rowClass} focused selected`),
			unselected: outlineFor(cssFile, rowClass),
		}).toEqual({
			selected: { 'outline': '1px dotted var(--vscode-contrastActiveBorder, transparent)', 'outline-offset': '-1px' },
			focusedSelected: { 'outline': '1px solid var(--vscode-list-focusOutline, transparent)', 'outline-offset': '-1px' },
			unselected: {},
		});
	});
});
