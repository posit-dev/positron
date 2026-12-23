/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import { expect, tags } from '../_test.setup';
import { test } from './_test.setup.js';

test.use({ suiteId: __filename });

test.describe('Positron Notebooks: PDF Output', {
	tag: [tags.WIN, tags.WEB, tags.POSITRON_NOTEBOOKS, tags.PYTHON, tags.PDF]
}, () => {

	test('Python - Verify IFrame PDF output renders inline and offers Open With', async function ({ app, page }) {
		const { notebooks, notebooksPositron, quickInput } = app.workbench;
		const pdfPath = path.join(app.workspacePathOrFolder, 'data-files', 'pdf', 'sample-local-pdf.pdf').replaceAll('\\', '/');

		await notebooks.createNewNotebook();
		await notebooksPositron.kernel.select('Python');
		await notebooksPositron.addCodeToCell(0, `from IPython.display import IFrame\nIFrame(${JSON.stringify(pdfPath)}, width=600, height=400)`, { run: true });

		const pdfFrame = page.frameLocator('.webview').frameLocator('#active-frame');
		await expect(pdfFrame.locator('span', { hasText: 'Sample PDF' })).toBeVisible({ timeout: 30000 });

		await pdfFrame.getByRole('button', { name: 'Open With...' }).click();
		await quickInput.waitForQuickInputOpened();
		await quickInput.expectQuickInputResultsToContain(['PDF Preview']);
		await quickInput.closeQuickInput();
	});

});
