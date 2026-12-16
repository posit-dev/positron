/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISessionList.css';
import { $, addDisposableListener, append, EventType, isHTMLElement, isKeyboardEvent } from '../../../../../base/browser/dom.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ITreeElement, ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { MenuId, MenuRegistry, isIMenuItem } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { SIDE_BAR_BACKGROUND } from '../../../../common/theme.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { CONSOLE_CONTAINER_ID } from '../../../../services/positronNewUI/common/newUIViewsMenuGroups.js';
import { buildSessionList, flattenSessionList, focusAfterUpdate, FOLDED_FOLDERS_STORAGE_KEY, NO_FOLDER_KEY, SessionListFolderNode, SessionListNode, SessionListSession, SessionListSessionNode, SessionListTopNode, sessionFolderKey, sessionStateKind, sessionStateWord } from '../../../../services/positronNewUI/common/newUISessionList.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IWorkspaceEditingService } from '../../../../services/workspaces/common/workspaceEditing.js';

/** The command a New Session row runs. */
export const START_NEW_CONSOLE_SESSION_COMMAND_ID = 'workbench.action.language.runtime.startNewConsoleSession';

/** The command the Add Folder to Workspace row runs. */
export const ADD_ROOT_FOLDER_COMMAND_ID = 'workbench.action.addRootFolder';

/** The command the Open Folder row runs. */
export const OPEN_FOLDER_COMMAND_ID = 'workbench.action.files.openFolder';

/** The command that reveals a folder in the operating system's file manager. Desktop only. */
export const REVEAL_IN_OS_COMMAND_ID = 'revealFileInOS';

/** The height of a row, in pixels. */
const ROW_HEIGHT = 22;

/** An item of the folder menu. */
export interface FolderMenuItem {
	readonly label: string;
	readonly run: () => Promise<void>;
}

/** Shows the folder menu. A function, so tests can see the items without a real menu. */
export type ShowFolderMenu = (anchor: HTMLElement | { x: number; y: number }, items: readonly FolderMenuItem[], onClose: () => void) => void;

class SessionListDelegate implements IListVirtualDelegate<SessionListNode> {
	getHeight(): number {
		return ROW_HEIGHT;
	}

	getTemplateId(node: SessionListNode): string {
		switch (node.kind) {
			case 'folder':
				return FolderRenderer.TEMPLATE_ID;
			case 'sessions':
				return GroupRenderer.TEMPLATE_ID;
			case 'session':
				return SessionRenderer.TEMPLATE_ID;
			default:
				return ActionRowRenderer.TEMPLATE_ID;
		}
	}
}

interface FolderTemplate {
	readonly name: HTMLElement;
	readonly count: HTMLElement;
	readonly menuButton: HTMLButtonElement;
	readonly disposables: DisposableStore;
}

/** Draws a folder line: the name, the running count while folded, and a "..." button. */
class FolderRenderer implements ITreeRenderer<SessionListNode, void, FolderTemplate> {
	static readonly TEMPLATE_ID = 'folder';
	readonly templateId = FolderRenderer.TEMPLATE_ID;

	constructor(private readonly _openMenu: (node: SessionListFolderNode, anchor: HTMLElement) => void) { }

	renderTemplate(container: HTMLElement): FolderTemplate {
		const row = append(container, $('.positron-session-list-folder'));
		const name = append(row, $('span.positron-session-list-folder-name'));
		const count = append(row, $('span.positron-session-list-folder-count'));
		const menuButton = append(row, $<HTMLButtonElement>('button.positron-session-list-folder-menu'));
		menuButton.type = 'button';
		menuButton.tabIndex = -1;
		menuButton.setAttribute('aria-hidden', 'true');
		append(menuButton, $(`span${ThemeIcon.asCSSSelector(Codicon.ellipsis)}`));
		return { name, count, menuButton, disposables: new DisposableStore() };
	}

	renderElement(treeNode: ITreeNode<SessionListNode, void>, _index: number, template: FolderTemplate): void {
		const node = treeNode.element as SessionListFolderNode;
		template.disposables.clear();
		template.name.textContent = node.folder.name;
		template.count.textContent = node.runningCount > 0 ? runningCountLabel(node.runningCount) : '';
		const hasMenu = node.folder.key !== NO_FOLDER_KEY;
		template.menuButton.hidden = !hasMenu;
		template.menuButton.title = localize('positron.newUI.folderActions', "Folder Actions");
		if (hasMenu) {
			// The list would fold the folder on a press here, so stop the press reaching it.
			for (const type of [EventType.POINTER_DOWN, EventType.MOUSE_DOWN]) {
				template.disposables.add(addDisposableListener(template.menuButton, type, e => e.stopPropagation()));
			}
			template.disposables.add(addDisposableListener(template.menuButton, EventType.CLICK, e => {
				e.preventDefault();
				e.stopPropagation();
				this._openMenu(node, template.menuButton);
			}));
		}
	}

	disposeElement(_node: ITreeNode<SessionListNode, void>, _index: number, template: FolderTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: FolderTemplate): void {
		template.disposables.dispose();
	}
}

/** Draws the Sessions label of a folder. */
class GroupRenderer implements ITreeRenderer<SessionListNode, void, HTMLElement> {
	static readonly TEMPLATE_ID = 'sessions';
	readonly templateId = GroupRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.positron-session-list-group'));
	}

	renderElement(_node: ITreeNode<SessionListNode, void>, _index: number, label: HTMLElement): void {
		label.textContent = sessionsLabel();
	}

	disposeTemplate(): void { }
}

interface SessionTemplate {
	readonly row: HTMLElement;
	readonly dot: HTMLElement;
	readonly name: HTMLElement;
}

/** Draws a session row: a state dot and the session's name. */
class SessionRenderer implements ITreeRenderer<SessionListNode, void, SessionTemplate> {
	static readonly TEMPLATE_ID = 'session';
	readonly templateId = SessionRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): SessionTemplate {
		const row = append(container, $('.positron-session-list-session'));
		const dot = append(row, $('span.positron-session-list-state'));
		dot.setAttribute('aria-hidden', 'true');
		const name = append(row, $('span.positron-session-list-session-name'));
		return { row, dot, name };
	}

	renderElement(treeNode: ITreeNode<SessionListNode, void>, _index: number, template: SessionTemplate): void {
		const { session } = treeNode.element as SessionListSessionNode;
		template.dot.className = `positron-session-list-state ${sessionStateKind(session.state)}`;
		template.name.textContent = session.name;
		template.row.title = sessionAriaLabel(session);
	}

	disposeTemplate(): void { }
}

interface ActionRowTemplate {
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
}

/** Draws a row that runs a command: New Session, Add Folder to Workspace, or Open Folder. */
class ActionRowRenderer implements ITreeRenderer<SessionListNode, void, ActionRowTemplate> {
	static readonly TEMPLATE_ID = 'action';
	readonly templateId = ActionRowRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): ActionRowTemplate {
		const row = append(container, $('.positron-session-list-action'));
		const icon = append(row, $('span.positron-session-list-action-icon'));
		icon.setAttribute('aria-hidden', 'true');
		const label = append(row, $('span.positron-session-list-action-label'));
		return { icon, label };
	}

	renderElement(treeNode: ITreeNode<SessionListNode, void>, _index: number, template: ActionRowTemplate): void {
		const node = treeNode.element;
		const icon = node.kind === 'newSession' ? Codicon.add : node.kind === 'addFolder' ? Codicon.newFolder : Codicon.folderOpened;
		template.icon.className = `positron-session-list-action-icon ${ThemeIcon.asClassName(icon)}`;
		template.label.textContent = rowLabel(node);
	}

	disposeTemplate(): void { }
}

function runningCountLabel(count: number): string {
	return localize('positron.newUI.runningCount', "{0} running", count);
}

function sessionsLabel(): string {
	return localize('positron.newUI.sessions', "Sessions");
}

function sessionAriaLabel(session: SessionListSession): string {
	return localize('positron.newUI.sessionRow', "{0}, {1}", session.name, sessionStateWord(session.state));
}

/** The text of a row, for type-to-find and for screen readers. */
function rowLabel(node: SessionListNode): string {
	switch (node.kind) {
		case 'folder':
			return node.folder.name;
		case 'sessions':
			return sessionsLabel();
		case 'session':
			return node.session.name;
		case 'newSession':
			return localize('positron.newUI.newSession', "New Session");
		case 'addFolder':
			return localize('positron.newUI.addFolderToWorkspace', "Add Folder to Workspace...");
		case 'openFolder':
			return localize('positron.newUI.openFolder', "Open Folder...");
	}
}

/**
 * The left column's list while the New UI is on: one line per workspace
 * folder, with the folder's sessions under it. It is a tree, so the arrow
 * keys move through it and Left and Right fold and unfold folders.
 */
export class NewUISessionList extends Disposable {

	private readonly _tree: WorkbenchObjectTree<SessionListNode, void>;

	/** The rows the tree shows, from the last update. */
	private _nodes: SessionListTopNode[] = [];

	/** The rows by id, from the last update. */
	private _nodesById = new Map<string, SessionListNode>();

	/**
	 * @param container The element the list draws in.
	 * @param _showFolderMenu Shows the folder menu.
	 */
	constructor(
		container: HTMLElement,
		private readonly _showFolderMenu: ShowFolderMenu,
		@ICommandService private readonly _commandService: ICommandService,
		@IEditorService private readonly _editorService: IEditorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@IStorageService private readonly _storageService: IStorageService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IViewsService private readonly _viewsService: IViewsService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkspaceEditingService private readonly _workspaceEditingService: IWorkspaceEditingService,
	) {
		super();

		const element = append(container, $('.positron-session-list'));
		this._tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<SessionListNode, void>,
			'PositronNewUISessionList',
			element,
			new SessionListDelegate(),
			[
				new FolderRenderer((node, anchor) => this.openFolderMenu(node, anchor)),
				new GroupRenderer(),
				new SessionRenderer(),
				new ActionRowRenderer(),
			],
			{
				identityProvider: { getId: (node: SessionListNode) => node.id },
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('positron.newUI.sessionList', "Folders and Sessions"),
					getAriaLabel: (node: SessionListNode) => {
						if (node.kind === 'session') {
							return sessionAriaLabel(node.session);
						}
						if (node.kind === 'folder' && node.runningCount > 0) {
							return localize('positron.newUI.folderRow', "{0}, {1}", node.folder.name, runningCountLabel(node.runningCount));
						}
						return rowLabel(node);
					},
				},
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: (node: SessionListNode) => rowLabel(node) },
				multipleSelectionSupport: false,
				expandOnlyOnTwistieClick: false,
				horizontalScrolling: false,
				enableStickyScroll: false,
				overrideStyles: { listBackground: SIDE_BAR_BACKGROUND },
			},
		));

		this._register(this._tree.onDidOpen(e => {
			if (e.element) {
				this.openRow(e.element, !!e.browserEvent && isKeyboardEvent(e.browserEvent));
			}
		}));
		this._register(this._tree.onDidChangeCollapseState(e => {
			const node = e.node.element;
			if (node?.kind === 'folder' || node?.kind === 'sessions') {
				this.storeFolded(node.id, e.node.collapsed);
			}
		}));
		this._register(this._tree.onContextMenu(e => {
			if (e.element?.kind === 'folder' && e.element.folder.key !== NO_FOLDER_KEY) {
				e.browserEvent.preventDefault();
				const anchor = e.anchor;
				this.openFolderMenu(e.element, isHTMLElement(anchor) ? anchor : { x: anchor.posx, y: anchor.posy });
			}
		}));

		this._register(Event.any<unknown>(
			this._runtimeSessionService.onWillStartSession,
			this._runtimeSessionService.onDidChangeRuntimeState,
			this._runtimeSessionService.onDidDeleteRuntimeSession,
			this._runtimeSessionService.onDidUpdateSessionName,
			this._workspaceContextService.onDidChangeWorkspaceFolders,
			this._workspaceContextService.onDidChangeWorkbenchState,
		)(() => this.update()));
		this._register(this._runtimeSessionService.onDidChangeForegroundSession(() => this.syncSelection()));
		this._register(this._storageService.onDidChangeValue(StorageScope.WORKSPACE, FOLDED_FOLDERS_STORAGE_KEY, this._store)(() => this.update()));

		this.update();
	}

	/** The tree, for tests. */
	get tree(): WorkbenchObjectTree<SessionListNode, void> {
		return this._tree;
	}

	/** Sizes the list. */
	layout(height: number, width: number): void {
		this._tree.layout(height, width);
	}

	/** Moves keyboard focus into the list: to the focused row, else the selected session, else the first row. */
	focus(): void {
		if (this._tree.getFocus().length === 0) {
			const selected = this._tree.getSelection();
			if (selected.length > 0) {
				this._tree.setFocus(selected);
			} else {
				this._tree.focusFirst();
			}
		}
		this._tree.domFocus();
	}

	/** Builds the rows again from the folders and sessions, and keeps focus on a row that is still listed. */
	private update(): void {
		const before = this._nodes;
		const focusedId = this._tree.getFocus()[0]?.id;
		const after = buildSessionList(this.folders(), this.sessions(), this.foldedIds());
		this._nodes = after;
		this._nodesById = new Map(flattenSessionList(after).map(node => [node.id, node]));
		this._tree.setChildren(null, after.map(node => this.treeElement(node)));

		if (focusedId !== undefined) {
			const replacementId = focusAfterUpdate(before, after, focusedId);
			const replacement = replacementId === undefined ? undefined : this._nodesById.get(replacementId);
			if (replacement) {
				this._tree.setFocus([replacement]);
				this._tree.reveal(replacement);
			}
		}
		this.syncSelection();
	}

	private treeElement(node: SessionListNode): ITreeElement<SessionListNode> {
		switch (node.kind) {
			case 'folder':
				return { element: node, collapsible: true, collapsed: node.folded, children: node.children.map(child => this.treeElement(child)) };
			case 'sessions':
				return { element: node, collapsible: true, collapsed: node.folded, children: node.children.map(child => this.treeElement(child)) };
			default:
				return { element: node, collapsible: false };
		}
	}

	/** The workspace folders, in order. */
	private folders() {
		return this._workspaceContextService.getWorkspace().folders.map(folder => ({ key: folder.uri.toString(), name: folder.name }));
	}

	/** The sessions to list: every session except background ones. */
	private sessions(): SessionListSession[] {
		const folderKeys = this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri.toString());
		const contains = (folderKey: string, path: URI) => this._uriIdentityService.extUri.isEqualOrParent(path, URI.parse(folderKey));
		return this._runtimeSessionService.activeSessions
			.filter(session => session.metadata.sessionMode !== LanguageRuntimeSessionMode.Background)
			.map(session => ({
				id: session.sessionId,
				name: session.dynState.sessionName,
				state: session.getRuntimeState(),
				notebook: session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook,
				folderKey: sessionFolderKey(folderKeys, this.sessionPath(session), contains),
			}));
	}

	/** The path that decides a session's folder: its notebook, else its start folder. */
	private sessionPath(session: ILanguageRuntimeSession): URI | undefined {
		if (session.metadata.notebookUri) {
			return session.metadata.notebookUri;
		}
		return session.metadata.workingDirectory ? URI.file(session.metadata.workingDirectory) : undefined;
	}

	private foldedIds(): Set<string> {
		try {
			const value = JSON.parse(this._storageService.get(FOLDED_FOLDERS_STORAGE_KEY, StorageScope.WORKSPACE, '[]'));
			return new Set(Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []);
		} catch {
			return new Set();
		}
	}

	private storeFolded(id: string, folded: boolean): void {
		const keys = this.foldedIds();
		if (keys.has(id) === folded) {
			return;
		}
		if (folded) {
			keys.add(id);
		} else {
			keys.delete(id);
		}
		this._storageService.store(FOLDED_FOLDERS_STORAGE_KEY, JSON.stringify([...keys]), StorageScope.WORKSPACE, StorageTarget.USER);
	}

	/** Selects the foreground session's row. The selection only ever shows the foreground session. */
	private syncSelection(): void {
		const foregroundId = this._runtimeSessionService.foregroundSession?.sessionId;
		const node = foregroundId === undefined ? undefined : this._nodesById.get(`session:${foregroundId}`);
		this._tree.setSelection(node ? [node] : []);
	}

	/**
	 * Does what a row does on a click, Enter or Space.
	 * @param fromKeyboard Whether a key opened the row. A click on a folder line folds it already.
	 */
	private openRow(node: SessionListNode, fromKeyboard: boolean): void {
		switch (node.kind) {
			case 'folder':
			case 'sessions':
				if (fromKeyboard) {
					this._tree.toggleCollapsed(node);
				}
				break;
			case 'session':
				this.selectSession(node.session.id);
				break;
			case 'newSession':
				this.runCommand(START_NEW_CONSOLE_SESSION_COMMAND_ID);
				break;
			case 'addFolder':
				this.runCommand(ADD_ROOT_FOLDER_COMMAND_ID);
				break;
			case 'openFolder':
				this.runCommand(OPEN_FOLDER_COMMAND_ID);
				break;
		}
		// A click selects the row it lands on. Put the selection back on the foreground session.
		this.syncSelection();
	}

	/**
	 * Makes a session the foreground session. A console session shows in the
	 * Console, which opens without taking focus if it is not showing. A
	 * notebook session opens its notebook, which takes focus.
	 */
	private async selectSession(sessionId: string): Promise<void> {
		const session = this._runtimeSessionService.activeSessions.find(candidate => candidate.sessionId === sessionId);
		if (!session) {
			return;
		}
		try {
			if (session.metadata.notebookUri) {
				await this._editorService.openEditor({ resource: session.metadata.notebookUri });
				return;
			}
			this._runtimeSessionService.foregroundSession = session;
			this.syncSelection();
			if (!this._viewsService.isViewContainerVisible(CONSOLE_CONTAINER_ID)) {
				await this._viewsService.openViewContainer(CONSOLE_CONTAINER_ID, false);
			}
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	/** Runs a command. A failed command shows an error. */
	private async runCommand(commandId: string, ...args: unknown[]): Promise<void> {
		try {
			await this._commandService.executeCommand(commandId, ...args);
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	/** The items of a folder's menu. */
	folderMenuItems(node: SessionListFolderNode): FolderMenuItem[] {
		const uri = URI.parse(node.folder.key);
		const items: FolderMenuItem[] = [];
		const revealLabel = revealInOSLabel();
		if (revealLabel !== undefined && uri.scheme === 'file') {
			items.push({ label: revealLabel, run: () => this.runCommand(REVEAL_IN_OS_COMMAND_ID, uri) });
		}
		items.push({
			label: localize('positron.newUI.closeFolder', "Close Folder"),
			run: async () => {
				try {
					await this._workspaceEditingService.removeFolders([uri]);
				} catch (error) {
					this._notificationService.error(error);
				}
			},
		});
		return items;
	}

	/**
	 * Opens a folder's menu. When it closes, focus comes back to the list: to
	 * the folder line, or after Close Folder to the row update() picks.
	 */
	private openFolderMenu(node: SessionListFolderNode, anchor: HTMLElement | { x: number; y: number }): void {
		this._tree.setFocus([node]);
		this._showFolderMenu(anchor, this.folderMenuItems(node), () => this._tree.domFocus());
	}
}

/** The label of the reveal command, taken from the command's own menu item, or undefined where it does not exist. */
function revealInOSLabel(): string | undefined {
	if (!CommandsRegistry.getCommand(REVEAL_IN_OS_COMMAND_ID)) {
		return undefined;
	}
	for (const menuId of [MenuId.OpenEditorsContext, MenuId.ExplorerContext]) {
		for (const item of MenuRegistry.getMenuItems(menuId)) {
			if (isIMenuItem(item) && item.command.id === REVEAL_IN_OS_COMMAND_ID) {
				const title = item.command.title;
				return typeof title === 'string' ? title : title.value;
			}
		}
	}
	return undefined;
}
