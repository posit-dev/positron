/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, test } from 'vitest';
import { chooseRConfigSource, mergeRConfigValues, rLspSettingName } from './r-config-source';

describe('chooseRConfigSource', () => {
	test('uses the r.* key when neither key is set', () => {
		expect(chooseRConfigSource({ defaultValue: 'auto' }, { defaultValue: 'auto' }, 'auto')).toBe('current');
	});

	test('falls back to the positron.r.* key when only it is set', () => {
		expect(chooseRConfigSource({ defaultValue: 'auto' }, { defaultValue: 'auto', globalValue: 'none' }, 'auto')).toBe('legacy');
	});

	test('prefers the r.* key in the same scope', () => {
		expect(chooseRConfigSource({ globalValue: 'rstudio' }, { globalValue: 'none' }, 'auto')).toBe('current');
	});

	test('a positron.r.* value in a more specific scope wins over an r.* user value', () => {
		expect(chooseRConfigSource({ globalValue: 'rstudio' }, { workspaceValue: 'none' }, 'auto')).toBe('legacy');
		expect(chooseRConfigSource({ workspaceValue: 'rstudio' }, { workspaceFolderValue: 'none' }, 'auto')).toBe('legacy');
	});

	test('honors an explicit false on the positron.r.* key', () => {
		expect(chooseRConfigSource({ defaultValue: true }, { defaultValue: true, globalValue: false }, true)).toBe('legacy');
	});

	test('an enforced positron.r.* value wins over r.* user values', () => {
		// The extension API reports an enforced value as `defaultValue`.
		expect(chooseRConfigSource(
			{ defaultValue: null, workspaceValue: '/usr/bin/R' },
			{ defaultValue: '/opt/R/4.5/bin/R' },
			null,
		)).toBe('legacy');
	});

	test('an enforced r.* value wins over an enforced positron.r.* value', () => {
		expect(chooseRConfigSource({ defaultValue: 'rstudio' }, { defaultValue: 'none' }, 'auto')).toBe('current');
	});

	test('compares array and object defaults by value', () => {
		expect(chooseRConfigSource({ defaultValue: [] }, { defaultValue: [], globalValue: ['/opt/R'] }, [])).toBe('legacy');
		expect(chooseRConfigSource({ defaultValue: {} }, { defaultValue: {} }, {})).toBe('current');
	});

	test('reads a setting without a manifest default as not enforced', () => {
		expect(chooseRConfigSource({}, { globalValue: 'https://ppm.example.com/cran/latest' }, undefined)).toBe('legacy');
	});
});

describe('mergeRConfigValues', () => {
	test('combines the keys scope by scope, with the r.* value first', () => {
		expect(mergeRConfigValues(
			{ defaultValue: [], globalValue: ['/new'] },
			{ defaultValue: [], globalValue: ['/old'], workspaceValue: ['/old-ws'] },
			[],
		)).toEqual({
			defaultValue: [],
			globalValue: ['/new'],
			workspaceValue: ['/old-ws'],
			workspaceFolderValue: undefined,
		});
	});

	test('reports an enforced positron.r.* value as the default', () => {
		expect(mergeRConfigValues({ defaultValue: null }, { defaultValue: '/opt/R/bin/R' }, null).defaultValue).toBe('/opt/R/bin/R');
	});
});

describe('rLspSettingName', () => {
	test('maps the settings Ark asks for under either namespace', () => {
		expect(rLspSettingName('positron.r.diagnostics.enabled')).toBe('diagnostics.enabled');
		expect(rLspSettingName('r.symbols.includeAssignmentsInBlocks')).toBe('symbols.includeAssignmentsInBlocks');
	});

	test('leaves other sections alone', () => {
		expect(rLspSettingName('positron.r.diagnostics.enable')).toBeUndefined();
		expect(rLspSettingName('oak.sourceFetching.enabled')).toBeUndefined();
		expect(rLspSettingName('positron.r.kernel.path')).toBeUndefined();
		expect(rLspSettingName(undefined)).toBeUndefined();
	});
});
