/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { Emitter } from '../../../../../../../base/common/event.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IListService, ListService } from '../../../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope } from '../../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../../platform/workspace/common/workspace.js';
import { createTestContainer } from '../../../../../../../test/vitest/positronTestContainer.js';
// Registers the list commands that the keybindings for Enter, Space and Left run.
import '../../../../../actions/listCommands.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { LanguageRuntimeSessionMode, RuntimeState } from '../../../../../../services/languageRuntime/common/languageRuntimeService.js';
import { FOLDED_FOLDERS_STORAGE_KEY, SHOW_NEW_SESSION_FORM_COMMAND_ID, SHOW_SESSION_DETAILS_COMMAND_ID } from '../../../../../../services/positronNewUI/common/newUISessionList.js';
import { CONSOLE_CONTAINER_ID } from '../../../../../../services/positronNewUI/common/newUIViewsMenuGroups.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IViewsService } from '../../../../../../services/views/common/viewsService.js';
import { IWorkspaceEditingService } from '../../../../../../services/workspaces/common/workspaceEditing.js';
import { ADD_ROOT_FOLDER_COMMAND_ID, RowMenuItem, NewUISessionList } from '../../newUISessionList.js';

const FOLDER_A = URI.file('/work/a');
const FOLDER_B = URI.file('/work/b');

interface FakeSession {
	readonly sessionId: string;
	readonly dynState: { sessionName: string };
	readonly metadata: { sessionMode: LanguageRuntimeSessionMode; notebookUri?: URI; workingDirectory?: string };
	state: RuntimeState;
	getRuntimeState(): RuntimeState;
}

function fakeSession(id: string, name: string, options: { mode?: LanguageRuntimeSessionMode; notebookUri?: URI; workingDirectory?: string; state?: RuntimeState } = {}): FakeSession {
	const session: FakeSession = {
		sessionId: id,
		dynState: { sessionName: name },
		metadata: { sessionMode: options.mode ?? LanguageRuntimeSessionMode.Console, notebookUri: options.notebookUri, workingDirectory: options.workingDirectory },
		state: options.state ?? RuntimeState.Idle,
		getRuntimeState: () => session.state,
	};
	return session;
}

/** Lets zero-delay timers run. */
function settle(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}

describe('NewUISessionList', () => {
	let sessions: FakeSession[];
	let foreground: FakeSession | undefined;
	let folders: URI[];
	const onWillStartSession = new Emitter<unknown>();
	const onDidChangeRuntimeState = new Emitter<unknown>();
	const onDidDeleteRuntimeSession = new Emitter<string>();
	const onDidUpdateSessionName = new Emitter<unknown>();
	const onDidChangeForegroundSession = new Emitter<unknown>();
	const onDidChangeWorkspaceFolders = new Emitter<unknown>();
	const executeCommand = vi.fn(async () => undefined);
	const openEditor = vi.fn(async () => undefined);
	const openViewContainer = vi.fn(async (_id: string, _focus?: boolean) => null);
	const removeFolders = vi.fn(async () => undefined);
	const restartSession = vi.fn(async (_id: string, _source: string) => true);
	let consoleVisible: boolean;

	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IRuntimeSessionService, {
			get activeSessions() { return sessions as unknown as ILanguageRuntimeSession[]; },
			get foregroundSession() { return foreground as unknown as ILanguageRuntimeSession | undefined; },
			set foregroundSession(session: ILanguageRuntimeSession | undefined) {
				foreground = session as unknown as FakeSession | undefined;
				onDidChangeForegroundSession.fire(session);
			},
			onWillStartSession: onWillStartSession.event,
			onDidChangeRuntimeState: onDidChangeRuntimeState.event,
			onDidDeleteRuntimeSession: onDidDeleteRuntimeSession.event,
			onDidUpdateSessionName: onDidUpdateSessionName.event,
			onDidChangeForegroundSession: onDidChangeForegroundSession.event,
			restartSession,
		} as Partial<IRuntimeSessionService>)
		.stub(IWorkspaceContextService, {
			getWorkspace: () => ({ id: 'test', folders: folders.map((uri, index) => ({ uri, name: uri.path.split('/').pop()!, index, toResource: () => uri } as IWorkspaceFolder)) }),
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchState: new Emitter<never>().event,
		} as Partial<IWorkspaceContextService>)
		.stub(ICommandService, { executeCommand, onWillExecuteCommand: new Emitter<never>().event, onDidExecuteCommand: new Emitter<never>().event } as Partial<ICommandService>)
		.stub(IEditorService, { openEditor } as Partial<IEditorService>)
		.stub(IViewsService, { openViewContainer, isViewContainerVisible: () => consoleVisible } as Partial<IViewsService>)
		.stub(IWorkspaceEditingService, { removeFolders } as Partial<IWorkspaceEditingService>)
		// The real service, so the list commands find the focused tree.
		.stub(IListService, new ListService())
		.build();

	let container: HTMLElement;
	let menus: { items: readonly RowMenuItem[]; onClose: () => void }[];

	beforeEach(() => {
		sessions = [];
		foreground = undefined;
		folders = [FOLDER_A, FOLDER_B];
		consoleVisible = true;
		menus = [];
		vi.clearAllMocks();
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(async () => {
		// The tree updates its active rows on a zero-delay timer. Let it run before the tree is disposed.
		await settle();
		container.remove();
	});

	function createList(): NewUISessionList {
		const list = ctx.disposables.add(ctx.instantiationService.createInstance(
			NewUISessionList,
			container,
			(_anchor: HTMLElement | { x: number; y: number }, items: readonly RowMenuItem[], onClose: () => void) => menus.push({ items, onClose }),
		));
		list.layout(600, 300);
		return list;
	}

	function treeItem(name: string | RegExp) {
		return within(container).getByRole('treeitem', { name });
	}

	function treeItemNames(): string[] {
		return within(container).queryAllByRole('treeitem').map(row => row.getAttribute('aria-label') ?? '');
	}

	/**
	 * Runs a list command, as its key does in the app. Workbench trees take Enter, Space and the
	 * arrow keys through keybindings, which a unit test does not dispatch.
	 */
	function runListCommand(list: NewUISessionList, commandId: 'list.select' | 'list.toggleExpand' | 'list.collapse') {
		list.tree.domFocus();
		ctx.instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(commandId)!.handler(accessor));
	}

	it('lists each folder with its sessions, and puts a session under the folder that holds its start folder', () => {
		sessions = [
			fakeSession('1', 'Python 3.12', { workingDirectory: '/work/b/sub' }),
			fakeSession('2', 'R 4.4'),
			fakeSession('3', 'Background', { mode: LanguageRuntimeSessionMode.Background }),
		];
		createList();

		expect(treeItemNames()).toEqual([
			'a, 1 running', 'Sessions', 'R 4.4, Idle', 'New Session',
			'b, 1 running', 'Sessions', 'Python 3.12, Idle', 'New Session',
			'Add Folder to Workspace...',
		]);
	});

	it('in a remote window, puts a session under the remote folder that holds its start folder', () => {
		folders = [URI.parse('vscode-remote://ssh-remote+host/work/a'), URI.parse('vscode-remote://ssh-remote+host/work/b')];
		sessions = [fakeSession('1', 'Python', { workingDirectory: '/work/b' })];
		createList();

		expect(treeItemNames()).toEqual([
			'a', 'Sessions', 'New Session',
			'b, 1 running', 'Sessions', 'Python, Idle', 'New Session',
			'Add Folder to Workspace...',
		]);
	});

	it('selects the foreground session\'s row, and follows the foreground session as it changes', () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		foreground = sessions[0];
		createList();
		const selected = () => within(container).queryAllByRole('treeitem').filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.getAttribute('aria-label'));
		const before = selected();

		foreground = sessions[1];
		onDidChangeForegroundSession.fire(foreground);

		expect({ before, after: selected() }).toEqual({ before: ['Python, Idle'], after: ['R, Idle'] });
	});

	it('a click on a console session makes it the foreground session and shows the Console without focusing it', async () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		foreground = sessions[0];
		consoleVisible = false;
		createList();

		await userEvent.click(treeItem('R, Idle'));

		expect({ foreground: foreground?.sessionId, openViewContainer: openViewContainer.mock.calls }).toEqual({
			foreground: '2',
			openViewContainer: [[CONSOLE_CONTAINER_ID, false]],
		});
	});

	it('a click on a notebook session opens its notebook', async () => {
		const notebookUri = URI.file('/work/a/analysis.ipynb');
		sessions = [fakeSession('1', 'Notebook', { mode: LanguageRuntimeSessionMode.Notebook, notebookUri })];
		createList();

		await userEvent.click(treeItem('Notebook, Idle'));

		expect(openEditor.mock.calls).toEqual([[{ resource: notebookUri }]]);
	});

	it('Enter on New Session opens the New Session form for its folder, and Space on Add Folder to Workspace runs its command', () => {
		const list = createList();
		const rows = list.tree;

		rows.setFocus([rows.getNode(null).children[0].children[0].children[0].element!]);
		runListCommand(list, 'list.select');
		rows.focusLast();
		runListCommand(list, 'list.toggleExpand');

		expect(executeCommand.mock.calls.map(call => (call as unknown[]).slice(0, 2))).toEqual([
			[SHOW_NEW_SESSION_FORM_COMMAND_ID, FOLDER_A.toString()],
			[ADD_ROOT_FOLDER_COMMAND_ID],
		]);
	});

	it('Left folds the focused folder, shows its running count, and keeps the fold for the next list', async () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R', { state: RuntimeState.Exited })];
		const list = createList();
		list.tree.focusFirst();
		runListCommand(list, 'list.collapse');
		const folded = {
			expanded: treeItem(/^a/).getAttribute('aria-expanded'),
			names: treeItemNames(),
			stored: ctx.get(IStorageService).get(FOLDED_FOLDERS_STORAGE_KEY, StorageScope.WORKSPACE),
		};
		await settle();
		list.dispose();
		container.replaceChildren();
		createList();

		expect({ folded, nextList: treeItem(/^a/).getAttribute('aria-expanded') }).toEqual({
			folded: { expanded: 'false', names: ['a, 1 running', 'b', 'Sessions', 'New Session', 'Add Folder to Workspace...'], stored: JSON.stringify([`folder:${FOLDER_A.toString()}`]) },
			nextList: 'false',
		});
		ctx.get(IStorageService).remove(FOLDED_FOLDERS_STORAGE_KEY, StorageScope.WORKSPACE);
	});

	it('moves focus to the next session when the focused session is deleted', () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		const list = createList();
		const python = list.tree.getNode(null).children[0].children[0].children[0].element!;
		list.tree.setFocus([python]);

		sessions = [sessions[1]];
		onDidDeleteRuntimeSession.fire('1');

		expect(list.tree.getFocus().map(node => node?.id)).toEqual(['session:2']);
	});

	it('updates a row when its session changes state or name', () => {
		sessions = [fakeSession('1', 'Python', { state: RuntimeState.Starting })];
		createList();
		const before = treeItemNames()[2];

		sessions[0].state = RuntimeState.Busy;
		sessions[0].dynState.sessionName = 'Python (renamed)';
		onDidChangeRuntimeState.fire(undefined);

		expect({ before, after: treeItemNames()[2] }).toEqual({ before: 'Python, Starting', after: 'Python (renamed), Busy' });
	});

	it('a right-click on a folder opens its menu, whose Close Folder removes the folder', async () => {
		createList();
		await userEvent.pointer({ keys: '[MouseRight]', target: treeItem(/^a/) });

		expect(menus.map(menu => menu.items.map(item => item.label))).toEqual([['Close Folder']]);
		await menus[0].items[0].run();
		expect(removeFolders.mock.calls.map(call => (call as unknown as URI[][])[0].map(uri => uri.toString()))).toEqual([[FOLDER_A.toString()]]);
	});

	it('with no folder open, shows No Folder Open and Open Folder', () => {
		folders = [];
		createList();

		expect(treeItemNames()).toEqual(['No Folder Open', 'Sessions', 'New Session', 'Open Folder...']);
	});
	/** A button on a session row. The buttons are hidden from screen readers, so they are found by their tooltip. */
	function rowButton(row: string, title: string): HTMLButtonElement {
		// eslint-disable-next-line no-restricted-syntax -- the row buttons are aria-hidden mouse shortcuts, so no role query reaches them
		return treeItem(row).querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
	}

	it('the Restart button on a session row restarts the session and moves focus to the row', async () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		foreground = sessions[0];
		const list = createList();

		await userEvent.click(rowButton('Python, Idle', 'Restart Session'));

		expect({
			restarts: restartSession.mock.calls.map(call => call[0]),
			focus: list.tree.getFocus().map(node => node?.id),
			listHasFocus: list.tree.getHTMLElement().contains(document.activeElement),
			foreground: foreground?.sessionId,
		}).toEqual({ restarts: ['1'], focus: ['session:1'], listHasFocus: true, foreground: '1' });
	});

	it('the Restart button uses the thin Positron restart icon, which the debug colors leave alone', () => {
		sessions = [fakeSession('1', 'Python')];
		foreground = sessions[0];
		createList();

		// eslint-disable-next-line no-restricted-syntax -- the icon is a decorative span with no role or text
		const icon = rowButton('Python, Idle', 'Restart Session').querySelector('span');
		expect(icon).toHaveClass('codicon-positron-restart-runtime-thin');
		expect(icon).not.toHaveClass('codicon-debug-restart');
	});

	it('a failed restart shows an error', async () => {
		sessions = [fakeSession('1', 'Python')];
		foreground = sessions[0];
		const error = vi.spyOn(ctx.get(INotificationService), 'error');
		restartSession.mockRejectedValueOnce(new Error('Cannot restart'));
		createList();

		await userEvent.click(rowButton('Python, Idle', 'Restart Session'));
		await settle();

		expect(error.mock.calls.map(call => String(call[0]))).toEqual(['Error: Cannot restart']);
	});

	it('the Details button opens the session\'s details card next to the button', async () => {
		sessions = [fakeSession('1', 'Python')];
		foreground = sessions[0];
		createList();
		const button = rowButton('Python, Idle', 'Session Details');

		await userEvent.click(button);

		expect(executeCommand.mock.calls).toEqual([[SHOW_SESSION_DETAILS_COMMAND_ID, '1', button]]);
	});

	it('a right-click on a session opens its menu with the same actions as its buttons', async () => {
		sessions = [fakeSession('1', 'Python')];
		createList();
		await userEvent.pointer({ keys: '[MouseRight]', target: treeItem('Python, Idle') });

		expect(menus.map(menu => menu.items.map(item => item.label))).toEqual([['Restart Session', 'Session Details']]);
		await menus[0].items[0].run();
		await menus[0].items[1].run();
		expect({
			restarts: restartSession.mock.calls.map(call => call[0]),
			commands: executeCommand.mock.calls.map(call => (call as unknown[]).slice(0, 2)),
		}).toEqual({ restarts: ['1'], commands: [[SHOW_SESSION_DETAILS_COMMAND_ID, '1']] });
	});
});
