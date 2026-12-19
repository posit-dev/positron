/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';
import { FrameLocator, Page } from '@playwright/test';

test.use({
	suiteId: __filename
});

function getPdfFrame(page: Page): FrameLocator {
	return page.frameLocator('.webview').frameLocator('#active-frame');
}

test.describe('PDF Viewer', {
	tag: [tags.WEB, tags.PDF]
}, () => {

	test('Can open and close PDF file', { tag: [tags.WIN] }, async function ({ openDataFile, page, app }) {
		await openDataFile('data-files/pdf/sample-local-pdf.pdf');

		const sampleText = getPdfFrame(page).locator('span', { hasText: 'Sample PDF' });
		await expect(sampleText).toBeVisible({ timeout: 30000 });

		// Regression: commands previously stopped working once a PDF was open
		await app.workbench.quickaccess.runCommand('workbench.action.closeActiveEditor');
		const filenames = await app.workbench.editor.getMonacoFilenames();
		expect(filenames.length).toBe(0);
	});

});
