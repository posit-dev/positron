/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename,
});

const PROVIDER = 'anthropic';

// TEMPORARY: proves that waitForResponseCompleteAllowingTools answers a question. Remove before merge.
test.describe('Scratch: Assistant question form', {
	tag: [tags.ASSISTANT, tags.WEB],
}, () => {

	test.beforeAll(async function ({ app, settings }) {
		await app.workbench.positAssistant.checkForDevBuildUpdate(settings, app.workbench.quickaccess);
		await app.workbench.providerManager.loginModelProvider(PROVIDER);
	});

	test('scratch-ask-user wait helper answers a question from the model', async function ({ app }) {
		const assistant = app.workbench.positAssistant;
		await assistant.open();
		await assistant.waitForReady();
		await assistant.startNewConversation();
		await assistant.selectProviderModel(PROVIDER);
		await assistant.sendMessage(
			'Use your AskUser tool now to ask me one question: "Which code word do I pick?" with exactly two options, "ALPHA-7Q" and "BRAVO-9Z". Do not answer for me. After I answer, reply with only the code word that I picked.',
			false, { newConversation: false });
		await assistant.waitForResponseCompleteAllowingTools();

		await expect(assistant.frame.getByText('AskUser', { exact: false }).first()).toBeAttached();
		expect(await assistant.getLastResponseText()).toMatch(/ALPHA-7Q|BRAVO-9Z/);
	});
});
