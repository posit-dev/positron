/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { RuntimeState } from '../../../languageRuntime/common/languageRuntimeService.js';
import { buildSessionList, flattenSessionList, focusAfterUpdate, isSessionRunning, NO_FOLDER_KEY, notebookStateKind, SessionListFolder, SessionListNotebook, SessionListSession, SessionListTopNode, sessionFolderKey, sessionStartFolderUri, sessionStartPath, sessionStateKind, sessionStateWord } from '../../common/newUISessionList.js';

const A: SessionListFolder = { key: 'file:///a', name: 'a' };
const B: SessionListFolder = { key: 'file:///b', name: 'b' };

function session(id: string, folderKey: string, state = RuntimeState.Idle): SessionListSession {
	return { id, name: `Session ${id}`, state, notebook: false, folderKey };
}

const NOTEBOOK_KEY = 'file:///a/q1.ipynb';

function notebook(folderKey: string, status: SessionListNotebook['status'] = 'unselected'): SessionListNotebook {
	return { key: NOTEBOOK_KEY, name: 'q1.ipynb', status, kernelName: undefined, folderKey };
}

function notebookSession(id: string, folderKey: string, state = RuntimeState.Idle): SessionListSession {
	return { ...session(id, folderKey, state), notebook: true, notebookKey: NOTEBOOK_KEY };
}

/** The rows as "kind id" strings, with folded rows marked, so a whole list reads as one value. */
function rows(nodes: readonly SessionListTopNode[]): string[] {
	return flattenSessionList(nodes).map(node => {
		const folded = (node.kind === 'folder' || node.kind === 'sessions') && node.folded ? ' (folded)' : '';
		return `${node.id}${folded}`;
	});
}

describe('sessionFolderKey', () => {
	const contains = (folderKey: string, path: string) => path === folderKey || path.startsWith(`${folderKey}/`);

	it('puts a session under the folder that holds its path', () => {
		expect(sessionFolderKey([A.key, B.key], 'file:///b/notebook.ipynb', contains)).toBe(B.key);
	});

	it('picks the deepest folder when folders are nested', () => {
		const nested = 'file:///a/sub';
		expect(sessionFolderKey([A.key, nested], 'file:///a/sub/x.ipynb', contains)).toBe(nested);
	});

	it('falls back to the first folder for a session with no path, or a path outside every folder', () => {
		expect([
			sessionFolderKey([A.key, B.key], undefined, contains),
			sessionFolderKey([A.key, B.key], 'file:///elsewhere', contains),
		]).toEqual([A.key, A.key]);
	});

	it('gives the no-folder key when no folder is open', () => {
		expect(sessionFolderKey([], 'file:///a', contains)).toBe(NO_FOLDER_KEY);
	});
});

describe('session states', () => {
	it('gives every state a dot kind, a word, and whether it counts as running', () => {
		expect(Object.values(RuntimeState).map(state => [state, sessionStateKind(state), sessionStateWord(state), isSessionRunning(state)])).toEqual([
			[RuntimeState.Uninitialized, 'starting', 'Starting', true],
			[RuntimeState.Initializing, 'starting', 'Starting', true],
			[RuntimeState.Starting, 'starting', 'Starting', true],
			[RuntimeState.Ready, 'idle', 'Idle', true],
			[RuntimeState.Idle, 'idle', 'Idle', true],
			[RuntimeState.Busy, 'busy', 'Busy', true],
			[RuntimeState.Restarting, 'starting', 'Restarting', true],
			[RuntimeState.Exiting, 'exited', 'Exiting', false],
			[RuntimeState.Exited, 'exited', 'Exited', false],
			[RuntimeState.Offline, 'offline', 'Offline', true],
			[RuntimeState.Interrupting, 'busy', 'Interrupting', true],
		]);
	});
});

describe('buildSessionList', () => {
	it('lists each folder with a Sessions label, its sessions, and New Session, then Add Folder', () => {
		const nodes = buildSessionList([A, B], [session('1', A.key), session('2', B.key), session('3', A.key)], new Set());
		expect(rows(nodes)).toEqual([
			'folder:file:///a', 'sessions:file:///a', 'session:1', 'session:3', 'newSession:file:///a',
			'folder:file:///b', 'sessions:file:///b', 'session:2', 'newSession:file:///b',
			'addFolder',
		]);
	});

	it('marks the folded folders and Sessions labels', () => {
		const nodes = buildSessionList([A, B], [], new Set(['folder:file:///a', 'sessions:file:///b']));
		expect(rows(nodes)).toEqual([
			'folder:file:///a (folded)', 'sessions:file:///a', 'newSession:file:///a',
			'folder:file:///b', 'sessions:file:///b (folded)', 'newSession:file:///b',
			'addFolder',
		]);
	});

	it('counts the sessions that have not exited', () => {
		const nodes = buildSessionList([A], [session('1', A.key), session('2', A.key, RuntimeState.Exited), session('3', A.key, RuntimeState.Busy)], new Set());
		expect(nodes[0].kind === 'folder' && nodes[0].runningCount).toBe(2);
	});

	it('lists a notebook with no session after the sessions, and does not count it as running', () => {
		const nodes = buildSessionList([A], [session('1', A.key)], new Set(), [notebook(A.key)]);
		expect({
			rows: rows(nodes),
			running: nodes[0].kind === 'folder' && nodes[0].runningCount,
		}).toEqual({
			rows: ['folder:file:///a', 'sessions:file:///a', 'session:1', `notebook:${NOTEBOOK_KEY}`, 'newSession:file:///a', 'addFolder'],
			running: 1,
		});
	});

	it('gives a notebook with no session the dot of its kernel status', () => {
		expect((['awaitingTrust', 'discovering', 'switching', 'exited', 'notStarted', 'unselected'] as const).map(notebookStateKind))
			.toEqual(['starting', 'starting', 'starting', 'exited', 'offline', 'offline']);
	});

	it('with no folder open, shows a No Folder Open line and Open Folder', () => {
		const nodes = buildSessionList([], [session('1', NO_FOLDER_KEY)], new Set());
		expect({
			rows: rows(nodes),
			name: nodes[0].kind === 'folder' && nodes[0].folder.name,
		}).toEqual({
			rows: ['folder:', 'sessions:', 'session:1', 'newSession:', 'openFolder'],
			name: 'No Folder Open',
		});
	});

	it('in a window that is not trusted, puts a trust row first under each folder, but not under No Folder Open', () => {
		expect([
			rows(buildSessionList([A, B], [session('1', A.key)], new Set(), [], true)),
			rows(buildSessionList([], [], new Set(), [], true)),
		]).toEqual([
			['folder:file:///a', 'trust:file:///a', 'sessions:file:///a', 'session:1', 'newSession:file:///a', 'folder:file:///b', 'trust:file:///b', 'sessions:file:///b', 'newSession:file:///b', 'addFolder'],
			['folder:', 'sessions:', 'newSession:', 'openFolder'],
		]);
	});
});

describe('focusAfterUpdate', () => {
	const sessions = [session('1', A.key), session('2', A.key), session('3', A.key), session('4', B.key)];
	const before = buildSessionList([A, B], sessions, new Set());
	const without = (...ids: string[]) => buildSessionList([A, B], sessions.filter(s => !ids.includes(s.id)), new Set());

	it('leaves focus alone when the focused row is still listed', () => {
		expect(focusAfterUpdate(before, without('1'), 'session:2')).toBeUndefined();
	});

	it('moves from a deleted session to the next session, else the previous one, else New Session', () => {
		expect([
			focusAfterUpdate(before, without('2'), 'session:2'),
			focusAfterUpdate(before, without('3'), 'session:3'),
			focusAfterUpdate(before, without('4'), 'session:4'),
		]).toEqual(['session:3', 'session:2', 'newSession:file:///b']);
	});

	it('moves from a closed folder to the next folder line, else the previous one', () => {
		const onlyB = buildSessionList([B], [], new Set());
		const onlyA = buildSessionList([A], [], new Set());
		expect([
			focusAfterUpdate(before, onlyB, 'folder:file:///a'),
			focusAfterUpdate(before, onlyA, 'folder:file:///b'),
			focusAfterUpdate(before, onlyA, 'newSession:file:///b'),
		]).toEqual(['folder:file:///b', 'folder:file:///a', 'folder:file:///a']);
	});

	it('moves between a notebook\'s session row and its row with no session, both ways', () => {
		const withSession = buildSessionList([A], [session('1', A.key), notebookSession('2', A.key)], new Set());
		const withoutSession = buildSessionList([A], [session('1', A.key)], new Set(), [notebook(A.key, 'exited')]);
		expect([
			focusAfterUpdate(withSession, withoutSession, 'session:2'),
			focusAfterUpdate(withoutSession, withSession, `notebook:${NOTEBOOK_KEY}`),
		]).toEqual([`notebook:${NOTEBOOK_KEY}`, 'session:2']);
	});

	it('moves from a closed notebook\'s row to the nearest session row', () => {
		const open = buildSessionList([A], [session('1', A.key)], new Set(), [notebook(A.key)]);
		const closed = buildSessionList([A], [session('1', A.key)], new Set());
		expect(focusAfterUpdate(open, closed, `notebook:${NOTEBOOK_KEY}`)).toBe('session:1');
	});

	it('moves from a trust row to its folder line once the window is trusted, and past a trust row when a session goes', () => {
		const untrusted = buildSessionList([A], [session('1', A.key), session('2', A.key)], new Set(), [], true);
		expect([
			focusAfterUpdate(untrusted, buildSessionList([A], [session('1', A.key), session('2', A.key)], new Set()), 'trust:file:///a'),
			focusAfterUpdate(untrusted, buildSessionList([A], [session('2', A.key)], new Set(), [], true), 'session:1'),
		]).toEqual(['folder:file:///a', 'session:2']);
	});

	it('moves to the No Folder Open line when the last folder closes', () => {
		const empty = buildSessionList([], [], new Set());
		expect(focusAfterUpdate(buildSessionList([A], [], new Set()), empty, 'folder:file:///a')).toBe('folder:');
	});
});

describe('session start folders', () => {
	const remote = (path: string) => URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path });

	it('a session started in a folder gets the local path, the remote path, or a remote Windows path without the slash before the drive', () => {
		expect([
			sessionStartPath(URI.file('/work/a')),
			sessionStartPath(remote('/home/me/project')),
			sessionStartPath(remote('/c:/Users/me/project')),
		]).toEqual([URI.file('/work/a').fsPath, '/home/me/project', 'c:/Users/me/project']);
	});

	it('a start folder becomes a local URI, or a URI on the remote host of the first folder', () => {
		expect([
			sessionStartFolderUri('/work/a', URI.file('/work')).toString(),
			sessionStartFolderUri('/work/a', undefined).toString(),
			sessionStartFolderUri('/home/me/project', remote('/home/me')).toString(),
			sessionStartFolderUri('c:/Users/me/project', remote('/c:/Users/me')).toString(),
		]).toEqual([
			URI.file('/work/a').toString(),
			URI.file('/work/a').toString(),
			remote('/home/me/project').toString(),
			remote('/c:/Users/me/project').toString(),
		]);
	});
});
