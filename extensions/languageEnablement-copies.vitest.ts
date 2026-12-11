/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';

/**
 * `languageEnablement.ts` exists once per extension with a per-language `enabled` setting,
 * because each extension compiles under its own tsconfig and cannot import from another. The
 * copies have to stay in step, or the same setting value would turn suggestions on for a
 * language in one feature and off in the other.
 *
 * Only the Copilot Completions copy has behavioral tests, in `languageEnablement.vitest.ts`.
 * This guard is what lets those tests speak for both.
 */
const COPILOT_COMPLETIONS = 'positron-copilot-completions/src/languageEnablement.ts';
const NEXT_EDIT_SUGGESTIONS = 'next-edit-suggestions/src/languageEnablement.ts';

// `__dirname` is this file's own directory, so the paths hold wherever Vitest is started from.
function read(relativePath: string): string {
	return fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
}

describe('languageEnablement copies', () => {
	it('keeps the Next Edit Suggestions copy in step with the Copilot Completions copy', () => {
		expect(read(NEXT_EDIT_SUGGESTIONS)).toBe(read(COPILOT_COMPLETIONS));
	});
});
