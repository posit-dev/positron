/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ISettingsGroup } from '../../../../services/preferences/common/preferences.js';
import { nullRange } from '../../../../services/preferences/common/preferencesModels.js';
import { getHiddenSettingKeys, shouldShowHiddenSetting } from '../../browser/positronHiddenSettings.js';
import { tocData } from '../../browser/settingsLayout.js';
import { resolveSettingsTree } from '../../browser/settingsTree.js';

/**
 * Settings in hidden layout entries (the Chat category and the chat settings upstream gives no
 * entry) stay out of search unless the query targets them, like advanced settings do.
 */
describe('shouldShowHiddenSetting', () => {
	const keys = ['chat.fontSize', 'chat.agentHost.otel.enabled', 'chat.disableAIFeatures', 'mcp', 'editor.fontSize'];
	const group: ISettingsGroup = {
		id: 'test',
		title: 'Test',
		range: nullRange,
		titleRange: nullRange,
		sections: [{
			settings: keys.map(key => ({ key, range: nullRange, keyRange: nullRange, value: undefined, valueRange: nullRange, description: [], descriptionRanges: [] })),
		}],
	};
	const hiddenKeys = getHiddenSettingKeys(resolveSettingsTree(tocData, [group], undefined, new NullLogService()).hiddenEntries);

	/** Which of the keys search shows for a query and its parsed filters. */
	function shown(query: string, filters: { idFilters?: string[]; featureFilters?: string[]; tagFilters?: string[] } = {}): string[] {
		const viewState = {
			query,
			idFilters: new Set(filters.idFilters),
			featureFilters: new Set(filters.featureFilters),
			tagFilters: new Set(filters.tagFilters),
		};
		return keys.filter(key => shouldShowHiddenSetting(key, hiddenKeys, viewState));
	}

	it('hides only the settings in hidden entries', () => {
		expect([...hiddenKeys]).toEqual(['chat.fontSize', 'chat.disableAIFeatures', 'chat.agentHost.otel.enabled']);
	});

	it('shows hidden settings only when the query targets them', () => {
		const visible = ['mcp', 'editor.fontSize'];
		expect({
			text: shown('font size'),
			partialKey: shown('chat.font'),
			fullKey: shown('chat.disableAIFeatures'),
			id: shown('@id:chat.agentHost.otel.enabled', { idFilters: ['chat.agentHost.otel.enabled'] }),
			featureChat: shown('@feature:chat', { featureFilters: ['chat'] }),
			modified: shown('@modified', { tagFilters: ['modified'] }),
			policy: shown('@tag:hasPolicy', { tagFilters: ['hasPolicy'] }),
			advanced: shown('@tag:advanced', { tagFilters: ['advanced'] }),
		}).toEqual({
			text: visible,
			partialKey: visible,
			fullKey: ['chat.disableAIFeatures', ...visible],
			id: ['chat.agentHost.otel.enabled', ...visible],
			featureChat: keys,
			modified: keys,
			policy: keys,
			advanced: visible,
		});
	});
});
