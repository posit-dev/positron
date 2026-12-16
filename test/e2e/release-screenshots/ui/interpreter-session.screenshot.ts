/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, Page } from '@playwright/test';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { Application } from '../../infra';
import { test } from '../../tests/_test.setup';
import { captureFullWindow } from '../_helpers/screenshot-utils';
import { overrideRuntimeLabel, overrideWorkspaceName, prepareForScreenshot, setScreenshotWindowSize, stopRuntimeLabelOverride, unhoverAll, waitForStableUI } from '../_helpers/layout-utils';
import { annotate, clearAnnotations } from '../_helpers/annotate-utils';

const ANNOTATION_COLOR = '#dc2626';

// Built via array+join because the data.frame() body needs 2-space indents
// (so the console output reads "normal" to R folks), but the project hygiene
// hook rejects lines with leading spaces in source files.
const DATA_TYPES_R = [
	'# Numbers',
	'count <- 5L',
	'price <- 19.99',
	'',
	'# Strings',
	'first_name <- "Alice"',
	'city <- "Seattle"',
	'',
	'# Vector',
	'scores <- c(88, 92, 75, 95, 81)',
	'',
	'# Boolean',
	'is_active <- TRUE',
	'',
	'# Data Frame',
	'employees <- data.frame(',
	'  name = c("Alice", "Bob", "Charlie"),',
	'  age = c(30, 25, 35),',
	'  salary = c(85000, 65000, 92000)',
	')',
	'',
].join('\n');

// A short analysis that fills the Console, Variables, and Plots panes, so the
// linked-panes screenshot shows each pane following the same Python session.
// The "Start a session" screenshots show the same file, not yet run, so all
// the images on the Interpreter Sessions page match.
// Built via array+join for the same leading-space reason as DATA_TYPES_R.
const SCATTER_PY = [
	'import numpy as np',
	'import pandas as pd',
	'import matplotlib.pyplot as plt',
	'',
	'rng = np.random.default_rng(42)',
	'x = rng.uniform(0, 10, 50)',
	'df = pd.DataFrame({',
	'    "x": x,',
	'    "y": 2 * x + rng.normal(0, 2, 50),',
	'})',
	'',
	'fig, ax = plt.subplots()',
	'ax.scatter(df["x"], df["y"])',
	'plt.show()',
	'',
].join('\n');

test.use({
	suiteId: __filename,
});

test.afterEach(async ({ page, hotKeys, cleanup }) => {
	await page.keyboard.press('Escape');
	await stopRuntimeLabelOverride(page);
	await clearAnnotations(page);
	await hotKeys.closeAllEditors();
	await cleanup.removeTestFiles(['data_types.R', 'scatter.py']);
});

/**
 * Replace local Python executable paths (e.g. ~/.pyenv/versions/3.11.5/bin/python)
 * in the session picker menu and the status bar with the path of a project
 * venv, so they match the "(Venv: .venv)" runtime label.
 */
async function overridePythonPaths(page: Page): Promise<void> {
	await page.evaluate(() => {
		const PATTERN = /\S*\/bin\/python[\d.]*/g;
		const REPLACEMENT = '~/my-project/.venv/bin/python';
		for (const root of document.querySelectorAll('.quick-input-widget, .part.statusbar')) {
			const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			let node: Node | null;
			while ((node = walker.nextNode())) {
				const t = node as Text;
				if (t.nodeValue && t.nodeValue.includes('/bin/python')) {
					t.nodeValue = t.nodeValue.replace(PATTERN, REPLACEMENT);
				}
			}
		}
	});
}

/**
 * Shared setup for the two "Start a session" screenshots, so they have the
 * same size, sessions, and layout: Python and R console sessions with Python
 * active, and scatter.py open in the editor.
 */
async function setUpStartSessionLayout(app: Application, page: Page, openFile: (path: string) => Promise<void>): Promise<void> {
	const { console, sessions, hotKeys, layouts } = app.workbench;

	await setScreenshotWindowSize(app, { width: 1000, height: 650 });
	// Start from a known set of sessions, so the console's session list
	// doesn't show sessions left over from earlier tests in this file.
	await sessions.deleteAll();
	const [pySession] = await sessions.start(['python', 'r']);
	await sessions.select(pySession.id);
	await sessions.expectAllSessionsToBeReady();
	// The startup banner names the real local interpreter, so clear it.
	await console.clearButton.click();

	writeFileSync(join(app.workspacePathOrFolder, 'scatter.py'), SCATTER_PY);
	await openFile('scatter.py');

	await hotKeys.closePrimarySidebar();
	await hotKeys.closeSecondarySidebar();
	await layouts.resizePanelToHeight(280);

	// resizeSessionList() drags by an offset, and the list width carries over
	// between tests, so compute the offset that gives a fixed width.
	const SESSION_LIST_WIDTH = 240;
	const panelBox = await page.locator('[id="workbench.parts.panel"]').boundingBox();
	const sashBox = await page.locator('[id="workbench.parts.panel"] .sash').boundingBox();
	if (!panelBox || !sashBox) {
		throw new Error('Panel or session list sash not measurable');
	}
	const sashX = sashBox.x + sashBox.width / 2;
	await sessions.resizeSessionList({ x: panelBox.x + panelBox.width - SESSION_LIST_WIDTH - sashX });

	// Put the cursor on the blank line 4, so the editor doesn't highlight
	// every "import" on lines 1 to 3.
	const lineFour = page.locator('.part.editor .margin-view-overlays .line-numbers').getByText('4', { exact: true });
	const lineBox = await lineFour.boundingBox();
	if (!lineBox) {
		throw new Error('Line 4 not measurable');
	}
	await page.mouse.click(lineBox.x + lineBox.width + 150, lineBox.y + lineBox.height / 2);
}

test.describe('Release Screenshots - Interpreter Session', () => {
	/**
	 * Img Path: https://positron.posit.co/images/variables-pane.png
	 *
	 * R session with several variables assigned, Variables view visible in the
	 * secondary side bar.
	 */
	test('Release Screenshot - variables-pane.png', async ({ app, page, openFile, executeCode, r }) => {
		const { sessions, variables, hotKeys, layouts, plots } = app.workbench;

		await setScreenshotWindowSize(app, { width: 1280, height: 800 });
		await sessions.expectAllSessionsToBeReady();

		writeFileSync(join(app.workspacePathOrFolder, 'data_types.R'), DATA_TYPES_R);
		await openFile('data_types.R');
		await executeCode('R', DATA_TYPES_R, { maximizeConsole: false });

		// customize the layout
		await hotKeys.closePrimarySidebar();
		await hotKeys.showSecondarySidebar();

		// Collapse the Plots pane and focus on variables so the Plots header doesn't have focus state.
		await plots.collapsePlotsPane();
		await variables.focusVariablesView();
		await layouts.resizeAuxiliaryBar({ x: -250 });
		await expect(variables.variablesPane).toBeVisible();

		// capture screenshot
		await layouts.resizePanel({ y: -250 });
		await prepareForScreenshot(app, page);
		await overrideWorkspaceName(page, 'test-files', 'my-project');
		await captureFullWindow(page, 'variables-pane.png');
	});

	/**
	 * Img Path: https://positron.posit.co/images/active-interpreter-session.png
	 *
	 * Python and R console sessions with Python active, and the Sessions list
	 * visible in the bottom panel. The session picker in the top action bar
	 * is outlined.
	 */
	test('Release Screenshot - active-interpreter-session.png', async ({ app, page, openFile }) => {
		await setUpStartSessionLayout(app, page, openFile);

		// capture screenshot. Keep rewriting the labels: the picker button and
		// the console session list re-render on their own, which undoes a
		// one-time rewrite and leaves the outline sized for the wrong label.
		await prepareForScreenshot(app, page);
		await waitForStableUI(page);
		await overrideRuntimeLabel(page, undefined, { persist: true });
		await overridePythonPaths(page);
		await overrideWorkspaceName(page, 'test-files', 'my-project');
		await annotate(page, [
			{ selector: 'button:has(.top-action-bar-session-picker-face)', label: '', color: ANNOTATION_COLOR, padding: 2 },
		]);
		await captureFullWindow(page, 'active-interpreter-session.png');
	});

	/**
	 * Img Path: https://positron.posit.co/images/console-session-picker.png
	 *
	 * The same layout as active-interpreter-session.png, with the session
	 * picker menu open from the top action bar. The menu lists the running
	 * Python and R console sessions plus the "New Console Session..." item.
	 * The "New Console Session..." row is outlined, the next step the docs
	 * describe. The picker button is not outlined: an outline there competed
	 * with the open menu.
	 */
	test('Release Screenshot - console-session-picker.png', async ({ app, page, openFile }) => {
		const { sessions, quickInput } = app.workbench;

		await setUpStartSessionLayout(app, page, openFile);

		// Clean up before opening the menu: closing toasts clicks the workbench,
		// which would dismiss the open menu.
		await prepareForScreenshot(app, page);
		await sessions.openSessionPickerMenu();
		await expect(quickInput.widget.getByText('New Console Session...')).toBeVisible();

		// capture screenshot. Rewrite labels after the menu settles: opening it
		// re-renders the picker button, which undoes an earlier rewrite.
		await unhoverAll(page);
		await waitForStableUI(page);
		await overrideRuntimeLabel(page, undefined, { extraSelectors: ['.quick-input-widget'], persist: true });
		await overridePythonPaths(page);
		await overrideWorkspaceName(page, 'test-files', 'my-project');
		// annotate() takes CSS selectors, which cannot match on text, so tag the
		// "New Console Session..." row first.
		await quickInput.widget.locator('.monaco-list-row').filter({ hasText: 'New Console Session...' })
			.evaluate((el: HTMLElement) => { el.dataset.screenshotTarget = 'new-console-session'; });
		await annotate(page, [
			{ selector: '[data-screenshot-target="new-console-session"]', label: '', color: ANNOTATION_COLOR, padding: { top: 3, bottom: 5 } },
		]);
		await captureFullWindow(page, 'console-session-picker.png');
	});

	/**
	 * Img Path: https://positron.posit.co/images/console-session-linked-panes.png
	 *
	 * One Python console session after running a short analysis. The session
	 * picker, Console, and Variables pane are outlined to show that they
	 * follow the active session. In the Plots pane only the plot's session
	 * label is outlined: Plots keeps plots from every session, each labeled
	 * with the session that made it.
	 */
	test('Release Screenshot - console-session-linked-panes.png', async ({ app, page, openFile, executeCode }) => {
		const { console, sessions, hotKeys, layouts, plots, variables } = app.workbench;

		await setScreenshotWindowSize(app, { width: 1280, height: 800 });
		// Start from one session, so the console's session list doesn't show
		// sessions left over from earlier tests in this file.
		await sessions.deleteAll();
		await sessions.start(['python']);

		writeFileSync(join(app.workspacePathOrFolder, 'scatter.py'), SCATTER_PY);
		await openFile('scatter.py');
		// Clear the console before the plotting block, so the console shows
		// whole statements and doesn't open scrolled partway through the script.
		const blocks = SCATTER_PY.split(/\n\n+/).filter(b => b.trim());
		for (const [i, block] of blocks.entries()) {
			if (i === blocks.length - 1) {
				await console.clearButton.click();
			}
			await executeCode('Python', block, { maximizeConsole: false });
		}
		await plots.waitForCurrentPlot();
		await variables.waitForVariableRow('df');

		// customize the layout
		await hotKeys.closePrimarySidebar();
		await hotKeys.showSecondarySidebar();
		await layouts.resizePanelToHeight(330);

		// Put the cursor on the empty last line. At line 1 it sits on `import`,
		// and the editor highlights every `import` in the file. Click the empty
		// space below the last line: unlike a keyboard move or gotoLine, a click
		// doesn't scroll the editor, so line 1 stays in view.
		const editorBox = await page.locator('.part.editor .monaco-editor .overflow-guard').boundingBox();
		if (!editorBox) {
			throw new Error('editor not found');
		}
		await page.mouse.click(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height - 10);

		// capture screenshot
		await prepareForScreenshot(app, page);
		await overrideWorkspaceName(page, 'test-files', 'my-project');
		// The picker button can re-render after prepareForScreenshot rewrites its
		// label, so rewrite it again right before the capture.
		await waitForStableUI(page);
		await overrideRuntimeLabel(page, undefined, { persist: true });
		await overridePythonPaths(page);
		await annotate(page, [
			{ selector: 'button:has(.top-action-bar-session-picker-face)', label: '', color: ANNOTATION_COLOR, padding: 2 },
			{ selector: '.part.panel', label: '', color: ANNOTATION_COLOR },
			{ selector: '.part.auxiliarybar .pane:has([aria-label="Variables Section"])', label: '', color: ANNOTATION_COLOR, padding: { top: 4 } },
			{ selector: '.plot-session-name', label: '', color: ANNOTATION_COLOR, padding: 6 },
		]);
		await captureFullWindow(page, 'console-session-linked-panes.png');
	});
});
