/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { InlineCompletionContext, InlineCompletionTriggerKind } from '../../../../../editor/common/languages.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { registerHistoryInlineCompletionsProvider } from '../../browser/consoleHistoryInlineCompletions.js';

const context: InlineCompletionContext = {
	triggerKind: InlineCompletionTriggerKind.Automatic,
	selectedSuggestionInfo: undefined,
	requestUuid: '',
	includeInlineEdits: false,
	includeInlineCompletions: true,
	requestIssuedDateTime: 0,
	earliestShownDateTime: 0,
};

describe('registerHistoryInlineCompletionsProvider', () => {
	const store = ensureNoLeakedDisposables();

	// summary(mtcars) has followed every earlier run of the last input.
	const fit = { when: Date.now(), input: 'm <- lm(mpg ~ wt, mtcars)' };
	const summary = { when: Date.now(), input: 'summary(mtcars)' };
	const entries = [fit, summary, fit, summary, fit, summary, fit];

	function setup(text: string, suggestNextCommand = true) {
		const languageFeatures = new LanguageFeaturesService();
		const model = store.add(createTextModel(text, 'r', undefined, URI.from({ scheme: 'inmemory', path: '/repl-r-1' })));
		store.add(registerHistoryInlineCompletionsProvider(
			languageFeatures,
			model,
			() => entries,
			() => ({ suggestNextCommand, maxLines: 3, includeFiles: true, minPrefixLength: 3, delayMs: 50, sessionStart: 0 }),
			async prefix => ['summary(mtcars)', 'summary(iris)'].filter(statement => statement.startsWith(prefix))
		));
		return { languageFeatures, model };
	}

	async function provide(text: string, position: Position, suggestNextCommand?: boolean) {
		const { languageFeatures, model } = setup(text, suggestNextCommand);
		const [provider] = languageFeatures.inlineCompletionsProvider.all(model);
		return provider.provideInlineCompletions(model, position, context, CancellationToken.None);
	}

	it('replaces the whole input, so an auto-closed bracket after the cursor is matched', async () => {
		const result = await provide('summary(m)', new Position(1, 10));
		expect(result?.items).toEqual([
			{ insertText: 'summary(mtcars)', range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 11 } },
		]);
	});

	it('suggests statements from open files only when history has no match', async () => {
		const fromHistory = await provide('summ', new Position(1, 5));
		const fromFiles = await provide('summary(i', new Position(1, 10));
		expect([fromHistory, fromFiles].map(result => result?.items.map(item => item.insertText))).toEqual([['summary(mtcars)'], ['summary(iris)']]);
	});

	it('does not search history before the minimum length is typed', async () => {
		expect(await provide('m ', new Position(1, 3))).toBeUndefined();
	});

	it('suggests the next command when the input is empty', async () => {
		const result = await provide('', new Position(1, 1));
		expect(result?.items.map(item => item.insertText)).toEqual(['summary(mtcars)']);
	});

	it('keeps suggesting the next command as its start is typed', async () => {
		const result = await provide('su', new Position(1, 3));
		expect(result?.items.map(item => item.insertText)).toEqual(['summary(mtcars)']);
	});

	it('does not suggest the next command when that is turned off', async () => {
		expect(await provide('', new Position(1, 1), false)).toBeUndefined();
	});

	it('applies only to its own model', () => {
		const { languageFeatures } = setup('');
		const otherModel = store.add(createTextModel('', 'r', undefined, URI.from({ scheme: 'inmemory', path: '/repl-r-2' })));
		expect(languageFeatures.inlineCompletionsProvider.has(otherModel)).toBe(false);
	});
});
