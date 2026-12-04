/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test, tags } from '../../_test.setup';

test.use({
	suiteId: __filename
});

const LANGUAGES = [
	{ lang: 'Python', runtime: 'python', target: 'console.python' },
	{ lang: 'R', runtime: 'r', target: 'console.r' },
] as const;

function parseVersion(text: string | null | undefined): string | undefined {
	return text?.match(/[\d.]+/)?.[0];
}

test.describe('Sessions: Console Startup', {
	tag: [tags.WIN, tags.SESSIONS, tags.PERFORMANCE]
}, () => {

	// The first Python start in a worker may rescan and wait up to 15s for an environment
	// row (sessions.ts). Pay that once here so it stays out of the timed window.
	test.beforeAll(async function ({ sessions }) {
		await sessions.start('python', { reuse: false });
		await sessions.deleteAll();
	});

	test.afterEach(async function ({ hotKeys, sessions }) {
		await hotKeys.closeAllEditors();
		await sessions.deleteAll();
	});

	for (const { lang, runtime, target } of LANGUAGES) {
		test(`Console Start: ${lang}`, { tag: lang === 'Python' ? [tags.PYTHON] : [tags.ARK] }, async function ({ sessions, metric }) {
			// `reuse: false` forces a fresh create path rather than piggybacking on an existing idle session.
			let sessionName = '';

			const { duration_ms } = await metric.sessions.start(async () => {
				const info = await sessions.start(runtime, { reuse: false });
				sessionName = info.name;
			}, target, {
				language: lang,
				description: `Console: ${lang} start`,
				additionalContext: async () => ({ runtime_version: parseVersion(sessionName) }),
			});

			expect(duration_ms).toBeGreaterThan(0);
			if (!process.env.CI) { console.log(`[perf] start_session ${target}: ${duration_ms} ms`); }
		});
	}
});
