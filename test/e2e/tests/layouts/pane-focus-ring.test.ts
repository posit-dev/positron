/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, tags } from '../_test.setup';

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

		test('Variables shows a focus ring when no variable is selected', async function ({ app, r, executeCode }) {
			const { layouts } = app.workbench;

			await executeCode('R', 'x <- 1');

			// Focus moves into the active session's variable list, which has no selected row
			await layouts.focusView('positronVariables.focus');
			await layouts.expectFullFocusRing(layouts.viewPane('Variables').locator('.variables-instance:focus'));
		});
	});

	test('Console tab list shows a full focus ring', { tag: [tags.ARK] }, async function ({ app, sessions }) {
		const { layouts } = app.workbench;

		// The tab list shows once there are two consoles
		await sessions.start(['r', 'r']);

		// Click the empty space below the tabs
		const tabList = layouts.viewPane('Console').locator('.tabs-container');
		const box = await layouts.boundingBox(tabList);
		await tabList.click({ position: { x: box.width / 2, y: box.height - 10 } });

		await layouts.expectFullFocusRing(tabList);
	});
});
