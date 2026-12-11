/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { getRConfig, inspectRConfig } from '../r-config';

suite('R settings namespace', () => {
	const global = vscode.ConfigurationTarget.Global;

	teardown(async () => {
		await vscode.workspace.getConfiguration('r').update('pipe', undefined, global);
		await vscode.workspace.getConfiguration('positron.r').update('pipe', undefined, global);
	});

	test('reads the default when neither key is set', () => {
		assert.strictEqual(getRConfig<string>('pipe'), '|>');
	});

	test('reads the deprecated positron.r.* key when only it is set', async () => {
		await vscode.workspace.getConfiguration('positron.r').update('pipe', '%>%', global);
		assert.strictEqual(getRConfig<string>('pipe'), '%>%');
		assert.strictEqual(inspectRConfig<string>('pipe').globalValue, '%>%');
	});

	test('prefers the r.* key when both are set', async () => {
		await vscode.workspace.getConfiguration('positron.r').update('pipe', '%>%', global);
		await vscode.workspace.getConfiguration('r').update('pipe', '|>', global);
		assert.strictEqual(getRConfig<string>('pipe'), '|>');
	});
});
