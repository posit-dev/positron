/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2, ILocalizedString } from '../../../../nls.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IQuickInputButton, IQuickInputService, IQuickPick, IQuickPickItem, QuickInputButtonLocation, QuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IKeybindingRule, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { LANGUAGE_RUNTIME_ACTION_CATEGORY } from '../common/languageRuntime.js';
import { compareLanguages, getLanguageOrder } from '../../../services/languageRuntime/common/languageOrder.js';
import { IPositronConsoleService, POSITRON_CONSOLE_VIEW_ID } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { comparePickerRuntimes, getRuntimeDisplayPath, ILanguageRuntimeMetadata, ILanguageRuntimeService, IRuntimePickerContribution, IRuntimePickerItem, LanguageRuntimeSessionMode, RuntimeCodeExecutionMode, RuntimeErrorBehavior, RuntimeStartupPhase, RuntimeState } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeClientInstance, IRuntimeSessionService, RESUME_SESSION_COMMAND_ID, RuntimeClientType, RuntimeSessionOwner, RuntimeStartMode, SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { getSessionDisplayName, getSessionIconClasses, isQuartoSession } from '../../positronConsole/common/sessionDisplayUtils.js';
import '../../positronConsole/browser/agentSessionIcon.css';
import { POSITRON_NOTEBOOK_EDITOR_INPUT_ID, SELECT_KERNEL_ID_POSITRON } from '../../positronNotebook/common/positronNotebookCommon.js';
import { IPreferredRuntime, IRuntimeStartupService, PreferredRuntimeReason } from '../../../services/runtimeStartup/common/runtimeStartupService.js';
import { IRuntimeDiscoveryCache } from '../../../services/runtimeStartup/common/runtimeDiscoveryCacheService.js';
import { CommandsRegistry, ICommandMetadata, ICommandService } from '../../../../platform/commands/common/commands.js';
import { DisposableStore, dispose } from '../../../../base/common/lifecycle.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ExplorerFolderContext } from '../../files/common/files.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { createCSSRule } from '../../../../base/browser/domStylesheets.js';
import { asCSSUrl } from '../../../../base/browser/cssValue.js';
import { CodeAttributionSource, IConsoleCodeAttribution } from '../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { PositronConsoleInstanceCountContext, PositronConsoleTabFocused } from '../../../common/contextkeys.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { AI_ENABLED_KEY, AGENT_SESSIONS_ENABLED_KEY } from '../../positronAssistant/common/positronAIConfiguration.js';

// The category for language runtime actions.
const category: ILocalizedString = { value: LANGUAGE_RUNTIME_ACTION_CATEGORY, original: 'Interpreter' };

/**
 * Builds a display label that includes the runtime name for notebook sessions
 * since the session name for notebooks has no information about the runtime
 * being used.
 */
function getSessionDisplayNameWithRuntime(session: ILanguageRuntimeSession): string {
	const notebookUri = session.metadata.notebookUri;
	const base = getSessionDisplayName({ notebookUri, sessionName: session.dynState.sessionName });
	// just to be safe, if this is not a notebook session or we don't have a notebook URI, return the base display name.
	if (session.metadata.sessionMode !== LanguageRuntimeSessionMode.Notebook || !notebookUri) {
		return base;
	}
	// For Quarto sessions, sessionName already equals the filename, so using
	// it as the " - env" suffix would duplicate. Fall back to runtimeName.
	const env = session.dynState.sessionName === base
		? session.runtimeMetadata.runtimeName
		: session.dynState.sessionName;
	return `${base} - ${env}`;
}

// Quick pick item interfaces.
interface LanguageRuntimeQuickPickItem extends IQuickPickItem { runtime: ILanguageRuntimeMetadata }
interface RuntimeClientTypeQuickPickItem extends IQuickPickItem { runtimeClientType: RuntimeClientType }
interface RuntimeClientInstanceQuickPickItem extends IQuickPickItem { runtimeClientInstance: IRuntimeClientInstance<unknown, unknown> }

/** Sorts a group without picker info: version descending, unsupported last, then name. */
function compareLegacyRuntimes(a: ILanguageRuntimeMetadata, b: ILanguageRuntimeMetadata): number {
	// If both have version numbers, compare them
	if (a.languageVersion && b.languageVersion) {
		const aVersion = a.languageVersion.split('.').map(Number);
		const bVersion = b.languageVersion.split('.').map(Number);

		// Always list unsupported versions last
		const aSupported = !!(a.extraRuntimeData as { supported?: boolean })?.supported;
		const bSupported = !!(b.extraRuntimeData as { supported?: boolean })?.supported;
		if (aSupported !== bSupported) {
			return aSupported ? -1 : 1;
		}
		for (let i = 0; i < 3; i++) {
			if (aVersion[i] !== bVersion[i]) {
				return bVersion[i] - aVersion[i];
			}
		}
	}

	// If versions are equal or not found, sort alphabetically
	return a.runtimeName.localeCompare(b.runtimeName);
}

// Action IDs
export const LANGUAGE_RUNTIME_SELECT_SESSION_ID = 'workbench.action.language.runtime.selectSession';
export const LANGUAGE_RUNTIME_RESTART_ACTIVE_SESSION_ID = 'workbench.action.language.runtime.restartActiveSession';
export const LANGUAGE_RUNTIME_RENAME_SESSION_ID = 'workbench.action.language.runtime.renameSession';
export const LANGUAGE_RUNTIME_RENAME_ACTIVE_SESSION_ID = 'workbench.action.language.runtime.renameActiveSession';
export const LANGUAGE_RUNTIME_DISCOVER_RUNTIMES_ID = 'workbench.action.language.runtime.discoverAllRuntimes';
export const LANGUAGE_RUNTIME_GET_REGISTERED_RUNTIMES_ID = 'workbench.action.language.runtime.getRegisteredRuntimes';
export const LANGUAGE_RUNTIME_REGISTER_RUNTIME_FROM_PATH_ID = 'workbench.action.language.runtime.registerRuntimeFromPath';
export const LANGUAGE_RUNTIME_GET_ACTIVE_SESSIONS_ID = 'workbench.action.language.runtime.getActiveSessions';
export const LANGUAGE_RUNTIME_CLEAR_INTERPRETER_CACHE_ID = 'workbench.action.language.runtime.clearInterpreterCache';

// Console Session Specific Action IDs
export const LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID = 'workbench.action.language.runtime.startNewConsoleSession';
export const LANGUAGE_RUNTIME_DUPLICATE_ACTIVE_CONSOLE_SESSION_ID = 'workbench.action.language.runtime.duplicateActiveConsoleSession';
export const LANGUAGE_RUNTIME_START_NEW_AGENT_SESSION_ID = 'positron.languageRuntime.startNewAgentSession';
const LANGUAGE_RUNTIME_START_NEW_AGENT_CONSOLE_SESSION_ID = 'positron.languageRuntime.startNewAgentConsoleSession';

// Notebook Session Specific Action IDs
export const LANGUAGE_RUNTIME_SELECT_LEGACY_NOTEBOOK_RUNTIME_ID = 'workbench.action.languageRuntime.selectLegacyNotebookRuntime';

// Prefix for contributed picker items
const CONTRIBUTED_ITEM_PREFIX = '__contributed__';

/**
 * A registered runtime as reported to AI agents by the
 * {@link LANGUAGE_RUNTIME_GET_REGISTERED_RUNTIMES_ID} command. Deliberately omits
 * fields that are large or meaningless to a model (the base64-encoded icon, the
 * opaque extension-supplied extra data) so the payload stays within a limited
 * context window.
 */
export interface IRegisteredRuntimeSummary {
	readonly runtimeId: string;
	readonly languageId: string;
	readonly languageName: string;
	readonly languageVersion: string;
	readonly runtimeName: string;
	readonly runtimeShortName: string;
	readonly runtimeVersion: string;
	readonly runtimeSource: string;
	readonly runtimePath: string;
	readonly startupBehavior: string;
	readonly extensionId: string;
	readonly affiliated: boolean;
}

/**
 * Projects full runtime metadata down to the fields useful to an AI agent.
 *
 * @param metadata The registered runtime's metadata.
 * @param affiliated Whether the runtime is affiliated with the workspace.
 * @returns A slim summary of the runtime.
 */
export function summarizeRegisteredRuntime(metadata: ILanguageRuntimeMetadata, affiliated: boolean): IRegisteredRuntimeSummary {
	return {
		runtimeId: metadata.runtimeId,
		languageId: metadata.languageId,
		languageName: metadata.languageName,
		languageVersion: metadata.languageVersion,
		runtimeName: metadata.runtimeName,
		runtimeShortName: metadata.runtimeShortName,
		runtimeVersion: metadata.runtimeVersion,
		runtimeSource: metadata.runtimeSource,
		runtimePath: getRuntimeDisplayPath(metadata),
		startupBehavior: metadata.startupBehavior,
		extensionId: metadata.extensionId.value,
		affiliated,
	};
}

/**
 * A live interpreter session as reported to AI agents by the
 * {@link LANGUAGE_RUNTIME_GET_ACTIVE_SESSIONS_ID} command. Carries the sessionId
 * an agent needs to pass to `selectSession`, alongside the human-readable name
 * and state it needs to describe the session to the user.
 */
export interface IActiveSessionSummary {
	readonly sessionId: string;
	readonly sessionName: string;
	readonly runtimeId: string;
	readonly languageId: string;
	readonly languageName: string;
	readonly runtimeName: string;
	readonly sessionMode: string;
	readonly state: string;
	readonly foreground: boolean;
}

/**
 * Projects a live session down to the fields useful to an AI agent.
 *
 * @param session The active session.
 * @param foregroundSessionId The id of the current foreground session, if any.
 * @returns A slim summary of the session.
 */
export function summarizeActiveSession(session: ILanguageRuntimeSession, foregroundSessionId: string | undefined): IActiveSessionSummary {
	return {
		sessionId: session.sessionId,
		sessionName: session.dynState.sessionName,
		runtimeId: session.runtimeMetadata.runtimeId,
		languageId: session.runtimeMetadata.languageId,
		languageName: session.runtimeMetadata.languageName,
		runtimeName: session.runtimeMetadata.runtimeName,
		sessionMode: session.metadata.sessionMode,
		state: session.getRuntimeState(),
		foreground: session.sessionId === foregroundSessionId,
	};
}

/**
 * Helper function that askses the user to select a language from the list of registered language
 * runtimes.
 *
 * @param accessor The service accessor.
 * @returns The selected language quickpick item, or undefined, if the user canceled the operation.
 */
export async function selectLanguage(accessor: ServicesAccessor) {
	const quickInputService = accessor.get(IQuickInputService);
	const languageRuntimeService = accessor.get(ILanguageRuntimeService);
	const order = getLanguageOrder(accessor.get(IConfigurationService));

	// TODO: Handle untrusted workspace - maybe error?

	return new Promise<IQuickPickItem | undefined>((resolve) => {
		const input = quickInputService.createQuickPick();

		const picks = new Map<string, IQuickPickItem>();
		const addRuntime = (runtimeMetadata: ILanguageRuntimeMetadata) => {
			if (!picks.has(runtimeMetadata.languageId)) {
				picks.set(runtimeMetadata.languageId, {
					id: runtimeMetadata.languageId,
					label: runtimeMetadata.languageName,
				});
				const sortedPicks = Array.from(picks.values()).sort((a, b) =>
					compareLanguages({ languageId: a.id!, languageName: a.label }, { languageId: b.id!, languageName: b.label }, order));
				input.items = sortedPicks;
			}
		};

		const disposables = [
			input,
			input.onDidAccept(() => {
				resolve(input.activeItems[0]);
				input.hide();
			}),
			input.onDidHide(() => {
				dispose(disposables);
				resolve(undefined);
			}),
			languageRuntimeService.onDidRegisterRuntime((runtimeMetadata) => {
				addRuntime(runtimeMetadata);
			}),
		];

		input.canSelectMany = false;
		input.placeholder = localize('positron.executeCode.selectLanguage', 'Select the language to execute code in');

		for (const runtimeMetadata of languageRuntimeService.registeredRuntimes) {
			addRuntime(runtimeMetadata);
		}

		// TODO: Start with input.busy = true and set it to false when runtime discovery completes.

		input.show();
	});
}

/**
 * Whether a session is in a state where it can still be used. Sessions that
 * have exited (or never finished initializing) are left out: they are not
 * offered in the session picker, and they cannot be made the foreground
 * session.
 *
 * @param session The session to check.
 * @returns Whether the session is usable.
 */
function isActiveSessionState(session: ILanguageRuntimeSession): boolean {
	switch (session.getRuntimeState()) {
		case RuntimeState.Initializing:
		case RuntimeState.Starting:
		case RuntimeState.Ready:
		case RuntimeState.Idle:
		case RuntimeState.Busy:
		case RuntimeState.Restarting:
		case RuntimeState.Exiting:
		case RuntimeState.Offline:
		case RuntimeState.Interrupting:
		case RuntimeState.Suspending:
			return true;
		default:
			return false;
	}
}

/**
 * The result of the Start New Console Session command. Reported as data rather
 * than left implicit so a programmatic caller can tell a started session apart
 * from a picker the user dismissed.
 */
export interface IStartNewConsoleSessionResult {
	/** Whether a new console session was started. */
	readonly started: boolean;
	/** The id of the new session, set when `started` is true. */
	readonly sessionId?: string;
	/** Why no session was started, set when `started` is false. */
	readonly message?: string;
}

/**
 * The result of the Select Session command. Reported as data for the same
 * reason as {@link IStartNewConsoleSessionResult}.
 */
export interface ISelectSessionResult {
	/** Whether the foreground session was changed. */
	readonly selected: boolean;
	/** The id of the session that is now in the foreground, set when `selected` is true. */
	readonly sessionId?: string;
	/** Why the foreground session was not changed, set when `selected` is false. */
	readonly message?: string;
}

/**
 * Helper function that asks the user to select a language runtime session from
 * an array of existing language runtime sessions.
 *
 * @param accessor The service accessor.
 * @param options The options for the quick pick.
 * @param options.allowStartSession Whether to allow the user to start a new session.
 * @param options.title The title of the quick pick.
 * @param options.includeNotebookSessions Whether to display notebook and quarto
 *   sessions (disabled) alongside console sessions. Defaults to true; set to
 *   false for actions that only operate on console sessions.
 * @param options.includeSuspendedSessions Whether to list suspended console
 *   sessions in their own group. Picking one does not resume it; its Resume
 *   button does, and selects it.
 * @returns The runtime session the user selected, or undefined, if the user canceled the operation.
 */
export const selectLanguageRuntimeSession = async (
	accessor: ServicesAccessor,
	options?: {
		allowStartSession?: boolean;
		title?: string;
		includeNotebookSessions?: boolean;
		includeSuspendedSessions?: boolean;
	}): Promise<ILanguageRuntimeSession | undefined> => {

	// Constants
	const startNewRuntimeId = generateUuid();
	const changeNotebookSessionId = generateUuid();

	// Access services.
	const quickInputService = accessor.get(IQuickInputService);
	const runtimeSessionService = accessor.get(IRuntimeSessionService);
	const commandService = accessor.get(ICommandService);
	const editorService = accessor.get(IEditorService);
	const modelService = accessor.get(IModelService);
	const languageService = accessor.get(ILanguageService);

	const includeNotebookSessions = options?.includeNotebookSessions ?? true;

	const iconClassesForSession = (session: ILanguageRuntimeSession): string[] =>
		getSessionIconClasses(
			{
				sessionMode: session.metadata.sessionMode,
				notebookUri: session.metadata.notebookUri,
				languageId: session.runtimeMetadata.languageId,
				owner: session.metadata.owner,
			},
			modelService,
			languageService,
		);

	const currentForegroundSession = runtimeSessionService.foregroundSession;
	const sessionItems: IQuickPickItem[] = [];

	// Create quick pick items for active console sessions sorted by creation time, oldest to newest.
	const consoleItems: IQuickPickItem[] = runtimeSessionService.activeSessions
		.filter(session => session.metadata.sessionMode === LanguageRuntimeSessionMode.Console)
		.filter(isActiveSessionState)
		.sort((a, b) => a.metadata.createdTimestamp - b.metadata.createdTimestamp)
		.map(session => ({
			id: session.sessionId,
			label: session.dynState.sessionName,
			detail: getRuntimeDisplayPath(session.runtimeMetadata),
			description: session.sessionId === currentForegroundSession?.sessionId
				? localize('positron.languageRuntime.currentlySelected', 'Currently Selected')
				: undefined,
			iconClasses: iconClassesForSession(session),
			picked: session.sessionId === currentForegroundSession?.sessionId
		}));

	const quickPickItems: QuickPickItem[] = [
		{
			label: localize('positron.languageRuntime.activeConsoleSessions', 'Console Sessions'),
			type: 'separator',
		},
		...consoleItems,
	];
	sessionItems.push(...consoleItems);

	if (options?.includeSuspendedSessions) {
		const suspendedItems: IQuickPickItem[] = runtimeSessionService.activeSessions
			.filter(session => session.metadata.sessionMode === LanguageRuntimeSessionMode.Console)
			.filter(session => session.getRuntimeState() === RuntimeState.Suspended)
			.sort((a, b) => a.metadata.createdTimestamp - b.metadata.createdTimestamp)
			.map(session => ({
				id: session.sessionId,
				label: `$(${Codicon.debugPause.id}) ${session.dynState.sessionName}`,
				detail: getRuntimeDisplayPath(session.runtimeMetadata),
				description: session.sessionId === currentForegroundSession?.sessionId
					? localize('positron.languageRuntime.currentlySelected', 'Currently Selected')
					: undefined,
				picked: session.sessionId === currentForegroundSession?.sessionId,
				buttons: [{
					iconClass: ThemeIcon.asClassName(Codicon.debugStart),
					tooltip: localize('positron.languageRuntime.resumeSession', "Resume Session"),
				}],
			}));
		if (suspendedItems.length > 0) {
			quickPickItems.push({
				label: localize('positron.languageRuntime.suspendedSessions', 'Suspended Sessions'),
				type: 'separator',
			});
			quickPickItems.push(...suspendedItems);
			sessionItems.push(...suspendedItems);
		}
	}

	if (includeNotebookSessions) {
		// Active notebook sessions (includes quarto), sorted by creation time.
		const activeNotebookSessions = runtimeSessionService.activeSessions
			.filter(session => session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook)
			.filter(isActiveSessionState)
			.sort((a, b) => a.metadata.createdTimestamp - b.metadata.createdTimestamp);

		const notebookItems: IQuickPickItem[] = activeNotebookSessions
			.filter(session => !isQuartoSession({ notebookUri: session.metadata.notebookUri, modelService }))
			.map(session => ({
				id: session.sessionId,
				label: getSessionDisplayNameWithRuntime(session),
				detail: getRuntimeDisplayPath(session.runtimeMetadata),
				description: session.sessionId === currentForegroundSession?.sessionId
					? localize('positron.languageRuntime.currentlySelected', 'Currently Selected')
					: undefined,
				iconClasses: iconClassesForSession(session),
				picked: session.sessionId === currentForegroundSession?.sessionId,
			}));

		if (notebookItems.length > 0) {
			quickPickItems.push({
				label: localize('positron.languageRuntime.notebookSessions', 'Notebook Sessions'),
				type: 'separator',
			});
			quickPickItems.push(...notebookItems);
			sessionItems.push(...notebookItems);
		}

		const quartoItems: IQuickPickItem[] = activeNotebookSessions
			.filter(session => isQuartoSession({ notebookUri: session.metadata.notebookUri, modelService }))
			.map(session => ({
				id: session.sessionId,
				label: getSessionDisplayNameWithRuntime(session),
				detail: getRuntimeDisplayPath(session.runtimeMetadata),
				description: session.sessionId === currentForegroundSession?.sessionId
					? localize('positron.languageRuntime.currentlySelected', 'Currently Selected')
					: undefined,
				iconClasses: iconClassesForSession(session),
				picked: session.sessionId === currentForegroundSession?.sessionId,
			}));

		if (quartoItems.length > 0) {
			quickPickItems.push({
				label: localize('positron.languageRuntime.quartoSessions', 'Quarto Sessions'),
				type: 'separator',
			});
			quickPickItems.push(...quartoItems);
			sessionItems.push(...quartoItems);
		}
	}

	const showChangeNotebookSession =
		includeNotebookSessions
		&& currentForegroundSession?.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook
		&& currentForegroundSession.metadata.notebookUri !== undefined
		&& editorService.activeEditor?.typeId === POSITRON_NOTEBOOK_EDITOR_INPUT_ID
		&& !isQuartoSession({
			notebookUri: currentForegroundSession.metadata.notebookUri,
			modelService,
		});

	if (showChangeNotebookSession || options?.allowStartSession) {
		quickPickItems.push({ type: 'separator' });
	}
	if (options?.allowStartSession) {
		quickPickItems.push({
			label: localize('positron.languageRuntime.newConsoleSession', 'New Console Session...'),
			id: startNewRuntimeId,
			alwaysShow: true,
		});
	}
	if (showChangeNotebookSession) {
		quickPickItems.push({
			label: localize('positron.languageRuntime.changeNotebookSession', 'Change Notebook Session...'),
			id: changeNotebookSessionId,
			alwaysShow: true,
		});
	}
	// A suspended session's Resume button closes the picker and resumes it.
	let resumeSessionId: string | undefined;
	const pickCancellation = new CancellationTokenSource();
	const result = await quickInputService.pick(quickPickItems, {
		title: options?.title || localize('positron.languageRuntime.selectSession.quickPickTitle', 'Select Interpreter Session'),
		canPickMany: false,
		// Each row's detail is its interpreter path; make it searchable.
		matchOnDetail: true,
		activeItem: sessionItems.find(item => item.picked),
		onDidTriggerItemButton: context => {
			resumeSessionId = context.item.id;
			pickCancellation.cancel();
		},
	}, pickCancellation.token);
	pickCancellation.dispose();
	if (resumeSessionId) {
		// The resume command reports its own errors.
		commandService.executeCommand(RESUME_SESSION_COMMAND_ID, resumeSessionId);
		return runtimeSessionService.getSession(resumeSessionId);
	}

	// Handle the user's selection.
	if (result?.id === startNewRuntimeId) {
		// If the user selected "New Console Session...", execute the command to start a new console session.
		const started = await commandService.executeCommand<IStartNewConsoleSessionResult>(
			LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID);
		if (started?.sessionId) {
			return runtimeSessionService.activeSessions.find(session => session.sessionId === started.sessionId);
		}
	} else if (result?.id === changeNotebookSessionId) {
		await commandService.executeCommand(SELECT_KERNEL_ID_POSITRON);
		return undefined;
	} else if (result?.id) {
		const session = runtimeSessionService.activeSessions
			.find(session => session.sessionId === result.id);
		return session;
	}
	return undefined;
};

/**
 * Helper function that applies a newly selected language runtime session as
 * the foreground session: for notebook sessions, focuses the associated
 * editor first; for console sessions, drives focus into the console pane.
 * Shared by the interactive picker path and the agent-supplied sessionId
 * path in SelectSessionAction so both flow through the same logic.
 *
 * Takes already-resolved services (rather than a ServicesAccessor) because
 * callers may invoke this after an `await`, at which point a ServicesAccessor
 * is no longer valid to read from.
 *
 * @param commandService The command service.
 * @param editorService The editor service.
 * @param runtimeSessionService The runtime session service.
 * @param session The session to make the foreground session.
 */
async function applySelectedSession(
	commandService: ICommandService,
	editorService: IEditorService,
	runtimeSessionService: IRuntimeSessionService,
	session: ILanguageRuntimeSession
): Promise<void> {
	const notebookUri = session.metadata.notebookUri;
	if (notebookUri) {
		// For notebook sessions, we want to focus the editor
		// associated with the session's notebook URI when changing
		// the foreground session.
		await editorService.openEditor({ resource: notebookUri });
		runtimeSessionService.foregroundSession = session;
	} else {
		// For console sessions, drive focus into the console pane
		runtimeSessionService.foregroundSession = session;
		commandService.executeCommand('workbench.panel.positronConsole.focus');
	}
}

/**
 * IInterpreterGroup interface.
 */
interface IInterpreterGroup {
	primaryRuntime: ILanguageRuntimeMetadata;
	alternateRuntimes: ILanguageRuntimeMetadata[];
	reasonText: string | undefined;
}

/**
 * Gets the text that says why a runtime is suggested.
 * @param preferred The preferred runtime and the rule that picked it.
 * @returns The reason text, or undefined for the fallback rule.
 */
function getSuggestedReasonText(preferred: IPreferredRuntime): string | undefined {
	switch (preferred.reason) {
		case PreferredRuntimeReason.RunningConsole:
			return localize('positron.languageRuntime.suggestedReason.running', "running");
		case PreferredRuntimeReason.WorkspaceAffiliation:
			return localize('positron.languageRuntime.suggestedReason.workspaceAffiliation', "last used in this workspace");
		case PreferredRuntimeReason.RecentlyStarted:
			return localize('positron.languageRuntime.suggestedReason.recentlyStarted', "started recently");
		case PreferredRuntimeReason.Recommended:
			return preferred.recommendationReason
				?? localize('positron.languageRuntime.suggestedReason.recommended', "recommended");
		case PreferredRuntimeReason.Fallback:
			return undefined;
	}
}

/**
 * The languages the interpreter picker can filter to, with the CSS class that
 * draws each filter button (see languageRuntimeActions.css).
 */
const PICKER_FILTER_LANGUAGES: ReadonlyMap<string, string> = new Map([
	['python', 'positron-picker-filter positron-picker-filter-python'],
	['r', 'positron-picker-filter positron-picker-filter-r'],
]);

/** The languages whose filter button has a logo rule in the shared stylesheet. */
const pickerFilterLogoLanguages = new Set<string>();

/**
 * Creates an IInterpreterGroup array representing the available language runtimes.
 * @param languageRuntimeService The ILanguageRuntimeService.
 * @returns An IInterpreterGroup array representing the available language runtimes.
 */
const createInterpreterGroups = (
	languageRuntimeService: ILanguageRuntimeService,
	runtimeAffiliationService: IRuntimeStartupService,
	order: readonly string[]
) => {
	const preferredRuntimeByLanguageId = new Map<string, IPreferredRuntime>();
	const languageRuntimeGroups = new Map<string, IInterpreterGroup>();
	for (const runtime of languageRuntimeService.registeredRuntimes) {
		const languageId = runtime.languageId;

		// Get the preferred runtime for the language.
		let preferred = preferredRuntimeByLanguageId.get(languageId);
		if (!preferred) {
			preferred = runtimeAffiliationService.getPreferredRuntimeWithReason(languageId);
			if (preferred) {
				preferredRuntimeByLanguageId.set(languageId, preferred);
			}
		}

		// If we didn't find a preferred runtime, skip this one.
		if (!preferred) {
			continue;
		}
		const preferredRuntime = preferred.runtime;

		// Create the language runtime group if it doesn't exist.
		let languageRuntimeGroup = languageRuntimeGroups.get(languageId);
		if (!languageRuntimeGroup) {
			languageRuntimeGroup = { primaryRuntime: preferredRuntime, alternateRuntimes: [], reasonText: getSuggestedReasonText(preferred) };
			languageRuntimeGroups.set(languageId, languageRuntimeGroup);
		}

		// Add the runtime to the alternateRuntimes array if it's not the preferred runtime.
		if (runtime.runtimeId !== preferredRuntime.runtimeId) {
			languageRuntimeGroup.alternateRuntimes.push(runtime);
		}
	}

	// Sort the runtimes by the preferred language order, then by language name.
	return Array.from(languageRuntimeGroups.values()).sort((a, b) =>
		compareLanguages(a.primaryRuntime, b.primaryRuntime, order));
};

/**
 * A picker contribution and the items it returned.
 */
interface IContributionResult {
	contribution: IRuntimePickerContribution;
	items: IRuntimePickerItem[];
}

/**
 * Gets the picker row for a runtime.
 * @param runtime The runtime.
 * @returns The row: its label and gray text, with its path as the detail.
 */
function runtimeRow(runtime: ILanguageRuntimeMetadata): IQuickPickItem {
	return {
		id: runtime.runtimeId,
		label: runtime.picker?.label ?? runtime.runtimeName,
		description: runtime.picker?.description,
		detail: getRuntimeDisplayPath(runtime),
		iconPath: {
			dark: URI.parse(`data:image/svg+xml;base64, ${runtime.base64EncodedIconSvg}`),
		},
		// Marks interpreter rows for languageRuntimeActions.css and the e2e sessions page.
		iconClasses: ['positron-picker-runtime'],
		neverShowWhenFiltered: false
	};
}

/**
 * Gets the picker row id of a contributed item. It includes the contribution's
 * handle, so items from different contributions never share an id.
 */
function contributedItemId(contribution: IRuntimePickerContribution, item: IRuntimePickerItem): string {
	return `${CONTRIBUTED_ITEM_PREFIX}${contribution.handle}_${item.id}`;
}

/**
 * The picker row for a contributed item. A leading `$(icon)` in its label,
 * e.g. '$(add) Create Python Environment', goes in the icon column, aligned
 * with the interpreter logos.
 */
function contributedRow(contribution: IRuntimePickerContribution, item: IRuntimePickerItem): IQuickPickItem {
	const id = contributedItemId(contribution, item);
	const match = /^(?<icon>\$\([^)]+\))\s*(?<label>.*)$/.exec(item.label);
	const icon = match?.groups && ThemeIcon.fromString(match.groups.icon);
	return icon
		? { id, label: match.groups!.label, detail: item.detail, iconClass: `${ThemeIcon.asClassName(icon)} positron-picker-action-icon` }
		: { id, label: item.label, detail: item.detail };
}

/**
 * A language's rows in the Suggested section.
 */
interface ISuggestedLanguage {
	languageId: string;
	languageName: string;
	/** Its contributed items marked suggested, e.g. Create Python Environment. */
	setupRows: IQuickPickItem[];
	/** Its preferred interpreter, with why it is suggested. */
	interpreterRow?: IQuickPickItem;
}

/**
 * Gets the rows of the Suggested section: for each language, in language
 * order, its suggested setup items and then its preferred interpreter.
 * @param groups The interpreter groups shown, one per language.
 * @param contributions The contributed items shown.
 * @param languageOrder The user's language order.
 * @returns The rows, without the section's separator.
 */
function suggestedRows(groups: IInterpreterGroup[], contributions: IContributionResult[], languageOrder: readonly string[]): IQuickPickItem[] {
	const languages = new Map<string, ISuggestedLanguage>();
	for (const { primaryRuntime: runtime, reasonText } of groups) {
		const description = [runtime.picker?.description, reasonText]
			.filter(part => !!part).join(' \u00B7 ') || undefined;
		languages.set(runtime.languageId, {
			languageId: runtime.languageId,
			languageName: runtime.languageName,
			setupRows: [],
			interpreterRow: { ...runtimeRow(runtime), description },
		});
	}
	for (const { contribution, items } of contributions) {
		const { languageId } = contribution;
		for (const item of items.filter(item => item.suggested)) {
			if (!languages.has(languageId)) {
				// A setup item can come without an interpreter (e.g. Install Python with
				// no Python), so its language ID stands in for the language name.
				languages.set(languageId, { languageId, languageName: languageId, setupRows: [] });
			}
			languages.get(languageId)!.setupRows.push(contributedRow(contribution, item));
		}
	}
	return [...languages.values()]
		.sort((a, b) => compareLanguages(a, b, languageOrder))
		.flatMap(({ setupRows, interpreterRow }) => interpreterRow ? [...setupRows, interpreterRow] : setupRows);
}

/** The interpreter picker: a quick pick whose list has separators. */
type InterpreterQuickPick = IQuickPick<IQuickPickItem, { useSeparators: true }>;

/**
 * The language toggles in the picker's search box (Python and R) and the
 * language the user filtered to.
 */
class PickerLanguageFilter {
	/** The language the user filtered to, if any. */
	private _languageId: string | undefined;
	/** The languages that have a toggle, in order. */
	private _languages: { languageId: string; languageName: string; icon?: string }[] = [];
	private readonly _buttonLanguages = new Map<IQuickInputButton, string>();

	/** @param _enabled False when the caller already restricted the picker to one language. */
	constructor(
		private readonly _quickPick: InterpreterQuickPick,
		private readonly _enabled: boolean,
	) { }

	/** Whether the filter lets a language's rows through. */
	shows(languageId: string): boolean {
		return !this._languageId || languageId === this._languageId;
	}

	/**
	 * Shows one toggle per filterable language that has interpreters, in
	 * language order. A lone toggle would hide nothing, so one language gets none.
	 */
	update(groups: IInterpreterGroup[]): void {
		const filterable = this._enabled
			? groups
				.map(({ primaryRuntime: { languageId, languageName, base64EncodedIconSvg } }) => ({ languageId, languageName, icon: base64EncodedIconSvg }))
				.filter(({ languageId }) => PICKER_FILTER_LANGUAGES.has(languageId))
			: [];
		const languages = filterable.length > 1 ? filterable : [];
		// The picker rebuilds on every runtime registration, and assigning
		// buttons re-renders the toggles under the user's mouse and keyboard,
		// so only reassign them when the languages change.
		if (languages.map(l => l.languageId).join() === this._languages.map(l => l.languageId).join()) {
			return;
		}
		this._languages = languages;
		if (this._languageId && !languages.some(language => language.languageId === this._languageId)) {
			this._languageId = undefined;
		}
		this.render();
	}

	/**
	 * Applies a click on a button. Turning a toggle on turns the other off;
	 * turning it off shows every language.
	 * @returns Whether the button was one of the language toggles.
	 */
	toggle(button: IQuickInputButton): boolean {
		const languageId = this._buttonLanguages.get(button);
		if (!languageId) {
			return false;
		}
		this._languageId = this._languageId === languageId ? undefined : languageId;
		this.render();
		return true;
	}

	private render(): void {
		this._buttonLanguages.clear();
		this._quickPick.buttons = this._languages.map(({ languageId, languageName, icon }) => {
			// Draw the button with the same logo as the language's rows.
			if (icon && !pickerFilterLogoLanguages.has(languageId)) {
				createCSSRule(
					`.monaco-custom-toggle.positron-picker-filter-${languageId}`,
					`background-image: ${asCSSUrl(URI.parse(`data:image/svg+xml;base64,${icon}`))}`
				);
				pickerFilterLogoLanguages.add(languageId);
			}
			const button: IQuickInputButton = {
				iconClass: PICKER_FILTER_LANGUAGES.get(languageId),
				tooltip: localize('positron.languageRuntime.filterToLanguage', "Show only {0}", languageName),
				toggle: { checked: languageId === this._languageId },
				location: QuickInputButtonLocation.Input,
				alwaysVisible: true,
			};
			this._buttonLanguages.set(button, languageId);
			return button;
		});
	}
}

/**
 * Keeps the picker's focus on the row the user chose across rebuilds: the row
 * they moved to, or else the caller's current runtime. With neither, the first
 * row is focused, so a suggested item that arrives late gets focus.
 */
class PickerFocus {
	private _chosenId: string | undefined;
	/**
	 * True while setItems runs: assigning items focuses the first row and
	 * fires onDidChangeActive, and that is not the user's choice.
	 */
	private _settingItems = false;

	constructor(
		private readonly _quickPick: InterpreterQuickPick,
		currentRuntimeId: string | undefined,
	) {
		this._chosenId = currentRuntimeId;
	}

	/** Records a focus change the user made. */
	onDidChangeActive(active: readonly IQuickPickItem[]): void {
		// While searching, the quick pick's filtering moves focus on every
		// keystroke; that is not the user's choice either.
		if (!this._settingItems && !this._quickPick.value) {
			this._chosenId = active[0]?.id;
		}
	}

	/** Sets the picker's items, then focuses the chosen row. */
	setItems(items: QuickPickItem[]): void {
		this._settingItems = true;
		try {
			this._quickPick.items = items;
			// While searching, leave focus to the quick pick's own filtering.
			if (!this._quickPick.value) {
				const rows = items.filter((item): item is IQuickPickItem => item.type !== 'separator');
				const row = rows.find(item => item.id === this._chosenId) ?? rows[0];
				if (row) {
					this._quickPick.activeItems = [row];
				}
			}
		} finally {
			this._settingItems = false;
		}
	}
}

/**
 * Helper function that asks the user to select a language runtime from
 * the list of registered language runtimes.
 *
 * This can be used to start a session for a registered language runtime.
 *
 * @param accessor The service accessor.
 * @param options Picker options.
 * @param options.title Title shown in the quickpick header.
 * @param options.languageId Restricts the runtimes shown in the picker
 *   to the provided language id. When omitted all languages are shown.
 * @param options.currentRuntimeId Runtime id to focus when the picker
 *   opens initially. Only applied to the initial list so subsequent
 *   rebuilds don't overwrite the user's keyboard navigation.
 * @returns The selected runtime metadata, or undefined if the user
 *   cancelled.
 */
export const selectNewLanguageRuntime = async (
	accessor: ServicesAccessor,
	options?: {
		title?: string;
		languageId?: string;
		currentRuntimeId?: string;
	}): Promise<ILanguageRuntimeMetadata | undefined> => {
	// Access services.
	const quickInputService = accessor.get(IQuickInputService);
	const runtimeStartupService = accessor.get(IRuntimeStartupService);
	const languageRuntimeService = accessor.get(ILanguageRuntimeService);
	const configurationService = accessor.get(IConfigurationService);

	let contributionResults: IContributionResult[] = [];

	// The contribution and item behind a contributed row's id.
	const findContributedItem = (id: string) => {
		for (const { contribution, items } of contributionResults) {
			const item = items.find(item => contributedItemId(contribution, item) === id);
			if (item) {
				return { contribution, item };
			}
		}
		return undefined;
	};

	// Get contributed items from extensions (e.g., "Install Python via uv").
	// Only show contributed items after discovery is complete.
	const fetchContributedItems = async () => {
		if (languageRuntimeService.startupPhase !== RuntimeStartupPhase.Complete) {
			contributionResults = [];
			return;
		}
		const contributions = languageRuntimeService.getPickerContributions(options?.languageId);
		// Fetch items from all contributions in parallel
		contributionResults = await Promise.all(
			contributions.map(async (contribution) => {
				try {
					const items = await contribution.getItems();
					return { contribution, items };
				} catch (error) {
					// Log but don't fail if a contribution errors
					console.error(`Failed to get picker items from contribution: ${error}`);
					return { contribution, items: [] };
				}
			})
		);
	};

	// Groups runtimes by language. Re-evaluated once per rebuild so newly
	// registered runtimes show up. Restricted to options.languageId when set.
	const getInterpreterGroups = () =>
		createInterpreterGroups(languageRuntimeService, runtimeStartupService, getLanguageOrder(configurationService))
			.filter(group => !options?.languageId || group.primaryRuntime.languageId === options.languageId);


	const buildItems = (groups: IInterpreterGroup[], languageFilter: PickerLanguageFilter): QuickPickItem[] => {
		const items: QuickPickItem[] = [];

		// What the language filter leaves: every language, or just the filtered one.
		const interpreterGroups = groups.filter(group => languageFilter.shows(group.primaryRuntime.languageId));
		const shownContributions = contributionResults.filter(({ contribution }) => languageFilter.shows(contribution.languageId));

		// First, Suggested: each language's suggested setup items and preferred interpreter.
		const suggested = suggestedRows(interpreterGroups, shownContributions, getLanguageOrder(configurationService));
		if (suggested.length > 0) {
			items.push(
				{ type: 'separator', label: localize('positron.languageRuntime.suggestedRuntimes', 'Suggested') },
				...suggested,
			);
		}

		// Then each language's other interpreters, under their picker groups.
		interpreterGroups.forEach(group => {
			// Group runtimes by picker group, or by environment type when the
			// runtime does not describe its picker group.
			const runtimesByEnvType = new Map<string, ILanguageRuntimeMetadata[]>();
			const envTypeOrder = new Map<string, number>();
			group.alternateRuntimes.forEach(runtime => {
				const envType = runtime.picker?.group ?? `${runtime.runtimeSource}`;
				if (!runtimesByEnvType.has(envType)) {
					runtimesByEnvType.set(envType, []);
				}
				runtimesByEnvType.get(envType)!.push(runtime);

				const order = runtime.picker?.groupOrder ?? runtime.runtimeSourceOrder ?? Number.MAX_SAFE_INTEGER;
				envTypeOrder.set(envType, Math.min(envTypeOrder.get(envType) ?? order, order));
			});

			// Sort by the rank the extension gave each source, so e.g. system Pythons
			// come last. Registration order is discovery order, which varies run to run.
			// Unranked sources keep their registration order, after the ranked ones.
			const envTypes = Array.from(runtimesByEnvType.keys())
				.sort((a, b) => envTypeOrder.get(a)! - envTypeOrder.get(b)!);

			envTypes.forEach(envType => {
				items.push({ type: 'separator', label: envType });
				const runtimes = runtimesByEnvType.get(envType)!;
				// A group holding any picker runtime uses the picker comparator.
				const compare = runtimes.some(runtime => runtime.picker)
					? comparePickerRuntimes
					: compareLegacyRuntimes;
				runtimes.sort(compare).forEach(runtime => items.push(runtimeRow(runtime)));
			});
		});

		// Last, the contributed items not already in Suggested.
		// TODO: group these by language too.
		for (const { contribution, items: contribItems } of shownContributions) {
			for (const item of contribItems) {
				if (item.suggested) {
					continue;
				}
				// The divider stays; its label would only repeat the row's own title.
				if (item.separatorLabel) {
					items.push({ type: 'separator' });
				}
				items.push(contributedRow(contribution, item));
			}
		}

		return items;
	};

	const disposables = new DisposableStore();
	const quickPick = disposables.add(quickInputService.createQuickPick<IQuickPickItem>({ useSeparators: true }));
	quickPick.title = options?.title || localize('positron.languageRuntime.startSession', 'Start New Interpreter Session');
	quickPick.canSelectMany = false;
	// Each row's detail is its interpreter path; make it searchable.
	quickPick.matchOnDetail = true;
	// The gray text carries the tool and environment name; make it searchable.
	quickPick.matchOnDescription = true;
	// Searching only hides rows. Sorting matches by label would let the shortest
	// label win a tie and pull rows away from their group headers.
	quickPick.sortByLabel = false;

	// Reflect discovery state in the picker: a busy spinner while runtimes are
	// still being discovered, and an explanatory placeholder for an empty list.
	// Phase is read from ILanguageRuntimeService -- the same service the rebuild
	// subscription below uses.
	const updateDiscoveryProgress = () => {
		const discovering = languageRuntimeService.startupPhase !== RuntimeStartupPhase.Complete;
		quickPick.busy = discovering;
		if (discovering) {
			quickPick.placeholder = localize('positron.languageRuntime.discoveringInterpreters', "Discovering interpreters...");
		} else if (!quickPick.items.some(item => item.type !== 'separator')) {
			quickPick.placeholder = localize('positron.languageRuntime.noInterpretersFound', "No interpreters found");
		} else {
			quickPick.placeholder = undefined;
		}
	};

	const languageFilter = new PickerLanguageFilter(quickPick, !options?.languageId);
	const pickerFocus = new PickerFocus(quickPick, options?.currentRuntimeId);
	disposables.add(quickPick.onDidChangeActive(active => pickerFocus.onDidChangeActive(active)));

	const rebuildItems = () => {
		const groups = getInterpreterGroups();
		languageFilter.update(groups);
		pickerFocus.setItems(buildItems(groups, languageFilter));
		updateDiscoveryProgress();
	};

	disposables.add(quickPick.onDidTriggerButton(button => {
		if (languageFilter.toggle(button)) {
			rebuildItems();
			// Clicking a toggle leaves focus on it; put it back so typing still searches.
			quickPick.focusOnInput();
		}
	}));

	// Also sets the busy/placeholder state for the phase the picker opened in.
	rebuildItems();

	// Rebuild when a new runtime registers - covers late initial discovery
	// and post-startup rediscovery.
	disposables.add(languageRuntimeService.onDidRegisterRuntime(() => {
		rebuildItems();
	}));

	// Rebuild when a runtime is unregistered - covers de-duplication collapsing
	// a symlink alias or a deleted interpreter while the picker is open.
	disposables.add(languageRuntimeService.onDidUnregisterRuntime(() => {
		rebuildItems();
	}));

	// If startup completes while the picker is open, re-fetch contributions
	// (which we previously skipped) and rebuild.
	disposables.add(languageRuntimeService.onDidChangeRuntimeStartupPhase(async phase => {
		if (phase === RuntimeStartupPhase.Complete) {
			// Discovery finished: pick up contributions we skipped, rebuild (which
			// also clears the spinner via updateDiscoveryProgress), and we're done.
			await fetchContributedItems();
			rebuildItems();
		} else {
			// Any other transition (e.g. into Discovering): refresh the spinner /
			// placeholder.
			updateDiscoveryProgress();
		}
	}));

	return new Promise<ILanguageRuntimeMetadata | undefined>(resolve => {
		let accepted: IQuickPickItem | undefined;

		disposables.add(quickPick.onDidAccept(() => {
			const selected = quickPick.activeItems[0];
			if (!selected) {
				return;
			}
			accepted = selected;
			quickPick.hide();
		}));

		disposables.add(quickPick.onDidHide(async () => {
			const selectedRuntime = accepted;
			disposables.dispose();

			if (!selectedRuntime?.id) {
				resolve(undefined);
				return;
			}

			// Handle contributed items
			if (selectedRuntime.id.startsWith(CONTRIBUTED_ITEM_PREFIX)) {
				const contributed = findContributedItem(selectedRuntime.id);
				if (!contributed) {
					resolve(undefined);
					return;
				}
				try {
					const runtimeId = await contributed.contribution.onSelect(contributed.item.id);
					if (runtimeId) {
						// Use quiet mode to suppress notifications since the picker
						// contribution already handled registration.
						await runtimeStartupService.rediscoverAllRuntimes(/* quiet */ true);
						resolve(languageRuntimeService.getRegisteredRuntime(runtimeId));
						return;
					}
				} catch (error) {
					console.error(`Failed to handle contributed item selection: ${error}`);
				}
				resolve(undefined);
				return;
			}

			resolve(languageRuntimeService.getRegisteredRuntime(selectedRuntime.id));
		}));

		quickPick.show();

		// Fold in contributed items after show() rather than awaiting them first:
		// getItems() is an extension-host RPC that can hang for seconds right after
		// a window reload, which would leave the picker invisible until it resolves.
		// When startup isn't Complete yet, the onDidChangeRuntimeStartupPhase
		// handler above does the fetch instead.
		if (languageRuntimeService.startupPhase === RuntimeStartupPhase.Complete) {
			fetchContributedItems().then(() => {
				// Skip if the user dismissed the picker while the fetch was pending.
				if (!disposables.isDisposed) {
					rebuildItems();
				}
			});
		}
	});
};

/**
 * Helper function to rename a session.
 *
 * @param accessor The service accessor.
 * @param sessionId The ID of the session to rename.
 */
const renameLanguageRuntimeSession = async (
	sessionService: IRuntimeSessionService,
	notificationService: INotificationService,
	quickInputService: IQuickInputService,
	sessionId: string
) => {
	// Prompt the user to enter the new session name.
	const sessionName = await quickInputService.input({
		value: '',
		placeHolder: '',
		prompt: localize('positron.languageRuntime.renameSession.prompt', "Enter the new session name"),
	});

	// Validate the new session name
	const newSessionName = sessionName?.trim();
	if (!newSessionName?.trim()) {
		return;
	}

	// Attempt to rename the session.
	try {
		sessionService.updateSessionName(sessionId, newSessionName);
	} catch (error) {
		notificationService.error(
			localize('positron.languageRuntime.renameSession.error',
				"Failed to rename session {0}: {1}",
				sessionId,
				error
			)
		);
	}
};

/**
 * Action that allows the user to create a new console session based off the current active console session.
 * This utilizes the runtime data from the current session to create a new session.
 */
export class DuplicateActiveConsoleSessionAction extends Action2 {
	constructor() {
		super({
			icon: Codicon.plus,
			id: LANGUAGE_RUNTIME_DUPLICATE_ACTIVE_CONSOLE_SESSION_ID,
			title: localize2('positron.languageRuntime.duplicateActiveConsoleSession.title', 'Duplicate Active Console Session'),
			category,
			f1: true,
			menu: [{
				group: 'navigation',
				id: MenuId.ViewTitle,
				order: 1,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('view', POSITRON_CONSOLE_VIEW_ID),
					ContextKeyExpr.greater(PositronConsoleInstanceCountContext.key, 0)
				),
			}],
		});
	}

	async run(accessor: ServicesAccessor) {
		// Access services
		const commandService = accessor.get(ICommandService);
		const runtimeSessionService = accessor.get(IRuntimeSessionService);

		// Get the current foreground session.
		const currentSession = runtimeSessionService.foregroundSession;
		if (!currentSession) {
			return;
		}

		// Drive focus into the Positron console.
		commandService.executeCommand('workbench.panel.positronConsole.focus');

		// Start a new console session using the current session's runtime
		// information. When the current session is itself a console session,
		// this duplicates it. When it's a non-console session (e.g. a notebook
		// console), this starts a fresh console session in the same environment
		// rather than treating it as an error.
		//
		// In both cases, the new session uses the runtime's default name
		// rather than the current session's name. The current session can
		// have a special name (e.g. "Shiny" for a Shiny app console) that
		// does not apply to the new session.
		if (currentSession.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
			await runtimeSessionService.startNewRuntimeSession(
				currentSession.runtimeMetadata.runtimeId,
				currentSession.runtimeMetadata.runtimeName,
				LanguageRuntimeSessionMode.Console,
				undefined,
				{ id: SessionStartReasonId.DuplicatedConsoleSession },
				RuntimeStartMode.Starting,
				true
			);
		} else {
			await runtimeSessionService.startNewRuntimeSession(
				currentSession.runtimeMetadata.runtimeId,
				currentSession.runtimeMetadata.runtimeName,
				LanguageRuntimeSessionMode.Console,
				undefined,
				{ id: SessionStartReasonId.DuplicatedNotebookSession },
				RuntimeStartMode.Starting,
				true
			);
		}
	}
}

/**
 * Action that allows the user to create a new console session from a list of registered runtimes.
 */
export class StartNewConsoleSessionAction extends Action2 {
	/**
	 * Constructor.
	 */
	constructor() {
		super({
			icon: Codicon.plus,
			id: LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID,
			title: localize2('positron.languageRuntime.startConsoleSession', 'Start New Console Session'),
			category,
			f1: true,
			menu: [{
				group: 'navigation',
				id: MenuId.ViewTitle,
				order: 1,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals('view', POSITRON_CONSOLE_VIEW_ID),
					ContextKeyExpr.equals(PositronConsoleInstanceCountContext.key, 0)
				),
			}],
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Slash,
				mac: { primary: KeyMod.WinCtrl | KeyMod.Shift | KeyCode.Slash },
				weight: KeybindingWeight.WorkbenchContrib
			},
			metadata: {
				description: localize('positron.languageRuntime.startNewConsoleSession.description', "Start a new console session for a language runtime."),
			},
		});
	}

	run(accessor: ServicesAccessor, runtimeId?: string): Promise<IStartNewConsoleSessionResult> {
		return startNewConsoleSession(accessor, runtimeId, 'user', true);
	}
}

/**
 * Start a new console session for a runtime, prompting for one when no runtime
 * id is supplied. The session takes the foreground.
 * @param runtimeId The runtime to start.
 * @param owner Who the session belongs to.
 * @param focus Whether to move keyboard focus to the console.
 */
export async function startNewConsoleSession(
	accessor: ServicesAccessor,
	runtimeId: string | undefined,
	owner: RuntimeSessionOwner,
	focus: boolean,
): Promise<IStartNewConsoleSessionResult> {
	// Access services.
	const commandService = accessor.get(ICommandService);
	const runtimeSessionService = accessor.get(IRuntimeSessionService);

	// Only treat a non-empty string as a supplied id: menu callers can
	// forward a context object as the first argument.
	const suppliedRuntimeId = typeof runtimeId === 'string' && runtimeId.length > 0 ? runtimeId : undefined;
	let selectedRuntime: ILanguageRuntimeMetadata | undefined;
	if (suppliedRuntimeId) {
		// A runtime id was supplied (e.g. by an agent): resolve it
		// directly and skip the picker. An id that resolves to nothing is a
		// caller error, so throw rather than falling back to the picker,
		// which would leave a programmatic caller waiting on the user.
		const languageRuntimeService = accessor.get(ILanguageRuntimeService);
		selectedRuntime = languageRuntimeService.getRegisteredRuntime(suppliedRuntimeId);
		if (!selectedRuntime) {
			throw new Error(localize('positron.languageRuntime.startConsoleSession.unknownRuntime',
				"No registered runtime with id '{0}'.", suppliedRuntimeId));
		}
	} else {
		// Prompt the user to select a runtime to start
		selectedRuntime = await selectNewLanguageRuntime(
			accessor,
			{ title: localize('positron.languageRuntime.startConsoleSession', 'Start New Console Session') }
		);
	}

	// The user dismissed the picker without choosing a runtime.
	if (!selectedRuntime?.runtimeId) {
		return {
			started: false,
			message: localize('positron.languageRuntime.startConsoleSession.noRuntimeSelected',
				"No runtime was selected, so no console session was started."),
		};
	}

	if (focus) {
		commandService.executeCommand('workbench.panel.positronConsole.focus');
	}

	const startReasonId = owner === 'agent' ? SessionStartReasonId.ExtensionStartedAgentSession :
		suppliedRuntimeId ? SessionStartReasonId.NewConsoleCommand : SessionStartReasonId.UserSelectedRuntime;
	const sessionId = await runtimeSessionService.startNewRuntimeSession(
		selectedRuntime.runtimeId,
		selectedRuntime.runtimeName,
		LanguageRuntimeSessionMode.Console,
		undefined,
		{ id: startReasonId },
		RuntimeStartMode.Starting,
		true,
		{ userSelected: !suppliedRuntimeId && owner === 'user', owner }
	);
	return { started: true, sessionId };
}

/**
 * Start an agent-owned console session for a runtime. Started by the user,
 * it takes the foreground like any session they start; only its owner differs.
 * @returns The new session's id.
 */
export function startNewAgentSession(
	runtimeSessionService: IRuntimeSessionService,
	runtime: ILanguageRuntimeMetadata,
): Promise<string> {
	return runtimeSessionService.startNewRuntimeSession(
		runtime.runtimeId,
		runtime.runtimeName,
		LanguageRuntimeSessionMode.Console,
		undefined,
		{ id: SessionStartReasonId.UserStartedAgentSession },
		RuntimeStartMode.Starting,
		true,
		{ userSelected: true, owner: 'agent' }
	);
}

/**
 * Action that lets the user pick a runtime and start it as an agent-owned
 * console session.
 */
export class StartNewAgentSessionAction extends Action2 {
	constructor() {
		super({
			id: LANGUAGE_RUNTIME_START_NEW_AGENT_SESSION_ID,
			title: localize2('positron.languageRuntime.startNewAgentSession', 'Start Agent Console Session...'),
			category,
			f1: true,
			precondition: ContextKeyExpr.and(
				ContextKeyExpr.has(`config.${AI_ENABLED_KEY}`),
				ContextKeyExpr.has(`config.${AGENT_SESSIONS_ENABLED_KEY}`),
			),
		});
	}

	async run(accessor: ServicesAccessor): Promise<string | undefined> {
		const runtimeSessionService = accessor.get(IRuntimeSessionService);

		// Prompt for a runtime, focusing the foreground session's runtime.
		const runtime = await selectNewLanguageRuntime(accessor, {
			title: localize('positron.languageRuntime.startNewAgentSession.quickPickTitle', 'Start Agent Console Session'),
			currentRuntimeId: runtimeSessionService.foregroundSession?.runtimeMetadata.runtimeId,
		});
		if (!runtime) {
			return undefined;
		}

		return startNewAgentSession(runtimeSessionService, runtime);
	}
}

/**
 * Action that rediscovers all installed interpreters.
 */
export class DiscoverAllRuntimesAction extends Action2 {
	constructor() {
		super({
			id: LANGUAGE_RUNTIME_DISCOVER_RUNTIMES_ID,
			title: localize2('workbench.action.language.runtime.discoverAllRuntimes', "Discover All Interpreters"),
			f1: true,
			category,
			metadata: {
				description: localize('positron.languageRuntime.discoverAllRuntimes.description', "Rediscover all installed interpreters so newly installed environments become available."),
				agentCompatible: true,
				readOnly: true,
			},
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const runtimeStartupService = accessor.get(IRuntimeStartupService);

		// Wait for discovery to finish, so a caller that lists interpreters
		// next (such as an agent) sees the newly discovered ones.
		await runtimeStartupService.rediscoverAllRuntimes();
	}
}

/**
 * Action that allows the user to change the foreground session.
 */
export class SelectSessionAction extends Action2 {
	/**
	 * Constructor.
	 */
	constructor() {
		super({
			id: LANGUAGE_RUNTIME_SELECT_SESSION_ID,
			title: localize2('positron.languageRuntime.selectSession.commandTitle', 'Select Session'),
			f1: true,
			category,
			metadata: {
				description: localize('positron.languageRuntime.selectSession.description', "Select the session to make active."),
				agentCompatible: true,
				readOnly: true,
				args: [
					{
						name: 'sessionId',
						description: 'Id of the session to make active. Always supply this when running the command programmatically: with no id the command opens a session picker and waits for the user to choose one.',
						schema: { type: 'string' },
					},
				],
				returns: 'An object with selected, sessionId, and message. selected is true when the foreground session changed, with sessionId identifying it; when selected is false, message explains why (the user dismissed the session picker).',
			},
		});
	}

	async run(accessor: ServicesAccessor, sessionId?: string): Promise<ISelectSessionResult> {
		// Access services up front: the accessor is only valid synchronously,
		// and selectLanguageRuntimeSession below awaits.
		const commandService = accessor.get(ICommandService);
		const editorService = accessor.get(IEditorService);
		const runtimeSessionService = accessor.get(IRuntimeSessionService);

		// Only treat a non-empty string as a supplied id: menu callers can
		// forward a context object as the first argument.
		const suppliedSessionId = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined;
		let newActiveSession: ILanguageRuntimeSession | undefined;
		if (suppliedSessionId) {
			// A session id was supplied (e.g. by an agent): resolve it directly
			// and skip the picker. An id that names no session, or one that has
			// exited, is a caller error, so throw rather than falling back to
			// the picker, which would leave a programmatic caller waiting on the
			// user.
			newActiveSession = runtimeSessionService.getSession(suppliedSessionId);
			if (!newActiveSession) {
				throw new Error(localize('positron.languageRuntime.selectSession.unknownSession',
					"No active session with id '{0}'.", suppliedSessionId));
			}
			// The picker leaves exited sessions out, so they can't be selected
			// by id either.
			if (!isActiveSessionState(newActiveSession) &&
				newActiveSession.getRuntimeState() !== RuntimeState.Suspended) {
				throw new Error(localize('positron.languageRuntime.selectSession.exitedSession',
					"Session '{0}' has exited and cannot be made the active session.", suppliedSessionId));
			}
		} else {
			// Prompt the user to select a runtime to use.
			newActiveSession = await selectLanguageRuntimeSession(accessor,
				{
					allowStartSession: true,
					includeSuspendedSessions: true,
					title: localize('positron.languageRuntime.changeForegroundSession.quickPickTitle', 'Running Interpreter Sessions')
				}
			);
		}

		// The user dismissed the picker without choosing a session.
		if (!newActiveSession) {
			return {
				selected: false,
				message: localize('positron.languageRuntime.selectSession.noSessionSelected',
					"No session was selected, so the active session is unchanged."),
			};
		}

		await applySelectedSession(commandService, editorService, runtimeSessionService, newActiveSession);
		return { selected: true, sessionId: newActiveSession.sessionId };
	}
}

/**
 * Action that allows the user to rename a session. Without a session ID, the user picks the
 * session to rename.
 */
export class RenameSessionAction extends Action2 {
	constructor() {
		super({
			id: LANGUAGE_RUNTIME_RENAME_SESSION_ID,
			title: localize2('positron.languageRuntime.renameSession', "Rename Interpreter Session"),
			category,
			f1: true,
			metadata: {
				description: localize('positron.languageRuntime.renameSession.description', "Rename a console session. Notebook sessions are named after their notebook and can't be renamed."),
				args: [{
					name: 'sessionId',
					description: 'The ID of the session to rename. When omitted, the user picks the session.',
					isOptional: true,
					schema: { type: 'string' },
				}],
			},
		});
	}

	/**
	 * Renames a session
	 *
	 * @param accessor The service accessor
	 * @param sessionId The ID of the session to rename, if known
	 * @returns A promise that resolves when the session has been renamed
	 */
	async run(accessor: ServicesAccessor, sessionId?: unknown) {
		const sessionService = accessor.get(IRuntimeSessionService);
		const notificationService = accessor.get(INotificationService);
		const quickInputService = accessor.get(IQuickInputService);

		// Use the given session, or prompt the user to select the session they want to rename.
		const session = typeof sessionId === 'string' ?
			sessionService.getSession(sessionId) :
			await selectLanguageRuntimeSession(
				accessor, {
				includeNotebookSessions: false,
				title: localize('positron.languageRuntime.selectSessionToRename', 'Select Session To Rename'),
			});
		if (!session || session.metadata.sessionMode !== LanguageRuntimeSessionMode.Console) {
			return;
		}

		await renameLanguageRuntimeSession(
			sessionService,
			notificationService,
			quickInputService,
			session.sessionId
		);
	}
}

/**
 * Action that allows the user to rename the foreground session.
 *
 * Note: This is a convenience action that is used to allow the user to rename
 * the currently active session without having to select it via the UI.
 */
export class RenameActiveSessionAction extends Action2 {
	constructor() {
		super({
			id: LANGUAGE_RUNTIME_RENAME_ACTIVE_SESSION_ID,
			title: localize2('positron.languageRuntime.renameActiveSession', "Rename Active Interpreter Session"),
			category,
			f1: true,
			keybinding: {
				primary: KeyCode.Enter,
				when: PositronConsoleTabFocused,
				weight: KeybindingWeight.WorkbenchContrib
			}
		});
	}

	/**
	 * Renames the currently active session by running the Rename Interpreter Session command
	 * with its ID.
	 *
	 * @param accessor The service accessor
	 * @returns A promise that resolves when the session has been renamed
	 */
	async run(accessor: ServicesAccessor) {
		const session = accessor.get(IRuntimeSessionService).foregroundSession;
		if (!session) {
			return;
		}
		await accessor.get(ICommandService).executeCommand(LANGUAGE_RUNTIME_RENAME_SESSION_ID, session.sessionId);
	}
}

export function registerLanguageRuntimeActions() {
	/**
	 * Helper function to register a language runtime action.
	 * @param id The ID of the language runtime action.
	 * @param title The title of the language runtime action.
	 * @param action The action function to run.
	 * @param keybinding The keybinding for the action (optional)
	 */
	const registerLanguageRuntimeAction = (
		id: string,
		title: ILocalizedString,
		action: (accessor: ServicesAccessor) => Promise<void>,
		keybinding: Omit<IKeybindingRule, 'id'>[] | undefined = undefined,
		metadata: ICommandMetadata | undefined = undefined): void => {
		registerAction2(class extends Action2 {
			// Constructor.
			constructor() {
				super({
					id,
					title,
					f1: true,
					category,
					keybinding,
					metadata,
				});
			}

			/**
			 * Runs the action.
			 * @param accessor The service accessor.
			 */
			async run(accessor: ServicesAccessor) {
				await action(accessor);
			}
		});
	};

	/**
	 * Action used to select a registered language runtime (aka interpreter).
	 *
	 * NOTE: This is a convenience action that is used by the legacy notebook service
	 */
	registerAction2(class PickInterpreterAction extends Action2 {
		constructor() {
			super({
				id: LANGUAGE_RUNTIME_SELECT_LEGACY_NOTEBOOK_RUNTIME_ID,
				title: localize2('positron.command.selectInterpreter', "Select Interpreter"),
				f1: false,
				category,
			});
		}

		async run(accessor: ServicesAccessor) {
			const languageRuntime = await selectNewLanguageRuntime(accessor);
			return languageRuntime?.runtimeId;
		}
	});

	/**
	 * Action that allows the user to remove a runtime from the list of offiliated runtimes.
	 */
	registerLanguageRuntimeAction(
		'workbench.action.languageRuntime.clearAffiliatedRuntime',
		localize2('positron.languageRuntime.clearSavedInterpreter', 'Clear Saved Interpreter'),
		async accessor => {
			const runtimeSessionService = accessor.get(IRuntimeStartupService);
			const quickInputService = accessor.get(IQuickInputService);
			const notificationService = accessor.get(INotificationService);

			// Build the language runtime quick pick items.
			const runtimes = runtimeSessionService.getAffiliatedRuntimes();
			const runtimeQuickPickItems = runtimes.map<LanguageRuntimeQuickPickItem>(runtime => ({
				id: runtime.runtimeId,
				label: `${runtime.languageName}: ${runtime.runtimeName}`,
				description: getRuntimeDisplayPath(runtime),
				runtime
			} satisfies LanguageRuntimeQuickPickItem));

			if (runtimeQuickPickItems.length === 0) {
				notificationService.info(localize('noInterpretersSaved', 'No interpreters are currently saved in this workspace.'));
				return;
			}

			// Prompt the user to select a language runtime.
			const quickPickItem = await quickInputService
				.pick<LanguageRuntimeQuickPickItem>(runtimeQuickPickItems, {
					canPickMany: false,
					placeHolder: localize('selectInterpreterToClear', 'Select interpreter to clear')
				});

			// User didn't select a runtime.
			if (!quickPickItem) {
				return;
			}

			// Clear the selected interpreter.
			runtimeSessionService.clearAffiliatedRuntime(quickPickItem.runtime.languageId);
			notificationService.info(localize('interpreterCleared', 'The {0} interpreter has been cleared from this workspace.', quickPickItem.runtime.runtimeName));
		});

	registerAction2(SelectSessionAction);

	registerAction2(StartNewConsoleSessionAction);

	registerAction2(StartNewAgentSessionAction);

	// The agent's counterpart to the start new console session command. The session is
	// agent-owned while agent sessions are enabled.
	CommandsRegistry.registerCommand({
		id: LANGUAGE_RUNTIME_START_NEW_AGENT_CONSOLE_SESSION_ID,
		handler: (accessor, runtimeId?: string) => {
			const configurationService = accessor.get(IConfigurationService);
			const agentOwned = configurationService.getValue<boolean>(AI_ENABLED_KEY) === true &&
				configurationService.getValue<boolean>(AGENT_SESSIONS_ENABLED_KEY) === true;
			return startNewConsoleSession(accessor, runtimeId, agentOwned ? 'agent' : 'user', false);
		},
		metadata: {
			description: localize('positron.languageRuntime.startNewAgentConsoleSession.description', "Start a new console session for a language runtime."),
			agentCompatible: true,
			args: [
				{
					name: 'runtimeId',
					description: 'Runtime id to start a console session for. Always supply this: with no id the command opens a runtime picker and waits for the user to choose one.',
					schema: { type: 'string' },
				},
			],
			returns: 'An object with started, sessionId, and message. started is true when a console session was started, with sessionId identifying it; when started is false, message explains why (the user dismissed the runtime picker).',
		},
	});

	registerAction2(RenameSessionAction);
	registerAction2(RenameActiveSessionAction);

	/**
	 * Action that allows the user to restart an active session.
	 */
	registerLanguageRuntimeAction(
		LANGUAGE_RUNTIME_RESTART_ACTIVE_SESSION_ID,
		localize2('positron.languageRuntime.restartActiveInterpreterSession', 'Restart Active Interpreter Session'),
		async accessor => {
			const sessionService = accessor.get(IRuntimeSessionService);

			// Get the active session
			const session = sessionService.foregroundSession;
			if (!session) {
				return;
			}

			// Restart the session
			sessionService.restartSession(session.sessionId,
				`'Restart Active Interpreter Session' command invoked`);

		},
		[
			{
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Numpad0,
				secondary: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.F10]
			},
			{
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Digit0
			},
		],
		{
			description: localize('positron.languageRuntime.restartActiveInterpreterSession.description', "Restart the active interpreter runtime session."),
			agentCompatible: true,
		}
	);

	/**
	 * Action that allows the user to interrupt the active session.
	 */
	registerLanguageRuntimeAction(
		'workbench.action.languageRuntime.interrupt',
		localize2('positron.languageRuntime.interruptActiveInterpreterSession', 'Interrupt Active Interpreter Session'),
		async accessor => {
			const sessionService = accessor.get(IRuntimeSessionService);

			// Get the active session
			const session = sessionService.foregroundSession;
			if (!session) {
				return;
			}

			session.interrupt();
		},
		undefined,
		{
			description: localize('positron.languageRuntime.interruptActiveInterpreterSession.description', "Interrupt the active interpreter runtime session (e.g. stop a running computation)."),
			agentCompatible: true,
		});

	/**
	 * Action that allows the user to force-quit the active session.
	 */
	registerLanguageRuntimeAction(
		'workbench.action.languageRuntime.forceQuit',
		localize2('positron.languageRuntime.forceQuitActiveInterpreterSession', 'Force Quit Active Interpreter Session'),
		async accessor => {
			const sessionService = accessor.get(IRuntimeSessionService);

			// Get the active session
			const session = sessionService.foregroundSession;
			if (!session) {
				return;
			}

			session.forceQuit();
		});

	/**
	 * Action that allows the user to show the output channel for the active session.
	 */
	registerLanguageRuntimeAction(
		'workbench.action.languageRuntime.showOutput',
		localize2('positron.languageRuntime.showActiveInterpreterSessionOutput', 'Show Active Interpreter Session Output'),
		async accessor => {
			const sessionService = accessor.get(IRuntimeSessionService);

			// Get the active session
			const session = sessionService.foregroundSession;
			if (!session) {
				return;
			}

			session.showOutput();
		});

	/**
	 * Action that allows the user to show the profile report for an active session.
	 */
	registerLanguageRuntimeAction(
		'workbench.action.languageRuntime.showProfile',
		localize2('positron.languageRuntime.showActiveInterpreterSessionProfileReport', 'Show Active Interpreter Session Profile Report'),
		async accessor => {
			const sessionService = accessor.get(IRuntimeSessionService);

			// Get the active session
			const session = sessionService.foregroundSession;
			if (!session) {
				return;
			}

			session.showProfile();
		});

	registerAction2(class ExecuteCodeInConsoleAction extends Action2 {

		constructor() {
			super({
				id: 'workbench.action.language.runtime.openClient',
				title: localize2('positron.command.openClient', "Create Runtime Client Widget"),
				f1: false,
				category
			});
		}

		async run(accessor: ServicesAccessor) {
			// Access services.
			const quickInputService = accessor.get(IQuickInputService);

			// Prompt the user to select a session
			const session = await selectLanguageRuntimeSession(accessor);
			if (!session) {
				return;
			}

			// Prompt the user to select the runtime client type.
			const selection = await quickInputService.pick<RuntimeClientTypeQuickPickItem>(
				[
					{
						id: generateUuid(),
						label: 'Environment Pane',
						runtimeClientType: RuntimeClientType.Variables,
					}
				],
				{
					canPickMany: false,
					placeHolder: `Select runtime client for ${session.runtimeMetadata.runtimeName}`
				}
			);

			// If the user selected a runtime client type, create the client for it.
			if (selection) {
				session.createClient(selection.runtimeClientType, null);
			}
		}
	});

	registerAction2(class ExecuteCodeInConsoleAction extends Action2 {

		constructor() {
			super({
				id: 'workbench.action.language.runtime.closeClient',
				title: localize2('positron.command.closeClient', "Close Runtime Client Widget"),
				f1: false,
				category
			});
		}

		async run(accessor: ServicesAccessor) {
			const quickInputService = accessor.get(IQuickInputService);

			// Prompt the user to select a session
			const session = await selectLanguageRuntimeSession(accessor);
			if (!session) {
				return;
			}

			// Get the runtime client instances for the session.
			const runtimeClientInstances = await session.listClients();
			if (!runtimeClientInstances.length) {
				alert('No clients are currently started.');
				return;
			}

			// Create runtime client instance quick pick items.
			const runtimeClientInstanceQuickPickItems = runtimeClientInstances.map<RuntimeClientInstanceQuickPickItem>(runtimeClientInstance => ({
				id: generateUuid(),
				label: runtimeClientInstance.getClientType(),
				runtimeClientInstance,
			} satisfies RuntimeClientInstanceQuickPickItem));

			// Prompt the user to select a runtime client instance.
			const selection = await quickInputService.pick<RuntimeClientInstanceQuickPickItem>(runtimeClientInstanceQuickPickItems, {
				canPickMany: false,
				placeHolder: localize('Client Close Selection Placeholder', 'Close Client for {0}', session.runtimeMetadata.runtimeName)
			});

			// If the user selected a runtime client instance, dispose it.
			if (selection) {
				selection.runtimeClientInstance.dispose();
			}
		}
	});

	registerAction2(DiscoverAllRuntimesAction);

	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: LANGUAGE_RUNTIME_GET_REGISTERED_RUNTIMES_ID,
				title: localize2('workbench.action.language.runtime.getRegisteredRuntimes', "Get Registered Interpreters"),
				category,
				metadata: {
					description: localize('positron.languageRuntime.getRegisteredRuntimes.description', "List the interpreters registered with Positron, across all languages. Use before creating an environment or starting a session to see what is already available."),
					agentCompatible: true,
					readOnly: true,
					args: [
						{
							name: 'languageId',
							isOptional: true,
							description: 'Restrict the results to a single language, e.g. "python" or "r". Omit to return interpreters for every language.',
							schema: { type: 'string' },
						},
					],
					returns: 'An array of registered interpreters. Each entry has runtimeId, languageId, languageName, languageVersion, runtimeName, runtimeShortName, runtimeVersion, runtimeSource (e.g. System, Pyenv, Conda), runtimePath, startupBehavior, extensionId, and affiliated (true for the interpreter this workspace uses for its language). An empty array means no interpreter of the requested language is registered.',
				},
			});
		}

		async run(accessor: ServicesAccessor, languageId?: string): Promise<IRegisteredRuntimeSummary[]> {
			const languageRuntimeService = accessor.get(ILanguageRuntimeService);
			const runtimeStartupService = accessor.get(IRuntimeStartupService);
			const filter = typeof languageId === 'string' && languageId.length > 0 ? languageId : undefined;
			const affiliatedIds = new Set(runtimeStartupService.getAffiliatedRuntimes().map(runtime => runtime.runtimeId));
			return languageRuntimeService.registeredRuntimes
				.filter(runtime => !filter || runtime.languageId === filter)
				.map(runtime => summarizeRegisteredRuntime(runtime, affiliatedIds.has(runtime.runtimeId)));
		}
	});

	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: LANGUAGE_RUNTIME_REGISTER_RUNTIME_FROM_PATH_ID,
				title: localize2('workbench.action.language.runtime.registerRuntimeFromPath', "Register Interpreter from Path"),
				category,
				metadata: {
					description: localize('positron.languageRuntime.registerRuntimeFromPath.description', "Make the interpreter at a path available in Positron, including in future sessions. Use when an installed interpreter does not appear among the registered interpreters; if it can't be used, the error explains why."),
					agentCompatible: true,
					args: [
						{
							name: 'languageId',
							description: 'The language of the interpreter, e.g. "python" or "r".',
							schema: { type: 'string' },
						},
						{
							name: 'path',
							description: 'The absolute path to the interpreter executable.',
							schema: { type: 'string' },
						},
					],
					returns: 'The registered interpreter, in the same shape as the entries returned by getRegisteredRuntimes.',
				},
			});
		}

		async run(accessor: ServicesAccessor, languageId: string, path: string): Promise<IRegisteredRuntimeSummary> {
			const runtimeStartupService = accessor.get(IRuntimeStartupService);
			const metadata = await runtimeStartupService.registerRuntimeFromPath(languageId, path);
			const affiliated = runtimeStartupService.getAffiliatedRuntimeMetadata(languageId)?.runtimeId === metadata.runtimeId;
			return summarizeRegisteredRuntime(metadata, affiliated);
		}
	});

	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: LANGUAGE_RUNTIME_GET_ACTIVE_SESSIONS_ID,
				title: localize2('workbench.action.language.runtime.getActiveSessions', "Get Active Sessions"),
				category,
				metadata: {
					description: localize('positron.languageRuntime.getActiveSessions.description', "List the interpreter sessions currently running in Positron. Use before selecting a session to see which sessions exist and which one is active."),
					agentCompatible: true,
					readOnly: true,
					args: [
						{
							name: 'languageId',
							isOptional: true,
							description: 'Restrict the results to a single language, e.g. "python" or "r". Omit to return sessions for every language.',
							schema: { type: 'string' },
						},
					],
					returns: 'An array of running sessions. Each entry has sessionId, sessionName, runtimeId, languageId, languageName, runtimeName, sessionMode (console or notebook), state, and foreground (true for the currently active session). An empty array means no session is running.',
				},
			});
		}

		async run(accessor: ServicesAccessor, languageId?: string): Promise<IActiveSessionSummary[]> {
			const runtimeSessionService = accessor.get(IRuntimeSessionService);
			const filter = typeof languageId === 'string' && languageId.length > 0 ? languageId : undefined;
			const foregroundSessionId = runtimeSessionService.foregroundSession?.sessionId;
			return runtimeSessionService.activeSessions
				.filter(isActiveSessionState)
				// Background sessions have no console or notebook behind them, so
				// they can't be selected or shown to the user; leave them out.
				.filter(session => session.metadata.sessionMode !== LanguageRuntimeSessionMode.Background)
				.filter(session => !filter || session.runtimeMetadata.languageId === filter)
				.map(session => summarizeActiveSession(session, foregroundSessionId));
		}
	});

	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: LANGUAGE_RUNTIME_CLEAR_INTERPRETER_CACHE_ID,
				title: localize2('workbench.action.language.runtime.clearInterpreterCache', "Clear Interpreter Cache"),
				f1: true,
				category
			});
		}

		async run(accessor: ServicesAccessor) {
			const cache = accessor.get(IRuntimeDiscoveryCache);
			const notificationService = accessor.get(INotificationService);
			cache.clear();
			notificationService.info(localize(
				'positron.runtimeStartupService.cacheClearedMessage',
				"Interpreter discovery cache cleared. Run Discover All Interpreters to repopulate it."));
		}
	});


	/**
	 * Arguments passed to the Execute Code actions.
	 */
	interface ExecuteCodeArgs {
		/**
		 * The language ID of the code to execute. This can be omitted, in which
		 * case the code will be assumed to be in whatever language is currently
		 * active in the console.
		 */
		langId: string | undefined;

		/**
		 * The code to execute.
		 */
		code: string;

		/**
		 * Whether to focus the console when executing the code. Defaults to false.
		 */
		focus: boolean | undefined;
	}

	/**
	 * Execute Code in Console: executes code as though the user had typed it
	 * into the console.
	 *
	 * Typically used to run code on the user's behalf; will queue the code to
	 * run after any currently running code, and will start a new console
	 * session if one is not already running.
	 */
	registerAction2(class ExecuteCodeInConsoleAction extends Action2 {

		constructor() {
			super({
				id: 'workbench.action.executeCode.console',
				title: localize2('positron.command.executeCode.console', "Execute Code in Console"),
				f1: true,
				category
			});
		}

		/**
		 * Runs the Execute Code in Console action.
		 *
		 * @param accessor The service accessor.
		 */
		async run(accessor: ServicesAccessor, args: ExecuteCodeArgs | string | undefined) {
			const consoleService = accessor.get(IPositronConsoleService);
			const notificationService = accessor.get(INotificationService);
			const quickInputService = accessor.get(IQuickInputService);
			const runtimeSessionService = accessor.get(IRuntimeSessionService);
			let fromPrompt = false;

			// TODO: Should this be a "Developer: " command?
			// If no arguments are passed, prompt the user.
			if (!args) {
				// Prompt the user to select a language.
				const langPick = await selectLanguage(accessor);
				if (!langPick) {
					return;
				}

				// Prompt the user to enter the code to execute.
				const code = await quickInputService.input({
					value: '',
					placeHolder: 'Enter the code to execute',
					prompt: localize('positron.executeCode.prompt', "Enter the code to execute in {0}", langPick.label),
				});
				if (!code) {
					return;
				}
				fromPrompt = true;
				const escapedCode = code
					.replace(/\\n/g, '\n')
					.replace(/\\r/g, '\r');

				args = { langId: langPick.id, code: escapedCode, focus: false };
			}

			// If a single string argument is passed, assume it's the code to execute.
			if (typeof args === 'string') {
				args = { langId: undefined, code: args, focus: false };
			}

			// If no language ID is provided, try to get the language ID from
			// the active session.
			if (!args.langId) {
				const foreground = runtimeSessionService.foregroundSession;
				if (foreground) {
					args.langId = foreground.runtimeMetadata.languageId;
				} else {
					// Notify the user that there's no console for the language.
					notificationService.warn(localize('positron.execute.noConsole.active', "Cannot execute '{0}'; no console is active."));
					return;
				}
			}

			// Execute the code in the console.
			const attribution: IConsoleCodeAttribution = fromPrompt ?
				{
					// If the user typed in the code, consider it to have been
					// executed interactively.
					source: CodeAttributionSource.Interactive,
					metadata: {
						commandId: 'workbench.action.executeCode.console',
					}
				} :
				{
					// Otherwise, this was probably executed by an extension.
					source: CodeAttributionSource.Extension,
				};

			consoleService.executeCode(
				args.langId,
				undefined /* no particular session */,
				args.code,
				attribution,
				!!args.focus,
				true /* execute the code even if incomplete */);
		}
	});

	/**
	 * Execute Code Silently: executes code, but doesn't show it to the user.
	 *
	 * This action executes code immediately after the currently running command
	 * (if any) has finished. It has priority over the queue of pending console
	 * inputs from the user but still needs to wait until the current command is
	 * finished, which might take a long time.
	 *
	 * Any output (messages, warnings, or errors) generated by this command is
	 * discarded silently instead of being shown in the console.
	 *
	 * Typically used to for code that is executed for its side effects, rather
	 * than for its output. Doesn't auto-start sessions.
	 *
	 * Commonly used by users by creating a keyboard shortcut for this action.
	 */
	registerAction2(class ExecuteSilentlyAction extends Action2 {
		private static _counter = 0;

		constructor() {
			super({
				id: 'workbench.action.executeCode.silently',
				title: localize2('positron.command.executeCode.silently', "Execute Code Silently"),
				f1: false,
				category
			});
		}

		/**
		 * Runs the Execute Code Silently action.
		 *
		 * @param accessor The service accessor.
		 * @param languageId The language ID.
		 * @param code The code to execute.
		 */
		async run(accessor: ServicesAccessor, args: ExecuteCodeArgs | string) {
			const runtimeSessionService = accessor.get(IRuntimeSessionService);
			if (typeof args === 'string') {
				args = { langId: undefined, code: args, focus: false };
			}

			// Get the active session for the language.
			const session = args.langId ?
				runtimeSessionService.getConsoleSessionForLanguage(args.langId) :
				runtimeSessionService.foregroundSession;
			args.langId = args.langId || session?.runtimeMetadata.languageId;

			if (session) {
				// We already have a console session for the language, so
				// execute the code in it (silently)
				Promise.resolve(session.execute(args.code, `silent-command-${ExecuteSilentlyAction._counter++}`,
					RuntimeCodeExecutionMode.Silent,
					RuntimeErrorBehavior.Continue)).catch((err) =>
						accessor.get(ILogService).error(`Failed to execute silent command: ${err}`));
			} else {
				// No console session available. Since the intent is usually to
				// execute the task in the background, notify the user that
				// there's no console for the language rather than trying nto
				// start a new one (which can be very noisy)
				const notificationService = accessor.get(INotificationService);
				const languageService = accessor.get(ILanguageService);

				// Derive the user-friendly name for the language.
				const languageName = languageService.getLanguageName(args.langId!);

				// Notify the user that there's no console for the language.
				notificationService.warn(localize('positron.executeSilent.noConsole.active', "Cannot execute '{0}'; no {1} console is active.", args.code, languageName));
			}
		}
	});
}

export class EvaluateCodeAction extends Action2 {

	constructor() {
		super({
			id: 'workbench.action.evaluateCode',
			title: localize2('positron.command.evaluateCode', "Evaluate Code"),
			f1: true,
			category
		});
	}

	/**
	 * Runs the Evaluate Code action.
	 *
	 * @param accessor The service accessor.
	 */
	async run(accessor: ServicesAccessor) {
		const runtimeSessionService = accessor.get(IRuntimeSessionService);
		const quickInputService = accessor.get(IQuickInputService);
		const notificationService = accessor.get(INotificationService);
		const progressService = accessor.get(IProgressService);
		const editorService = accessor.get(IEditorService);
		const logService = accessor.get(ILogService);

		// Get the foreground session
		const foregroundSession = runtimeSessionService.foregroundSession;

		if (!foregroundSession) {
			notificationService.warn(
				localize('positron.evaluateCode.noSession', "No active interpreter session.")
			);
			return;
		}

		// Get the active runtime session wrapper (which has the UI client)
		const activeSession = runtimeSessionService.getActiveSession(foregroundSession.sessionId);

		// The UI comm starts fire-and-forget once the session reaches Ready, so a
		// ready-looking session can still have no `uiClient` yet. Join that start
		// rather than reporting the session as unsupported while it's in flight.
		try {
			await activeSession?.ensureUiClient();
		} catch (err) {
			logService.error(`Failed to start the UI comm for code evaluation: ${err}`);
		}

		if (!activeSession?.uiClient) {
			notificationService.warn(
				localize('positron.evaluateCode.noUiClient', "Session does not support code evaluation.")
			);
			return;
		}

		// Prompt the user for code to evaluate
		const code = await quickInputService.input({
			prompt: localize('positron.evaluateCode.prompt', "Enter code to evaluate"),
			placeHolder: localize('positron.evaluateCode.placeholder', "Code expression"),
		});

		if (!code) {
			return;
		}

		// Truncate code for display in progress title
		const codeLabel = code.length > 50 ? code.substring(0, 50) + '...' : code;

		const languageId = foregroundSession.runtimeMetadata.languageId;

		// Build the input section (shared by success and error)
		const lines: string[] = [];
		lines.push('## Input');
		lines.push('');
		lines.push('```' + languageId + '');
		lines.push(code);
		lines.push('```');

		try {
			const result = await progressService.withProgress(
				{
					location: ProgressLocation.Notification,
					title: localize('positron.evaluateCode.evaluating', "Evaluating: {0}", codeLabel),
					delay: 500,
					cancellable: false,
				},
				() => activeSession.uiClient!.evaluateCode(code)
			);

			const resultStr = JSON.stringify(result.result, null, 2);

			lines.push('');
			lines.push('## Result');
			lines.push('');
			lines.push('```json');
			lines.push(resultStr);
			lines.push('```');
			if (result.output) {
				lines.push('');
				lines.push('## Output');
				lines.push('');
				lines.push('```');
				lines.push(result.output);
				lines.push('```');
			}
		} catch (err) {
			lines.push('');
			lines.push('## Error');
			lines.push('');
			lines.push('```');
			lines.push(getErrorMessage(err));
			lines.push('```');
		}

		await editorService.openEditor({
			resource: undefined,
			contents: lines.join('\n'),
			languageId: 'markdown',
		});
	}
}

registerAction2(EvaluateCodeAction);

registerAction2(class SetWorkingDirectoryCommand extends Action2 {
	// from explorer
	constructor() {
		super({
			id: 'workbench.action.setWorkingDirectory',
			title: localize2('setWorkingDirectory', "Set as Working Directory in Active Console"),
			category,
			f1: true,
			menu: [
				{
					id: MenuId.ExplorerContext,
					group: '2_workspace',
					order: 10,
					when: ContextKeyExpr.and(ExplorerFolderContext)
				}
			]
		});
	}

	/**
	 * Invoke the command
	 *
	 * @param accessor The services accessor
	 * @param resource The resource to set as the working directory, from the explorer. If not provided, the user will be prompted to select a folder.
	 * @returns
	 */
	async run(accessor: ServicesAccessor, resource?: URI) {
		const sessionService = accessor.get(IRuntimeSessionService);
		const notificationService = accessor.get(INotificationService);
		const environmentService = accessor.get(IWorkbenchEnvironmentService);
		const session = sessionService.foregroundSession;
		// If there's no active session, do nothing.
		if (!session) {
			notificationService.info(
				localize('positron.setWorkingDirectory.noSession',
					"No active interpreter session; open the Console and select an interpreter session before setting the working directory."));
			return;
		}
		// If no resource was provided, ask the user to select a folder.
		if (!resource) {
			const fileDialogService = accessor.get(IFileDialogService);
			const selection = await fileDialogService.showOpenDialog({
				canSelectFolders: true,
				canSelectFiles: false,
				canSelectMany: false,
				openLabel: localize('positron.setWorkingDirectory.setDirectory',
					'Set Directory')
			});
			if (!selection) {
				// No folder was selected.
				return;
			}

			// Use the first selected folder (there should only ever be one selected since we specified `canSelectMany: false`).
			resource = selection[0];
		}

		// At this point we should have a resource.
		if (!resource) {
			return;
		}

		// Attempt to set the working directory to the selected folder.
		try {
			if (environmentService.remoteAuthority) {
				// When connected to a remote environment, use the path directly.
				session.setWorkingDirectory(resource.path);
			} else {
				// When not connected to a remote environment, use the local
				// filesystem path if it exists.
				session.setWorkingDirectory(resource.fsPath ?? resource.path);
			}
		} catch (e) {
			notificationService.error(e);
		}
	}
});

/**
 * Action to reset the architecture mismatch warning so it shows again.
 * Useful for testing or if users change their mind.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'positron.interpreter.resetArchitectureMismatchWarning',
			title: localize2('positron.interpreter.resetArchMismatch', 'Reset Interpreter Architecture Mismatch Warning'),
			category: Categories.Developer,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): void {
		const runtimeStartupService = accessor.get(IRuntimeStartupService);
		const notificationService = accessor.get(INotificationService);

		runtimeStartupService.resetArchitectureMismatchWarning();
		notificationService.info(localize('positron.interpreter.archMismatchReset', 'Architecture mismatch warning has been reset. The warning will appear the next time you start an interpreter with a different architecture than your system.'));
	}
});

registerAction2(DuplicateActiveConsoleSessionAction);

CommandsRegistry.registerCommandAlias(
	'workbench.action.language.runtime.startNewSession',
	LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID
);
CommandsRegistry.registerCommandAlias(
	'workbench.action.language.runtime.duplicateActiveSession',
	LANGUAGE_RUNTIME_DUPLICATE_ACTIVE_CONSOLE_SESSION_ID
);
CommandsRegistry.registerCommandAlias(
	'workbench.action.languageRuntime.selectRuntime',
	LANGUAGE_RUNTIME_SELECT_LEGACY_NOTEBOOK_RUNTIME_ID
);
