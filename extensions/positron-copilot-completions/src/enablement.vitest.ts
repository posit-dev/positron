/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isEnabledForAnyLanguage, isEnabledForLanguage } from './enablement.js';

describe('isEnabledForLanguage', () => {
	it('enables every language when unset', () => {
		expect(isEnabledForLanguage(undefined, 'python')).toBe(true);
	});

	it('prefers the language entry over the wildcard', () => {
		expect(isEnabledForLanguage({ '*': true, markdown: false }, 'markdown')).toBe(false);
		expect(isEnabledForLanguage({ '*': false, r: true }, 'r')).toBe(true);
	});

	it('falls back to the wildcard, then to enabled', () => {
		expect(isEnabledForLanguage({ '*': false }, 'python')).toBe(false);
		expect(isEnabledForLanguage({ markdown: false }, 'python')).toBe(true);
	});
});

describe('isEnabledForAnyLanguage', () => {
	it('is true unless the wildcard is off and no language is on', () => {
		expect(isEnabledForAnyLanguage(undefined)).toBe(true);
		expect(isEnabledForAnyLanguage({ '*': true, markdown: false })).toBe(true);
		expect(isEnabledForAnyLanguage({ '*': false, r: true })).toBe(true);
		expect(isEnabledForAnyLanguage({ '*': false, markdown: false })).toBe(false);
	});
});
