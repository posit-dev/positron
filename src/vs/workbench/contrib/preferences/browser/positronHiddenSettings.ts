/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ISetting } from '../../../services/preferences/common/preferences.js';
import { MODIFIED_SETTING_TAG, POLICY_SETTING_TAG } from '../common/preferences.js';
import { ITOCEntry } from './settingsLayout.js';
import { ISettingsEditorViewState } from './settingsTreeModels.js';

/**
 * Lists the keys of the settings in hidden layout entries, such as Chat.
 * @param hiddenEntries The hidden entries that claim their settings.
 */
export function getHiddenSettingKeys(hiddenEntries: readonly ITOCEntry<ISetting>[]): Set<string> {
	const keys = new Set<string>();
	const collect = (entry: ITOCEntry<ISetting>) => {
		entry.settings?.forEach(setting => keys.add(setting.key));
		entry.children?.forEach(collect);
	};
	hiddenEntries.forEach(collect);
	return keys;
}

/**
 * Whether search shows a setting that a hidden layout entry claims. Like advanced settings, they
 * stay out of search unless the query targets them:
 * - by `@id:` or full key, so links in setting descriptions still reveal them;
 * - with `@feature:chat`, the chat view's Configure > Settings action;
 * - with `@modified` or `@tag:hasPolicy`, so configured ones can be found and reset.
 * @param key The setting's key.
 * @param hiddenKeys The keys from `getHiddenSettingKeys`.
 * @param viewState The Settings editor's current filters and query.
 */
export function shouldShowHiddenSetting(
	key: string,
	hiddenKeys: ReadonlySet<string>,
	viewState: Pick<ISettingsEditorViewState, 'query' | 'idFilters' | 'featureFilters' | 'tagFilters'>
): boolean {
	if (!hiddenKeys.has(key)) {
		return true;
	}
	if (viewState.idFilters?.has(key) || viewState.query?.toLowerCase().includes(key.toLowerCase())) {
		return true;
	}
	if (viewState.featureFilters?.has('chat')) {
		return true;
	}
	return !!(viewState.tagFilters?.has(MODIFIED_SETTING_TAG) || viewState.tagFilters?.has(POLICY_SETTING_TAG));
}
