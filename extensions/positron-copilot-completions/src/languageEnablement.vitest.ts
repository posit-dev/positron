/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isEnabledForAnyLanguage, isEnabledForLanguage } from './languageEnablement.js';

describe('isEnabledForLanguage', () => {
	it('prefers the language ID over a matching glob', () => {
		expect(isEnabledForLanguage({ 'quarto': true, '*.qmd': false }, 'quarto', 'report.qmd')).toBe(true);
	});

	it('prefers a matching glob over *', () => {
		expect(isEnabledForLanguage({ '*': true, '*.QMD': false }, 'quarto', 'report.qmd')).toBe(false);
	});

	it('falls back to * when nothing else matches', () => {
		expect(isEnabledForLanguage({ '*': false, 'python': true }, 'r', 'script.R')).toBe(false);
	});

	it('enables everything when the setting is missing or has no *', () => {
		expect(isEnabledForLanguage(undefined, 'r', 'script.R')).toBe(true);
		expect(isEnabledForLanguage({ 'python': false }, 'r', 'script.R')).toBe(true);
	});
});

describe('isEnabledForAnyLanguage', () => {
	it('is on with a missing setting or * left on', () => {
		expect(isEnabledForAnyLanguage(undefined)).toBe(true);
		expect(isEnabledForAnyLanguage({ 'python': false })).toBe(true);
	});

	it('is on when * is off but one language is on', () => {
		expect(isEnabledForAnyLanguage({ '*': false, 'python': true })).toBe(true);
	});

	it('is off when * and every listed language are off', () => {
		expect(isEnabledForAnyLanguage({ '*': false })).toBe(false);
		expect(isEnabledForAnyLanguage({ '*': false, 'python': false })).toBe(false);
	});
});
