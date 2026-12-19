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

	// No @:win: the print path opens a native OS dialog that hangs the Windows worker
	test('Can print PDF file', async function ({ openDataFile, page }) {
		await openDataFile('data-files/pdf/sample-local-pdf.pdf');

		const pdfFrame = getPdfFrame(page);
		await expect(pdfFrame.locator('span', { hasText: 'Sample PDF' })).toBeVisible({ timeout: 30000 });

		// The real print opens a dialog that blocks the renderer; record the pages it would print instead
		await pdfFrame.locator('html').evaluate(html => {
			window.print = () => { html.dataset.printedPages = String(html.querySelectorAll('#printContainer img').length); };
		});
		await page.getByRole('button', { name: 'Print...', exact: true }).click();

		await expect(pdfFrame.locator('html')).toHaveAttribute('data-printed-pages', '3');
	});

});
