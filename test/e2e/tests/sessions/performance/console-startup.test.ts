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

	test.afterEach(async function ({ hotKeys, sessions }) {
		await hotKeys.closeAllEditors();
		await sessions.deleteAll();
	});

	for (const { lang, runtime, target } of LANGUAGES) {
		test(`Console Start: ${lang}`, { tag: lang === 'Python' ? [tags.PYTHON] : [tags.ARK] }, async function ({ sessions, metric }) {
			// `reuse: false` forces a fresh create path rather than piggybacking on an existing idle session.
			// `acceptBaseInstall` keeps the wait for a Python environment (up to 15 s) out of the timing.
			let sessionName = '';

			const { duration_ms } = await metric.sessions.start(async () => {
				const info = await sessions.start(runtime, { reuse: false, acceptBaseInstall: true });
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
