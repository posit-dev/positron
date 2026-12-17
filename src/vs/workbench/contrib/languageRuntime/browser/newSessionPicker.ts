/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { sessionStartPath, SHOW_NEW_SESSION_PICKER_COMMAND_ID } from '../../../services/positronNewUI/common/newUISessionList.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { IRuntimeSessionService, RuntimeStartMode, SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { selectNewLanguageRuntime } from './languageRuntimeActions.js';

/**
 * Starts a console session for an interpreter, in a folder.
 * @param workingDirectory The folder's path where the session runs. The first workspace folder when undefined.
 * @returns The new session's id.
 */
export function startConsoleSessionInFolder(
	runtimeSessionService: IRuntimeSessionService,
	runtime: ILanguageRuntimeMetadata,
	workingDirectory: string | undefined,
): Promise<string> {
	return runtimeSessionService.startNewRuntimeSession(
		runtime.runtimeId,
		runtime.runtimeName,
		LanguageRuntimeSessionMode.Console,
		undefined,
		{ id: SessionStartReasonId.UserSelectedRuntime },
		RuntimeStartMode.Starting,
		true,
		// A session of its own: never joined to another start of this
		// interpreter, and an error, not a deferred start, before trust.
		{ userSelected: true, owner: 'user', workingDirectory, requireNewSession: true },
	);
}

/**
 * Opens the interpreter picker next to a New Session row, then starts a
 * console session for the picked interpreter in the row's folder and focuses
 * the Console. A failed start shows an error.
 * @param folderKey The URI, as a string, of the folder to start in.
 * @param anchor The element the picker opens next to.
 */
export async function showNewSessionPicker(accessor: ServicesAccessor, folderKey: string | undefined, anchor: HTMLElement): Promise<void> {
	const quickInputService = accessor.get(IQuickInputService);
	const instantiationService = accessor.get(IInstantiationService);
	const workspaceContextService = accessor.get(IWorkspaceContextService);
	const runtimeSessionService = accessor.get(IRuntimeSessionService);
	const commandService = accessor.get(ICommandService);
	const notificationService = accessor.get(INotificationService);

	// Only the picker runs inside the anchor's callback. Calls to it wait for
	// each other, so a start in here would hold up the next New Session row.
	const runtime = await quickInputService.withQuickInputAnchor(anchor, 'below', () =>
		instantiationService.invokeFunction(pickerAccessor => selectNewLanguageRuntime(pickerAccessor, {
			title: '',
			placeholder: localize('positron.newSession.searchInterpreters', "Search interpreters"),
		}))
	);
	if (!runtime) {
		return;
	}

	// Read after the pick: the folder may have closed while the picker was open.
	const folder = workspaceContextService.getWorkspace().folders.find(candidate => candidate.uri.toString() === folderKey);
	try {
		await startConsoleSessionInFolder(runtimeSessionService, runtime, folder ? sessionStartPath(folder.uri) : undefined);
	} catch (error) {
		notificationService.error(localize('positron.newSession.startFailed', "The session did not start: {0}", error instanceof Error ? error.message : String(error)));
		return;
	}
	try {
		await commandService.executeCommand('workbench.panel.positronConsole.focus');
	} catch (error) {
		notificationService.error(error);
	}
}

CommandsRegistry.registerCommand(SHOW_NEW_SESSION_PICKER_COMMAND_ID, (accessor, folderKey: unknown, anchor: unknown) => {
	if (!isNewUIEnabled() || !isHTMLElement(anchor)) {
		return;
	}
	return showNewSessionPicker(accessor, typeof folderKey === 'string' ? folderKey : undefined, anchor);
});
