/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';
import fs from 'node:fs';
import { connectToRemoteHost, sshKeyscan } from './connect';
import { pythonDynamicPlot } from '../shared/plots.constants.js';
const settingsPath = require('node:path').resolve(__dirname, '../../fixtures/settingsDocker.json');

test.use({
	suiteId: __filename
});

test.describe('Remote SSH', {
	tag: [tags.REMOTE_SSH, tags.PYTHON, tags.ARK]
}, () => {

	test.beforeAll(async ({ settings }) => {

		try {
			sshKeyscan('127.0.0.1', 3456, '/tmp/known_hosts');
		} catch (err) {
			throw new Error(`ssh-keyscan failed: ${(err as Error).message}`);
		}

		await settings.set(JSON.parse(fs.readFileSync(settingsPath, 'utf8')));

	});

	// Intentionally does not take the `python` fixture: this test starts its own
	// sessions on the remote host. The fixture would start an unused *local* Python
	// session before the SSH connection, which only adds time and a startup flake surface.
	test('Verify SSH connection into docker image', async function ({ app, runDockerCommand }) {

		const { sshWin, sshWorkbench } = await connectToRemoteHost(app);

		const pythonSession = await test.step(`Check that correct Python is being used`, async () => {
			// The remote host has both a base interpreter and the project venv at this
			// version; startAndSkipMetadata deprioritizes base installs so the
			// uv-managed /root/.venv is selected (verified by the assertion below).
			// The version comes from POSITRON_PY_REMOTE_VER_SEL (set in the yml).
			const pythonSessionId = await sshWorkbench.sessions.startAndSkipMetadata({
				language: 'Python',
				version: process.env.POSITRON_PY_REMOTE_VER_SEL,
			});
			const pythonSession = await sshWorkbench.sessions.getMetadata(pythonSessionId);
			await sshWorkbench.console.pasteCodeToConsole('import sys; print(sys.executable)', true);
			await sshWorkbench.console.waitForConsoleContents('/root/.venv/bin/python');

			return pythonSession;

		});

		await test.step(`Check that correct R is being used`, async () => {
			await sshWorkbench.sessions.start('r');
			await sshWorkbench.console.pasteCodeToConsole('Sys.getenv("R_HOME")', true);
			await sshWorkbench.console.waitForConsoleContents(`/opt/R/${process.env.POSITRON_R_REMOTE_VER_SEL}/lib/R`);
		});

		await test.step(`Check that plots work`, async () => {
			await sshWorkbench.sessions.select(pythonSession.id);
			await sshWorkbench.console.pasteCodeToConsole(pythonDynamicPlot, true);
			await sshWorkbench.plots.waitForCurrentPlot();
		});

		await test.step(`Check that a URL on all interfaces opens in the Viewer`, async () => {
			await sshWorkbench.console.pasteCodeToConsole(pythonShowAllInterfacesUrl, true);
			await sshWorkbench.viewer.expectContentVisible(content => content.getByText('Directory listing for /'));
		});

		await test.step(`Check that apps work`, async () => {
			const viewer = sshWorkbench.viewer;
			const fileName = 'Untitled-1';

			await sshWorkbench.layouts.enterLayout('stacked');

			await sshWorkbench.editors.newUntitledFile();
			await sshWorkbench.editor.selectTabAndType(fileName, flaskAppCode);
			await sshWin.keyboard.press('Enter');

			// Trigger Save (an untitled file, so this opens the Save As dialog).
			await sshWin.keyboard.press(process.platform === 'darwin' ? 'Meta+S' : 'Control+S');

			await sshWorkbench.quickInput.waitForQuickInputOpened();

			// The remote Save As dialog asynchronously re-populates its path
			// input with a suggested name derived from the file's first line,
			// which can clobber a single type() before we click OK. Retry the
			// type until "test.py" actually sticks. Use a short settle wait +
			// short assertion timeout so toPass can re-type quickly if the
			// value was reset (the default 15s expect timeout would block the
			// loop and only allow a couple of attempts).
			await expect(async () => {
				await sshWorkbench.quickInput.type('test.py');
				await sshWin.waitForTimeout(750); // let any async re-population land
				await expect(sshWorkbench.quickInput.quickInput).toHaveValue('test.py', { timeout: 1000 });
			}).toPass({ timeout: 30000 });

			await expect(async () => {
				await sshWorkbench.quickInput.clickOkButton();
				await sshWorkbench.quickInput.waitForQuickInputClosed();
			}).toPass({ timeout: 60000 });

			await sshWin.waitForTimeout(3000); // wait for file to be saved

			await sshWorkbench.editor.pressPlay();

			await viewer.expectContentVisible(content => content.getByText('Hello, World!'));
		});

		await test.step(`Clennup`, async () => {
			await runDockerCommand('docker exec test rm /test.py', 'Remove test.py from container');
		});

	});
});

// Port 0 lets the remote host choose a free port.
const pythonShowAllInterfacesUrl = [
	'import http.server, threading, webbrowser',
	'server = http.server.ThreadingHTTPServer(("0.0.0.0", 0), http.server.SimpleHTTPRequestHandler)',
	'threading.Thread(target=server.serve_forever, daemon=True).start()',
	'webbrowser.open(f"http://0.0.0.0:{server.server_port}/")',
].join('\n');

// Built as an array of lines so the embedded Python keeps its 4-space indentation
// (it is typed into Monaco, which auto-indents new lines with spaces; a literal tab
// here would mix tabs and spaces and raise a Python TabError). Authoring the spaces
// as string content -- rather than source-line indentation -- also satisfies the
// tabs-only hygiene check.
const flaskAppCode = [
	'from flask import Flask',
	'',
	'app = Flask(__name__)',
	'',
	'@app.route(\'/\')',
	'def hello():',
	'    return \'Hello, World!\'',
	'',
	'if __name__ == \'__main__\':',
	'    app.run(debug=True)',
	'',
].join('\n');
