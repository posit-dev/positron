/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { InlineCompletionContext, InlineCompletionTriggerKind } from '../../../../../editor/common/languages.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { InlineCompletionsModel } from '../../../../../editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.js';
import { InlineCompletionsController } from '../../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { MockInlineCompletionsProvider, withAsyncTestCodeEditorAndInlineCompletionsModel } from '../../../../../editor/contrib/inlineCompletions/test/browser/utils.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ILanguageRuntimeMetadata } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeCodeExecutedEvent } from '../../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { IPositronConsoleInstance, PositronConsoleState } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IExecutionHistoryService, IInputHistoryEntry } from '../../../../services/positronHistory/common/executionHistoryService.js';
import { CONTEXT_DEBUG_STATE } from '../../../debug/common/debug.js';
import { CellUri } from '../../../notebook/common/notebookCommon.js';
import { ConsoleInlineSuggestions, getHiddenSuggestions, getShownSuggestion, hideShownSuggestion, hideSuggestion, registerHistoryInlineCompletionsProvider } from '../../browser/consoleHistoryInlineCompletions.js';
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
	const fit = { when: Date.now(), input: 'm <- lm(mpg ~ wt, mtcars)', sessionId: 's1', started: 0 };
	const summary = { when: Date.now(), input: 'summary(mtcars)', sessionId: 's1', started: 0 };
	const entries = [fit, summary, fit, summary, fit, summary, fit];

	function setup(text: string, suggestNextCommand = true, hidden: ReadonlySet<string> = new Set()) {
		const languageFeatures = new LanguageFeaturesService();
		const model = store.add(createTextModel(text, 'r', undefined, URI.from({ scheme: 'inmemory', path: '/repl-r-1' })));
		store.add(registerHistoryInlineCompletionsProvider(
			languageFeatures,
			model,
			() => entries,
			() => ({ suggestNextCommand, maxLines: 3, includeFiles: true, minPrefixLength: 3, delayMs: 50, sessionId: 's1', sessionStart: 0, hidden }),
			async prefix => ['summary(mtcars)', 'summary(iris)', 'str(\r\n\tiris)'].filter(statement => statement.startsWith(prefix))
		));
		return { languageFeatures, model };
	}

	async function provide(text: string, position: Position, suggestNextCommand?: boolean, hidden?: ReadonlySet<string>) {
		const { languageFeatures, model } = setup(text, suggestNextCommand, hidden);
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

	it('does not suggest hidden inputs from history, open files, or as the next command', async () => {
		const hidden = new Set(['summary(mtcars)', 'summary(iris)', 'str(\n\tiris)']);
		const results = await Promise.all([
			provide('summ', new Position(1, 5), true, hidden),
			provide('summary(i', new Position(1, 10), true, hidden),
			provide('', new Position(1, 1), true, hidden),
			provide('str', new Position(1, 4), true, hidden),
		]);
		expect(results).toEqual([undefined, undefined, undefined, undefined]);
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

	function setup({ suggesting = true, debugState = 'inactive', openFiles = [] as URI[], models = [] as URI[], state = PositronConsoleState.Ready } = {}) {
		const languageFeatures = new LanguageFeaturesService();
		const onDidChangeState = store.add(new Emitter<PositronConsoleState>());
		let currentState = state;
		const consoleInstance = stubInterface<IPositronConsoleInstance>({
			get state() { return currentState; },
			codeSubmissionInProgress: false,
			onDidChangeState: onDidChangeState.event,
			onDidClearConsole: Event.None,
			onDidExecuteCode: Event.None,
			runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ languageId: 'r' }),
			sessionId: 's1',
		});
		const setState = (newState: PositronConsoleState) => {
			currentState = newState;
			onDidChangeState.fire(newState);
		};
		const inputModel = store.add(createTextModel('', 'r', undefined, URI.from({ scheme: 'inmemory', path: '/repl-r-1' })));
		const textModels = models.map(uri => store.add(createTextModel('', 'r', undefined, uri)));
		const storageService = store.add(new InMemoryStorageService());
		const suggestions = store.add(new ConsoleInlineSuggestions(
			stubInterface<ICodeEditor>({ getModel: () => inputModel, getContribution: () => null, contextKeyService: new MockContextKeyService(), onDidFocusEditorText: Event.None, hasTextFocus: () => false }),
			consoleInstance,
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
			stubInterface<IExecutionHistoryService>({ getInputEntries: () => entries, getSessionStart: (languageId, sessionId) => languageId === 'r' && sessionId === 's1' ? 7 : undefined }),
			languageFeatures,
			stubInterface<IModelService>({ getModels: () => textModels }),
			storageService,
		));
		return Object.assign(suggestions, { setState, storageService });
	}

	it('reads its options from the Console settings', () => {
		expect(setup().getOptions()).toEqual({
			suggestNextCommand: true,
			maxLines: 5,
			includeFiles: true,
			minPrefixLength: 2,
			delayMs: 100,
			sessionId: 's1',
			sessionStart: 7,
			hidden: new Set(),
		});
	});

	it('hides inputs of its own language, once each, with LF line endings and without trailing whitespace', () => {
		const suggestions = setup();
		hideSuggestion(suggestions.storageService, 'r', 'x <- 1\n');
		hideSuggestion(suggestions.storageService, 'python', 'y = 2');
		hideSuggestion(suggestions.storageService, 'r', 'x <- 1');
		hideSuggestion(suggestions.storageService, 'r', 'f(\r\n1)');
		expect([...suggestions.getOptions().hidden]).toEqual(['x <- 1', 'f(\n1)']);
	});

	it('suggests the next command only while the prompt is ready', () => {
		const suggestions = setup({ state: PositronConsoleState.Busy });
		const busy = suggestions.getOptions().suggestNextCommand;
		suggestions.setState(PositronConsoleState.Ready);
		const ready = suggestions.getOptions().suggestNextCommand;
		suggestions.setState(PositronConsoleState.Busy);
		expect([busy, ready, suggestions.getOptions().suggestNextCommand]).toEqual([false, true, false]);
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

describe('ConsoleInlineSuggestions with an inline completions model', () => {
	const run = (input: string): IInputHistoryEntry => ({ when: Date.now(), input, sessionId: 's1', started: 7 });
	const fit = run('m <- lm(mpg ~ wt, mtcars)');
	const summary = run('summary(mtcars)');

	/** Controls the Console whose input suggests the next command. */
	interface ITestConsole {
		/** The history entries, in which fit and summary always alternate. */
		readonly entries: IInputHistoryEntry[];
		readonly model: InlineCompletionsModel;
		submitting: boolean;
		setState(state: PositronConsoleState): void;
		fireExecuted(): void;
		clear(): void;
		focus(): void;
	}

	/**
	 * Runs a test on a focused, empty Console input whose last run command is
	 * fit, so that the next command is summary.
	 */
	function withConsole(initialState: PositronConsoleState, callback: (testConsole: ITestConsole) => Promise<void>) {
		const provider = new MockInlineCompletionsProvider();
		return withAsyncTestCodeEditorAndInlineCompletionsModel('', { fakeClock: true, provider }, async ({ editor, model, store, instantiationService }) => {
			const onDidChangeState = store.add(new Emitter<PositronConsoleState>());
			const onDidExecuteCode = store.add(new Emitter<ILanguageRuntimeCodeExecutedEvent>());
			const onDidClearConsole = store.add(new Emitter<void>());
			const onDidFocus = store.add(new Emitter<void>());
			let state = initialState;
			const testConsole: ITestConsole = {
				entries: [fit, summary, fit, summary, fit, summary, fit],
				model,
				submitting: false,
				setState: newState => {
					state = newState;
					onDidChangeState.fire(state);
				},
				fireExecuted: () => onDidExecuteCode.fire(stubInterface<ILanguageRuntimeCodeExecutedEvent>({})),
				clear: () => onDidClearConsole.fire(),
				focus: () => onDidFocus.fire(),
			};
			const controller = stubInterface<InlineCompletionsController>({ model: constObservable(model) });
			store.add(new ConsoleInlineSuggestions(
				stubInterface<ICodeEditor>({
					getModel: () => editor.getModel(),
					getOption: id => editor.getOption(id),
					getContribution: <T>() => controller as T,
					contextKeyService: new MockContextKeyService(),
					onDidFocusEditorText: onDidFocus.event,
					hasTextFocus: () => true,
				}),
				stubInterface<IPositronConsoleInstance>({
					get state() { return state; },
					get codeSubmissionInProgress() { return testConsole.submitting; },
					onDidChangeState: onDidChangeState.event,
					onDidClearConsole: onDidClearConsole.event,
					onDidExecuteCode: onDidExecuteCode.event,
					runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ languageId: 'r' }),
					sessionId: 's1',
				}),
				() => true,
				new TestConfigurationService({ console: { suggestNextCommand: true, inlineSuggestionsMaxLines: 5, inlineSuggestionsDelay: 100 } }),
				stubInterface<IContextKeyService>({ getContextKeyValue: () => undefined }),
				stubInterface<IEditorService>({ activeTextEditorControl: undefined, editors: [] }),
				stubInterface<IExecutionHistoryService>({ getInputEntries: () => testConsole.entries, getSessionStart: () => 7 }),
				instantiationService.get(ILanguageFeaturesService),
				stubInterface<IModelService>({ getModels: () => [] }),
				store.add(new InMemoryStorageService()),
			));
			await callback(testConsole);
			await timeout(1000);
		});
	}

	it('suggests the next command once the prompt has been ready for the delay, even after an earlier request returned nothing', () =>
		withConsole(PositronConsoleState.Busy, async ({ model, setState }) => {
			await model.trigger();
			const busy = getShownSuggestion(model);
			setState(PositronConsoleState.Ready);
			await timeout(50);
			const early = getShownSuggestion(model);
			await timeout(100);
			expect([busy, early, getShownSuggestion(model)]).toEqual([undefined, undefined, 'summary(mtcars)']);
		}));

	it('dismisses the next command when code runs, and suggests a new one afterward', () =>
		withConsole(PositronConsoleState.Ready, async ({ entries, model, setState }) => {
			await timeout(200);
			const before = getShownSuggestion(model);
			setState(PositronConsoleState.Busy);
			const during = getShownSuggestion(model);
			entries.push(summary);
			setState(PositronConsoleState.Ready);
			await timeout(150);
			expect([before, during, getShownSuggestion(model)]).toEqual(['summary(mtcars)', undefined, fit.input]);
		}));

	it('suggests no next command once the Console is cleared, even when refocused, until code runs', () =>
		withConsole(PositronConsoleState.Ready, async ({ clear, focus, model, setState }) => {
			await timeout(200);
			clear();
			focus();
			await timeout(150);
			const cleared = getShownSuggestion(model);
			setState(PositronConsoleState.Busy);
			setState(PositronConsoleState.Ready);
			await timeout(150);
			expect([cleared, getShownSuggestion(model)]).toEqual([undefined, 'summary(mtcars)']);
		}));

	it('does not suggest the next command while submitted code is on its way to the runtime', () =>
		withConsole(PositronConsoleState.Ready, async testConsole => {
			// The input was just cleared, which requests a suggestion.
			testConsole.submitting = true;
			await timeout(150);
			const checking = getShownSuggestion(testConsole.model);

			// The code is sent to the runtime before a request's delay is over.
			void testConsole.model.trigger();
			await timeout(50);
			testConsole.fireExecuted();
			testConsole.submitting = false;
			await timeout(150);
			expect([checking, getShownSuggestion(testConsole.model)]).toEqual([undefined, undefined]);
		}));
});

describe('hideShownSuggestion', () => {
	const store = ensureNoLeakedDisposables();

	/**
	 * Types into an editor that shows the given inline suggestion, if any, then
	 * hides the shown suggestion.
	 *
	 * @returns The inputs hidden, and the suggestion shown afterward.
	 */
	async function hideAfterSuggesting(insertText: string | undefined) {
		const storageService = store.add(new InMemoryStorageService());
		const provider = new MockInlineCompletionsProvider();
		provider.setReturnValue(insertText === undefined ? undefined : { insertText });
		return withAsyncTestCodeEditorAndInlineCompletionsModel('', { fakeClock: true, provider }, async ({ model, context }) => {
			context.keyboardType('lib');
			model.triggerExplicitly();
			await timeout(1000);
			hideShownSuggestion(storageService, 'r', model);
			return { hidden: getHiddenSuggestions(storageService, 'r'), shown: getShownSuggestion(model) };
		});
	}

	it('hides the input the shown suggestion would produce, and dismisses it', async () => {
		expect(await hideAfterSuggesting('library(dplyr)')).toEqual({ hidden: ['library(dplyr)'], shown: undefined });
	});

	it('hides nothing when no suggestion is shown', async () => {
		expect(await hideAfterSuggesting(undefined)).toEqual({ hidden: [], shown: undefined });
	});
});
