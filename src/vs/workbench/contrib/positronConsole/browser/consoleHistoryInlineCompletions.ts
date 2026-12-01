/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EndOfLinePreference, ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { CONSOLE_HISTORY_INLINE_COMPLETIONS_GROUP_ID } from '../../../../editor/contrib/inlineCompletions/browser/model/positronInlineCompletions.js';
import { IInputHistoryEntry } from '../../../services/positronHistory/common/executionHistoryService.js';
import { findHistorySuggestions, findNextInput } from '../common/historySuggestion.js';

/**
 * Options for suggesting from Console input history.
 */
export interface IHistorySuggestionOptions {
	/** Whether to suggest, before anything is typed, the command that usually follows the one just run */
	readonly suggestNextCommand: boolean;

	/** The most lines a suggestion can have */
	readonly maxLines: number;

	/** Whether to suggest statements from open files when history has no match */
	readonly includeFiles: boolean;

	/** The number of characters, not counting leading or trailing whitespace, that must be typed to search for suggestions */
	readonly minPrefixLength: number;

	/** The time to wait after typing stops before suggesting, in milliseconds */
	readonly delayMs: number;

	/** The time the Console's session started, in milliseconds since the Epoch; inputs run since then are suggested first */
	readonly sessionStart: number;
}

/**
 * Registers an inline completions provider that suggests completing the
 * Console input with code run before or, when none matches, with statements
 * from open files.
 *
 * @param languageFeaturesService The language features service.
 * @param model The Console input's text model; the provider applies to it alone.
 * @param getEntries Returns the history entries to suggest from, oldest first.
 * @param getOptions Returns the options for suggesting.
 * @param findFileStatements Finds statements in open files that complete a
 * one-line prefix and have at most the given number of lines.
 * @returns A disposable that unregisters the provider.
 */
export function registerHistoryInlineCompletionsProvider(
	languageFeaturesService: ILanguageFeaturesService,
	model: ITextModel,
	getEntries: () => readonly IInputHistoryEntry[],
	getOptions: () => IHistorySuggestionOptions,
	findFileStatements: (prefix: string, maxLines: number, token: CancellationToken) => Promise<string[]>
): IDisposable {
	return languageFeaturesService.inlineCompletionsProvider.register(
		{ scheme: model.uri.scheme, pattern: model.uri.fsPath, hasAccessToAllModels: true },
		{
			groupId: CONSOLE_HISTORY_INLINE_COMPLETIONS_GROUP_ID,
			get debounceDelayMs() {
				return getOptions().delayMs;
			},
			provideInlineCompletions: async (textModel, position, _context, token) => {
				const prefix = textModel.getValueInRange(
					new Range(1, 1, position.lineNumber, position.column),
					EndOfLinePreference.LF
				);
				const options = getOptions();
				let suggestions: string[] = [];
				if (prefix.trim().length >= options.minPrefixLength) {
					suggestions = findHistorySuggestions(getEntries(), prefix, Date.now(), options.maxLines, options.sessionStart);
					if (suggestions.length === 0 && options.includeFiles && !prefix.includes('\n')) {
						suggestions = await findFileStatements(prefix, options.maxLines, token);
					}
				} else if (options.suggestNextCommand) {
					// Until enough is typed to search history, suggest only the
					// next command, and keep suggesting it as its start is typed.
					const next = findNextInput(getEntries(), Date.now(), options.maxLines);
					suggestions = next?.startsWith(prefix) ? [next] : [];
				}
				if (suggestions.length === 0) {
					return undefined;
				}
				// Replace the whole input, so text after the cursor (such as an
				// auto-closed bracket) is matched rather than duplicated.
				const range = textModel.getFullModelRange();
				return { items: suggestions.map(insertText => ({ insertText, range })) };
			},
			disposeInlineCompletions: () => { },
		}
	);
}
