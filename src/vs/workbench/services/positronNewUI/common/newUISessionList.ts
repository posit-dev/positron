/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { NewUINotebookStatus } from './newUINotebooks.js';
import { RuntimeState } from '../../languageRuntime/common/languageRuntimeService.js';
import { newUIStorageKey } from './newUIStorageKeys.js';

/** The folder lines and Sessions labels the user folded in the side bar's folder list, as a JSON array of row ids. WORKSPACE scope. */
export const FOLDED_FOLDERS_STORAGE_KEY = newUIStorageKey('sidebar.foldedFolders');

/** The key of the folder line shown when the window has no folder open. */
export const NO_FOLDER_KEY = '';

/**
 * The command that opens the interpreter picker for a New Session row. Its
 * arguments are the key of the folder to start in and the element the picker
 * opens next to. The language runtime code registers it, because it starts
 * the sessions.
 */
export const SHOW_NEW_SESSION_PICKER_COMMAND_ID = 'positron.newUI.showNewSessionPicker';

/**
 * The command that opens a notebook in the Positron notebook editor and shows
 * its kernel picker. Its argument is the notebook's URI. It is registered by
 * the Positron notebook code, which the side bar cannot import.
 */
export const CHANGE_NOTEBOOK_KERNEL_COMMAND_ID = 'positron.newUI.changeNotebookKernel';

/**
 * The start folder a session started in a folder gets: the local path, or the
 * remote path in a remote window. A remote Windows path loses the slash a URI
 * puts before its drive letter (`/c:/Users` becomes `c:/Users`).
 */
export function sessionStartPath(folder: URI): string {
	if (folder.scheme === Schemas.file) {
		return folder.fsPath;
	}
	return /^\/[a-zA-Z]:/.test(folder.path) ? folder.path.slice(1) : folder.path;
}

/**
 * A session's start folder as a URI. In a remote window the start folder is a
 * remote path, so it takes the scheme and host of the first workspace folder.
 *
 * @param workingDirectory The session's start folder.
 * @param firstFolder The first workspace folder, if any.
 */
export function sessionStartFolderUri(workingDirectory: string, firstFolder: URI | undefined): URI {
	if (!firstFolder || firstFolder.scheme === Schemas.file) {
		return URI.file(workingDirectory);
	}
	return firstFolder.with({ path: workingDirectory.startsWith('/') ? workingDirectory : `/${workingDirectory}` });
}

/** A folder line in the list. */
export interface SessionListFolder {
	/** Names the folder across updates: its URI as a string, or NO_FOLDER_KEY. */
	readonly key: string;
	/** The folder's name. */
	readonly name: string;
}

/** A session, as the list needs it. */
export interface SessionListSession {
	readonly id: string;
	/** The row's text: the session's name, or for a notebook session its notebook's file name. */
	readonly name: string;
	/** For a notebook session, the session's own name, which names its interpreter. */
	readonly interpreterName?: string;
	readonly state: RuntimeState;
	/** True for a notebook session. */
	readonly notebook: boolean;
	/** The key of the folder the session goes under. */
	readonly folderKey: string;
	/** For a notebook session, its notebook's URI as a string. */
	readonly notebookKey?: string;
}

/** A notebook open in the notebook editor with no session, as the list needs it. */
export interface SessionListNotebook {
	/** The notebook's URI as a string. */
	readonly key: string;
	/** The notebook's file name. */
	readonly name: string;
	readonly status: NewUINotebookStatus;
	/** The selected kernel's runtime name, if a kernel is selected. */
	readonly kernelName: string | undefined;
	/** The key of the folder the notebook goes under. */
	readonly folderKey: string;
}

/** How a session's state dot looks. */
export type SessionStateKind = 'starting' | 'idle' | 'busy' | 'offline' | 'exited';

/** A folder line. Folding it hides its trust row and its groups. */
export interface SessionListFolderNode {
	readonly kind: 'folder';
	readonly id: string;
	readonly folder: SessionListFolder;
	/** The sessions under the folder that have not exited. */
	readonly runningCount: number;
	readonly folded: boolean;
	readonly children: readonly (SessionListTrustNode | SessionListGroupNode)[];
}

/** The row under a folder line while the window is not trusted. It opens the Manage Workspace Trust editor. */
export interface SessionListTrustNode {
	readonly kind: 'trust';
	readonly id: string;
	readonly folderKey: string;
}

/** The Sessions label under a folder. It holds the folder's session rows and its New Session row, and folds like a folder. */
export interface SessionListGroupNode {
	readonly kind: 'sessions';
	readonly id: string;
	readonly folderKey: string;
	readonly folded: boolean;
	readonly children: readonly (SessionListSessionNode | SessionListNotebookNode | SessionListNewSessionNode)[];
}

/** A session row. */
export interface SessionListSessionNode {
	readonly kind: 'session';
	readonly id: string;
	readonly session: SessionListSession;
}

/** A row for a notebook that is open with no session. Its menu has the kernel controls. */
export interface SessionListNotebookNode {
	readonly kind: 'notebook';
	readonly id: string;
	readonly notebook: SessionListNotebook;
}

/** The last row of a Sessions group. It starts a new session. */
export interface SessionListNewSessionNode {
	readonly kind: 'newSession';
	readonly id: string;
	readonly folderKey: string;
}

/** The row after the last folder: Add Folder to Workspace, or Open Folder when no folder is open. */
export interface SessionListFolderActionNode {
	readonly kind: 'addFolder' | 'openFolder';
	readonly id: string;
}

/** Any row of the list. */
export type SessionListNode = SessionListFolderNode | SessionListTrustNode | SessionListGroupNode | SessionListSessionNode | SessionListNotebookNode | SessionListNewSessionNode | SessionListFolderActionNode;

/** The rows at the top level of the list. */
export type SessionListTopNode = SessionListFolderNode | SessionListFolderActionNode;

/**
 * Picks the folder a session goes under. A notebook session goes under the
 * folder that holds its notebook. Any other session goes under the folder
 * that holds its start folder. If neither applies, it goes under the first
 * folder, which is where a console starts when it has no start folder.
 * @param folderKeys The folders' keys, in workspace order.
 * @param path The notebook, or the start folder, if the session has one.
 * @param contains Says whether a folder holds a path.
 * @returns The folder's key, or NO_FOLDER_KEY when there are no folders.
 */
export function sessionFolderKey<P>(folderKeys: readonly string[], path: P | undefined, contains: (folderKey: string, path: P) => boolean): string {
	if (folderKeys.length === 0) {
		return NO_FOLDER_KEY;
	}
	if (path !== undefined) {
		// With nested folders, the deepest folder that holds the path wins.
		const holders = folderKeys.filter(key => contains(key, path));
		if (holders.length > 0) {
			return holders.reduce((deepest, key) => key.length > deepest.length ? key : deepest);
		}
	}
	return folderKeys[0];
}

/** How the state dot of a notebook row with no session looks. */
export function notebookStateKind(status: NewUINotebookStatus): SessionStateKind {
	switch (status) {
		case 'awaitingTrust':
		case 'discovering':
		case 'switching':
			return 'starting';
		case 'exited':
			return 'exited';
		default:
			return 'offline';
	}
}

/** How the state dot of a session in a state looks. */
export function sessionStateKind(state: RuntimeState): SessionStateKind {
	switch (state) {
		case RuntimeState.Idle:
		case RuntimeState.Ready:
			return 'idle';
		case RuntimeState.Busy:
		case RuntimeState.Interrupting:
			return 'busy';
		case RuntimeState.Offline:
			return 'offline';
		case RuntimeState.Exited:
		case RuntimeState.Exiting:
			return 'exited';
		default:
			return 'starting';
	}
}

/** The word a screen reader and a tooltip give for a session's state. */
export function sessionStateWord(state: RuntimeState): string {
	switch (state) {
		case RuntimeState.Uninitialized:
		case RuntimeState.Initializing:
		case RuntimeState.Starting:
			return localize('positron.newUI.sessionState.starting', "Starting");
		case RuntimeState.Ready:
		case RuntimeState.Idle:
			return localize('positron.newUI.sessionState.idle', "Idle");
		case RuntimeState.Busy:
			return localize('positron.newUI.sessionState.busy', "Busy");
		case RuntimeState.Interrupting:
			return localize('positron.newUI.sessionState.interrupting', "Interrupting");
		case RuntimeState.Restarting:
			return localize('positron.newUI.sessionState.restarting', "Restarting");
		case RuntimeState.Offline:
			return localize('positron.newUI.sessionState.offline', "Offline");
		case RuntimeState.Exiting:
			return localize('positron.newUI.sessionState.exiting', "Exiting");
		case RuntimeState.Exited:
			return localize('positron.newUI.sessionState.exited', "Exited");
	}
}

/** Whether a session in a state counts as running in a folded folder's count. */
export function isSessionRunning(state: RuntimeState): boolean {
	return state !== RuntimeState.Exited && state !== RuntimeState.Exiting;
}

/**
 * Builds the rows of the folder list.
 * @param folders The workspace folders, in order. Empty when no folder is open.
 * @param sessions The sessions to list, each with its folder already picked.
 * @param foldedIds The ids of the folder lines and Sessions labels the user folded.
 * @param notebooks The notebooks open with no session, each with its folder already picked.
 * @param untrusted Whether the window is not trusted, so no session can start. Each folder then gets a trust row.
 */
export function buildSessionList(folders: readonly SessionListFolder[], sessions: readonly SessionListSession[], foldedIds: ReadonlySet<string>, notebooks: readonly SessionListNotebook[] = [], untrusted = false): SessionListTopNode[] {
	const lines = folders.length > 0
		? folders
		: [{ key: NO_FOLDER_KEY, name: localize('positron.newUI.noFolderOpen', "No Folder Open") }];
	const nodes: SessionListTopNode[] = lines.map(folder => {
		const folderSessions = sessions.filter(session => session.folderKey === folder.key);
		const id = `folder:${folder.key}`;
		const groupId = `sessions:${folder.key}`;
		const group: SessionListGroupNode = {
			kind: 'sessions',
			id: groupId,
			folderKey: folder.key,
			folded: foldedIds.has(groupId),
			children: [
				...folderSessions.map((session): SessionListSessionNode => ({ kind: 'session', id: `session:${session.id}`, session })),
				...notebooks
					.filter(notebook => notebook.folderKey === folder.key)
					.map((notebook): SessionListNotebookNode => ({ kind: 'notebook', id: notebookRowId(notebook.key), notebook })),
				{ kind: 'newSession', id: `newSession:${folder.key}`, folderKey: folder.key },
			],
		};
		const trust: SessionListTrustNode[] = untrusted && folder.key !== NO_FOLDER_KEY ? [{ kind: 'trust', id: `trust:${folder.key}`, folderKey: folder.key }] : [];
		return {
			kind: 'folder',
			id,
			folder,
			runningCount: folderSessions.filter(session => isSessionRunning(session.state)).length,
			folded: foldedIds.has(id),
			children: [...trust, group],
		};
	});
	nodes.push(folders.length > 0 ? { kind: 'addFolder', id: 'addFolder' } : { kind: 'openFolder', id: 'openFolder' });
	return nodes;
}

/** The id of the row of a notebook that is open with no session. */
export function notebookRowId(notebookKey: string): string {
	return `notebook:${notebookKey}`;
}

/** The notebook a session row or a notebook row stands for, as a URI string. */
function rowNotebookKey(node: SessionListNode | undefined): string | undefined {
	if (node?.kind === 'notebook') {
		return node.notebook.key;
	}
	if (node?.kind === 'session') {
		return node.session.notebookKey;
	}
	return undefined;
}

/** Every row of the list, parents before children, in the order the rows show when nothing is folded. */
export function flattenSessionList(nodes: readonly SessionListNode[]): SessionListNode[] {
	const rows: SessionListNode[] = [];
	const visit = (node: SessionListNode) => {
		rows.push(node);
		if (node.kind === 'folder' || node.kind === 'sessions') {
			node.children.forEach(visit);
		}
	};
	nodes.forEach(visit);
	return rows;
}

/**
 * The row to focus when the focused row leaves the list.
 * - A notebook's session row and its row with no session give way to each
 *   other, as when its kernel stops or starts.
 * - A session row gives way to the next session row in its group, else the
 *   previous one, else the group's New Session row.
 * - A row in a folder that is still listed gives way to that folder's line.
 * - A row in a folder that left the list, or the folder's line, gives way to
 *   the next folder line, else the previous one.
 * @param before The rows before the update.
 * @param after The rows after the update.
 * @param focusedId The row that had focus before the update.
 * @returns The id of the row to focus, or undefined when the focused row is still in the list.
 */
export function focusAfterUpdate(before: readonly SessionListTopNode[], after: readonly SessionListTopNode[], focusedId: string): string | undefined {
	const afterIds = new Set(flattenSessionList(after).map(node => node.id));
	if (afterIds.has(focusedId)) {
		return undefined;
	}
	const notebookKey = rowNotebookKey(flattenSessionList(before).find(node => node.id === focusedId));
	if (notebookKey !== undefined) {
		const sameNotebook = flattenSessionList(after).find(node => rowNotebookKey(node) === notebookKey);
		if (sameNotebook) {
			return sameNotebook.id;
		}
	}
	const topIndex = before.findIndex(node => flattenSessionList([node]).some(row => row.id === focusedId));
	const top = before[topIndex];
	if (top?.kind === 'folder') {
		for (const group of top.children) {
			if (group.kind !== 'sessions') {
				continue;
			}
			const index = group.children.findIndex(node => node.id === focusedId);
			if (index < 0) {
				continue;
			}
			const nearest = [...group.children.slice(index + 1), ...group.children.slice(0, index).reverse()];
			const isSessionRow = (node: SessionListNode) => node.kind === 'session' || node.kind === 'notebook';
			const candidates = [...nearest.filter(isSessionRow), ...nearest.filter(node => !isSessionRow(node))];
			const next = candidates.find(node => afterIds.has(node.id));
			if (next) {
				return next.id;
			}
		}
		if (afterIds.has(top.id)) {
			return top.id;
		}
		const folders = [...before.slice(topIndex + 1), ...before.slice(0, topIndex).reverse()].filter(node => node.kind === 'folder');
		const nextFolder = folders.find(node => afterIds.has(node.id));
		if (nextFolder) {
			return nextFolder.id;
		}
	}
	return after.find(node => node.kind === 'folder')?.id ?? after[0]?.id;
}
