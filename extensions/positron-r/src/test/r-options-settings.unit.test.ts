/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { collectROptions, R_OPTION_SETTINGS } from '../r-options-settings';

function rConfig(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('positron.r');
}

async function setRSetting(key: string, value: unknown): Promise<void> {
	await rConfig().update(key, value, vscode.ConfigurationTarget.Global);
}

type SettingLevels = { globalValue?: unknown; workspaceValue?: unknown; workspaceFolderValue?: unknown };

/**
 * A configuration with values at the workspace levels, which the test host
 * cannot set because it opens no workspace. Only `inspect` is implemented.
 */
function configWithLevels(levels: Record<string, SettingLevels>): vscode.WorkspaceConfiguration {
	return {
		inspect: (setting: string) => ({ key: `positron.r.${setting}`, ...levels[setting] }),
	} as unknown as vscode.WorkspaceConfiguration;
}

suite('collectROptions', () => {

	teardown(async () => {
		for (const { setting } of R_OPTION_SETTINGS) {
			await setRSetting(setting, undefined);
		}
	});

	test('settings left at their default send nothing', () => {
		assert.deepStrictEqual(collectROptions(rConfig()), {});
	});

	test('explicitly set settings map to their R options', async () => {
		await setRSetting('graphics.ragg', false);
		await setRSetting('variables.showLastValue', true);
		assert.deepStrictEqual(collectROptions(rConfig()), {
			'positron.show_last_value': true,
			'ark.ragg': false,
		});
	});

	test('a value equal to the default is still sent when set explicitly', async () => {
		// The user chose this value, so it must win over a value that ark
		// might get some other way
		await setRSetting('errors.entrace', true);
		assert.deepStrictEqual(collectROptions(rConfig()), { 'ark.error_entrace': true });
	});

	test('numbers and string arrays map to their R options', async () => {
		await setRSetting('inlinePlots.width', 7);
		await setRSetting('debugging.showHiddenFrames', ['fenced']);
		assert.deepStrictEqual(collectROptions(rConfig()), {
			'ark.debugger.show_hidden_frames': ['fenced'],
			'ark.plot.width': 7,
		});
	});

	test('a value of the wrong type is ignored', async () => {
		await setRSetting('graphics.svglite', 'no');
		await setRSetting('inlinePlots.height', -1);
		await setRSetting('inlinePlots.pixelRatio', null);
		assert.deepStrictEqual(collectROptions(rConfig()), {});
	});

	test('unknown entries in a list are left out', async () => {
		await setRSetting('debugging.showHiddenFrames', ['fenced', 'internl', 3]);
		assert.deepStrictEqual(collectROptions(rConfig()), {
			'ark.debugger.show_hidden_frames': ['fenced'],
		});
	});

	test('the most specific valid level wins', () => {
		const config = configWithLevels({
			'graphics.ragg': { globalValue: true, workspaceValue: false },
			'inlinePlots.width': { globalValue: 7, workspaceValue: 5, workspaceFolderValue: 6 },
		});
		assert.deepStrictEqual(collectROptions(config), {
			'ark.ragg': false,
			'ark.plot.width': 6,
		});
	});

	test('a value of the wrong type at one level does not hide a valid value at another', () => {
		const config = configWithLevels({
			'graphics.svglite': { globalValue: false, workspaceValue: 'no' },
			'inlinePlots.height': { globalValue: 4, workspaceFolderValue: -1 },
		});
		assert.deepStrictEqual(collectROptions(config), {
			'ark.svglite': false,
			'ark.plot.height': 4,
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
