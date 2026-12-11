/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getPositronEnv } from '../../common/positronEnvironment.js';

describe('getPositronEnv', () => {
	test('reads POSITRON_*', () => {
		expect(getPositronEnv({ POSITRON_EXTENSIONS: '/positron' }, 'EXTENSIONS')).toBe('/positron');
	});

	test('ignores VSCODE_*', () => {
		const env = { VSCODE_EXTENSIONS: '/vscode', VSCODE_PORTABLE: '/vscode', VSCODE_APPDATA: '/vscode' };

		expect([
			getPositronEnv(env, 'EXTENSIONS'),
			getPositronEnv(env, 'PORTABLE'),
			getPositronEnv(env, 'APPDATA'),
		]).toEqual([undefined, undefined, undefined]);
	});

	test('treats an empty POSITRON_* as unset, even with VSCODE_* set', () => {
		expect(getPositronEnv({ POSITRON_APPDATA: '', VSCODE_APPDATA: '/vscode' }, 'APPDATA')).toBeUndefined();
	});
});
