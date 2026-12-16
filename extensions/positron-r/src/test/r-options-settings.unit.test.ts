/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { manifestDefault } from '../r-config';
import { collectROptions, R_OPTION_SETTINGS } from '../r-options-settings';

function rConfig(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('r');
}

async function setRSetting(key: string, value: unknown): Promise<void> {
	await rConfig().update(key, value, vscode.ConfigurationTarget.Global);
}

// The logic of `collectROptions` is tested in `r-options-settings.vitest.ts`.
// These tests check it against the real configuration and manifest.
suite('collectROptions', () => {

	teardown(async () => {
		for (const { setting } of R_OPTION_SETTINGS) {
			await setRSetting(setting, undefined);
		}
	});

	test('a set setting is sent and the others are not', async () => {
		await setRSetting('graphics.ragg', false);
		assert.deepStrictEqual(collectROptions(rConfig(), manifestDefault), { 'ark.ragg': false });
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
