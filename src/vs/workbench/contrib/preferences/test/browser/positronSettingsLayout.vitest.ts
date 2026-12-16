/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IWorkbenchConfigurationService } from '../../../../services/configuration/common/configuration.js';
import { IExperimentalSettingsService } from '../../../../services/configuration/common/experimentalSettings.js';
import { IManagedSettingsPresentationService } from '../../../../services/configuration/common/managedSettingsPresentation.js';
import { ISetting, ISettingsGroup } from '../../../../services/preferences/common/preferences.js';
import { nullRange } from '../../../../services/preferences/common/preferencesModels.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { getCommonlyUsedData, ITOCEntry, tocData } from '../../browser/settingsLayout.js';
import { resolveSettingsTree } from '../../browser/settingsTree.js';
import { SettingsTreeGroupElement, SettingsTreeSettingElement } from '../../browser/settingsTreeModels.js';

/**
 * Positron ships no chat agent, so the Settings editor hides the Chat category. Its MCP settings
 * move to Features > MCP. `chat.disableAIFeatures` stays hidden in Chat: Positron defaults it to
 * `true`, so under Features > AI it would read as "AI is off". Chat settings that upstream gives no entry, including all the agent host settings, are
 * hidden too. Hidden settings must still be claimed by the layout, or the Settings editor logs
 * them as missing from it.
 */

function makeSetting(key: string, tags?: string[]): ISetting {
	return {
		key,
		tags,
		range: nullRange,
		keyRange: nullRange,
		value: undefined,
		valueRange: nullRange,
		description: [],
		descriptionRanges: [],
	};
}

function makeGroup(keys: string[], tags?: string[]): ISettingsGroup {
	return {
		id: 'test',
		title: 'Test',
		range: nullRange,
		titleRange: nullRange,
		sections: [{ settings: keys.map(key => makeSetting(key, tags)) }],
	};
}

/** Finds the IDs of the table of contents entries that hold a setting. */
function entriesHolding(tree: ITOCEntry<ISetting>, key: string): string[] {
	const own = tree.settings?.some(s => s.key === key) ? [tree.id] : [];
	return [...own, ...(tree.children ?? []).flatMap(child => entriesHolding(child, key))];
}

/** Whether the chat view's `@feature:chat` settings filter lists a setting. */
function inChatFeatureFilter(key: string): boolean {
	const element = new SettingsTreeSettingElement(
		makeSetting(key),
		new SettingsTreeGroupElement('test', undefined, 'Test', 0, false),
		ConfigurationTarget.USER_LOCAL,
		true,
		undefined,
		stubInterface<ILanguageService>(),
		stubInterface<IProductService>({ extensionRecommendations: undefined }),
		stubInterface<IUserDataProfileService>(),
		stubInterface<IWorkbenchConfigurationService>(),
		false,
		stubInterface<IExperimentalSettingsService>(),
		stubInterface<IManagedSettingsPresentationService>(),
	);
	return element.matchesAnyFeature(new Set(['chat']));
}

describe('Positron settings layout', () => {
	const keys = [
		'chat.fontSize',
		'chat.agent.maxRequests',
		'chat.allowAnonymousAccess',
		'chat.disableAIFeatures',
		'chat.agentHost.otel.enabled',
		'chat.terminal.agentHost.enabled',
		'chat.remoteAgentHosts',
		// Upstream gives this no entry.
		'chat.copilot.memory.enabled',
		'inlineChat.finishOnType',
		'mcp',
		'chat.mcp.access',
		'mcp.experimental.foo',
		'ai.enabled',
		'editor.fontSize',
		// Upstream hides Issue Reporter outside the web build without claiming its settings.
		'issueReporter.foo',
	];

	it('hides the Chat category but keeps the MCP settings', () => {
		const { tree, leftoverSettings, hiddenEntries } = resolveSettingsTree(tocData, [makeGroup(keys)], undefined, new NullLogService());

		expect({
			topLevel: tree.children?.map(child => child.id),
			hidden: hiddenEntries.map(entry => entry.id),
			placement: Object.fromEntries(keys.map(key => [key, entriesHolding(tree, key)])),
			leftovers: [...leftoverSettings].map(s => s.key),
		}).toEqual({
			// Entries holding none of the settings above drop out; Chat would sit between these two.
			topLevel: ['editor', 'features'],
			hidden: ['chat', 'chatUnplaced'],
			placement: {
				'chat.fontSize': [],
				'chat.agent.maxRequests': [],
				'chat.allowAnonymousAccess': [],
				'chat.disableAIFeatures': [],
				'chat.agentHost.otel.enabled': [],
				'chat.terminal.agentHost.enabled': [],
				'chat.remoteAgentHosts': [],
				'chat.copilot.memory.enabled': [],
				'inlineChat.finishOnType': [],
				'mcp': ['features/mcp'],
				'chat.mcp.access': ['features/mcp'],
				'mcp.experimental.foo': ['features/mcp'],
				'ai.enabled': ['features/ai'],
				'editor.fontSize': ['editor/font'],
				'issueReporter.foo': [],
			},
			// Only entries that opt in with `claimWhenHidden` claim their settings.
			leftovers: ['issueReporter.foo'],
		});
	});

	it('claims hidden advanced settings while the editor hides advanced settings', () => {
		// The Settings editor passes this filter unless it is showing advanced settings.
		const filter = { exclude: { tags: ['advanced'] } };
		const { leftoverSettings } = resolveSettingsTree(tocData, [makeGroup(['chat.agentHost.otel.enabled', 'chat.agent.sandbox.foo', 'editor.foo'], ['advanced'])], filter, new NullLogService());

		// Visible entries still skip advanced settings, as upstream does.
		expect([...leftoverSettings].map(s => s.key)).toEqual(['editor.foo']);
	});

	it('keeps the hidden and moved settings in the chat view settings filter, without unplaced chat settings', () => {
		expect(Object.fromEntries([
			'chat.fontSize',
			'inlineChat.finishOnType',
			'chat.disableAIFeatures',
			'mcp',
			'chat.mcp.access',
			'chat.agentHost.otel.enabled',
			'chat.copilot.memory.enabled',
			'editor.fontSize',
		].map(key => [key, inChatFeatureFilter(key)]))).toEqual({
			'chat.fontSize': true,
			'inlineChat.finishOnType': true,
			'chat.disableAIFeatures': true,
			'mcp': true,
			'chat.mcp.access': true,
			// Upstream's filter doesn't list chat settings it gives no entry either.
			'chat.agentHost.otel.enabled': false,
			'chat.copilot.memory.enabled': false,
			'editor.fontSize': false,
		});
	});

	it('leaves chat settings out of Commonly Used', () => {
		const commonlyUsed = getCommonlyUsedData([makeGroup([
			'editor.fontSize',
			'chat.agent.maxRequests',
			'GitHub.copilot-chat.manageExtension',
		])]);

		expect(commonlyUsed.settings?.map(s => s.key)).toEqual(['editor.fontSize']);
	});
});
