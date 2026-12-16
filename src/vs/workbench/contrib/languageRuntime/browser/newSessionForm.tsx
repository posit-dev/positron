/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newSessionForm.css';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { PositronModalReactRenderer } from '../../../../base/browser/positronModalReactRenderer.js';
import { usePositronConfiguration } from '../../../../base/browser/positronReactHooks.js';
import { usePositronReactServicesContext } from '../../../../base/browser/positronReactRendererContext.js';
import { Button } from '../../../../base/browser/ui/positronComponents/button/button.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { DropDownListBox } from '../../../browser/positronComponents/dropDownListBox/dropDownListBox.js';
import { DropDownListBoxItem } from '../../../browser/positronComponents/dropDownListBox/dropDownListBoxItem.js';
import { RadioButtonItem } from '../../../browser/positronComponents/positronModalDialog/components/radioButton.js';
import { RadioGroup } from '../../../browser/positronComponents/positronModalDialog/components/radioGroup.js';
import { PositronModalPopup } from '../../../browser/positronComponents/positronModalPopup/positronModalPopup.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { sessionStartPath, SHOW_NEW_SESSION_FORM_COMMAND_ID } from '../../../services/positronNewUI/common/newUISessionList.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { IRuntimeSessionService, RuntimeSessionOwner, RuntimeStartMode, SessionStartReasonId } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js';
import { ISearchService } from '../../../services/search/common/search.js';
import { INotebookKernelService } from '../../notebook/common/notebookKernelService.js';
import { AGENT_SESSIONS_ENABLED_KEY, AI_ENABLED_KEY } from '../../positronAssistant/common/positronAIConfiguration.js';
import { IRuntimeNotebookKernelService } from '../../runtimeNotebookKernel/common/interfaces/runtimeNotebookKernelService.js';
import { findNotebooks, MAX_LISTED_NOTEBOOKS, NewSessionNotebookActions, NewSessionNotebooks, startNotebookFromForm } from './newSessionNotebook.js';

/** What the form starts. */
export type NewSessionKind = 'console' | 'notebook' | 'agent';

/** A workspace folder the form can start a session in. */
export interface NewSessionFolder {
	/** The folder's URI, as a string. */
	readonly key: string;
	readonly name: string;
	/** The folder's path where the session runs: a local path, or the remote path in a remote window. */
	readonly path: string;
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
	/** Lists and opens notebooks. Without it, or without a folder, there is no Notebook choice. */
	readonly notebookActions?: NewSessionNotebookActions;
}

const KIND_CONSOLE_ID = 'positron-new-session-kind-console';
const KIND_NOTEBOOK_ID = 'positron-new-session-kind-notebook';
const KIND_AGENT_ID = 'positron-new-session-kind-agent';
const TITLE_ID = 'positron-new-session-title';

/**
 * The New Session form the New UI side bar opens from a folder's New Session
 * row: what to start, the interpreter, and the folder to start in or, for a
 * notebook, the folder to look in and the notebook.
 */
export const NewSessionForm = (props: NewSessionFormProps) => {
	const services = usePositronReactServicesContext();
	const runtimes = services.languageRuntimeService.registeredRuntimes;
	const foregroundRuntimeId = services.runtimeSessionService.foregroundSession?.runtimeMetadata.runtimeId;
	const initialRuntime = runtimes.find(runtime => runtime.runtimeId === foregroundRuntimeId) ?? runtimes.at(0);

	const [kind, setKind] = useState<NewSessionKind>('console');
	const aiEnabled = usePositronConfiguration<boolean>(AI_ENABLED_KEY);
	const agentSessionsEnabled = usePositronConfiguration<boolean>(AGENT_SESSIONS_ENABLED_KEY);
	// Agent is offered only while AI features and agent sessions are both on, read live.
	const agentAvailable = aiEnabled === true && agentSessionsEnabled === true;
	useEffect(() => {
		if (!agentAvailable) {
			setKind(current => current === 'agent' ? 'console' : current);
		}
	}, [agentAvailable]);
	const [runtimeId, setRuntimeId] = useState(initialRuntime?.runtimeId);
	const [folderKey, setFolderKey] = useState(props.folders.find(folder => folder.key === props.folderKey)?.key ?? props.folders.at(0)?.key);
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	// The notebooks in the folder: undefined while the search runs.
	const [notebooks, setNotebooks] = useState<NewSessionNotebooks | undefined>(undefined);
	const [notebookKey, setNotebookKey] = useState<string | undefined>(undefined);
	// The popup lays out again only when its props change, so the form passes its own height.
	const [height, setHeight] = useState<number | 'auto'>('auto');
	const formRef = useRef<HTMLDivElement>(null);
	const mountedRef = useRef(true);
	useEffect(() => () => { mountedRef.current = false; }, []);

	const notebookAvailable = !!props.notebookActions && props.folders.length > 0;
	const findInFolder = kind === 'notebook' ? folderKey : undefined;

	// Search the folder for notebooks while Notebook is chosen. A new folder searches again and drops the choice.
	useEffect(() => {
		if (!findInFolder || !props.notebookActions) {
			return;
		}
		setNotebooks(undefined);
		setNotebookKey(undefined);
		const source = new CancellationTokenSource();
		props.notebookActions.find(URI.parse(findInFolder), source.token).then(found => {
			setNotebooks(found);
			setNotebookKey(found.notebooks.at(0)?.toString());
		}, err => {
			if (!isCancellationError(err)) {
				setNotebooks({ notebooks: [], limitHit: false });
			}
		});
		return () => source.dispose(true);
	}, [findInFolder, props.notebookActions]);

	// Lay the popup out again when a line appears or goes.
	useLayoutEffect(() => {
		const formHeight = formRef.current?.offsetHeight ?? 0;
		if (formHeight > 0) {
			setHeight(formHeight + 2);
		}
	}, [kind, notebooks, error]);

	// Focus the selected Kind choice when the form opens.
	useEffect(() => {
		formRef.current?.ownerDocument.getElementById(KIND_CONSOLE_ID)?.focus();
	}, []);

	const runtime = runtimes.find(candidate => candidate.runtimeId === runtimeId);
	const folder = props.folders.find(candidate => candidate.key === folderKey);

	const notebook = kind === 'notebook' ? notebooks?.notebooks.find(candidate => candidate.toString() === notebookKey) : undefined;
	const canStart = !!runtime && !starting && (kind !== 'notebook' || !!notebook);

	const start = async () => {
		if (!runtime || !canStart) {
			return;
		}
		setStarting(true);
		setError(undefined);
		try {
			if (kind === 'notebook' && notebook && props.notebookActions) {
				await props.notebookActions.start(runtime.runtimeId, notebook, () => props.renderer.dispose());
				return;
			}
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
		...(notebookAvailable ? [new RadioButtonItem({ identifier: KIND_NOTEBOOK_ID, title: localize('positron.newSession.notebook', "Notebook") })] : []),
		...(agentAvailable ? [new RadioButtonItem({ identifier: KIND_AGENT_ID, title: localize('positron.newSession.agent', "Agent") })] : []),
	];

	return (
		<PositronModalPopup
			anchorElement={props.anchorElement}
			fixedHeight={true}
			height={height}
			keyboardNavigationStyle='dialog'
			popupAlignment='auto'
			popupPosition='auto'
			renderer={props.renderer}
			width={300}
		>
			<div ref={formRef} aria-labelledby={TITLE_ID} className='positron-new-session-form' role='dialog'>
				<div className='title' id={TITLE_ID}>{localize('positron.newSession.title', "New Session")}</div>
				<RadioGroup
					// Remount when Agent comes or goes, so the selection matches the kind.
					key={agentAvailable ? 'with-agent' : 'without-agent'}
					entries={kindEntries}
					initialSelectionId={KIND_CONSOLE_ID}
					labelledBy={TITLE_ID}
					name='positron-new-session-kind'
					onSelectionChanged={id => setKind(id === KIND_AGENT_ID ? 'agent' : id === KIND_NOTEBOOK_ID ? 'notebook' : 'console')}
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
						{kind === 'notebook' ?
							localize('positron.newSession.lookIn', "Look In") :
							localize('positron.newSession.startIn', "Start In")}
						<DropDownListBox
							disabled={starting}
							entries={props.folders.map(candidate => new DropDownListBoxItem<string, string>({
								identifier: candidate.key,
								title: candidate.name,
								value: candidate.key,
							}))}
							selectedIdentifier={folderKey}
							title={kind === 'notebook' ? localize('positron.newSession.lookIn', "Look In") : localize('positron.newSession.startIn', "Start In")}
							onSelectionChanged={item => setFolderKey(item.options.identifier)}
						/>
					</label>
				}
				{kind === 'notebook' && folder &&
					<label className='field'>
						{localize('positron.newSession.notebookField', "Notebook")}
						{notebooks && notebooks.notebooks.length > 0 &&
							<DropDownListBox
								disabled={starting}
								entries={notebooks.notebooks.map(candidate => new DropDownListBoxItem<string, string>({
									identifier: candidate.toString(),
									title: relativePath(URI.parse(folder.key), candidate) ?? candidate.path,
									value: candidate.toString(),
								}))}
								selectedIdentifier={notebookKey}
								title={localize('positron.newSession.notebookField', "Notebook")}
								onSelectionChanged={item => setNotebookKey(item.options.identifier)}
							/>
						}
						<span className='empty' role='status'>
							{notebooks === undefined ? localize('positron.newSession.findingNotebooks', "Looking for notebooks...") :
								notebooks.notebooks.length === 0 ? localize('positron.newSession.noNotebooks', "No notebooks in this folder") :
									notebooks.limitHit ? localize('positron.newSession.notebookLimit', "Showing the first {0} notebooks.", MAX_LISTED_NOTEBOOKS) :
										''}
						</span>
					</label>
				}
				{error !== undefined &&
					<div className='error' role='alert'>{error}</div>
				}
				<div className='buttons'>
					<Button
						ariaDisabled={!canStart}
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
	if (!isNewUIEnabled() || !isHTMLElement(anchor)) {
		return;
	}
	const workspaceFolders = accessor.get(IWorkspaceContextService).getWorkspace().folders;
	const folders = workspaceFolders.map(folder => ({ key: folder.uri.toString(), name: folder.name, path: sessionStartPath(folder.uri) }));
	const renderer = new PositronModalReactRenderer({
		container: accessor.get(IWorkbenchLayoutService).getContainer(getWindow(anchor)),
	});
	const searchService = accessor.get(ISearchService);
	const queryBuilder = accessor.get(IInstantiationService).createInstance(QueryBuilder);
	const notebookServices = {
		editorService: accessor.get(IEditorService),
		notebookKernelService: accessor.get(INotebookKernelService),
		notificationService: accessor.get(INotificationService),
		runtimeNotebookKernelService: accessor.get(IRuntimeNotebookKernelService),
		uriIdentityService: accessor.get(IUriIdentityService),
		workspaceTrustManagementService: accessor.get(IWorkspaceTrustManagementService),
	};
	const notebookActions: NewSessionNotebookActions = {
		find: (folder, token) => findNotebooks(searchService, queryBuilder, folder, token),
		start: (runtimeId, notebook, closeForm) => startNotebookFromForm(notebookServices, runtimeId, notebook, closeForm),
	};
	renderer.render(
		<NewSessionForm
			anchorElement={anchor}
			folderKey={typeof folderKey === 'string' ? folderKey : undefined}
			folders={folders}
			notebookActions={notebookActions}
			renderer={renderer}
		/>
	);
});
