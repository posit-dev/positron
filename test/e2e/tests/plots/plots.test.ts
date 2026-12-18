/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as os from 'os';
import { test, expect, tags } from '../_test.setup';
const resembleCompareImages = require('resemblejs/compareImages');
import { ComparisonOptions } from 'resemblejs';
import * as fs from 'fs';
import { fail } from 'assert';
import { Application } from '../../infra';
import { Locator, Page } from '@playwright/test';
import { pythonDynamicPlot } from '../shared/plots.constants.js';

test.use({
	suiteId: __filename
});

// Homebrew no longer ships x86_64 bottles, so the macOS x64 CI job does not
// install graphviz. Tests that render through the `dot` binary skip there.
const isMacIntel = process.platform === 'darwin' && process.arch === 'x64';

test.describe('Plots', { tag: [tags.PLOTS, tags.EDITOR] }, () => {
	test.describe('Python Plots', { tag: [tags.PYTHON] }, () => {

		test.beforeAll(async function ({ sessions }) {
			await sessions.start('python');
		});

		test.beforeEach(async function ({ app, hotKeys, sessions }) {
			await hotKeys.stackedLayout();
			// Clear plots left over from earlier tests so the history filmstrip is absent and a
			// single plot renders at full height, matching the image-comparison baselines. Uses
			// the action-bar button because the Cmd+L C keybinding does not clear headlessly.
			await app.workbench.plots.clearAllPlots();
		});

		test.afterEach(async function ({ app, hotKeys }) {
			await hotKeys.closeAllEditors();
			await hotKeys.fullSizeSecondarySidebar();
			await expect(async () => {
				await hotKeys.clearPlots();
				await app.workbench.plots.waitForNoPlots({ timeout: 3000 });
			}).toPass({ timeout: 15000 });
		});

		test.afterAll(async function ({ cleanup }) {
			await cleanup.removeTestFiles(['Python-scatter.jpeg', 'Python-scatter-editor.jpeg']);
		});

		test('Python - Verify basic plot functionality - Dynamic Plot', {
			tag: [tags.WEB, tags.WIN, tags.CRITICAL, tags.WORKBENCH, tags.WORKBENCH_K8S, tags.JUPYTER]
		}, async function ({ app, logger, headless, hotKeys }, testInfo) {
			// modified snippet from https://www.geeksforgeeks.org/python-pandas-dataframe/
			logger.log('Sending code to console');
			await app.workbench.console.executeCode('Python', pythonDynamicPlot);
			await app.workbench.plots.waitForCurrentPlot();

			await app.workbench.toasts.closeAll();

			const buffer = await app.workbench.plots.getCurrentPlotAsBuffer();
			await compareImages({
				app,
				buffer,
				diffScreenshotName: 'pythonScatterplotDiff',
				masterScreenshotName: `pythonScatterplot-${process.platform}`,
				testInfo: testInfo
			});

			if (!headless) {
				await app.workbench.plots.copyCurrentPlotToClipboard();

				let clipboardImageBuffer = await app.workbench.clipboard.getClipboardImage();
				expect(clipboardImageBuffer).not.toBeNull();

				await app.workbench.clipboard.clearClipboard();
				clipboardImageBuffer = await app.workbench.clipboard.getClipboardImage();
				expect(clipboardImageBuffer).toBeNull();
			}

			await test.step('Verify plot can be opened in editor', async () => {
				await app.workbench.plots.openPlotIn('editor');
				await app.workbench.plots.waitForPlotInEditor();
				await app.workbench.quickaccess.runCommand('workbench.action.closeAllEditors');
			});

			await expect(async () => {
				await hotKeys.clearPlots();
				await app.workbench.plots.waitForNoPlots({ timeout: 3000 });
			}).toPass({ timeout: 15000 });
		});

		test('Python - Verify basic plot functionality - Static Plot', {
			tag: [tags.WEB, tags.WIN, tags.CRITICAL]
		}, async function ({ app, logger }, testInfo) {
			test.skip(isMacIntel, 'Graphviz is not installed on Intel macOS runners; see Setup Graphviz in the macOS lane');
			logger.log('Sending code to console');
			await app.workbench.console.executeCode('Python', pythonStaticPlot);
			await app.workbench.plots.waitForCurrentStaticPlot();

			await app.workbench.toasts.closeAll();

			const buffer = await app.workbench.plots.getCurrentStaticPlotAsBuffer();
			await compareImages({
				app,
				buffer,
				diffScreenshotName: 'graphvizDiff',
				masterScreenshotName: `graphviz-${process.platform}`,
				testInfo
			});

			await test.step('Verify plot can be opened in editor', async () => {
				await app.workbench.plots.openPlotIn('editor');
				await app.workbench.plots.waitForPlotInEditor();
				await app.workbench.quickaccess.runCommand('workbench.action.closeAllEditors');
			});

		});

		test('Python - Verify the plots pane action bar - Plot actions', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			test.skip(isMacIntel, 'Graphviz is not installed on Intel macOS runners; see Setup Graphviz in the macOS lane');
			const plots = app.workbench.plots;

			// default plot pane state for action bar
			await expect(plots.plotSizeButton).not.toBeVisible();
			await expect(plots.savePlotFromPlotsPaneButton).not.toBeVisible();
			await expect(plots.copyPlotButton).not.toBeVisible();
			await expect(plots.zoomPlotButton).not.toBeVisible();

			// create plots separately so that the order is known
			await app.workbench.console.executeCode('Python', pythonPlotActions1);
			await plots.waitForCurrentStaticPlot();
			await app.workbench.console.executeCode('Python', pythonPlotActions2);
			await plots.waitForCurrentPlot();

			// expand the plot pane to show the action bar
			await app.workbench.layouts.enterLayout('fullSizedAuxBar');
			await expect(plots.clearPlotsButton).not.toBeDisabled();
			await expect(plots.nextPlotButton).toBeDisabled();
			await expect(plots.previousPlotButton).not.toBeDisabled();
			await expect(plots.plotSizeButton).not.toBeDisabled();
			await expect(plots.savePlotFromPlotsPaneButton).not.toBeDisabled();
			await expect(plots.copyPlotButton).not.toBeDisabled();

			// switch to fixed size plot
			await plots.previousPlotButton.click();
			await plots.waitForCurrentStaticPlot();

			// switching to fixed size plot changes action bar
			await expect(plots.zoomPlotButton).toBeVisible();
			await expect(plots.plotSizeButton).not.toBeVisible();
			await expect(plots.clearPlotsButton).not.toBeDisabled();
			await expect(plots.nextPlotButton).not.toBeDisabled();
			await expect(plots.previousPlotButton).toBeDisabled();
			await expect(plots.zoomPlotButton).not.toBeDisabled();

			// switch back to dynamic plot
			await plots.nextPlotButton.click();
			await plots.waitForCurrentPlot();
			await expect(plots.zoomPlotButton).toBeVisible();
			await expect(plots.plotSizeButton).toBeVisible();
			await expect(plots.clearPlotsButton).not.toBeDisabled();
			await expect(plots.nextPlotButton).toBeDisabled();
			await expect(plots.previousPlotButton).not.toBeDisabled();
			await expect(plots.plotSizeButton).not.toBeDisabled();
		});

		test('Python - Verify open plot dropdown remembers selection', {
			tag: [tags.WEB, tags.WIN, tags.PLOTS]
		}, async function ({ app, page }) {
			const plots = app.workbench.plots;

			await test.step('Create a plot', async () => {
				await app.workbench.console.executeCode('Python', pythonDynamicPlot);
				await plots.waitForCurrentPlot();
				await app.workbench.layouts.enterLayout('fullSizedAuxBar');
			});

			await test.step('Select "Open in editor tab" from dropdown', async () => {
				await plots.openPlotIn('editor');
				await plots.waitForPlotInEditor();
				await app.workbench.quickaccess.runCommand('workbench.action.closeAllEditors');
			});

			await test.step('Click main button and verify it opens in editor tab', async () => {
				// Clicking the main (non-dropdown) part of the split button should
				// repeat the last selected action ("Open in editor tab").
				await plots.clickOpenInEditorButton();
				await plots.waitForPlotInEditor();

				// Verify there is exactly one editor group (not side-by-side),
				// confirming the action was "editor tab" not "new window"
				const editorGroups = page.locator('.editor-group-container');
				await expect(editorGroups).toHaveCount(1);
			});
		});

		test('Python - Verify opening plot in new window', { tag: [tags.WEB, tags.WIN, tags.PLOTS] }, async function ({ app }) {
			await verifyPlotInNewWindow(app, 'Python', pythonDynamicPlot);
		});

		test('Python - Verify saving a Python plot', {
			annotation: {
				type: 'issue', description: 'https://github.com/posit-dev/positron/issues/13066'
			},
			tag: [tags.WIN, tags.CRITICAL]
		}, async function ({ app }) {
			await test.step('Sending code to console to create plot', async () => {
				await app.workbench.console.executeCode('Python', pythonDynamicPlot);
				await app.workbench.plots.waitForCurrentPlot();
				await app.workbench.layouts.enterLayout('fullSizedAuxBar');
			});

			await test.step('Save plot', async () => {
				await app.workbench.plots.savePlotFromPlotsPane({ name: 'Python-scatter', format: 'JPEG' });
				await app.workbench.layouts.enterLayout('stacked');
				await app.workbench.explorer.verifyExplorerFilesExist(['Python-scatter.jpeg']);
			});

			await test.step('Open plot in editor', async () => {
				await app.workbench.plots.openPlotIn('editor');
				await app.workbench.plots.waitForPlotInEditor();
			});

			await test.step('Save plot from editor', async () => {
				await app.workbench.plots.savePlotFromEditor({ name: 'Python-scatter-editor', format: 'JPEG' });
				await app.workbench.explorer.verifyExplorerFilesExist(['Python-scatter-editor.jpeg']);
			});

		});

		test('Python - Verify bqplot Python widget', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await runScriptAndValidatePlot(app, bgplot, '.svg-figure');
		});

		test('Python - Verify ipydatagrid Python widget', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await runScriptAndValidatePlot(app, ipydatagrid, 'canvas:nth-child(1)');
		});

		test('Python - Verify ipyleaflet Python widget ', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await runScriptAndValidatePlot(app, ipyleaflet, '.leaflet-container');
		});

		test('Python - Verify hvplot can load with plotly extension', {
			tag: [tags.WEB, tags.WIN],
			annotation: [{ type: 'issue', description: 'https://github.com/posit-dev/positron/issues/5991' }],
		}, async function ({ app }) {
			// run line by line due to https://github.com/posit-dev/positron/issues/5991
			await runScriptAndValidatePlot(app, plotly, '.plotly', false, true);
		});

		test('Python - Verify hvplot with plotly extension works in block execution', {
			tag: [tags.WEB, tags.WIN],
			annotation: [{ type: 'issue', description: 'https://github.com/posit-dev/positron/issues/5991' }],
		}, async function ({ app }) {
			// Test that our fix allows hvplot to work when executed as a block
			await runScriptAndValidatePlot(app, plotly, '.plotly', false, false);
		});

		test('Python - Verify ipytree Python widget', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await runScriptAndValidatePlot(app, ipytree, '.jstree-container-ul');

			// fullauxbar layout needed for some smaller windows
			await app.workbench.layouts.enterLayout('fullSizedAuxBar');

			// tree should be expanded by default
			const treeNodes = app.workbench.plots.getWebviewPlotLocator('.jstree-container-ul .jstree-node');
			await expect(treeNodes).toHaveCount(9);

			// collapse the tree, only parent nodes should be visible
			// doesn't work with playwright on SLES
			if (process.env.IS_SLES !== 'true') {
				await treeNodes.first().click({ position: { x: 0, y: 0 } }); // target the + icon
				await expect(treeNodes).toHaveCount(3);
			}
		});

		test('Python - Verify ipywidget.Output Python widget', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await app.workbench.console.pasteCodeToConsole(ipywidgetOutput);
			await app.workbench.console.sendEnterKey();
			await app.workbench.plots.waitForWebviewPlot('.widget-output', 'attached');

			// Redirect a print statement to the Output widget.
			await app.workbench.console.pasteCodeToConsole(`with output:
	print('Hello, world!')
`);  // Empty line needed for the statement to be considered complete.
			await app.workbench.console.sendEnterKey();
			await app.workbench.plots.waitForWebviewPlot('.widget-output .jp-OutputArea-child');

			// The printed statement should not be shown in the console.
			await app.workbench.console.waitForConsoleContents('Hello World', { expectedCount: 0 });

		});

		test('Python - Verify bokeh Python widget', {
			tag: [tags.WEB, tags.WIN]
		}, async function ({ app }) {
			await app.workbench.console.executeCode('Python', bokeh);

			// selector not factored out as it is unique to bokeh
			const bokehCanvas = '.bk-Canvas';
			await app.workbench.plots.waitForWebviewPlot(bokehCanvas, 'visible', app.web);
			await app.workbench.layouts.enterLayout('fullSizedAuxBar');

			// selector not factored out as it is unique to bokeh
			let canvasLocator: Locator;
			if (!app.web) {
				await app.workbench.plots.getWebviewPlotLocator('.bk-tool-icon-box-zoom').click();
				canvasLocator = app.workbench.plots.getWebviewPlotLocator(bokehCanvas);
			} else {
				await app.workbench.plots.getDeepWebWebviewPlotLocator('.bk-tool-icon-box-zoom').click();
				canvasLocator = app.workbench.plots.getDeepWebWebviewPlotLocator(bokehCanvas);
			}
			const boundingBox = await canvasLocator.boundingBox();

			// plot capture before zoom
			const bufferBeforeZoom = await canvasLocator.screenshot();

			if (boundingBox) {
				await app.code.driver.clickAndDrag({
					from: {
						x: boundingBox.x + boundingBox.width / 3,
						y: boundingBox.y + boundingBox.height / 3
					},
					to: {
						x: boundingBox.x + 2 * (boundingBox.width / 3),
						y: boundingBox.y + 2 * (boundingBox.height / 3)
					}
				});
			} else {
				fail('Bounding box not found');
			}

			// plot capture after zoom
			const bufferAfterZoom = await canvasLocator.screenshot();

			// two plot captures should be different
			const data = await resembleCompareImages(bufferAfterZoom, bufferBeforeZoom, options);
			expect(data.rawMisMatchPercentage).toBeGreaterThan(0.0);
		});

		test('Python - Verify Plot Zoom works (Fit vs. 200%)', { tag: [tags.WEB] },
			async function ({ app, openFile, python, page }) {
				await openFile(path.join('workspaces', 'python-plots', 'matplotlib-zoom-example.py'));

				await test.step('Run Python File in Console', async () => {
					await app.workbench.editor.playButton.click();
					await app.workbench.plots.waitForCurrentPlot();
				});
				// The example plot is a Seaborn plot, so use that in the image locator.
				const imgLocator = page.getByRole('img', { name: /seaborn 1/ });
				const imgWidth = async () => (await imgLocator.boundingBox())?.width;

				await app.workbench.toasts.closeAll();

				// Fit sizes the image to the pane and 200% to twice its natural width,
				// so the rendered width must change and then change back.
				await app.workbench.plots.setThePlotZoom('Fit');
				await dismissPlotZoomTooltip(page);
				const fitWidth = await imgWidth();
				expect(fitWidth).toBeGreaterThan(0);

				await app.workbench.plots.setThePlotZoom('200%');
				await dismissPlotZoomTooltip(page);
				await expect.poll(imgWidth).not.toBe(fitWidth);

				await app.workbench.plots.setThePlotZoom('Fit');
				await dismissPlotZoomTooltip(page);
				await expect.poll(imgWidth).toBe(fitWidth);
			});

	});

	test.describe('R Plots', {
		tag: [tags.ARK]
	}, () => {

		test.beforeAll(async function ({ sessions }) {
			await sessions.start('r');
		});

		test.beforeEach(async function ({ app, sessions, hotKeys }) {
			await hotKeys.stackedLayout();
			// Clear plots left over from earlier tests so the history filmstrip is absent and a
			// single plot renders at full height, matching the image-comparison baselines. Uses
			// the action-bar button because the Cmd+L C keybinding does not clear headlessly.
			await app.workbench.plots.clearAllPlots();
			// Save Plot defaults to the last active file's folder, not the workspace root.
			await app.workbench.quickaccess.clearEditorHistory();
		});

		test.afterEach(async function ({ app, hotKeys }) {
			await hotKeys.closeAllEditors();
			await hotKeys.fullSizeSecondarySidebar();
			await expect(async () => {
				await hotKeys.clearPlots();
				await app.workbench.plots.waitForNoPlots({ timeout: 3000 });
			}).toPass({ timeout: 15000 });
		});

		test.afterAll(async function ({ cleanup }) {
			await cleanup.removeTestFiles(['R-cars.svg', 'R-cars.jpeg', 'plot.png']);
		});

		test('R - Verify basic plot functionality', {
			tag: [tags.WEB, tags.WIN, tags.CRITICAL, tags.WORKBENCH, tags.WORKBENCH_K8S, tags.JUPYTER]
		}, async function ({ app, logger, headless, hotKeys }, testInfo) {
			logger.log('Sending code to console');
			await app.workbench.console.executeCode('R', rBasicPlot);
			await app.workbench.plots.waitForCurrentPlot();

			await app.workbench.toasts.closeAll();

			const buffer = await app.workbench.plots.getCurrentPlotAsBuffer();
			await compareImages({
				app,
				buffer,
				diffScreenshotName: 'autosDiff',
				masterScreenshotName: `autos-${process.platform}`,
				testInfo
			});

			if (!headless) {
				await app.workbench.plots.copyCurrentPlotToClipboard();

				let clipboardImageBuffer = await app.workbench.clipboard.getClipboardImage();
				expect(clipboardImageBuffer).not.toBeNull();

				await app.workbench.clipboard.clearClipboard();
				clipboardImageBuffer = await app.workbench.clipboard.getClipboardImage();
				expect(clipboardImageBuffer).toBeNull();
			}

			await test.step('Verify plot can be opened in editor', async () => {
				await app.workbench.plots.openPlotIn('editor');
				await app.workbench.plots.waitForPlotInEditor();
			});
		});

		test('R - Verify opening plot in new window', { tag: [tags.WEB, tags.WIN, tags.PLOTS, tags.CRITICAL] }, async function ({ app }) {
			await verifyPlotInNewWindow(app, 'R', rBasicPlot);
		});

		test('R - Verify saving an R plot', { tag: [tags.WIN, tags.CRITICAL] }, async function ({ app }) {
			await test.step('Sending code to console to create plot', async () => {
				await app.workbench.console.executeCode('R', rSavePlot);
				await app.workbench.plots.waitForCurrentPlot();
			});

			await test.step('Save plot as PNG at a custom size', async () => {
				// Pin the resolution: the default follows the screen, so a 2x display would save 800 x 600.
				await app.workbench.plots.savePlotFromPlotsPane({ name: 'plot', format: 'PNG', size: { width: 400, height: 300 }, resolution: 1 });
				await app.workbench.explorer.verifyExplorerFilesExist(['plot.png'], { collapseFirst: true });
				expect(pngSize(path.join(app.workspacePathOrFolder, 'plot.png'))).toEqual({ width: 400, height: 300 });
			});

			await test.step('Verify the saved message offers to reveal the file', async () => {
				// Toasts are off in e2e runs, so the message is in the notification center.
				// Clicking the button would open the OS file manager, which the test can't see.
				const { toasts } = app.workbench;
				await toasts.openNotificationCenter();
				const message = toasts.notificationsCenter.locator('.notification-list-item').filter({ hasText: /Plot saved to .*plot\.png/ }).first();
				await expect(message).toBeVisible();
				await expect(message.getByRole('button', { name: revealLabel(), exact: true })).toBeVisible();
				// The button reveals the path the message shows. Compare its end only: the app may
				// show the folder differently (/private/var, ~, drive-letter case).
				const shown = (await message.textContent())?.match(/Plot saved to (.*plot\.png)\./)?.[1];
				expect(shown?.endsWith(path.join(path.basename(app.workspacePathOrFolder), 'plot.png'))).toBe(true);
				await toasts.closeNotificationCenter();
			});

			await test.step('Save plot as SVG', async () => {
				await app.workbench.plots.savePlotFromPlotsPane({ name: 'R-cars', format: 'SVG' });
				await app.workbench.explorer.verifyExplorerFilesExist(['R-cars.svg'], { collapseFirst: true });
			});

			await test.step('Open plot in editor', async () => {
				await app.workbench.plots.openPlotIn('editor');
				await app.workbench.plots.waitForPlotInEditor();
			});

			await test.step('Save plot from editor as JPEG', async () => {
				await app.workbench.plots.savePlotFromEditor({ name: 'R-cars', format: 'JPEG' });
				await app.workbench.explorer.verifyExplorerFilesExist(['R-cars.jpeg'], { collapseFirst: true });
			});
		});

		test('R - Verify rplot plot', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await app.workbench.console.pasteCodeToConsole(rplot);
			await app.workbench.console.sendEnterKey();
			await app.workbench.plots.waitForCurrentPlot();
		});

		test('R - Verify highcharter plot', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await runScriptAndValidatePlot(app, highcharter, 'svg', app.web);
		});

		test('R - Verify leaflet plot', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await runScriptAndValidatePlot(app, leaflet, '.leaflet', app.web);
		});

		test('R - Verify plotly plot', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await runScriptAndValidatePlot(app, rPlotly, '.plot-container', app.web);
		});

		test('R - Two simultaneous plots', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			await app.workbench.console.pasteCodeToConsole(rTwoPlots, true);
			await app.workbench.plots.waitForCurrentPlot();
			await app.workbench.plots.expectPlotThumbnailsCountToBe(2);
		});

		test('R - Plot building', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {

			await app.workbench.plots.enlargePlotArea();

			await app.workbench.console.pasteCodeToConsole('par(mfrow = c(2, 2))', true);
			await app.workbench.console.pasteCodeToConsole('plot(1:5)', true);
			await app.workbench.plots.waitForCurrentPlot();

			await app.workbench.console.pasteCodeToConsole('plot(2:6)', true);
			await app.workbench.plots.waitForCurrentPlot();

			await app.workbench.console.pasteCodeToConsole('plot(3:7)', true);
			await app.workbench.plots.waitForCurrentPlot();

			await app.workbench.console.pasteCodeToConsole('plot(4:8)', true);
			await app.workbench.plots.waitForCurrentPlot();

			await app.workbench.console.pasteCodeToConsole('plot(5:9)', true);
			await app.workbench.plots.waitForCurrentPlot();
			await app.workbench.plots.expectPlotThumbnailsCountToBe(2);

			await app.workbench.console.pasteCodeToConsole('par(mfrow = c(1, 1))', true);
			await app.workbench.console.pasteCodeToConsole('plot(1:10)', true);
			await app.workbench.plots.waitForCurrentPlot();
			await app.workbench.plots.expectPlotThumbnailsCountToBe(3);

			await app.workbench.plots.restorePlotArea();
		});

		test('R - Figure margins', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {

			await app.workbench.plots.enlargePlotArea();

			await app.workbench.console.pasteCodeToConsole('par(mfrow = c(2, 1))', true);
			await app.workbench.console.pasteCodeToConsole('plot(1:10)', true);
			await app.workbench.console.pasteCodeToConsole('plot(2:20)', true);
			await app.workbench.console.pasteCodeToConsole('par(mfrow = c(1, 1))', true);
			await app.workbench.plots.waitForCurrentPlot();

			await app.workbench.plots.restorePlotArea();
		});

		test('R - plot and save in one block', { tag: [tags.WEB, tags.WIN] }, async function ({ app }) {
			const { console, plots } = app.workbench;

			// Restart the R session to ensure a clean env
			await console.clearButton.click();
			await console.restartButton.click();
			await console.waitForConsoleContents('restarted', { expectedCount: 1 });

			// Generate a predictable path for the saved plot
			const tempFilePath = path.join(os.tmpdir(), `positron-test-plot-${Date.now()}.png`);

			// Run the code that creates a plot and saves it to the temp file
			await console.pasteCodeToConsole(rPlotAndSave(tempFilePath), true);

			// The pane plot comes from the block's first statement, so it does not mean the
			// file was written; the sentinel only prints once dev.off() has flushed the PNG.
			await plots.waitForCurrentPlot();
			await console.waitForConsoleContents(PLOT_SAVED_MARKER);

			// Verify that the file exists on disk
			expect(fs.existsSync(tempFilePath)).toBe(true);
		});

	});
});

const options: ComparisonOptions = {
	output: {
		errorColor: {
			red: 255,
			green: 0,
			blue: 255
		},
		errorType: 'movement',
		transparency: 0.3,
		largeImageThreshold: 1200,
		useCrossOrigin: false
	},
	scaleToSameSize: true,
	ignore: 'antialiasing',
};

async function runScriptAndValidatePlot(app: Application, script: string, locator: string, RWeb = false, runLineByLine = false) {
	await app.workbench.hotKeys.fullSizeSecondarySidebar();
	const lines: string[] = runLineByLine ? script.split('\n') : [script];

	await expect(async () => {
		for (const line of lines) {
			await app.workbench.console.pasteCodeToConsole(line);
			await app.workbench.console.sendEnterKey();
		}
		await app.workbench.console.waitForConsoleExecution({ timeout: 15000 });
		await app.workbench.plots.waitForWebviewPlot(locator, 'visible', RWeb);
	}, 'Send code to console and verify plot renders').toPass({ timeout: 60000 });
}

async function verifyPlotInNewWindow(app: Application, language: 'Python' | 'R', plotCode: string) {
	const plots = app.workbench.plots;
	await test.step(`Create a ${language} plot`, async () => {
		await app.workbench.console.executeCode(language, plotCode);
		await plots.waitForCurrentPlot();
	});
	await test.step('Open plot in new window', async () => {
		const [newWindow] = await Promise.all([
			app.code.driver.currentPage.context().waitForEvent('page'),
			plots.openPlotIn('new window')
		]);
		await newWindow.waitForLoadState('load');
		// While an auxiliary window is open, the workbench treats it as the active
		// window, so the command palette would open there instead of in the main window.
		await newWindow.close();
		await app.workbench.layouts.enterLayout('stacked');
	});
}

async function compareImages({
	app,
	buffer,
	diffScreenshotName,
	masterScreenshotName,
	testInfo
}: {
	app: any;
	buffer: Buffer;
	diffScreenshotName: string;
	masterScreenshotName: string;
	testInfo: any;
}) {
	await test.step('compare images', async () => {
		if (process.env.GITHUB_ACTIONS && !app.web && process.env.IS_OPENSUSE !== 'true' && process.env.IS_SLES !== 'true') {

			const data = await resembleCompareImages(fs.readFileSync(path.join(__dirname, `${masterScreenshotName}.png`)), buffer, options);

			if (data.rawMisMatchPercentage > 2.0) {
				if (data.getBuffer) {
					await testInfo.attach(diffScreenshotName, { body: data.getBuffer(true), contentType: 'image/png' });
				}

				// Capture a new master image in CI
				const newMaster = await app.workbench.plots.currentPlot.screenshot();
				await testInfo.attach(masterScreenshotName, { body: newMaster, contentType: 'image/png' });

				// Fail the test with mismatch details
				fail(`Image comparison failed with mismatch percentage: ${data.rawMisMatchPercentage}`);
			}
		}
	});
}

const pythonStaticPlot = `import graphviz as gv
import IPython

h = gv.Digraph(format="svg")
names = [
	"A",
	"B",
	"C",
]

# Specify edges
h.edge("A", "B")
h.edge("A", "C")

IPython.display.display_png(h)`;

const pythonPlotActions1 = `import graphviz as gv
import IPython

h = gv.Digraph(format="svg")
names = [
	"A",
	"B",
	"C",
]

# Specify edges
h.edge("A", "B")
h.edge("A", "C")

IPython.display.display_png(h)`;

const pythonPlotActions2 = `import matplotlib.pyplot as plt

# x axis values
x = [1,2,3]
# corresponding y axis values
y = [2,4,1]

# plotting the points
plt.plot(x, y)

# naming the x axis
plt.xlabel('x - axis')
# naming the y axis
plt.ylabel('y - axis')

# giving a title to my graph
plt.title('My first graph!')

# function to show the plot
plt.show()`;

const bgplot = `import bqplot.pyplot as bplt
import numpy as np

x = np.linspace(-10, 10, 100)
y = np.sin(x)
axes_opts = {"x": {"label": "X"}, "y": {"label": "Y"}}

fig = bplt.figure(title="Line Chart")
line = bplt.plot(
	x=x, y=y, axes_options=axes_opts
)

bplt.show()`;

const ipydatagrid = `import pandas as pd
from ipydatagrid import DataGrid
data= pd.DataFrame({"A": [1, 2, 3], "B": [4, 5, 6]}, index=["One", "Two", "Three"])
DataGrid(data)
DataGrid(data, selection_mode="cell", editable=True)`;

const ipyleaflet = `from ipyleaflet import Map, Marker, display
center = (52.204793, 360.121558)
map = Map(center=center, zoom=12)

# Add a draggable marker to the map
# Dragging the marker updates the marker.location value in Python
marker = Marker(location=center, draggable=True)
map.add_control(marker)

display(map)`;

const plotly = `import hvplot.pandas
import pandas as pd
hvplot.extension('plotly')
pd.DataFrame(dict(x=[1,2,3], y=[4,5,6])).hvplot.scatter(x="x", y="y")`;

const ipytree = `from ipytree import Tree, Node
tree = Tree(stripes=True)
tree
tree
node1 = Node('node1')
tree.add_node(node1)
node2 = Node('node2')
tree.add_node(node2)
tree.nodes = [node2, node1]
node3 = Node('node3', disabled=True)
node4 = Node('node4')
node5 = Node('node5', [Node('1'), Node('2')])
node2.add_node(node3)
node2.add_node(node4)
node2.add_node(node5)
tree.add_node(Node('node6'), 1)
node2.add_node(Node('node7'), 2)

tree`;

const ipywidgetOutput = `import ipywidgets
output = ipywidgets.Output()
output`;

const bokeh = `from bokeh.plotting import figure, output_file, show, reset_output
# Proactively reset output in case hvplot has changed anything
reset_output()

# instantiating the figure object
graph = figure(title = "Bokeh Line Graph")

# the points to be plotted
x = [1, 2, 3, 4, 5]
y = [5, 4, 3, 2, 1]

# plotting the line graph
graph.line(x, y)

# displaying the model
show(graph)`;

const rBasicPlot = `cars <- c(1, 3, 6, 4, 9)
plot(cars, type="o", col="blue")
title(main="Autos", col.main="red", font.main=4)`;

/** The label of the button that shows a saved plot in the OS file manager. */
function revealLabel() {
	switch (process.platform) {
		case 'win32': return 'Reveal in File Explorer';
		case 'darwin': return 'Reveal in Finder';
		default: return 'Open Containing Folder';
	}
}

/** Reads a PNG's pixel size from its header: width and height are big-endian at bytes 16 and 20. */
function pngSize(file: string) {
	const header = fs.readFileSync(file).subarray(0, 24);
	return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

const rSavePlot = `cars <- c(1, 3, 6, 4, 9)
plot(cars, type="o", col="blue")
title(main="Autos", col.main="red", font.main=4)`;

const rplot = `library('corrr')

x <- correlate(mtcars)
rplot(x)

# Common use is following rearrange and shave
x <- rearrange(x, absolute = FALSE)
x <- shave(x)
rplot(x)
rplot(x, print_cor = TRUE)
rplot(x, shape = 20, colors = c("red", "green"), legend = TRUE)`;

const highcharter = `library(highcharter)

data("mpg", "diamonds", "economics_long", package = "ggplot2")

hchart(mpg, "point", hcaes(x = displ, y = cty, group = year))`;

const leaflet = `library(leaflet)
m = leaflet() %>% addTiles()
m = m %>% setView(-93.65, 42.0285, zoom = 17)
m %>% addPopups(-93.65, 42.0285, 'Here is the <b>Department of Statistics</b>, ISU')`;

const rPlotly = `library(plotly)
fig <- plot_ly(midwest, x = ~percollege, color = ~state, type = "box")
fig`;

const rTwoPlots = `plot(1:10)
plot(1:100)`;

// Printed by the R block once the plot file is closed. Assembled from two fragments at
// runtime so the console's echo of the pasted source cannot match it before the code runs.
const PLOT_SAVED_MARKER = 'e2e-plot-saved';

const rPlotAndSave = (filePath: string) => {
	// Convert backslashes to forward slashes for R compatibility on Windows
	// (R interprets \U as unicode escape sequence)
	const safePath = filePath.replace(/\\/g, '/');
	const marker = `paste0("${PLOT_SAVED_MARKER.slice(0, 4)}", "${PLOT_SAVED_MARKER.slice(4)}")`;
	return `plot(1:10)
grDevices::png(filename = "${safePath}")
plot(1:20)
dev.off()
cat(${marker}, "\\n")`;
};

async function dismissPlotZoomTooltip(page: Page) {
	const plotZoomTooltip = page.getByText('Set the plot zoom');
	if (await plotZoomTooltip.isVisible()) {
		page.keyboard.press('Escape');
	}
}
