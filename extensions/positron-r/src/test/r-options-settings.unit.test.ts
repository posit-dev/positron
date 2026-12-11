/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { manifestDefault } from '../r-config';
import { collectROptions, R_OPTION_SETTINGS, RSettingsReader } from '../r-options-settings';

function rConfig(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('r');
}

async function setRSetting(key: string, value: unknown): Promise<void> {
	await rConfig().update(key, value, vscode.ConfigurationTarget.Global);
}

type FakeSetting = { effective?: unknown; globalValue?: unknown; workspaceValue?: unknown };

/**
 * A reader with an effective value that can differ from what the user set, as
 * it does for an enforced value, which the test host cannot set. The
 * manifest defaults are the real ones.
 */
function fakeReader(settings: Record<string, FakeSetting>): RSettingsReader {
	return {
		get: setting => settings[setting] ? settings[setting].effective : manifestDefault(setting),
		inspect: setting => settings[setting],
	};
}

suite('collectROptions', () => {

	teardown(async () => {
		for (const { setting } of R_OPTION_SETTINGS) {
			await setRSetting(setting, undefined);
		}
	});

	test('settings left at their default send nothing', () => {
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), {});
	});

	test('explicitly set settings map to their R options', async () => {
		await setRSetting('graphics.ragg', false);
		await setRSetting('variables.showLastValue', true);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), {
			'positron.show_last_value': true,
			'ark.ragg': false,
		});
	});

	test('a value equal to the default is still sent when set explicitly', async () => {
		// The user chose this value, so it must win over a value that ark
		// might get some other way
		await setRSetting('errors.entrace', true);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), { 'ark.error_entrace': true });
	});

	test('numbers and string arrays map to their R options', async () => {
		await setRSetting('inlinePlots.width', 7);
		await setRSetting('debugging.showHiddenFrames', ['fenced']);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), {
			'ark.debugger.show_hidden_frames': ['fenced'],
			'ark.plot.width': 7,
		});
	});

	test('a value of the wrong type is ignored', async () => {
		await setRSetting('graphics.svglite', 'no');
		await setRSetting('inlinePlots.height', -1);
		await setRSetting('inlinePlots.pixelRatio', null);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), {});
	});

	test('unknown entries in a list are left out', async () => {
		await setRSetting('debugging.showHiddenFrames', ['fenced', 'internl', 3]);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), {
			'ark.debugger.show_hidden_frames': ['fenced'],
		});
	});

	test('a list with no allowed entries is ignored', async () => {
		await setRSetting('debugging.showHiddenFrames', ['internl']);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), {});
	});

	test('an empty list is sent', async () => {
		await setRSetting('debugging.showHiddenFrames', []);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), {
			'ark.debugger.show_hidden_frames': [],
		});
	});

	test('the effective value is sent, not the user value', () => {
		const config = fakeReader({
			'inlinePlots.width': { effective: 5, globalValue: 7, workspaceValue: 5 },
		});
		assert.deepStrictEqual(collectROptions(config, manifestDefault), { 'ark.plot.width': 5 });
	});

	test('an enforced value is sent when the user set nothing', () => {
		const config = fakeReader({
			'graphics.ragg': { effective: false },
		});
		assert.deepStrictEqual(collectROptions(config, manifestDefault), { 'ark.ragg': false });
	});

	test('an enforced value wins over a value that the user set', () => {
		// The enforced value equals the default here, so only the user value
		// shows that the setting needs to be sent
		const config = fakeReader({
			'graphics.ragg': { effective: true, globalValue: false },
			'inlinePlots.width': { effective: 4, globalValue: 9 },
		});
		assert.deepStrictEqual(collectROptions(config, manifestDefault), {
			'ark.ragg': true,
			'ark.plot.width': 4,
		});
	});

	test('every setting is declared in package.json with a default of its kind', () => {
		const expectedDefault = { boolean: 'boolean', positiveNumber: 'null', stringArray: 'array' };
		for (const { setting, kind } of R_OPTION_SETTINGS) {
			const defaultValue = rConfig().inspect(setting)?.defaultValue;
			const actual = defaultValue === null ? 'null' : Array.isArray(defaultValue) ? 'array' : typeof defaultValue;
			assert.strictEqual(actual, expectedDefault[kind], setting);
		}
	});
});
