/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { GateInputs, isSuggestionsAllowed } from './gateState.js';

/** Everything on, as with default settings once the provider read says enabled. */
const ALL_ON: GateInputs = {
	aiEnabled: true,
	providerEnabled: true,
	languageConfig: { '*': true, 'plaintext': false, 'markdown': false, 'scminput': false },
};

describe('isSuggestionsAllowed', () => {
	it('allows suggestions when every switch is on', () => {
		expect(isSuggestionsAllowed(ALL_ON)).toBe(true);
	});

	it('turns off with ai.enabled off', () => {
		expect(isSuggestionsAllowed({ ...ALL_ON, aiEnabled: false })).toBe(false);
	});

	it('turns off with the Copilot provider disabled', () => {
		expect(isSuggestionsAllowed({ ...ALL_ON, providerEnabled: false })).toBe(false);
	});

	it('turns off with every language off, but not with one still on', () => {
		expect(isSuggestionsAllowed({ ...ALL_ON, languageConfig: { '*': false } })).toBe(false);
		expect(isSuggestionsAllowed({ ...ALL_ON, languageConfig: { '*': false, 'python': true } })).toBe(true);
	});

	it('turns off with the language setting set to false instead of a map', () => {
		expect(isSuggestionsAllowed({ ...ALL_ON, languageConfig: false })).toBe(false);
	});

	it('stays off while the first provider read is pending or after it failed', () => {
		// The gate leaves the provider enablement unknown in both cases.
		expect(isSuggestionsAllowed({ ...ALL_ON, providerEnabled: undefined })).toBe(false);
	});
});
