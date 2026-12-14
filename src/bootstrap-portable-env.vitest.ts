/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, it, expect } from 'vitest';
import { getPortableEnvOverride, setPositronPortableEnv } from './bootstrap-portable-env.js';

describe('getPortableEnvOverride', () => {
	it('reads POSITRON_PORTABLE', () => {
		expect(getPortableEnvOverride({ POSITRON_PORTABLE: '/positron', VSCODE_PORTABLE: '/vscode' })).toBe('/positron');
	});

	it('ignores VSCODE_PORTABLE when POSITRON_PORTABLE is unset or empty', () => {
		expect(getPortableEnvOverride({ VSCODE_PORTABLE: '/vscode' })).toBeUndefined();
		expect(getPortableEnvOverride({ POSITRON_PORTABLE: '', VSCODE_PORTABLE: '/vscode' })).toBeUndefined();
	});
});

describe('setPositronPortableEnv', () => {
	it('sets POSITRON_PORTABLE when portable and leaves VSCODE_PORTABLE alone', () => {
		const env: Record<string, string | undefined> = { VSCODE_PORTABLE: '/vscode' };

		setPositronPortableEnv(env, '/data', true);

		expect(env).toEqual({ VSCODE_PORTABLE: '/vscode', POSITRON_PORTABLE: '/data' });
	});

	it('removes POSITRON_PORTABLE when not portable and leaves VSCODE_PORTABLE alone', () => {
		const env: Record<string, string | undefined> = { VSCODE_PORTABLE: '/vscode', POSITRON_PORTABLE: '/missing' };

		setPositronPortableEnv(env, '/missing', false);

		expect(env).toEqual({ VSCODE_PORTABLE: '/vscode' });
	});
});
