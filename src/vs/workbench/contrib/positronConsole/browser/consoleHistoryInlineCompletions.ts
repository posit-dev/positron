/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { transaction } from '../../../../base/common/observable.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { isDefined } from '../../../../base/common/types.js';
import { ICodeEditor, isCodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../editor/common/core/range.js';
import { TextEdit } from '../../../../editor/common/core/edits/textEdit.js';
import { StringText } from '../../../../editor/common/core/text/abstractText.js';
import { EndOfLinePreference, ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { InlineCompletionContextKeys } from '../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionContextKeys.js';
import { InlineCompletionsController } from '../../../../editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js';
import { InlineCompletionsModel } from '../../../../editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.js';
import { CONSOLE_HISTORY_INLINE_COMPLETIONS_GROUP_ID } from '../../../../editor/contrib/inlineCompletions/browser/model/positronInlineCompletions.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { PositronConsoleInput } from '../../../common/contextkeys.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';
import { IPositronConsoleInstance, IPositronConsoleService, PositronConsoleState } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { inlineSuggestionsDelaySettingId, inlineSuggestionsMaxLinesSettingId, inlineSuggestionsMinCharactersSettingId, inlineSuggestionsSettingId, suggestNextCommandSettingId } from '../../../services/positronConsole/browser/positronConsoleService.js';
import { IExecutionHistoryService, IInputHistoryEntry } from '../../../services/positronHistory/common/executionHistoryService.js';
import { isForegroundDebugSession } from '../../debug/common/debug.js';
import { CellUri } from '../../notebook/common/notebookCommon.js';
import { findHistorySuggestions, findNextInput } from '../common/historySuggestion.js';
import { findFileStatements, IActiveCursor } from './consoleFileStatements.js';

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

	/** The ID of the Console's session; inputs it has run are suggested first, unless they are spent */
	readonly sessionId: string;

	/** When the session's current process started, in milliseconds since the Epoch */
	readonly sessionStart: number | undefined;

	/** Inputs never to suggest, as keyed by `hiddenSuggestionKey` */
	readonly hidden: ReadonlySet<string>;
}

/** The storage key of the inputs never to suggest, by language */
const HIDDEN_SUGGESTIONS_STORAGE_KEY = 'positron.console.hiddenSuggestions';

/** The most inputs kept hidden per language; the oldest are dropped first */
const MAX_HIDDEN_SUGGESTIONS = 500;

/**
 * Gets the key under which an input is hidden from suggestions.
 *
 * @param input The input.
 * @returns The input with LF line endings and no trailing whitespace.
 */
function hiddenSuggestionKey(input: string): string {
	return input.replace(/\r\n?/g, '\n').trimEnd();
}

/**
 * Gets the inputs never to suggest in a language.
 *
 * @param storageService The storage service.
 * @param languageId The language.
 * @returns The inputs, as keyed by `hiddenSuggestionKey`, oldest hidden first.
 */
export function getHiddenSuggestions(storageService: IStorageService, languageId: string): string[] {
	return storageService.getObject<Record<string, string[]>>(HIDDEN_SUGGESTIONS_STORAGE_KEY, StorageScope.PROFILE, {})[languageId] ?? [];
}

/**
 * Stops suggesting an input in a language.
 *
 * @param storageService The storage service.
 * @param languageId The language.
 * @param input The input.
 */
export function hideSuggestion(storageService: IStorageService, languageId: string, input: string) {
	const all = storageService.getObject<Record<string, string[]>>(HIDDEN_SUGGESTIONS_STORAGE_KEY, StorageScope.PROFILE, {});
	const key = hiddenSuggestionKey(input);
	all[languageId] = [...(all[languageId] ?? []).filter(hidden => hidden !== key), key].slice(-MAX_HIDDEN_SUGGESTIONS);
	storageService.store(HIDDEN_SUGGESTIONS_STORAGE_KEY, all, StorageScope.PROFILE, StorageTarget.MACHINE);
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
				const visible = (inputs: string[]) => inputs.filter(input => !options.hidden.has(hiddenSuggestionKey(input)));
				let suggestions: string[] = [];
				if (prefix.trim().length >= options.minPrefixLength) {
					suggestions = visible(findHistorySuggestions(getEntries(), prefix, Date.now(), options.maxLines, options.sessionId, options.sessionStart));
					if (suggestions.length === 0 && options.includeFiles && !prefix.includes('\n')) {
						suggestions = visible(await findFileStatements(prefix, options.maxLines, token));
					}
				} else if (options.suggestNextCommand) {
					// Until enough is typed to search history, suggest only the
					// next command, and keep suggesting it as its start is typed.
					const next = findNextInput(getEntries(), Date.now(), options.maxLines, options.sessionId, options.sessionStart);
					suggestions = next?.startsWith(prefix) ? visible([next]) : [];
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

/**
 * Gets the input history for a language, limited to entries from the current
 * debug state (debug entries while debugging, others otherwise).
 *
 * @param executionHistoryService The execution history service.
 * @param contextKeyService The context key service, for the debug state.
 * @param languageId The language whose input history to get.
 * @returns The matching input history entries, oldest first.
 */
export function getLanguageInputEntries(
	executionHistoryService: IExecutionHistoryService,
	contextKeyService: IContextKeyService,
	languageId: string
): IInputHistoryEntry[] {
	const isDebugMode = isForegroundDebugSession(contextKeyService);
	return executionHistoryService.getInputEntries(languageId).filter(entry => {
		const isDebugEntry = !!entry.debug && entry.debug !== 'inactive';
		return isDebugMode === isDebugEntry;
	});
}

/**
 * Suggests inline completions in a Console input from the Console language's
 * input history and from open files, and suggests the next command when the
 * input is empty and the prompt is ready.
 */
export class ConsoleInlineSuggestions extends Disposable {

	/** Whether the Console was cleared and nothing has run since */
	private _cleared = false;

	/**
	 * Constructor.
	 *
	 * @param _editor The Console input editor.
	 * @param _consoleInstance The Console the input belongs to.
	 * @param _isSuggesting Returns whether suggestions are wanted right now.
	 */
	constructor(
		private readonly _editor: ICodeEditor,
		private readonly _consoleInstance: IPositronConsoleInstance,
		private readonly _isSuggesting: () => boolean,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IEditorService private readonly _editorService: IEditorService,
		@IExecutionHistoryService private readonly _executionHistoryService: IExecutionHistoryService,
		@ILanguageFeaturesService private readonly _languageFeaturesService: ILanguageFeaturesService,
		@IModelService private readonly _modelService: IModelService,
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super();

		PositronConsoleInput.bindTo(_editor.contextKeyService).set(true);

		const model = _editor.getModel();
		if (model) {
			this._register(registerHistoryInlineCompletionsProvider(
				_languageFeaturesService,
				model,
				() => this.getEntries(),
				() => this.getOptions(),
				(prefix, maxLines, token) => this.findFileStatements(prefix, maxLines, token)
			));
		}

		// Suggestions are otherwise requested only as the user types.
		this._register(_editor.onDidFocusEditorText(() => {
			if (!InlineCompletionsController.get(_editor)?.model.get()?.state.get()?.inlineSuggestion) {
				this.refreshNextCommand();
			}
		}));
		this._register(Event.any<unknown>(_consoleInstance.onDidChangeState, _consoleInstance.onDidExecuteCode)(() => {
			this._cleared = false;
			this.refreshNextCommand();
		}));
		this._register(_consoleInstance.onDidClearConsole(() => {
			this._cleared = true;
			this.refreshNextCommand();
		}));
		this.refreshNextCommand();
	}

	/**
	 * Gets the history entries to suggest from.
	 *
	 * @returns The entries, oldest first; none when suggestions are not wanted.
	 */
	getEntries(): IInputHistoryEntry[] {
		if (!this._isSuggesting()) {
			return [];
		}
		return getLanguageInputEntries(
			this._executionHistoryService,
			this._contextKeyService,
			this._consoleInstance.runtimeMetadata.languageId
		);
	}

	/**
	 * Gets the options for suggesting from the Console settings.
	 *
	 * @returns The options.
	 */
	getOptions(): IHistorySuggestionOptions {
		const config = this._configurationService;
		return {
			suggestNextCommand: config.getValue<boolean>(suggestNextCommandSettingId) === true &&
				this.canSuggestNextCommand(),
			maxLines: config.getValue<number>(inlineSuggestionsMaxLinesSettingId),
			includeFiles: config.getValue<string>(inlineSuggestionsSettingId) === 'historyAndFiles',
			minPrefixLength: config.getValue<number>(inlineSuggestionsMinCharactersSettingId),
			delayMs: config.getValue<number>(inlineSuggestionsDelaySettingId),
			sessionId: this._consoleInstance.sessionId,
			sessionStart: this._executionHistoryService.getSessionStart(this._consoleInstance.runtimeMetadata.languageId, this._consoleInstance.sessionId),
			hidden: new Set(getHiddenSuggestions(this._storageService, this._consoleInstance.runtimeMetadata.languageId)),
		};
	}

	/**
	 * Finds statements that complete a prefix in the files open in editor tabs
	 * and the cells of open notebooks, preferring those near the cursor in the
	 * active editor.
	 *
	 * @param prefix The one-line prefix to complete.
	 * @param maxLines The most lines a statement can have.
	 * @param token The cancellation token.
	 * @returns The statements; none when suggestions are not wanted.
	 */
	async findFileStatements(prefix: string, maxLines: number, token: CancellationToken): Promise<string[]> {
		if (!this._isSuggesting()) {
			return [];
		}
		const editor = this._editorService.activeTextEditorControl;
		const model = isCodeEditor(editor) ? editor.getModel() : null;
		const position = isCodeEditor(editor) ? editor.getPosition() : null;
		const activeCursor: IActiveCursor | undefined = model && position ?
			{ model, lineNumber: position.lineNumber } :
			undefined;
		const openResources = new ResourceSet(this._editorService.editors.map(e => e.resource).filter(isDefined));
		return findFileStatements(
			this._modelService.getModels().filter(m => openResources.has(CellUri.parse(m.uri)?.notebook ?? m.uri)),
			this._languageFeaturesService,
			this._consoleInstance.runtimeMetadata.languageId,
			prefix,
			maxLines,
			activeCursor,
			token
		);
	}

	/**
	 * Gets whether the prompt is waiting for a command that follows the last
	 * one: nothing is running, no submitted code is still on its way to the
	 * runtime, and the Console has not been cleared since code last ran.
	 *
	 * @returns Whether the next command can be suggested.
	 */
	private canSuggestNextCommand(): boolean {
		return !this._cleared &&
			this._consoleInstance.state === PositronConsoleState.Ready &&
			!this._consoleInstance.codeSubmissionInProgress;
	}

	/**
	 * Discards any next command suggested in the empty input, along with any
	 * request for one, and asks for a new one if the input is focused and one
	 * can be suggested. The request waits for the suggestion delay, like those
	 * made while typing.
	 */
	private refreshNextCommand() {
		if (this._editor.getModel()?.getValueLength() !== 0) {
			return;
		}
		const model = InlineCompletionsController.get(this._editor)?.model.get();
		if (!model) {
			return;
		}
		transaction(tx => {
			model.stop('automatic', tx);
			if (this.canSuggestNextCommand() &&
				this._editor.hasTextFocus() &&
				this._editor.getOption(EditorOption.inlineSuggest).enabled) {
				model.trigger(tx);
			}
		});
	}
}

/**
 * Gets the full input that the shown inline suggestion would produce if
 * accepted.
 *
 * @param model The inline completions model.
 * @returns The input; undefined when no suggestion is shown.
 */
export function getShownSuggestion(model: InlineCompletionsModel): string | undefined {
	const action = model.state.get()?.inlineSuggestion?.action;
	if (action?.kind !== 'edit') {
		return undefined;
	}
	return new TextEdit([action.textReplacement])
		.apply(new StringText(model.textModel.getValue(EndOfLinePreference.LF)));
}

/**
 * Stops suggesting the input that the shown inline suggestion would produce,
 * and dismisses the suggestion.
 *
 * @param storageService The storage service.
 * @param languageId The language to stop suggesting the input in.
 * @param model The inline completions model.
 */
export function hideShownSuggestion(storageService: IStorageService, languageId: string, model: InlineCompletionsModel) {
	const suggestion = getShownSuggestion(model);
	if (suggestion !== undefined) {
		hideSuggestion(storageService, languageId, suggestion);
		model.stop();
	}
}

/** The menu opened from the gear in the Console's inline suggestion toolbar */
const consoleInlineSuggestionMenu = new MenuId('PositronConsoleInlineSuggestion');

MenuRegistry.appendMenuItem(MenuId.InlineSuggestionToolbar, {
	submenu: consoleInlineSuggestionMenu,
	title: localize('positron.console.inlineSuggestionSettings', "Suggestion Settings"),
	icon: Codicon.gear,
	group: 'primary',
	order: 100,
	when: PositronConsoleInput,
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.positronConsole.configureHistorySuggestions',
			title: localize2('positron.console.configureHistorySuggestions', "Configure History Suggestions"),
			f1: false,
			menu: { id: consoleInlineSuggestionMenu, order: 1 },
		});
	}

	run(accessor: ServicesAccessor) {
		return accessor.get(IPreferencesService).openSettings({ query: `@id:${inlineSuggestionsSettingId}` });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.positronConsole.hideSuggestion',
			title: localize2('positron.console.hideSuggestion', "Don't Suggest This Again"),
			f1: false,
			menu: { id: consoleInlineSuggestionMenu, order: 2 },
			// The palette would take focus from the input, which dismisses the
			// suggestion, so this is offered by key instead.
			keybinding: {
				primary: KeyMod.Shift | KeyCode.Delete,
				when: ContextKeyExpr.and(PositronConsoleInput, InlineCompletionContextKeys.inlineSuggestionVisible),
				weight: KeybindingWeight.WorkbenchContrib,
			},
		});
	}

	run(accessor: ServicesAccessor) {
		const instance = accessor.get(IPositronConsoleService).activePositronConsoleInstance;
		const editor = instance?.codeEditor;
		const model = editor && InlineCompletionsController.get(editor)?.model.get();
		if (instance && editor && model) {
			hideShownSuggestion(accessor.get(IStorageService), instance.runtimeMetadata.languageId, model);
			editor.focus();
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.positronConsole.clearHiddenSuggestions',
			title: localize2('positron.console.clearHiddenSuggestions', "Clear Hidden Suggestions"),
			category: localize2('positron.console.category', "Console"),
			f1: true,
		});
	}

	run(accessor: ServicesAccessor) {
		accessor.get(IStorageService).remove(HIDDEN_SUGGESTIONS_STORAGE_KEY, StorageScope.PROFILE);
	}
});
