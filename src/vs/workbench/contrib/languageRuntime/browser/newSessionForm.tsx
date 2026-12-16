/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newSessionForm.css';
import { useEffect, useRef, useState } from 'react';
import { getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { PositronModalReactRenderer } from '../../../../base/browser/positronModalReactRenderer.js';
import { usePositronReactServicesContext } from '../../../../base/browser/positronReactRendererContext.js';
import { Button } from '../../../../base/browser/ui/positronComponents/button/button.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { DropDownListBox } from '../../../browser/positronComponents/dropDownListBox/dropDownListBox.js';
import { DropDownListBoxItem } from '../../../browser/positronComponents/dropDownListBox/dropDownListBoxItem.js';
import { RadioButtonItem } from '../../../browser/positronComponents/positronModalDialog/components/radioButton.js';
import { RadioGroup } from '../../../browser/positronComponents/positronModalDialog/components/radioGroup.js';
import { PositronModalPopup } from '../../../browser/positronComponents/positronModalPopup/positronModalPopup.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { sessionStartPath, SHOW_NEW_SESSION_FORM_COMMAND_ID } from '../../../services/positronNewUI/common/newUISessionList.js';
import { IRuntimeSessionService, RuntimeSessionOwner, RuntimeStartMode, SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { AGENT_SESSIONS_ENABLED_KEY, AI_ENABLED_KEY } from '../../positronAssistant/common/positronAIConfiguration.js';

/** What the form starts. */
export type NewSessionKind = 'console' | 'agent';

/** A workspace folder the form can start a session in. */
export interface NewSessionFolder {
	/** The folder's URI, as a string. */
	readonly key: string;
	readonly name: string;
	/** The folder's path where the session runs: a local path, or the remote path in a remote window. */
	readonly path: string;
}

/**
 * Whether the form offers an agent session: only while AI features and agent
 * sessions are both on.
 */
export function agentSessionsAvailable(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(AI_ENABLED_KEY) === true &&
		configurationService.getValue<boolean>(AGENT_SESSIONS_ENABLED_KEY) === true;
}

/**
 * Starts a session from the form.
 * @returns The new session's id.
 */
export function startSessionFromForm(
	runtimeSessionService: IRuntimeSessionService,
	kind: NewSessionKind,
	runtime: ILanguageRuntimeMetadata,
	workingDirectory: string | undefined,
): Promise<string> {
	const owner: RuntimeSessionOwner = kind === 'agent' ? 'agent' : 'user';
	return runtimeSessionService.startNewRuntimeSession(
		runtime.runtimeId,
		runtime.runtimeName,
		LanguageRuntimeSessionMode.Console,
		undefined,
		{ id: kind === 'agent' ? SessionStartReasonId.UserStartedAgentSession : SessionStartReasonId.UserSelectedRuntime },
		RuntimeStartMode.Starting,
		true,
		// A session of its own: never joined to another start of this
		// interpreter, and an error, not a deferred start, before trust.
		{ userSelected: true, owner, workingDirectory, requireNewSession: true },
	);
}

interface NewSessionFormProps {
	readonly anchorElement: HTMLElement;
	readonly renderer: PositronModalReactRenderer;
	/** The folders the session can start in, in order. */
	readonly folders: readonly NewSessionFolder[];
	/** The folder the form starts on. */
	readonly folderKey: string | undefined;
	/** Whether to offer an agent session. */
	readonly agentAvailable: boolean;
}

const KIND_CONSOLE_ID = 'positron-new-session-kind-console';
const KIND_AGENT_ID = 'positron-new-session-kind-agent';
const TITLE_ID = 'positron-new-session-title';

/**
 * The New Session form the New UI side bar opens from a folder's New Session
 * row: what to start, the interpreter, and the folder to start in.
 */
export const NewSessionForm = (props: NewSessionFormProps) => {
	const services = usePositronReactServicesContext();
	const runtimes = services.languageRuntimeService.registeredRuntimes;
	const foregroundRuntimeId = services.runtimeSessionService.foregroundSession?.runtimeMetadata.runtimeId;
	const initialRuntime = runtimes.find(runtime => runtime.runtimeId === foregroundRuntimeId) ?? runtimes.at(0);

	const [kind, setKind] = useState<NewSessionKind>('console');
	const [runtimeId, setRuntimeId] = useState(initialRuntime?.runtimeId);
	const [folderKey, setFolderKey] = useState(props.folders.find(folder => folder.key === props.folderKey)?.key ?? props.folders.at(0)?.key);
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const formRef = useRef<HTMLDivElement>(null);
	const mountedRef = useRef(true);
	useEffect(() => () => { mountedRef.current = false; }, []);

	// Focus the selected Kind choice when the form opens.
	useEffect(() => {
		formRef.current?.ownerDocument.getElementById(KIND_CONSOLE_ID)?.focus();
	}, []);

	const runtime = runtimes.find(candidate => candidate.runtimeId === runtimeId);
	const folder = props.folders.find(candidate => candidate.key === folderKey);

	const start = async () => {
		if (!runtime || starting) {
			return;
		}
		setStarting(true);
		setError(undefined);
		try {
			await startSessionFromForm(services.runtimeSessionService, kind, runtime, folder?.path);
			if (mountedRef.current) {
				props.renderer.dispose();
				services.commandService.executeCommand('workbench.panel.positronConsole.focus');
			}
		} catch (err) {
			const message = localize('positron.newSession.startFailed', "The session did not start: {0}", err instanceof Error ? err.message : String(err));
			if (mountedRef.current) {
				setError(message);
				setStarting(false);
			} else {
				// The form closed while the session started.
				services.notificationService.error(message);
			}
		}
	};

	const kindEntries = [
		new RadioButtonItem({ identifier: KIND_CONSOLE_ID, title: localize('positron.newSession.console', "Console") }),
		...(props.agentAvailable ? [new RadioButtonItem({ identifier: KIND_AGENT_ID, title: localize('positron.newSession.agent', "Agent") })] : []),
	];

	return (
		<PositronModalPopup
			anchorElement={props.anchorElement}
			fixedHeight={true}
			height='auto'
			keyboardNavigationStyle='dialog'
			popupAlignment='auto'
			popupPosition='auto'
			renderer={props.renderer}
			width={300}
		>
			<div ref={formRef} aria-labelledby={TITLE_ID} className='positron-new-session-form' role='dialog'>
				<div className='title' id={TITLE_ID}>{localize('positron.newSession.title', "New Session")}</div>
				<RadioGroup
					entries={kindEntries}
					initialSelectionId={kind === 'agent' ? KIND_AGENT_ID : KIND_CONSOLE_ID}
					labelledBy={TITLE_ID}
					name='positron-new-session-kind'
					onSelectionChanged={id => setKind(id === KIND_AGENT_ID ? 'agent' : 'console')}
				/>
				<label className='field'>
					{localize('positron.newSession.interpreter', "Interpreter")}
					{runtimes.length > 0 ?
						<DropDownListBox
							disabled={starting}
							entries={runtimes.map(candidate => new DropDownListBoxItem<string, string>({
								identifier: candidate.runtimeId,
								title: candidate.runtimeName,
								value: candidate.runtimeId,
							}))}
							selectedIdentifier={runtimeId}
							title={localize('positron.newSession.interpreter', "Interpreter")}
							onSelectionChanged={item => setRuntimeId(item.options.identifier)}
						/> :
						<span className='empty'>{localize('positron.newSession.noInterpreters', "No interpreters found")}</span>
					}
				</label>
				{props.folders.length > 0 &&
					<label className='field'>
						{localize('positron.newSession.startIn', "Start In")}
						<DropDownListBox
							disabled={starting}
							entries={props.folders.map(candidate => new DropDownListBoxItem<string, string>({
								identifier: candidate.key,
								title: candidate.name,
								value: candidate.key,
							}))}
							selectedIdentifier={folderKey}
							title={localize('positron.newSession.startIn', "Start In")}
							onSelectionChanged={item => setFolderKey(item.options.identifier)}
						/>
					</label>
				}
				{error !== undefined &&
					<div className='error' role='alert'>{error}</div>
				}
				<div className='buttons'>
					<Button
						ariaDisabled={!runtime || starting}
						className='start-button'
						onPressed={start}
					>
						{localize('positron.newSession.start', "Start Session")}
					</Button>
				</div>
			</div>
		</PositronModalPopup>
	);
};

/**
 * Opens the New Session form for a folder, pointing at an element. The New UI
 * side bar runs it from a folder's New Session row.
 */
CommandsRegistry.registerCommand(SHOW_NEW_SESSION_FORM_COMMAND_ID, (accessor, folderKey: unknown, anchor: unknown) => {
	if (!isHTMLElement(anchor)) {
		return;
	}
	const workspaceFolders = accessor.get(IWorkspaceContextService).getWorkspace().folders;
	const folders = workspaceFolders.map(folder => ({ key: folder.uri.toString(), name: folder.name, path: sessionStartPath(folder.uri) }));
	const renderer = new PositronModalReactRenderer({
		container: accessor.get(IWorkbenchLayoutService).getContainer(getWindow(anchor)),
	});
	renderer.render(
		<NewSessionForm
			agentAvailable={agentSessionsAvailable(accessor.get(IConfigurationService))}
			anchorElement={anchor}
			folderKey={typeof folderKey === 'string' ? folderKey : undefined}
			folders={folders}
			renderer={renderer}
		/>
	);
});
