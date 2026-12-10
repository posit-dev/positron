/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../../_test.setup';

test.use({
	suiteId: __filename,
	// The other Workbench suites turn workspace trust off (settingsWorkbench.json).
	extraSettings: {
		'security.workspace.trust.enabled': true,
		'security.workspace.trust.startupPrompt': 'never',
	},
});

test.describe('Workbench - Workspace Trust', {
	tag: [tags.WORKBENCH, tags.WORKBENCH_K8S, tags.SESSIONS],
}, () => {

	test('Python - Verify a session starts after the user trusts the folder', async function ({ app, sessions }) {
		const page = app.code.driver.currentPage;
		const restrictedMode = page.getByRole('button', { name: /Restricted Mode/ });

		await test.step('Trust the folder', async () => {
			await expect(restrictedMode).toBeVisible();
			await app.workbench.quickaccess.runCommand('workbench.trust.manage');
			await page.getByRole('button', { name: 'Trust', exact: true }).click();
			await expect(restrictedMode).toBeHidden();
			// On Workbench the trust editor is a modal editor, which covers the workbench.
			await page.getByRole('button', { name: /Close Modal Editor/ }).click();
		});

		await sessions.start('python');
	});
});
