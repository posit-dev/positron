/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../base/common/lifecycle.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EndOfLinePreference, ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { CONSOLE_HISTORY_INLINE_COMPLETIONS_GROUP_ID } from '../../../../editor/contrib/inlineCompletions/browser/model/positronInlineCompletions.js';
import { IInputHistoryEntry } from '../../../services/positronHistory/common/executionHistoryService.js';
import { findHistorySuggestion } from '../common/historySuggestion.js';

/**
 * The number of characters, not counting whitespace, that must be typed before
 * a suggestion is made.
 */
const MINIMUM_PREFIX_LENGTH = 3;

/**
 * Registers an inline completions provider that suggests completing the
 * Console input with code run before.
 *
 * @param languageFeaturesService The language features service.
 * @param model The Console input's text model; the provider applies to it alone.
 * @param getEntries Returns the history entries to suggest from, oldest first.
 * @returns A disposable that unregisters the provider.
 */
export function registerHistoryInlineCompletionsProvider(
	languageFeaturesService: ILanguageFeaturesService,
	model: ITextModel,
	getEntries: () => readonly IInputHistoryEntry[]
): IDisposable {
	return languageFeaturesService.inlineCompletionsProvider.register(
		{ scheme: model.uri.scheme, pattern: model.uri.fsPath, hasAccessToAllModels: true },
		{
			groupId: CONSOLE_HISTORY_INLINE_COMPLETIONS_GROUP_ID,
			provideInlineCompletions: (textModel, position) => {
				const prefix = textModel.getValueInRange(
					new Range(1, 1, position.lineNumber, position.column),
					EndOfLinePreference.LF
				);
				if (prefix.trim().length < MINIMUM_PREFIX_LENGTH) {
					return undefined;
				}
				const rest = findHistorySuggestion(getEntries(), prefix, Date.now());
				if (rest === undefined) {
					return undefined;
				}
				// Replace the whole input, so text after the cursor (such as an
				// auto-closed bracket) is matched rather than duplicated.
				return { items: [{ insertText: prefix + rest, range: textModel.getFullModelRange() }] };
			},
			disposeInlineCompletions: () => { },
		}
	);
}
