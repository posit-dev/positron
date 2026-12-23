/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { join } from 'path';
import { promises as fs } from 'fs';
import { test, tags, expect } from './_test.setup';

test.use({
	suiteId: __filename
});

const FILE_NAME = 'suspend.qmd';
const FIXTURE_REL_PATH = join('workspaces', 'quarto_inline_output', FILE_NAME);

const FIXTURE = `---
title: "Suspend Test"
engine: knitr
---

\`\`\`{r}
x <- 42
x
\`\`\`

\`\`\`{r}
x + 1
\`\`\`
`;

test.describe('Quarto - Suspend', {
	tag: [tags.QUARTO, tags.ARK, tags.SESSIONS]
}, () => {

	test.beforeEach(async function ({ app }) {
		await fs.writeFile(join(app.workspacePathOrFolder, FIXTURE_REL_PATH), FIXTURE, 'utf8');
	});

	test.afterEach(async function ({ app, hotKeys, sessions }) {
		await hotKeys.closeAllEditors();
		await sessions.deleteAll();
		await fs.rm(join(app.workspacePathOrFolder, FIXTURE_REL_PATH), { force: true });
	});

	test('R - Running a cell resumes a suspended kernel', async function ({ app, openFile, hotKeys }) {
		const { editors, inlineQuarto, quickaccess } = app.workbench;
		const suspendedIcon = inlineQuarto.kernelStatusWidget.locator('.codicon-positron-runtime-status-suspended');

		await openFile(FIXTURE_REL_PATH);
		await editors.waitForActiveTab(FILE_NAME);
		await inlineQuarto.expectKernelStatusVisible();
		await editors.clickTab(FILE_NAME);
		await inlineQuarto.runCellAndWaitForOutput({ cellLine: 7, outputLine: 9 });
		await inlineQuarto.expectOutputContainsText('42');

		await test.step('Suspend the kernel', async () => {
			await quickaccess.runCommand('positronQuarto.suspendKernel');
			await expect(suspendedIcon).toBeVisible({ timeout: 60000 });
		});

		await test.step('Run the next cell', async () => {
			await editors.clickTab(FILE_NAME);
			await inlineQuarto.gotoLine(12);
			await inlineQuarto.runCurrentCell();
			await inlineQuarto.expectOutputContainsText('43', { index: 1, timeout: 60000 });
			await inlineQuarto.expectKernelIdle();
		});

		await test.step('Close the suspended document, reopen it, and run a cell', async () => {
			await quickaccess.runCommand('positronQuarto.suspendKernel');
			await expect(suspendedIcon).toBeVisible({ timeout: 60000 });
			await hotKeys.closeAllEditors();
			await expect(inlineQuarto.kernelStatusWidget).toBeHidden();
			// The kernel manager acts on the close after a short delay.
			await app.code.wait(1000);

			await openFile(FIXTURE_REL_PATH);
			await editors.waitForActiveTab(FILE_NAME);
			await expect(suspendedIcon).toBeVisible();
			await editors.clickTab(FILE_NAME);
			await inlineQuarto.runCellAndWaitForOutput({ cellLine: 12, outputLine: 13, target: inlineQuarto.inlineOutput.last() });
			await inlineQuarto.expectKernelIdle();
			await inlineQuarto.expectOutputContainsText('43', { index: 1 });
		});
	});
});
