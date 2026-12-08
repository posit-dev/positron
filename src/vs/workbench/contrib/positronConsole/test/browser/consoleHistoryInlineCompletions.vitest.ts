/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { InlineCompletionContext, InlineCompletionTriggerKind } from '../../../../../editor/common/languages.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ILanguageRuntimeMetadata } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleInstance } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IExecutionHistoryService, IInputHistoryEntry } from '../../../../services/positronHistory/common/executionHistoryService.js';
import { IRuntimeSessionMetadata } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { CONTEXT_DEBUG_STATE } from '../../../debug/common/debug.js';
import { CellUri } from '../../../notebook/common/notebookCommon.js';
import { ConsoleInlineSuggestions, registerHistoryInlineCompletionsProvider } from '../../browser/consoleHistoryInlineCompletions.js';
import { findFileStatements } from '../../browser/consoleFileStatements.js';

vi.mock('../../browser/consoleFileStatements.js', () => ({ findFileStatements: vi.fn(async () => []) }));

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

describe('ConsoleInlineSuggestions', () => {
	const store = ensureNoLeakedDisposables();

	const entries: IInputHistoryEntry[] = [
		{ when: 1, input: 'x <- 1', debug: 'inactive' },
		{ when: 2, input: 'n', debug: 'stopped' },
		{ when: 3, input: 'y <- 2' },
	];

	function setup({ suggesting = true, debugState = 'inactive', openFiles = [] as URI[], models = [] as URI[] } = {}) {
		const languageFeatures = new LanguageFeaturesService();
		const inputModel = store.add(createTextModel('', 'r', undefined, URI.from({ scheme: 'inmemory', path: '/repl-r-1' })));
		const textModels = models.map(uri => store.add(createTextModel('', 'r', undefined, uri)));
		return store.add(new ConsoleInlineSuggestions(
			stubInterface<ICodeEditor>({ getModel: () => inputModel, onDidFocusEditorText: Event.None }),
			stubInterface<IPositronConsoleInstance>({
				onDidChangeState: Event.None,
				runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ languageId: 'r' }),
				sessionMetadata: stubInterface<IRuntimeSessionMetadata>({ createdTimestamp: 42 }),
			}),
			() => suggesting,
			new TestConfigurationService({
				console: {
					inlineSuggestions: 'historyAndFiles',
					suggestNextCommand: true,
					inlineSuggestionsMaxLines: 5,
					inlineSuggestionsMinCharacters: 2,
					inlineSuggestionsDelay: 100,
				},
			}),
			stubInterface<IContextKeyService>({
				getContextKeyValue: <T>(key: string) => (key === CONTEXT_DEBUG_STATE.key ? debugState : undefined) as T,
			}),
			stubInterface<IEditorService>({
				activeTextEditorControl: undefined,
				editors: openFiles.map(resource => stubInterface<EditorInput>({ resource })),
			}),
			stubInterface<IExecutionHistoryService>({ getInputEntries: () => entries }),
			languageFeatures,
			stubInterface<IModelService>({ getModels: () => textModels }),
		));
	}

	it('reads its options from the Console settings', () => {
		expect(setup().getOptions()).toEqual({
			suggestNextCommand: true,
			maxLines: 5,
			includeFiles: true,
			minPrefixLength: 2,
			delayMs: 100,
			sessionStart: 42,
		});
	});

	it('suggests from history entries of the current debug state', () => {
		const inputs = [setup(), setup({ debugState: 'stopped' }), setup({ suggesting: false })]
			.map(suggestions => suggestions.getEntries().map(entry => entry.input));
		expect(inputs).toEqual([['x <- 1', 'y <- 2'], ['n'], []]);
	});

	it('searches only files open in editors and cells of open notebooks', async () => {
		const file = URI.file('/a.R');
		const notebook = URI.file('/b.ipynb');
		const cell = CellUri.generate(notebook, 1);
		const suggestions = setup({ openFiles: [file, notebook], models: [file, URI.file('/closed.R'), cell] });
		await suggestions.findFileStatements('su', 5, CancellationToken.None);
		const searched = vi.mocked(findFileStatements).mock.lastCall?.[0].map(model => model.uri.toString());
		expect(searched).toEqual([file.toString(), cell.toString()]);
	});
});
