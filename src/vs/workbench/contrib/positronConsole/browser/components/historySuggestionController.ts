/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditOperation } from '../../../../../editor/common/core/editOperation.js';
import { EndOfLinePreference } from '../../../../../editor/common/model.js';
import { SuggestController } from '../../../../../editor/contrib/suggest/browser/suggestController.js';
import { State as SuggestState } from '../../../../../editor/contrib/suggest/browser/suggestModel.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { PositronConsoleHistorySuggestionVisible } from '../../../../common/contextkeys.js';
import { IInputHistoryEntry } from '../../../../services/positronHistory/common/executionHistoryService.js';
import { historySuggestionsEnabledSettingId, historySuggestionsMinimumLengthSettingId } from '../../../../services/positronConsole/browser/positronConsoleService.js';
import { findHistorySuggestion } from '../../common/historySuggestion.js';

/**
 * How long the user must stop typing before a suggestion is shown.
 */
const SUGGESTION_DELAY_MS = 300;

/**
 * Suggests a completion from input history once the user pauses typing at the
 * end of the console input.
 */
export class HistorySuggestionController extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<string | undefined>());

	/** Fires with the text that completes the input, or undefined when hidden. */
	readonly onDidChange = this._onDidChange.event;

	private readonly _scheduler = this._register(new RunOnceScheduler(() => this.update(), SUGGESTION_DELAY_MS));
	private readonly _visibleContext: IContextKey<boolean>;
	private _suggestion: string | undefined;

	/**
	 * @param _editor The console input editor.
	 * @param _getEntries Returns the history entries to suggest from, oldest first.
	 * @param _canSuggest Returns false while another UI (e.g. history navigation) owns the input.
	 */
	constructor(
		private readonly _editor: ICodeEditor,
		private readonly _getEntries: () => IInputHistoryEntry[],
		private readonly _canSuggest: () => boolean,
		private readonly _configurationService: IConfigurationService,
		contextKeyService: IContextKeyService,
	) {
		super();
		this._visibleContext = PositronConsoleHistorySuggestionVisible.bindTo(contextKeyService);

		// Wait for a pause in typing. Programmatic replacements of the whole
		// input (history navigation, submission) are not typing.
		this._register(_editor.onDidChangeModelContent(e => {
			this.hide();
			if (e.isFlush) {
				this._scheduler.cancel();
			} else {
				this._scheduler.schedule();
			}
		}));
		this._register(_editor.onDidChangeCursorPosition(() => {
			if (!this.isCursorAtEnd()) {
				this.hide();
			}
		}));
		this._register(_editor.onDidBlurEditorWidget(() => this.hide()));

		// Completions take priority over history suggestions.
		const suggestModel = SuggestController.get(_editor)?.model;
		if (suggestModel) {
			this._register(suggestModel.onDidTrigger(() => this.hide()));
		}
	}

	/**
	 * Hides the suggestion, if any, and cancels a pending one.
	 */
	hide(): void {
		this._scheduler.cancel();
		this.setSuggestion(undefined);
	}

	/**
	 * Inserts the suggestion at the end of the input.
	 *
	 * @returns true if a suggestion was accepted.
	 */
	accept(): boolean {
		const text = this._suggestion;
		const model = this._editor.getModel();
		if (!text || !model) {
			return false;
		}
		const end = model.getFullModelRange().getEndPosition();
		this._editor.executeEdits('historySuggestion', [EditOperation.insert(end, text)]);
		this._editor.setPosition(model.getFullModelRange().getEndPosition());
		return true;
	}

	override dispose(): void {
		this._visibleContext.reset();
		super.dispose();
	}

	private update(): void {
		const model = this._editor.getModel();
		if (!model ||
			this._configurationService.getValue<boolean>(historySuggestionsEnabledSettingId) !== true ||
			!this._editor.hasTextFocus() ||
			!this.isCursorAtEnd() ||
			SuggestController.get(this._editor)?.model.state !== SuggestState.Idle ||
			!this._canSuggest()) {
			return;
		}

		const prefix = model.getValue(EndOfLinePreference.LF);
		const minimumLength = this._configurationService.getValue<number>(historySuggestionsMinimumLengthSettingId);
		if (prefix.trim().length === 0 || prefix.length < minimumLength) {
			return;
		}

		this.setSuggestion(findHistorySuggestion(this._getEntries(), prefix, Date.now()));
	}

	private isCursorAtEnd(): boolean {
		const model = this._editor.getModel();
		const selections = this._editor.getSelections();
		return !!model && selections?.length === 1 && selections[0].isEmpty() &&
			selections[0].getPosition().equals(model.getFullModelRange().getEndPosition());
	}

	private setSuggestion(suggestion: string | undefined): void {
		if (suggestion !== this._suggestion) {
			this._suggestion = suggestion;
			this._visibleContext.set(suggestion !== undefined);
			this._onDidChange.fire(suggestion);
		}
	}
}
