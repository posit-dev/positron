/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, tags, expect } from '../../_test.setup';

test.use({
	suiteId: __filename
});

const CONTAINER = 'test';
// The location Posit Workbench recommends for Python; the image keeps its own Pythons in pyenv.
const OPT_PYTHON = '/opt/python';
const DISCOVER_COMMAND = 'workbench.action.language.runtime.discoverAllRuntimes';

test.describe('Workbench: interpreters in /opt/python', {
	tag: [tags.WORKBENCH, tags.INTERPRETER, tags.PYTHON]
}, () => {

	let installDir: string;

	test.beforeAll('Install a base Python in /opt/python', async function ({ runDockerCommand }) {
		const { stdout } = await runDockerCommand(
			`docker exec ${CONTAINER} bash -c '` + [
				'set -e',
				'version=$(ls /root/.pyenv/versions | sort -V | tail -1)',
				`sudo mkdir -p ${OPT_PYTHON}`,
				`sudo rm -rf ${OPT_PYTHON}/$version`,
				`sudo cp -a /root/.pyenv/versions/$version ${OPT_PYTHON}/$version`,
				`sudo chmod -R a+rX ${OPT_PYTHON}`,
				`${OPT_PYTHON}/$version/bin/python -c "import sys; print(sys.prefix)"`,
			].join('; ') + `'`,
			'Copy a pyenv Python into /opt/python'
		);
		installDir = stdout.trim().split('\n').pop()!;
		expect(installDir).toContain(`${OPT_PYTHON}/`);
	});

	test.afterAll('Remove the Python from /opt/python', async function ({ app, runDockerCommand }) {
		await app.workbench.sessions.deleteAll();
		if (installDir?.startsWith(`${OPT_PYTHON}/`)) {
			await runDockerCommand(
				`docker exec ${CONTAINER} bash -c 'sudo rm -rf ${installDir}; sudo rmdir ${OPT_PYTHON} 2>/dev/null || true'`,
				'Remove the copied Python'
			);
			await app.workbench.quickaccess.runCommand(DISCOVER_COMMAND);
		}
	});

	test('Python - a base interpreter in /opt/python has the source Global', async function ({ app, page, hotKeys }) {
		const { sessions, quickaccess, quickInput, console } = app.workbench;
		const pythonPath = `${installDir}/bin/python`;

		// Discovery does not find a /opt/python that was created after the extension host started.
		await hotKeys.reloadWindow(true);
		await quickaccess.runCommand(DISCOVER_COMMAND);
		await expect(async () => {
			const runtimes = await sessions.getAllAvailableRuntimes();
			expect(runtimes.map(runtime => runtime.path)).toContain(pythonPath);
		}).toPass({ timeout: 60000 });

		await sessions.openStartNewSessionQuickPick();
		// The list is virtualized and this row is in the last group, so filter to it. Its aria-label has no path.
		await quickInput.type(pythonPath);
		await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: pythonPath }).click();
		await expect(console.activeConsole.getByText(/started/)).toBeVisible({ timeout: 90000 });

		expect(await sessions.getMetadata()).toMatchObject({ source: 'Global', path: pythonPath });
	});
});
