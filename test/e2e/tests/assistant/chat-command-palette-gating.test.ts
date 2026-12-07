/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../_test.setup';

test.use({
	suiteId: __filename
});

/**
 * Verifies that the "Chat" command category is hidden from the command palette
 * when AI features are turned off by either switch: `chat.disableAIFeatures`, which
 * hides the chat view, or Positron's `ai.enabled` main switch.
 *
 * Chat command preconditions gate on the `chatAiFeaturesEnabled` context key, which
 * `ChatAgentService` keeps in sync from both settings. A command's precondition
 * gates its command palette visibility, and the palette renders these commands with
 * a "Chat: " prefix (see commandsQuickAccess.ts "commandWithCategory").
 *
 * Positron does not ship a chat extension, and without one it shows no Chat
 * commands even with AI on. The cases skip on such a build. A dev build shows one
 * because the test-only `vscode-api-tests` extension declares a default chat
 * participant. Commands a user-installed chat extension contributes are
 * gated by that extension's own `when` clauses, except Copilot Chat's: it lists
 * several with neither switch, so `gateCopilotContribution` in
 * menusExtensionPoint.ts adds `chatAiFeaturesEnabled` to all of them.
 *
 * Both switches are covered: an earlier version only flipped `chat.disableAIFeatures`,
 * so an `ai.enabled = false` regression (commands still showing) went uncaught.
 *
 * @see https://github.com/posit-dev/positron/pull/14054 (single-command gating this extends)
 */
test.describe('Chat Command Palette Gating', { tag: [tags.ASSISTANT] }, () => {
	const CHAT_CATEGORY_ROW = /^Chat: /;

	let chatCommandsShown = false;

	test.beforeAll('Check that this build shows Chat commands with AI on', async function ({ app, settings }) {
		await settings.set({ 'chat.disableAIFeatures': false, 'ai.enabled': true }, { reload: true });
		await app.workbench.hotKeys.openCommandPalette();
		await app.workbench.quickInput.type('>Chat: ');
		chatCommandsShown = await app.workbench.quickInput.quickInputResult.filter({ hasText: CHAT_CATEGORY_ROW }).first()
			.waitFor({ timeout: 5000 }).then(() => true, () => false);
		await app.workbench.quickInput.closeQuickInput();
	});

	test.afterEach('Reset AI switch settings', async function ({ settings }) {
		await settings.remove(['chat.disableAIFeatures', 'ai.enabled']);
	});

	// Each switch must hide the Chat category on its own, with the *other*
	// switch left in its AI-on position. The `ai.enabled` row is the reported bug:
	// `chat.disableAIFeatures` is false yet AI is still off via the main switch.
	const offCases = [
		{ name: 'chat.disableAIFeatures is on', config: { 'chat.disableAIFeatures': true, 'ai.enabled': true } },
		{ name: 'the ai.enabled main switch is off', config: { 'chat.disableAIFeatures': false, 'ai.enabled': false } },
		{ name: 'both switches are off', config: { 'chat.disableAIFeatures': true, 'ai.enabled': false } },
	];
	for (const { name, config } of offCases) {
		test(`Chat category is hidden when ${name}`, async function ({ app, settings }) {
			test.skip(!chatCommandsShown, 'This build shows no Chat commands, so there is nothing to hide');
			await settings.set(config, { reload: true });

			await app.workbench.hotKeys.openCommandPalette();
			await app.workbench.quickInput.type('>Chat: ');
			// With the category gated out, the picker falls back to fuzzy "similar
			// commands", so we can't rely on a "No matching commands" message. Wait for
			// the list to render, then assert no command is shown under "Chat".
			await app.workbench.quickInput.waitForQuickInputElementText();
			await expect(
				app.workbench.quickInput.quickInputResult.filter({ hasText: CHAT_CATEGORY_ROW })
			).toHaveCount(0);
			await app.workbench.quickInput.closeQuickInput();
		});
	}
});
