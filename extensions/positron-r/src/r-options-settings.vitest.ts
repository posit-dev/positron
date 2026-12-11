/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFile } from 'fs/promises';
import * as path from 'path';
import { beforeAll, describe, expect, test } from 'vitest';
import { collectROptions, RSettingsReader } from './r-options-settings';

/** The defaults of the `r.*` settings in the manifest, by name without the namespace. */
const defaults = new Map<string, unknown>();

beforeAll(async () => {
	const manifest = JSON.parse(await readFile(path.join(__dirname, '..', 'package.json'), 'utf8'));
	for (const block of manifest.contributes.configuration) {
		for (const [key, schema] of Object.entries<{ default?: unknown }>(block.properties ?? {})) {
			if (key.startsWith('r.')) {
				defaults.set(key.slice('r.'.length), schema.default);
			}
		}
	}
});

function manifestDefault(setting: string): unknown {
	return defaults.get(setting);
}

type FakeSetting = { effective?: unknown; globalValue?: unknown; workspaceValue?: unknown };

/**
 * A reader whose effective value can differ from the values that the user set,
 * as it does for an enforced value. A setting that is not listed has its
 * manifest default.
 */
function fakeReader(settings: Record<string, FakeSetting>): RSettingsReader {
	return {
		get: setting => settings[setting] ? settings[setting].effective : manifestDefault(setting),
		inspect: setting => settings[setting],
	};
}

/** A reader for values that the user set in the user settings. */
function userSettings(values: Record<string, unknown>): RSettingsReader {
	const settings: Record<string, FakeSetting> = {};
	for (const [setting, value] of Object.entries(values)) {
		settings[setting] = { effective: value, globalValue: value };
	}
	return fakeReader(settings);
}

describe('collectROptions', () => {
	test('settings left at their default send nothing', () => {
		expect(collectROptions(fakeReader({}), manifestDefault)).toEqual({});
	});

	test('set settings map to their R options', () => {
		const config = userSettings({
			'graphics.ragg': false,
			'variables.showLastValue': true,
			'inlinePlots.width': 7,
			'debugging.showHiddenFrames': ['fenced'],
		});
		expect(collectROptions(config, manifestDefault)).toEqual({
			'ark.ragg': false,
			'positron.show_last_value': true,
			'ark.plot.width': 7,
			'ark.debugger.show_hidden_frames': ['fenced'],
		});
	});

	test('a value equal to the default is still sent when set explicitly', () => {
		// The user chose this value, so it must win over a value that ark
		// might get some other way
		expect(collectROptions(userSettings({ 'errors.entrace': true }), manifestDefault))
			.toEqual({ 'ark.error_entrace': true });
	});

	test('a value of the wrong type is ignored', () => {
		const config = userSettings({
			'graphics.svglite': 'no',
			'inlinePlots.height': -1,
			'inlinePlots.pixelRatio': null,
		});
		expect(collectROptions(config, manifestDefault)).toEqual({});
	});

	test('unknown entries in a list are left out', () => {
		const config = userSettings({ 'debugging.showHiddenFrames': ['fenced', 'internl', 3] });
		expect(collectROptions(config, manifestDefault)).toEqual({
			'ark.debugger.show_hidden_frames': ['fenced'],
		});
	});

	test('a list with no allowed entries is ignored', () => {
		const config = userSettings({ 'debugging.showHiddenFrames': ['internl'] });
		expect(collectROptions(config, manifestDefault)).toEqual({});
	});

	test('an empty list is sent', () => {
		const config = userSettings({ 'debugging.showHiddenFrames': [] });
		expect(collectROptions(config, manifestDefault)).toEqual({
			'ark.debugger.show_hidden_frames': [],
		});
	});

	test('the effective value is sent, not the user value', () => {
		const config = fakeReader({
			'inlinePlots.width': { effective: 5, globalValue: 7, workspaceValue: 5 },
		});
		expect(collectROptions(config, manifestDefault)).toEqual({ 'ark.plot.width': 5 });
	});

	test('an enforced value is sent when the user set nothing', () => {
		const config = fakeReader({ 'graphics.ragg': { effective: false } });
		expect(collectROptions(config, manifestDefault)).toEqual({ 'ark.ragg': false });
	});

	test('an enforced value wins over a value that the user set', () => {
		// The enforced value equals the default here, so only the user value
		// shows that the setting needs to be sent
		const config = fakeReader({
			'graphics.ragg': { effective: true, globalValue: false },
			'inlinePlots.width': { effective: 4, globalValue: 9 },
		});
		expect(collectROptions(config, manifestDefault)).toEqual({
			'ark.ragg': true,
			'ark.plot.width': 4,
		});
	});
});
