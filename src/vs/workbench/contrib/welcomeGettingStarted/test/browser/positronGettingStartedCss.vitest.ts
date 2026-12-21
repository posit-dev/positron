/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/* eslint-disable local/code-import-patterns -- this test reads the stylesheet with Node APIs. */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from '../../../../../base/common/path.js';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../browser/media/positronGettingStarted.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/**
 * Builds the walkthrough's elements with the given container classes and returns the
 * declarations that the stylesheet gives to the step media below a step.
 */
function stepMediaStyle(containerClasses: string, mediaClasses = ''): Record<string, string> {
	document.body.innerHTML = `
		<div class="monaco-workbench"><div class="part editor"><div class="content">
			<div class="gettingStartedContainer ${containerClasses}"><div class="gettingStartedSlideDetails">
				<div class="gettingStartedDetailsContent markdown"><div class="steps-container">
					<div class="getting-started-media ${mediaClasses}"></div>
				</div></div>
			</div></div>
		</div></div></div>`;
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	const media = document.querySelector('.getting-started-media')!;
	const declarations: Record<string, string> = {};
	for (const match of css.matchAll(/(?<selector>[^{}]+)\{(?<body>[^{}]*)\}/g)) {
		if (!media.matches(match.groups!.selector.trim())) {
			continue;
		}
		for (const declaration of match.groups!.body.split(';')) {
			const [property, ...value] = declaration.split(':');
			if (property.trim()) {
				declarations[property.trim()] = value.join(':').trim();
			}
		}
	}
	return declarations;
}

describe('Walkthrough step media in the narrow layout', () => {
	afterEach(() => {
		document.body.innerHTML = '';
	});

	// Upstream hides the media at these widths. The 400px class comes with the 950px class.
	it('gives the moved step media a visible block at editor widths of 950px and under, and not in the wide layout', () => {
		expect({
			wide: stepMediaStyle(''),
			semiConstrained: stepMediaStyle('width-semi-constrained'),
			constrained: stepMediaStyle('width-semi-constrained width-constrained'),
		}).toEqual({
			wide: {},
			semiConstrained: { display: 'block', height: '320px', margin: '4px 0 12px' },
			constrained: { display: 'block', height: '320px', margin: '4px 0 12px' },
		});
	});

	it('hides the moved step media when its markdown is empty', () => {
		expect(stepMediaStyle('width-semi-constrained', 'empty').display).toBe('none');
	});
});
