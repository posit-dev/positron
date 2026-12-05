/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../../platform/registry/common/platform.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContributionsRegistry, Extensions as WorkbenchExtensions, IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { localize, localize2 } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { codiconsLibrary } from '../../../../base/common/codiconsLibrary.js';
import { ICodeBlockActionContext } from '../../chat/browser/widget/chatContentParts/codeBlockPart.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { RuntimeCodeExecutionMode } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ChatAgentLocation, ChatConfiguration } from '../../chat/common/constants.js';
import { CodeAttributionSource, IConsoleCodeAttribution, USER_INITIATED_METADATA_KEY } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { NextEditSuggestionsStatusBarEntry } from './nextEditSuggestionsStatusBar.js';
import { CommitMessageMenuContribution, registerCommitMessageGeneration } from './commitMessageAction.js';
import { AiExtensionActivationContribution } from './aiExtensionActivation.js';
import { LegacyCredentialCopyContribution } from './legacyCredentialCopyContribution.js';
import { PositronAssistantToolsContribution } from './tools/positronAssistantTools.js';
import { IAiProviderService } from '../../../services/positronAiProvider/common/aiProviderService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { CreateAIDiagnosticReportAction } from './aiDiagnostics.js';
import { PositAssistantErrorActionHandlerContribution } from './positAssistantErrorActionHandler.js';
import './errorActionHandlerService.js';
import './positronEditReviewService.js';
// Importing this module also registers the `ai.enabled` main switch for Positron's AI features.
import { AI_ENABLED_KEY } from '../common/positronAIConfiguration.js';
import { CONFIGURE_PROVIDERS_ACTION_ID, CONFIGURE_PROVIDERS_COMMAND } from '../common/positronAssistantCommands.js';
import { showPositAssistantExtension } from './showPositAssistantExtension.js';
import { IExtensionsWorkbenchService } from '../../extensions/common/extensions.js';

// Register the migration from the deprecated
// `positron.assistant.inlineCompletions.enable` setting to `github.copilot.enable`.
import './inlineCompletionsMigration.js';

// Register the agent-compatible `positronAssistant.getProviderStatus` command.
import './providerStatusCommand.js';

// Register the `positronAssistant.getAiSettingKeys` command.
import './aiSettingKeysCommand.js';

// Register the commit message generation feature.
registerCommitMessageGeneration();

// Register the "AI: Create Diagnostic Report" command.
registerAction2(CreateAIDiagnosticReportAction);

const consoleLanguageIds = ['r', 'python'];

class PositronAssistantContribution extends Disposable implements IWorkbenchContribution {
	constructor(
		@IPositronConsoleService private readonly _consoleService: IPositronConsoleService,
	) {
		super();

		// Add "Configure Language Model Providers" to the Accounts menu
		registerAction2(class ConfigureProvidersFromAccountsAction extends Action2 {
			constructor() {
				super({
					id: CONFIGURE_PROVIDERS_ACTION_ID,
					title: localize2('positron.configureProviders', "Configure Language Model Providers"),
					menu: {
						id: MenuId.AccountsContext,
						group: '3_configuration',
						// Configuring language model providers is about provider
						// availability, not the chat UI, so it must stay reachable
						// even when `chat.disableAIFeatures` is true (which gates
						// `ChatContextKeys.enabled`). OR in the AI-disabled state so
						// the setting can never hide this entry.
						when: ContextKeyExpr.or(ChatContextKeys.enabled, ContextKeyExpr.has(`config.${ChatConfiguration.AIDisabled}`)),
					},
				});
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				const commandService = accessor.get(ICommandService);
				const notificationService = accessor.get(INotificationService);
				const extensionsWorkbenchService = accessor.get(IExtensionsWorkbenchService);
				try {
					await commandService.executeCommand(CONFIGURE_PROVIDERS_COMMAND);
				} catch (error) {
					// Posit Assistant is turned off or uninstalled.
					if (CommandsRegistry.getCommand(CONFIGURE_PROVIDERS_COMMAND)) {
						throw error;
					}
					notificationService.prompt(
						Severity.Info,
						localize('positron.configureProviders.needsAssistant', "Language model providers are configured in Posit Assistant. Install or enable Posit Assistant to configure them."),
						[{
							label: localize('positron.configureProviders.showAssistant', "Show Posit Assistant"),
							run: () => showPositAssistantExtension(commandService, extensionsWorkbenchService, notificationService),
						}],
					);
				}
			}
		});

		// Add "Open AI Provider Settings (JSON)" to open providers.json directly.
		registerAction2(class OpenAiProviderSettingsJsonAction extends Action2 {
			constructor() {
				super({
					id: 'workbench.action.positronAssistant.openAiProviderSettingsJson',
					title: localize2('positron.openAiProviderSettingsJson', "Open AI Provider Settings (JSON)"),
					category: Categories.Preferences,
					f1: true,
					precondition: ContextKeyExpr.has(`config.${AI_ENABLED_KEY}`),
				});
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				const aiProviderService = accessor.get(IAiProviderService);
				const editorService = accessor.get(IEditorService);
				const resource = await aiProviderService.getConfigFileUri();
				await editorService.openEditor({ resource });
			}
		});

		// Add "play" button to sidebar chat code block actions
		const consoleService = this._consoleService;
		registerAction2(class RunInConsoleAction extends Action2 {
			constructor() {
				super({
					id: 'workbench.action.positronAssistant.runInConsole',
					title: localize2('interactive.runInConsole.label', "Run in Console"),
					precondition: ChatContextKeys.available,
					f1: true,
					category: localize2('chat.category', 'Chat'),
					icon: codiconsLibrary.play,
					menu: {
						id: MenuId.ChatCodeBlock,
						group: 'navigation',
						order: 5,
						when: ContextKeyExpr.and(
							ContextKeyExpr.equals(ChatContextKeys.location.key, ChatAgentLocation.Chat),
							ChatContextKeys.Editing.hasToolConfirmation.toNegated(),
							// TODO: We should use a context key so that we can dynamically include languages
							//       that can execute code in the console i.e. with registered interpreters.
							//       See: https://github.com/posit-dev/positron/issues/8219.
							ContextKeyExpr.or(...consoleLanguageIds.map(e => ContextKeyExpr.equals(EditorContextKeys.languageId.key, e))),
						),
					},
				});
			}

			run(accessor: ServicesAccessor, context: ICodeBlockActionContext): void | Promise<void> {
				const attribution: IConsoleCodeAttribution = {
					source: CodeAttributionSource.Assistant,
					// The user clicked this button, so the code is theirs to run.
					metadata: { [USER_INITIATED_METADATA_KEY]: true },
				};
				consoleService.executeCode(
					context.languageId || '',
					undefined, // run in any session
					context.code,
					attribution,
					true, // focus
					true, // allow incomplete
					RuntimeCodeExecutionMode.Interactive).then(
						() => {
							accessor.get(ILogService).debug(
								`Positron Assistant: ${context.languageId} code executed in console`);
						},
					).catch((err) => {
						accessor.get(INotificationService).error(err);
					});
			}
		});
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).registerWorkbenchContribution(PositronAssistantContribution, LifecyclePhase.Restored);
Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).registerWorkbenchContribution(NextEditSuggestionsStatusBarEntry, LifecyclePhase.Restored);
Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).registerWorkbenchContribution(CommitMessageMenuContribution, LifecyclePhase.Restored);

// Fire the custom AI activation events (`onAiEnabled`, `onCopilotEnabled`) so
// the bundled AI extensions activate lazily while their backing settings are
// on. Registered at `Eventually` to preserve the deferred timing those
// extensions had under `onStartupFinished`.
Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).registerWorkbenchContribution(AiExtensionActivationContribution, LifecyclePhase.Eventually);
Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).registerWorkbenchContribution(LegacyCredentialCopyContribution, LifecyclePhase.Eventually);

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).registerWorkbenchContribution(PositronAssistantToolsContribution, LifecyclePhase.Restored);
// The quick fixes follow the active handler as it changes, and Posit Assistant
// only registers once extensions are, so there's no need to block startup.
registerWorkbenchContribution2(PositAssistantErrorActionHandlerContribution.ID, PositAssistantErrorActionHandlerContribution, WorkbenchPhase.AfterRestored);

