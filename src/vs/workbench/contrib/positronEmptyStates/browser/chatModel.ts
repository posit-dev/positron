/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { ASSISTANT_ENABLED_KEY, openPositAssistantEditorPanel, POSIT_ASSISTANT_EXTENSION_ID } from '../../positronAssistant/common/positAssistantEditorPanel.js';
import { AI_ENABLED_KEY } from '../../positronAssistant/common/positronAIConfigurationKeys.js';

/** What the Chat with Agent empty state shows. */
export type ChatState =
	/** An administrator enforces `ai.enabled` off. No button. */
	| 'aiEnforcedOff'
	/**
	 * `ai.enabled` is off. Its button turns on `ai.enabled`, and
	 * `assistant.enabled` too unless an administrator enforces it off.
	 */
	| 'aiOff'
	/** An administrator enforces `assistant.enabled` off. No button. */
	| 'assistantEnforcedOff'
	/** `assistant.enabled` is off. */
	| 'assistantOff'
	/** Posit Assistant is not installed, or is turned off in Extensions. */
	| 'notAvailable'
	/** Posit Assistant is installed but not active yet. */
	| 'starting'
	/** Posit Assistant is running, and its tab is closed. */
	| 'running';

/**
 * Follows the settings and the Posit Assistant extension, for the Chat with
 * Agent empty state. It never calls a model.
 */
export class ChatModel extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _state: ChatState;
	private _extensionsRegistered = false;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@ICommandService private readonly _commandService: ICommandService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IWorkspaceContextService private readonly _contextService: IWorkspaceContextService,
	) {
		super();

		this._state = this._computeState();

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_ENABLED_KEY) || e.affectsConfiguration(ASSISTANT_ENABLED_KEY)) {
				this._update();
			}
		}));
		this._register(this._extensionService.onDidChangeExtensions(() => this._update()));
		this._register(this._extensionService.onDidChangeExtensionsStatus(() => this._update()));
		this._extensionService.whenInstalledExtensionsRegistered().then(() => {
			this._extensionsRegistered = true;
			this._update();
		});
	}

	get state(): ChatState {
		return this._state;
	}

	/** Opens the Posit Assistant tab, or reveals it. */
	async openAssistant(): Promise<void> {
		await openPositAssistantEditorPanel(this._extensionService, this._commandService);
	}

	/** Opens Posit Assistant's page in Extensions, which offers Install or Enable. */
	async showAssistantExtension(): Promise<void> {
		await this._commandService.executeCommand('extension.open', POSIT_ASSISTANT_EXTENSION_ID);
	}

	/**
	 * Turns on AI features. With `ai.enabled` off, turns on `ai.enabled` and
	 * `assistant.enabled`, but leaves a setting an administrator enforces
	 * alone. The Posit Assistant tab then opens through the work mode service.
	 */
	async turnOn(): Promise<void> {
		const keys = (this._state === 'aiOff' ? [AI_ENABLED_KEY, ASSISTANT_ENABLED_KEY] : [ASSISTANT_ENABLED_KEY])
			.filter(key => !this._isEnforcedOff(key));
		try {
			for (const key of keys) {
				await this._turnOnSetting(key);
			}
		} catch (err) {
			// For example, settings.json has errors. The button stays.
			this._notificationService.error(localize(
				'positron.emptyState.chat.turnOnError',
				"Could not turn on the setting: {0}",
				toErrorMessage(err)
			));
		}
	}

	/**
	 * Makes a boolean setting true. A `false` in workspace or folder settings
	 * beats a `true` in user settings, so each layer that holds `false` loses
	 * its value first. User settings get `true` only if that is not enough.
	 */
	private async _turnOnSetting(key: string): Promise<void> {
		const folder = this._contextService.getWorkspace().folders[0]?.uri;
		const inspected = this._configurationService.inspect<boolean>(key, { resource: folder });
		if (folder && inspected.workspaceFolderValue === false) {
			await this._configurationService.updateValue(key, undefined, { resource: folder }, ConfigurationTarget.WORKSPACE_FOLDER);
		}
		if (inspected.workspaceValue === false) {
			await this._configurationService.updateValue(key, undefined, ConfigurationTarget.WORKSPACE);
		}
		if (inspected.userValue === false) {
			await this._configurationService.updateValue(key, undefined, ConfigurationTarget.USER);
		}
		if (this._configurationService.getValue<boolean>(key) !== true) {
			await this._configurationService.updateValue(key, true, ConfigurationTarget.USER);
		}
	}

	/** Whether an administrator enforces a setting off, which no settings layer can change. */
	private _isEnforcedOff(key: string): boolean {
		return this._configurationService.inspect<boolean>(key).policyValue === false;
	}

	private _computeState(): ChatState {
		if (this._isEnforcedOff(AI_ENABLED_KEY)) {
			return 'aiEnforcedOff';
		}
		if (this._configurationService.getValue<boolean>(AI_ENABLED_KEY) === false) {
			return 'aiOff';
		}
		if (this._isEnforcedOff(ASSISTANT_ENABLED_KEY)) {
			return 'assistantEnforcedOff';
		}
		if (this._configurationService.getValue<boolean>(ASSISTANT_ENABLED_KEY) === false) {
			return 'assistantOff';
		}

		const registered = this._extensionService.extensions.some(extension =>
			ExtensionIdentifier.equals(extension.identifier, POSIT_ASSISTANT_EXTENSION_ID));
		if (!registered) {
			// Until the extension list is known, say it is starting rather
			// than not available.
			return this._extensionsRegistered ? 'notAvailable' : 'starting';
		}

		const status = Object.values(this._extensionService.getExtensionsStatus()).find(status =>
			ExtensionIdentifier.equals(status.id, POSIT_ASSISTANT_EXTENSION_ID));
		return status?.activationTimes ? 'running' : 'starting';
	}

	private _update(): void {
		const state = this._computeState();
		if (state !== this._state) {
			this._state = state;
			this._onDidChange.fire();
		}
	}
}
