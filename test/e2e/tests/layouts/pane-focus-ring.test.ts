/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename
});

/**
 * Panes checked before any session starts, with the command that moves focus to them
 * ("Focus on X View"). Focus lands on the whole pane in each of these.
 */
const EMPTY_PANES = [
	{ title: 'Variables', focusCommand: 'positronVariables.focus' },
	{ title: 'Plots', focusCommand: 'workbench.panel.positronPlots.focus' },
	{ title: 'Viewer', focusCommand: 'workbench.panel.positronPreview.focus' },
	{ title: 'Help', focusCommand: 'workbench.panel.positronHelp.focus' },
	{ title: 'History', focusCommand: 'workbench.panel.positronHistory.focus' },
	{ title: 'Packages', focusCommand: 'workbench.view.positronPackages.view.focus' },
];

test.describe('Pane Focus Ring', {
	tag: [tags.WEB, tags.LAYOUTS, tags.ACCESSIBILITY],
	annotation: [
		{ type: 'issue', description: 'https://github.com/posit-dev/positron/issues/8929' },
		{ type: 'issue', description: 'https://github.com/posit-dev/positron/issues/3171' },
	],
}, () => {

	test.beforeAll(async function ({ app }) {
		// Variables and Plots start collapsed in the default test layout
		await app.workbench.layouts.enterLayout('stacked');
	});

	for (const { title, focusCommand } of EMPTY_PANES) {
		test(`${title} pane shows a full focus ring when empty`, async function ({ app }) {
			const { layouts } = app.workbench;

			await layouts.focusView(focusCommand);
			await layouts.expectFullFocusRing(layouts.viewPane(title));
		});
	}

	test.describe('With a page in the Viewer', { tag: [tags.ARK] }, () => {

		const pageScript = 'htmltools::html_print(htmltools::p("Focus ring check"))';

		test.afterEach(async function ({ app, settings }) {
			await app.workbench.viewer.clearViewer();
			await settings.remove(['viewer.useIntegratedBrowser']);
		});

		test('Viewer pane shows a full focus ring around a page in a webview', async function ({ app, r, executeCode, settings }) {
			const { layouts, viewer } = app.workbench;

			await settings.set({ 'viewer.useIntegratedBrowser': false });
			await executeCode('R', pageScript);
			await viewer.expectOutputTextVisible('Focus ring check');

			await layouts.focusView('workbench.panel.positronPreview.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Viewer'));
		});

		test('Viewer pane leaves room for the focus ring around the integrated browser', async function ({ app, r, executeCode, settings }) {
			test.skip(app.web, 'The integrated browser is only on Desktop');
			const { layouts, viewer } = app.workbench;

			await settings.set({ 'viewer.useIntegratedBrowser': true });
			await executeCode('R', pageScript);
			await viewer.expectContentVisible(content => content.getByText('Focus ring check'));

			await layouts.focusView('workbench.panel.positronPreview.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Viewer'));
			await layouts.expectClearOfFocusRing(layouts.viewPane('Viewer'), viewer.integratedBrowserArea);
		});
	});

	test.describe('With an R session', { tag: [tags.ARK] }, () => {

		test.afterEach(async function ({ app }) {
			await app.workbench.plots.clearPlots();
		});

		test('Plots pane shows a full focus ring around a plot', async function ({ app, r, executeCode }) {
			const { layouts, plots } = app.workbench;

			await executeCode('R', 'plot(1:10)');
			await plots.waitForCurrentPlot();

			await layouts.focusView('workbench.panel.positronPlots.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Plots'));
		});

		test('Plot area shows a full focus ring after a click', async function ({ app, r, executeCode }) {
			const { layouts, plots } = app.workbench;

			await executeCode('R', 'plot(1:10)');
			await plots.waitForCurrentPlot();

			await plots.currentPlot.click();
			await layouts.expectFullFocusRing(layouts.viewPane('Plots').locator('.plots-container'));
		});

		test('Plots pane shows a full focus ring around an HTML plot', async function ({ app, r, executeCode }) {
			const { layouts, plots } = app.workbench;

			await executeCode('R', 'plotly::plot_ly(x = 1:10, y = 1:10, type = "scatter", mode = "markers")');
			await plots.waitForWebviewPlot('.plot-container', 'visible', app.web);

			await layouts.focusView('workbench.panel.positronPlots.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Plots'));
		});

		test('Help pane shows a full focus ring around a help page', async function ({ app, r, executeCode }) {
			const { layouts, help } = app.workbench;

			await executeCode('R', '?plot');
			const helpFrame = await help.getHelpFrame();
			await expect(helpFrame.locator('body')).toContainText('Generic X-Y Plotting', { timeout: 30000 });

			await layouts.focusView('workbench.panel.positronHelp.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Help'));
		});

		test('Variables shows a focus ring when no variable is selected', async function ({ app, r, executeCode }) {
			const { layouts } = app.workbench;

			await executeCode('R', 'x <- 1');

			// Focus moves into the active session's variable list, which has no selected row
			await layouts.focusView('positronVariables.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Variables').locator('.variables-instance:focus'));
		});
	});

	test('History list shows a full focus ring when the list itself has focus', { tag: [tags.ARK] }, async function ({ app, page, r, executeCode }) {
		const { layouts } = app.workbench;
		const list = layouts.viewPane('History').getByTestId('history-list-container');

		await executeCode('R', 'y <- 2');
		await layouts.focusView('workbench.panel.positronHistory.focus');

		// Clicking an entry focuses it. The list itself is the Tab stop before the entries.
		// The panel focuses the selected entry again a frame after the click, so wait for that
		// before tabbing away, or it pulls focus back from the list.
		const entry = list.locator('.history-entry').first();
		await entry.click();
		await expect(entry).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await layouts.expectFullFocusRing(list);
	});

	test('Right column pane shows a full focus ring after the theme adds a side bar border', async function ({ app, page, settings }) {
		test.skip(app.web, 'Positron Web applies a theme setting only after a reload, which lays out the whole window again');
		const { layouts } = app.workbench;
		const workbench = page.locator('.monaco-workbench');

		try {
			// Lay the right column out under Dark+, which draws no side bar border, then switch
			// to Dark Modern, which does. The column must make room for the new border, or its
			// content runs 1px past the column's right edge.
			await settings.set({ 'workbench.colorTheme': 'Dark+' });
			await expect(workbench).toHaveClass(/(^|\s)vscode-theme-defaults-themes-dark_plus-json(\s|$)/);
			await layouts.resizeAuxiliaryBar({ x: 20 });
			// The drag leaves the mouse on the sash, which draws a blue line along the pane's left edge.
			await page.mouse.move(0, 0);
			await settings.set({ 'workbench.colorTheme': 'Dark Modern' });
			await expect(workbench).toHaveClass(/(^|\s)vscode-theme-defaults-themes-dark_modern-json(\s|$)/);

			await layouts.focusView('workbench.panel.positronHelp.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Help'));
		} finally {
			await settings.remove(['workbench.colorTheme']);
		}
	});

	test('Console tab list shows a full focus ring', { tag: [tags.ARK] }, async function ({ app, sessions }) {
		const { layouts } = app.workbench;

		// The tab list shows once there are two consoles
		await sessions.start(['r', 'r']);

		// Click the empty space below the tabs
		const tabList = layouts.viewPane('Console').locator('.console-tabs-container');
		const box = await layouts.boundingBox(tabList);
		await tabList.click({ position: { x: box.width / 2, y: box.height - 10 } });

		await layouts.expectFullFocusRing(tabList);
	});
});
