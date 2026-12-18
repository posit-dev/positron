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
import { Disposable, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { basename } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { MenuId, MenuRegistry, isIMenuItem } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { SIDE_BAR_BACKGROUND } from '../../../../common/theme.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IWorkbenchLayoutService, Position } from '../../../../services/layout/browser/layoutService.js';
import { IResourceUsageHistoryService } from '../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { LanguageRuntimeSessionMode, RuntimeExitReason, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronNewUINotebooksService, notebookStatusWord } from '../../../../services/positronNewUI/common/newUINotebooks.js';
import { buildSessionList, CHANGE_NOTEBOOK_KERNEL_COMMAND_ID, flattenSessionList, focusAfterUpdate, FOLDED_FOLDERS_STORAGE_KEY, NO_FOLDER_KEY, notebookStateKind, SHOW_NEW_SESSION_PICKER_COMMAND_ID, SessionListFolderNode, SessionListNode, SessionListNotebook, SessionListNotebookNode, SessionListSession, SessionListSessionNode, SessionListTopNode, sessionFolderKey, sessionStartFolderUri, sessionStateKind, sessionStateWord } from '../../../../services/positronNewUI/common/newUISessionList.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IWorkspaceEditingService } from '../../../../services/workspaces/common/workspaceEditing.js';
import { buildSessionCard, SessionCardServices } from './newUISessionCard.js';

/** The command the Add Folder to Workspace row runs. */
export const ADD_ROOT_FOLDER_COMMAND_ID = 'workbench.action.addRootFolder';

/** The command the Open Folder row runs. */
export const OPEN_FOLDER_COMMAND_ID = 'workbench.action.files.openFolder';

/** The command that opens the Manage Workspace Trust editor. */
export const MANAGE_TRUST_COMMAND_ID = 'workbench.trust.manage';

/** The command that reveals a folder in the operating system's file manager. Desktop only. */
export const REVEAL_IN_OS_COMMAND_ID = 'revealFileInOS';

/** The setting that shows the actions that open a notebook's console. */
const SHOW_NOTEBOOK_CONSOLE_ACTIONS_KEY = 'console.showNotebookConsoleActions';

/** The height of a row, in pixels. */
const ROW_HEIGHT = 22;

/** The height of a folder's trust row, which has two lines. */
const TRUST_ROW_HEIGHT = 36;

/** An item of a row's menu. */
export interface RowMenuItem {
	readonly label: string;
	readonly run: () => Promise<void>;
	/** Whether the item shows but cannot be picked. */
	readonly disabled?: boolean;
	/** Whether the item removes something, which the menu shows in its own style. */
	readonly destructive?: boolean;
	/** Whether a separator comes before the item. */
	readonly separatorBefore?: boolean;
}

/** Shows a row's menu. A function, so tests can see the items without a real menu. */
export type ShowRowMenu = (anchor: HTMLElement | { x: number; y: number }, items: readonly RowMenuItem[], onClose: () => void) => void;

class SessionListDelegate implements IListVirtualDelegate<SessionListNode> {
	getHeight(node: SessionListNode): number {
		return node.kind === 'trust' ? TRUST_ROW_HEIGHT : ROW_HEIGHT;
	}

	getTemplateId(node: SessionListNode): string {
		switch (node.kind) {
			case 'folder':
				return FolderRenderer.TEMPLATE_ID;
			case 'trust':
				return TrustRenderer.TEMPLATE_ID;
			case 'sessions':
				return GroupRenderer.TEMPLATE_ID;
			case 'session':
				return SessionRenderer.TEMPLATE_ID;
			case 'notebook':
				return NotebookRenderer.TEMPLATE_ID;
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
		const menuButton = append(row, rowButton(Codicon.ellipsis, localize('positron.newUI.folderActions', "Folder Actions")));
		menuButton.classList.add('positron-session-list-folder-menu');
		return { name, count, menuButton, disposables: new DisposableStore() };
	}

	renderElement(treeNode: ITreeNode<SessionListNode, void>, _index: number, template: FolderTemplate): void {
		const node = treeNode.element as SessionListFolderNode;
		template.disposables.clear();
		template.name.textContent = node.folder.name;
		template.count.textContent = node.runningCount > 0 ? runningCountLabel(node.runningCount) : '';
		const hasMenu = node.folder.key !== NO_FOLDER_KEY;
		template.menuButton.hidden = !hasMenu;
		if (hasMenu) {
			template.disposables.add(onRowButtonClick(template.menuButton, () => this._openMenu(node, template.menuButton)));
		}
	}

	disposeElement(_node: ITreeNode<SessionListNode, void>, _index: number, template: FolderTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: FolderTemplate): void {
		template.disposables.dispose();
	}
}

/** Draws a folder's trust row: what is wrong on one line, and "Manage" on the next. The whole row opens the trust editor. */
class TrustRenderer implements ITreeRenderer<SessionListNode, void, HTMLElement> {
	static readonly TEMPLATE_ID = 'trust';
	readonly templateId = TrustRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): HTMLElement {
		const row = append(container, $('.positron-session-list-trust'));
		append(row, $('span.positron-session-list-trust-message')).textContent = trustMessage();
		append(row, $('span.positron-session-list-trust-manage')).textContent = localize('positron.newUI.manageTrust', "Manage");
		return row;
	}

	renderElement(): void { }

	disposeTemplate(): void { }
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
	readonly menuButton: HTMLButtonElement;
	readonly disposables: DisposableStore;
}

/**
 * Draws a session row: a state dot, the session's name, and a "..." button
 * that shows on the selected row, on hover and on focus. The button is a
 * mouse shortcut to the row's menu, which the keyboard opens too.
 */
class SessionRenderer implements ITreeRenderer<SessionListNode, void, SessionTemplate> {
	static readonly TEMPLATE_ID = 'session';
	readonly templateId = SessionRenderer.TEMPLATE_ID;

	/**
	 * @param _openMenu Opens the row's menu.
	 * @param _setupCard Shows the session's details card while the pointer rests on the row.
	 */
	constructor(
		private readonly _openMenu: (node: SessionListSessionNode, anchor: HTMLElement) => void,
		private readonly _setupCard: (row: HTMLElement, node: SessionListSessionNode) => IDisposable,
	) { }

	renderTemplate(container: HTMLElement): SessionTemplate {
		const row = append(container, $('.positron-session-list-session'));
		const dot = append(row, $('span.positron-session-list-state'));
		dot.setAttribute('aria-hidden', 'true');
		const name = append(row, $('span.positron-session-list-session-name'));
		const buttons = append(row, $('.positron-session-list-session-actions'));
		const menuButton = append(buttons, rowButton(Codicon.ellipsis, sessionActionsLabel()));
		menuButton.classList.add('positron-session-list-session-menu');
		return { row, dot, name, menuButton, disposables: new DisposableStore() };
	}

	renderElement(treeNode: ITreeNode<SessionListNode, void>, _index: number, template: SessionTemplate): void {
		const node = treeNode.element as SessionListSessionNode;
		const { session } = node;
		template.disposables.clear();
		template.dot.className = `positron-session-list-state ${sessionStateKind(session.state)}`;
		template.name.textContent = session.name;
		// The details card names the session and its state, so the row has no title of its own.
		template.disposables.add(this._setupCard(template.row, node));
		template.disposables.add(onRowButtonClick(template.menuButton, () => this._openMenu(node, template.menuButton)));
	}

	disposeElement(_node: ITreeNode<SessionListNode, void>, _index: number, template: SessionTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: SessionTemplate): void {
		template.disposables.dispose();
	}
}

/** Makes a button for a row. It is hidden from screen readers and is not a Tab stop: the list is one Tab stop. */
function rowButton(icon: ThemeIcon, title: string): HTMLButtonElement {
	const button = $<HTMLButtonElement>('button.positron-session-list-row-button');
	button.type = 'button';
	button.tabIndex = -1;
	button.title = title;
	button.setAttribute('aria-hidden', 'true');
	append(button, $(`span${ThemeIcon.asCSSSelector(icon)}`));
	return button;
}

/** Runs an action when a row button is clicked. The press does not reach the list, so it does not select or fold the row. */
function onRowButtonClick(button: HTMLButtonElement, action: () => void): DisposableStore {
	const disposables = new DisposableStore();
	for (const type of [EventType.POINTER_DOWN, EventType.MOUSE_DOWN]) {
		disposables.add(addDisposableListener(button, type, e => e.stopPropagation()));
	}
	disposables.add(addDisposableListener(button, EventType.CLICK, e => {
		e.preventDefault();
		e.stopPropagation();
		action();
	}));
	return disposables;
}

interface NotebookTemplate {
	readonly row: HTMLElement;
	readonly dot: HTMLElement;
	readonly name: HTMLElement;
	readonly kernel: HTMLElement;
	readonly menuButton: HTMLButtonElement;
	readonly disposables: DisposableStore;
}

/**
 * Draws the row of a notebook that is open with no session: a state dot, the
 * notebook's name, the selected kernel's name, and a "..." button that opens
 * the row's menu.
 */
class NotebookRenderer implements ITreeRenderer<SessionListNode, void, NotebookTemplate> {
	static readonly TEMPLATE_ID = 'notebook';
	readonly templateId = NotebookRenderer.TEMPLATE_ID;

	constructor(private readonly _openMenu: (node: SessionListNotebookNode, anchor: HTMLElement) => void) { }

	renderTemplate(container: HTMLElement): NotebookTemplate {
		const row = append(container, $('.positron-session-list-session'));
		const dot = append(row, $('span.positron-session-list-state'));
		dot.setAttribute('aria-hidden', 'true');
		const name = append(row, $('span.positron-session-list-session-name'));
		const kernel = append(row, $('span.positron-session-list-notebook-kernel'));
		const buttons = append(row, $('.positron-session-list-session-actions'));
		const menuButton = append(buttons, rowButton(Codicon.ellipsis, sessionActionsLabel()));
		menuButton.classList.add('positron-session-list-session-menu');
		return { row, dot, name, kernel, menuButton, disposables: new DisposableStore() };
	}

	renderElement(treeNode: ITreeNode<SessionListNode, void>, _index: number, template: NotebookTemplate): void {
		const node = treeNode.element as SessionListNotebookNode;
		template.disposables.clear();
		template.dot.className = `positron-session-list-state ${notebookStateKind(node.notebook.status)}`;
		template.name.textContent = node.notebook.name;
		template.kernel.textContent = node.notebook.kernelName ?? '';
		template.row.title = notebookAriaLabel(node.notebook);
		template.disposables.add(onRowButtonClick(template.menuButton, () => this._openMenu(node, template.menuButton)));
	}

	disposeElement(_node: ITreeNode<SessionListNode, void>, _index: number, template: NotebookTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: NotebookTemplate): void {
		template.disposables.dispose();
	}
}

interface ActionRowTemplate {
	readonly row: HTMLElement;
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
		return { row, icon, label };
	}

	renderElement(treeNode: ITreeNode<SessionListNode, void>, _index: number, template: ActionRowTemplate): void {
		const node = treeNode.element;
		const icon = node.kind === 'newSession' ? Codicon.add : node.kind === 'addFolder' ? Codicon.newFolder : Codicon.folderOpened;
		template.icon.className = `positron-session-list-action-icon ${ThemeIcon.asClassName(icon)}`;
		template.label.textContent = rowLabel(node);
		// Add Folder and Open Folder sit beside the folders, not in one, so they start where a
		// folder's arrow starts.
		template.row.classList.toggle('top-level', treeNode.depth === 1);
	}

	disposeTemplate(): void { }
}

function runningCountLabel(count: number): string {
	return localize('positron.newUI.runningCount', "{0} running", count);
}

/** Whether a session in a state can restart. Other states make the restart fail or wait. */
function canRestart(state: RuntimeState): boolean {
	return state === RuntimeState.Idle || state === RuntimeState.Ready || state === RuntimeState.Busy || state === RuntimeState.Exited;
}

function restartSessionLabel(): string {
	return localize('positron.newUI.restartSession', "Restart Session");
}

function sessionDetailsLabel(): string {
	return localize('positron.newUI.sessionDetails', "Session Details");
}

function sessionActionsLabel(): string {
	return localize('positron.newUI.sessionActions', "Session Actions");
}

function changeKernelLabel(): string {
	return localize('positron.newUI.changeKernel', "Change Kernel...");
}

function notebookAriaLabel(notebook: SessionListNotebook): string {
	return notebook.kernelName
		? localize('positron.newUI.notebookRowWithKernel', "{0}, {1}, {2}", notebook.name, notebook.kernelName, notebookStatusWord(notebook.status))
		: localize('positron.newUI.notebookRow', "{0}, {1}", notebook.name, notebookStatusWord(notebook.status));
}

function trustMessage(): string {
	return localize('positron.newUI.trustFolder', "Trust this folder to run code");
}

function sessionsLabel(): string {
	return localize('positron.newUI.sessions', "Sessions");
}

function sessionAriaLabel(session: SessionListSession): string {
	return session.interpreterName
		? localize('positron.newUI.notebookSessionRow', "{0}, {1}, {2}", session.name, session.interpreterName, sessionStateWord(session.state))
		: localize('positron.newUI.sessionRow', "{0}, {1}", session.name, sessionStateWord(session.state));
}

/** The text of a row, for type-to-find and for screen readers. */
function rowLabel(node: SessionListNode): string {
	switch (node.kind) {
		case 'folder':
			return node.folder.name;
		case 'trust':
			return trustMessage();
		case 'sessions':
			return sessionsLabel();
		case 'session':
			return node.session.name;
		case 'notebook':
			return node.notebook.name;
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

	/** Whether workspace trust has loaded. Until then the window reads as not trusted, which may not be so. */
	private _trustLoaded = false;

	/**
	 * @param container The element the list draws in.
	 * @param _showRowMenu Shows a folder's or a session's menu.
	 */
	constructor(
		container: HTMLElement,
		private readonly _showRowMenu: ShowRowMenu,
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IEditorService private readonly _editorService: IEditorService,
		@IHostService private readonly _hostService: IHostService,
		@IHoverService private readonly _hoverService: IHoverService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILabelService private readonly _labelService: ILabelService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IPositronConsoleService private readonly _positronConsoleService: IPositronConsoleService,
		@IPositronNewUINotebooksService private readonly _notebooksService: IPositronNewUINotebooksService,
		@IResourceUsageHistoryService private readonly _resourceUsageHistoryService: IResourceUsageHistoryService,
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
		@IStorageService private readonly _storageService: IStorageService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkspaceEditingService private readonly _workspaceEditingService: IWorkspaceEditingService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
	) {
		super();

		const element = append(container, $('.positron-session-list'));
		this._tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<SessionListNode, void>,
			'PositronNewUISessionList',
			element,
			new SessionListDelegate(),
			[
				new FolderRenderer((node, anchor) => this.openRowMenu(node, anchor)),
				new TrustRenderer(),
				new GroupRenderer(),
				new SessionRenderer((node, anchor) => this.openRowMenu(node, anchor), (row, node) => this.setupSessionCard(row, node)),
				new NotebookRenderer((node, anchor) => this.openRowMenu(node, anchor)),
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
						if (node.kind === 'notebook') {
							return notebookAriaLabel(node.notebook);
						}
						if (node.kind === 'trust') {
							return localize('positron.newUI.trustRow', "{0}, {1}", trustMessage(), localize('positron.newUI.manageWorkspaceTrust', "Manage Workspace Trust"));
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
			const node = e.element;
			if ((node?.kind === 'folder' && node.folder.key !== NO_FOLDER_KEY) || node?.kind === 'session' || node?.kind === 'notebook') {
				e.browserEvent.preventDefault();
				const anchor = e.anchor;
				// From the keyboard, the anchor is the row. The menu would mark its anchor expanded
				// and then remove aria-expanded, which is the tree's folded state on a folder row,
				// so the menu opens at the row's lower left corner instead.
				let point: { x: number; y: number };
				if (isHTMLElement(anchor)) {
					const rect = anchor.getBoundingClientRect();
					point = { x: rect.left, y: rect.bottom };
				} else {
					point = { x: anchor.posx, y: anchor.posy };
				}
				this.openRowMenu(node, point);
			}
		}));

		this._register(Event.any<unknown>(
			this._runtimeSessionService.onWillStartSession,
			this._runtimeSessionService.onDidChangeRuntimeState,
			this._runtimeSessionService.onDidDeleteRuntimeSession,
			this._runtimeSessionService.onDidUpdateSessionName,
			this._runtimeSessionService.onDidUpdateNotebookSessionUri,
			this._notebooksService.onDidChange,
			this._workspaceContextService.onDidChangeWorkspaceFolders,
			this._workspaceContextService.onDidChangeWorkbenchState,
			this._workspaceTrustManagementService.onDidChangeTrust,
		)(() => this.update()));
		this._workspaceTrustManagementService.workspaceTrustInitialized.then(() => {
			if (this._store.isDisposed) {
				return;
			}
			this._trustLoaded = true;
			// Trust rows show only in a window that is not trusted. Otherwise the list is already right.
			if (!this._workspaceTrustManagementService.isWorkspaceTrusted()) {
				this.update();
			}
		});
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
		const untrusted = this._trustLoaded && !this._workspaceTrustManagementService.isWorkspaceTrusted();
		const after = buildSessionList(this.folders(), this.sessions(), this.foldedIds(), this.notebooks(), untrusted);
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

	/**
	 * The sessions to list: every session except background ones. An exited
	 * notebook session is left out when its notebook has another session, as
	 * after a crash and a new start.
	 */
	private sessions(): SessionListSession[] {
		const folderKeys = this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri.toString());
		const listed = this.listedSessions();
		return listed
			.filter(session => !(
				session.getRuntimeState() === RuntimeState.Exited &&
				session.metadata.notebookUri &&
				listed.some(other => other !== session && other.metadata.notebookUri && this._uriIdentityService.extUri.isEqual(other.metadata.notebookUri, session.metadata.notebookUri))
			))
			.map(session => ({
				id: session.sessionId,
				// A notebook session is named by its notebook's file, as the notebook's editor tab is.
				name: session.metadata.notebookUri ? basename(session.metadata.notebookUri) : session.dynState.sessionName,
				interpreterName: session.metadata.notebookUri ? session.dynState.sessionName : undefined,
				state: session.getRuntimeState(),
				notebook: session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook,
				folderKey: sessionFolderKey(folderKeys, this.sessionPath(session), this.folderContains),
				notebookKey: session.metadata.notebookUri?.toString(),
			}));
	}

	/** The sessions the list can show: every session except background ones. */
	private listedSessions(): ILanguageRuntimeSession[] {
		return this._runtimeSessionService.activeSessions.filter(session => session.metadata.sessionMode !== LanguageRuntimeSessionMode.Background);
	}

	private readonly folderContains = (folderKey: string, path: URI) => this._uriIdentityService.extUri.isEqualOrParent(path, URI.parse(folderKey));

	/** The notebooks open in the Positron notebook editor that have no session in the list of sessions. */
	private notebooks(): SessionListNotebook[] {
		const folderKeys = this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri.toString());
		const sessionNotebooks = this.listedSessions().map(session => session.metadata.notebookUri).filter((uri): uri is URI => !!uri);
		return this._notebooksService.getOpenNotebooks()
			.filter(notebook => !sessionNotebooks.some(uri => this._uriIdentityService.extUri.isEqual(uri, notebook.uri)))
			.map(notebook => ({
				key: notebook.uri.toString(),
				name: basename(notebook.uri),
				status: notebook.status,
				kernelName: notebook.kernelName,
				folderKey: sessionFolderKey(folderKeys, notebook.uri, this.folderContains),
			}));
	}

	/** The path that decides a session's folder: its notebook, else its start folder. */
	private sessionPath(session: ILanguageRuntimeSession): URI | undefined {
		if (session.metadata.notebookUri) {
			return session.metadata.notebookUri;
		}
		const workingDirectory = session.metadata.workingDirectory;
		if (!workingDirectory) {
			return undefined;
		}
		return sessionStartFolderUri(workingDirectory, this._workspaceContextService.getWorkspace().folders.at(0)?.uri);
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
			case 'trust':
				this.runCommand(MANAGE_TRUST_COMMAND_ID);
				break;
			case 'session':
				this.selectSession(node.session.id);
				break;
			case 'notebook':
				this.openNotebook(URI.parse(node.notebook.key));
				break;
			case 'newSession':
				this.runCommand(SHOW_NEW_SESSION_PICKER_COMMAND_ID, node.folderKey, this.focusedRowElement());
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
	 * Makes a session the foreground session. No view opens and focus stays in
	 * the list: a notebook session's notebook is not opened, and a hidden
	 * Console stays hidden.
	 */
	private selectSession(sessionId: string): void {
		const session = this._runtimeSessionService.activeSessions.find(candidate => candidate.sessionId === sessionId);
		if (!session) {
			return;
		}
		this._runtimeSessionService.foregroundSession = session;
		this.syncSelection();
	}

	/** Opens a notebook, or shows it where it is already open. A failure shows an error. */
	private async openNotebook(uri: URI): Promise<void> {
		try {
			await this._editorService.openEditor({ resource: uri, options: { revealIfOpened: true } });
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
	folderMenuItems(node: SessionListFolderNode): RowMenuItem[] {
		const uri = URI.parse(node.folder.key);
		const items: RowMenuItem[] = [];
		const revealLabel = revealInOSLabel();
		if (revealLabel !== undefined && uri.scheme === 'file') {
			items.push({ label: revealLabel, run: () => this.runCommand(REVEAL_IN_OS_COMMAND_ID, uri) });
		}
		// In a window with one folder, that folder is this window's, and opening it again only
		// brings this window forward. So the item shows only in a window with several folders.
		if (this._workspaceContextService.getWorkbenchState() === WorkbenchState.WORKSPACE) {
			items.push({
				label: localize('positron.newUI.openFolderInNewWindow', "Open in New Window"),
				run: async () => {
					try {
						await this._hostService.openWindow([{ folderUri: uri }], { forceNewWindow: true });
					} catch (error) {
						this._notificationService.error(error);
					}
				},
			});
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
	 * The items of a session row's menu: Session Details, then Interrupt and
	 * Restart, then for a notebook session the kernel badge's actions, then
	 * Delete. Interrupt and Restart show as unavailable in states where the
	 * session cannot do them.
	 */
	sessionMenuItems(node: SessionListSessionNode): RowMenuItem[] {
		// Read the session live: its state and its notebook can change after the list draws the row.
		const session = this.liveSession(node);
		const state = session?.getRuntimeState() ?? node.session.state;
		const items: RowMenuItem[] = [
			{ label: sessionDetailsLabel(), run: async () => this.showSessionDetails(node, this.focusedRowElement()) },
			{
				label: localize('positron.newUI.interruptSession', "Interrupt"),
				run: () => this.interruptSession(node),
				disabled: state !== RuntimeState.Busy,
				separatorBefore: true,
			},
			{ label: restartSessionLabel(), run: () => this.restartSession(node), disabled: !canRestart(state) },
		];
		const uri = session?.metadata.notebookUri;
		if (session && uri) {
			const kernelItems: RowMenuItem[] = [];
			if (this.isOpenInNotebookEditor(uri)) {
				kernelItems.push({ label: changeKernelLabel(), run: () => this.runCommand(CHANGE_NOTEBOOK_KERNEL_COMMAND_ID, uri) });
			}
			if (this.isRunningNotebookSession(session.sessionId, uri, session.getRuntimeState())) {
				kernelItems.push({ label: localize('positron.newUI.shutdownKernel', "Shutdown Kernel"), run: () => this.shutdownNotebookKernel(node, uri) });
				if (this._configurationService.getValue<boolean>(SHOW_NOTEBOOK_CONSOLE_ACTIONS_KEY) === true) {
					kernelItems.push({
						label: localize('positron.newUI.openNotebookConsole', "Open Notebook Console"),
						run: async () => this._positronConsoleService.showNotebookConsole(uri, true),
					});
				}
			}
			items.push(...kernelItems.map((item, index) => index === 0 ? { ...item, separatorBefore: true } : item));
		}
		items.push({
			label: localize('positron.newUI.deleteSession', "Delete Session"),
			run: () => this.deleteSession(node),
			destructive: true,
			separatorBefore: true,
		});
		return items;
	}

	/** The items of the menu of a notebook that is open with no session. */
	notebookMenuItems(node: SessionListNotebookNode): RowMenuItem[] {
		return [{ label: changeKernelLabel(), run: () => this.runCommand(CHANGE_NOTEBOOK_KERNEL_COMMAND_ID, URI.parse(node.notebook.key)) }];
	}

	/** Whether a notebook is open in the Positron notebook editor, where its kernel picker is. */
	private isOpenInNotebookEditor(uri: URI): boolean {
		return this._notebooksService.getOpenNotebooks().some(notebook => this._uriIdentityService.extUri.isEqual(notebook.uri, uri));
	}

	/**
	 * Whether a session is its notebook's current session and is running: the
	 * states in which the kernel badge offers Shutdown and the notebook console.
	 * An exited row can share its notebook with a newer session, which these
	 * actions would reach instead, because they look the session up by notebook.
	 */
	private isRunningNotebookSession(sessionId: string, uri: URI, state: RuntimeState): boolean {
		if (this._runtimeSessionService.getNotebookSessionForNotebookUri(uri)?.sessionId !== sessionId) {
			return false;
		}
		return state !== RuntimeState.Exited && state !== RuntimeState.Exiting && state !== RuntimeState.Restarting && state !== RuntimeState.Uninitialized;
	}

	/**
	 * Shuts down a notebook's kernel, without asking first, as the kernel badge
	 * does. Focus moves to the row. When the row goes, update() moves focus to
	 * the notebook's row with no session. A failure shows an error.
	 */
	private async shutdownNotebookKernel(node: SessionListSessionNode, uri: URI): Promise<void> {
		this.focusRow(node);
		try {
			await this._runtimeSessionService.shutdownNotebookSession(uri, RuntimeExitReason.Shutdown, 'User picked Shutdown Kernel in the side bar');
		} catch (error) {
			this._notificationService.error(localize('positron.newUI.shutdownKernelFailed', "Shutting down the kernel of {0} failed: {1}", basename(uri), error instanceof Error ? error.message : String(error)));
		}
	}

	/**
	 * Restarts a session. Focus moves to its row. A failed restart shows an
	 * error. If the user declines to interrupt a busy session, nothing
	 * happens. A session that has moved, since the menu opened, to a state
	 * that cannot restart is left alone: a restart asked for while it starts
	 * waits and fails.
	 */
	private async restartSession(node: SessionListSessionNode): Promise<void> {
		this.focusRow(node);
		const session = this.liveSession(node);
		if (!session || !canRestart(session.getRuntimeState())) {
			return;
		}
		try {
			await this._runtimeSessionService.restartSession(session.sessionId, 'User picked Restart Session in the side bar');
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	/** Interrupts a busy session. Focus moves to its row. A failure shows an error. */
	private async interruptSession(node: SessionListSessionNode): Promise<void> {
		this.focusRow(node);
		const session = this.liveSession(node);
		if (session?.getRuntimeState() !== RuntimeState.Busy) {
			return;
		}
		try {
			await session.interrupt();
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	/**
	 * Deletes a session, as the Console's trash button does. Focus moves to
	 * the row; when the row goes, update() picks the next row. If the user
	 * declines to interrupt a busy session, the row stays. The Console
	 * service shows any failure.
	 */
	private async deleteSession(node: SessionListSessionNode): Promise<void> {
		this.focusRow(node);
		await this._positronConsoleService.deleteConsole(node.session.id);
	}

	/** The session of a row, if it still exists. */
	private liveSession(node: SessionListSessionNode): ILanguageRuntimeSession | undefined {
		return this._runtimeSessionService.activeSessions.find(candidate => candidate.sessionId === node.session.id);
	}

	/**
	 * Opens a session's details card beside its row and moves focus into it.
	 * Focus moves to the row first, so the card gives focus back to the list
	 * when it closes. Does nothing if the session is gone.
	 */
	private showSessionDetails(node: SessionListSessionNode, anchor: HTMLElement): void {
		this.focusRow(node);
		const session = this.liveSession(node);
		if (!session) {
			return;
		}
		// A card that stays open for another row would keep this one from showing.
		this._hoverService.hideHover(true);
		this._hoverService.showInstantHover({
			id: `positron-session-details:${session.sessionId}`,
			content: buildSessionCard(session, this.cardServices()),
			target: anchor,
			position: { hoverPosition: this.cardPosition() },
			appearance: { showPointer: true },
			persistence: { sticky: true },
			// Records where focus was, so Escape gives focus back to the list.
			trapFocus: true,
		}, true);
	}

	/** Shows a session's details card while the pointer rests on its row. */
	private setupSessionCard(row: HTMLElement, node: SessionListSessionNode): IDisposable {
		return this._hoverService.setupDelayedHover(row, () => {
			const session = this.liveSession(node);
			return {
				// One id per session, so moving within the row does not build the card again.
				id: `positron-session-card:${node.session.id}`,
				content: session ? buildSessionCard(session, this.cardServices()) : '',
				position: { hoverPosition: this.cardPosition() },
				appearance: { showPointer: true },
			};
		}, { groupId: 'positron-session-list' });
	}

	private cardServices(): SessionCardServices {
		return { labelService: this._labelService, workspaceContextService: this._workspaceContextService, resourceUsageHistoryService: this._resourceUsageHistoryService };
	}

	/** The side of a row its details card shows on: away from the window's edge. */
	private cardPosition(): HoverPosition {
		return this._layoutService.getSideBarPosition() === Position.LEFT ? HoverPosition.RIGHT : HoverPosition.LEFT;
	}

	private focusRow(node: SessionListNode): void {
		this._tree.setFocus([node]);
		this._tree.domFocus();
	}

	/** The focused row's element, else the list's element. */
	private focusedRowElement(): HTMLElement {
		const list = this._tree.getHTMLElement();
		return list.querySelector<HTMLElement>('.monaco-list-row.focused') ?? list;
	}

	/**
	 * Opens a folder's or a session's menu. When it closes, focus comes back
	 * to the list: to the row, or after Close Folder to the row update() picks.
	 */
	private openRowMenu(node: SessionListFolderNode | SessionListSessionNode | SessionListNotebookNode, anchor: HTMLElement | { x: number; y: number }): void {
		this._tree.setFocus([node]);
		const items = node.kind === 'folder' ? this.folderMenuItems(node) : node.kind === 'session' ? this.sessionMenuItems(node) : this.notebookMenuItems(node);
		this._showRowMenu(anchor, items, () => this._tree.domFocus());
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
