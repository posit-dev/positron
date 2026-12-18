/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Page } from '@playwright/test';
import { test, expect, tags } from '../../_test.setup';

test.use({
	suiteId: __filename
});

const GADGET_TEXT = 'PositronGadgetProbeToken';

const R_GADGET = `shiny::runGadget(shiny::fluidPage(shiny::p("${GADGET_TEXT}")), function(input, output, session) {}, viewer = shiny::paneViewer(300))`;

test.describe('R gadget in the Viewer', {
	tag: [tags.WORKBENCH, tags.VIEWER, tags.ARK],
}, () => {

	test.afterEach(async function ({ app }) {
		await app.workbench.viewer.clearViewer();
	});

	// Not a guard for #17149: that needs a host name that is not localhost, and this lane uses localhost.
	test('R gadget shows in the Viewer and opens no browser tab', async function ({ app, r }) {
		const { console, viewer } = app.workbench;
		const context = app.code.driver.currentPage.context();
		const interruptButton = app.code.driver.currentPage.getByLabel('Interrupt execution');
		const newPages: Page[] = [];
		const onPage = (page: Page) => newPages.push(page);
		context.on('page', onPage);

		try {
			// runGadget blocks the console, so there is no prompt to wait for.
			await console.pasteCodeToConsole(R_GADGET);
			await console.sendEnterKey();
			await viewer.expectViewerPanelVisible();
			await viewer.expectContentVisible(content => content.getByText(GADGET_TEXT));
			// The integrated browser on Desktop is itself a page, so the check is for the webview Viewer.
			if (!await viewer.usesIntegratedBrowser()) {
				expect(newPages.map(page => page.url())).toEqual([]);
			}
		} finally {
			context.off('page', onPage);
			// When the gadget did not start, a click here would time out and hide the real error.
			if (await interruptButton.isVisible()) {
				await console.interruptExecution();
			}
		}
	});
});
