/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IPositronNewFolderService, NewFolderStartupPhase } from '../../../services/positronNewFolder/common/positronNewFolder.js';
import { IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { LanguageStartupBehavior } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { AI_ENABLED_KEY } from '../common/positronAIConfigurationKeys.js';
import { openPositAssistantChat, POSIT_HAS_CHAT_MODELS_KEY } from './positAssistantChat.js';

/**
 * Submits the prompt the user entered under Generate with AI in the New Folder Flow to a new
 * Posit Assistant chat, once the new folder has finished starting up and Posit Assistant has a
 * model in this window. For Python and R, startup is done once the interpreter starts or fails to
 * start, or right away when `interpreters.startupBehavior` will not start it. Opens the chat at
 * most once, and only while Posit Assistant is on.
 */
export class NewFolderGenerateWithAIContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronNewFolderGenerateWithAI';

	/** Waits for the new folder startup to be done, then for Posit Assistant to have a model. */
	private readonly _listener = this._register(new MutableDisposable());

	private readonly _hasChatModelsKeys = new Set([POSIT_HAS_CHAT_MODELS_KEY]);

	constructor(
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IPositronNewFolderService private readonly _newFolderService: IPositronNewFolderService,
		@IRuntimeSessionService runtimeSessionService: IRuntimeSessionService,
	) {
		super();

		if (this._isStartupDone(this._newFolderService.startupPhase)) {
			this._sendPromptWhenAssistantIsReady();
			return;
		}
		const store = new DisposableStore();
		this._listener.value = store;
		const startupDone = () => {
			this._listener.clear();
			this._sendPromptWhenAssistantIsReady();
		};
		store.add(this._newFolderService.onDidChangeNewFolderStartupPhase(phase => {
			if (this._isStartupDone(phase)) {
				startupDone();
			}
		}));
		// The startup stays in RuntimeStartup when the interpreter fails to start.
		store.add(runtimeSessionService.onDidFailStartRuntime(() => {
			if (this._newFolderService.startupPhase === NewFolderStartupPhase.RuntimeStartup) {
				startupDone();
			}
		}));
	}

	/**
	 * Whether the new folder startup is far enough along to send the prompt: it is complete, or
	 * it is waiting for an interpreter that `interpreters.startupBehavior` will not start.
	 */
	private _isStartupDone(phase: NewFolderStartupPhase): boolean {
		if (phase === NewFolderStartupPhase.Complete) {
			return true;
		}
		const languageId = this._newFolderService.newFolderRuntimeMetadata?.languageId;
		if (phase !== NewFolderStartupPhase.RuntimeStartup || !languageId) {
			return false;
		}
		const startupBehavior = this._configurationService.getValue<LanguageStartupBehavior>(
			'interpreters.startupBehavior', { overrideIdentifier: languageId });
		return startupBehavior === LanguageStartupBehavior.Manual ||
			startupBehavior === LanguageStartupBehavior.Disabled;
	}

	/**
	 * Sends the prompt once Posit Assistant has a model. In a new window the extension is still
	 * loading its models when the folder finishes starting up, and a prompt sent before then
	 * lands on its setup screen.
	 */
	private _sendPromptWhenAssistantIsReady(): void {
		if (!this._newFolderService.newFolderGenerateWithAIPrompt) {
			return;
		}
		const hasChatModels = () => this._contextKeyService.getContextKeyValue<boolean>(POSIT_HAS_CHAT_MODELS_KEY) === true;
		if (hasChatModels()) {
			this._sendPrompt();
			return;
		}
		this._listener.value = this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(this._hasChatModelsKeys) && hasChatModels()) {
				this._listener.clear();
				this._sendPrompt();
			}
		});
	}

	/** Puts the prompt in a new Posit Assistant chat, if there is one and Posit Assistant is on. */
	private _sendPrompt(): void {
		const prompt = this._newFolderService.newFolderGenerateWithAIPrompt;
		if (!prompt ||
			this._configurationService.getValue<boolean>(AI_ENABLED_KEY) !== true ||
			this._configurationService.getValue<boolean>('assistant.enabled') !== true
		) {
			return;
		}
		openPositAssistantChat(this._commandService, this._notificationService, this._logService, {
			prompt: localize(
				'positron.newFolder.generateWithAIPrompt',
				"Set up this new folder for this project: {0}",
				prompt
			),
			target: 'new',
			behavior: 'submit',
		});
	}
}
