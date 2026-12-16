/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { diffCapturedEnvironment, largestShellIntegrationPayload, parseNullDelimitedEnv } from '../env-capture.js';

suite('env-capture', () => {
	test('parseNullDelimitedEnv handles multi-line values and skips malformed entries', () => {
		const parsed = parseNullDelimitedEnv('PATH=/a:/b\0MULTI=line1\nline2\0MALFORMED\0EMPTY=\0');
		assert.deepStrictEqual(parsed, {
			PATH: '/a:/b',
			MULTI: 'line1\nline2',
			EMPTY: '',
		});
	});

	test('diffCapturedEnvironment classifies each change and omits noise', () => {
		const baseline = {
			PATH: '/usr/bin',
			MANPATH: '/usr/share/man',
			UNCHANGED: 'same',
			SHLVL: '1',
		};
		const loaded = {
			PATH: '/mod/bin:/usr/bin',      // prepend
			MANPATH: '/usr/share/man:/mod/man', // append
			UNCHANGED: 'same',              // omitted
			SHLVL: '2',                     // volatile, omitted
			R_HOME: '/mod/R',               // new -> replace
			LOADEDMODULES: 'R/4.3',         // new -> replace
			_LMFILES_: '/mods/R/4.3.lua',   // new -> replace
			_ModuleTable001_: 'X01vZHVsZVRhYmxl', // bookkeeping, omitted
			__LMOD_REF_COUNT_PATH: '/mod/bin:1', // bookkeeping, omitted
			__MODULES_SHARE_PATH: '/mod/bin:1', // bookkeeping, omitted
			EBROOTR: '/mod/R',              // new -> replace
		};

		assert.deepStrictEqual(diffCapturedEnvironment(baseline, loaded), [
			{ name: 'PATH', value: '/mod/bin:', action: 'prepend' },
			{ name: 'MANPATH', value: ':/mod/man', action: 'append' },
			{ name: 'R_HOME', value: '/mod/R', action: 'replace' },
			{ name: 'LOADEDMODULES', value: 'R/4.3', action: 'replace' },
			{ name: '_LMFILES_', value: '/mods/R/4.3.lua', action: 'replace' },
			{ name: 'EBROOTR', value: '/mod/R', action: 'replace' },
		]);
	});

	test('largestShellIntegrationPayload sizes each action as shell integration encodes it', () => {
		assert.strictEqual(largestShellIntegrationPayload([]), 0);
		assert.strictEqual(largestShellIntegrationPayload([
			{ name: 'PATH', value: '/a:/b:', action: 'prepend' }, // PATH=/a\x3a/b\x3a + separator = 18
			{ name: 'A', value: 'x', action: 'replace' },         // A=x + separator = 4
			{ name: 'B', value: 'C:\\R', action: 'replace' },    // B=C\x3a\x5cR + separator = 13
		]), 18);
		assert.strictEqual(largestShellIntegrationPayload([
			{ name: 'A', value: 'x', action: 'replace' },
			{ name: 'B', value: 'C:\\R', action: 'replace' },
		]), 17);
	});
});
