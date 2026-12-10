/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'node:test';
import { createNodeCompileCacheGenerationEnvironment } from '../nodeCompileCache.ts';

suite('createNodeCompileCacheGenerationEnvironment', () => {
	// Positron reads only POSITRON_PORTABLE, so the cache generation run must set it.
	// If it set VSCODE_PORTABLE instead, the run would use the build machine's real
	// user data folder rather than the throwaway portable folder.
	test('sets POSITRON_PORTABLE to the portable folder, overriding the parent value', () => {
		const env = createNodeCompileCacheGenerationEnvironment('/tmp/cache-portable', { POSITRON_PORTABLE: '/parent' });

		assert.strictEqual(env.POSITRON_PORTABLE, '/tmp/cache-portable');
	});
});
