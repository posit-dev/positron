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

	function setup(text: string) {
		const languageFeatures = new LanguageFeaturesService();
		const model = store.add(createTextModel(text, 'r', undefined, URI.from({ scheme: 'inmemory', path: '/repl-r-1' })));
		store.add(registerHistoryInlineCompletionsProvider(languageFeatures, model, () => [
			{ when: Date.now(), input: 'summary(mtcars)' },
		]));
		return { languageFeatures, model };
	}

	async function provide(text: string, position: Position) {
		const { languageFeatures, model } = setup(text);
		const [provider] = languageFeatures.inlineCompletionsProvider.all(model);
		return provider.provideInlineCompletions(model, position, context, CancellationToken.None);
	}

	it('replaces the whole input, so an auto-closed bracket after the cursor is matched', async () => {
		const result = await provide('summary(m)', new Position(1, 10));
		expect(result?.items).toEqual([
			{ insertText: 'summary(mtcars)', range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 11 } },
		]);
	});

	it('does not suggest before the minimum length is typed', async () => {
		expect(await provide('su', new Position(1, 3))).toBeUndefined();
	});

	it('applies only to its own model', () => {
		const { languageFeatures } = setup('');
		const otherModel = store.add(createTextModel('', 'r', undefined, URI.from({ scheme: 'inmemory', path: '/repl-r-2' })));
		expect(languageFeatures.inlineCompletionsProvider.has(otherModel)).toBe(false);
	});
});
