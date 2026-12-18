/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { fireEvent, within } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { Emitter } from '../../../../../../../base/common/event.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { IListService, ListService } from '../../../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope } from '../../../../../../../platform/storage/common/storage.js';
import { IOpenWindowOptions, isFolderToOpen, IWindowOpenable } from '../../../../../../../platform/window/common/window.js';
import { IWorkspaceContextService, IWorkspaceFolder, WorkbenchState } from '../../../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../../../platform/workspace/common/workspaceTrust.js';
import { createTestContainer } from '../../../../../../../test/vitest/positronTestContainer.js';
// Registers the list commands that the keybindings for Enter, Space and Left run.
import '../../../../../actions/listCommands.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { IHostService } from '../../../../../../services/host/browser/host.js';
import { IWorkbenchLayoutService, Position } from '../../../../../../services/layout/browser/layoutService.js';
import { IResourceUsageHistoryService } from '../../../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { HoverPosition } from '../../../../../../../base/browser/ui/hover/hoverWidget.js';
import { IDelayedHoverOptions, IHoverLifecycleOptions, IHoverOptions } from '../../../../../../../base/browser/ui/hover/hover.js';
import { LanguageRuntimeSessionMode, RuntimeExitReason, RuntimeState } from '../../../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleService } from '../../../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronNewUINotebooksService, NewUINotebook } from '../../../../../../services/positronNewUI/common/newUINotebooks.js';
import { CHANGE_NOTEBOOK_KERNEL_COMMAND_ID, FOLDED_FOLDERS_STORAGE_KEY, SHOW_NEW_SESSION_PICKER_COMMAND_ID } from '../../../../../../services/positronNewUI/common/newUISessionList.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IViewsService } from '../../../../../../services/views/common/viewsService.js';
import { IWorkspaceEditingService } from '../../../../../../services/workspaces/common/workspaceEditing.js';
import { ADD_ROOT_FOLDER_COMMAND_ID, MANAGE_TRUST_COMMAND_ID, RowMenuItem, NewUISessionList } from '../../newUISessionList.js';

const FOLDER_A = URI.file('/work/a');
const FOLDER_B = URI.file('/work/b');

interface FakeSession {
	readonly sessionId: string;
	readonly dynState: { sessionName: string };
	readonly metadata: { sessionMode: LanguageRuntimeSessionMode; notebookUri?: URI; workingDirectory?: string; createdTimestamp: number };
	state: RuntimeState;
	getRuntimeState(): RuntimeState;
	interrupt(): void;
}

const interruptSession = vi.fn((_id: string) => undefined);

function fakeSession(id: string, name: string, options: { mode?: LanguageRuntimeSessionMode; notebookUri?: URI; workingDirectory?: string; state?: RuntimeState } = {}): FakeSession {
	const session: FakeSession = {
		sessionId: id,
		dynState: { sessionName: name },
		metadata: { sessionMode: options.mode ?? LanguageRuntimeSessionMode.Console, notebookUri: options.notebookUri, workingDirectory: options.workingDirectory, createdTimestamp: Date.now() },
		state: options.state ?? RuntimeState.Idle,
		getRuntimeState: () => session.state,
		interrupt: () => interruptSession(id),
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
	const showInstantHover = vi.fn((_options: IHoverOptions, _focus?: boolean) => undefined);
	const hideHover = vi.fn((_force?: boolean) => undefined);
	const setupDelayedHover = vi.fn((_target: HTMLElement, _options: (() => IDelayedHoverOptions) | IDelayedHoverOptions, _lifecycle?: IHoverLifecycleOptions) => ({ dispose: () => undefined }));
	let sideBarPosition: Position;
	const openWindow = vi.fn(async (_toOpen: IWindowOpenable[], _options?: IOpenWindowOptions) => undefined);
	const restartSession = vi.fn(async (_id: string, _source: string) => true);
	const shutdownNotebookSession = vi.fn(async (_uri: URI, _reason: RuntimeExitReason, _source: string) => undefined);
	const showNotebookConsole = vi.fn((_uri: URI, _focus: boolean) => undefined);
	const deleteConsole = vi.fn(async (_id: string) => true);
	const onDidUpdateNotebookSessionUri = new Emitter<unknown>();
	const onDidChangeNotebooks = new Emitter<void>();
	let openNotebooks: NewUINotebook[];
	let consoleVisible: boolean;
	let trusted: boolean;
	let trustInitialized: Promise<void>;
	const onDidChangeTrust = new Emitter<boolean>();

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
			onDidUpdateNotebookSessionUri: onDidUpdateNotebookSessionUri.event,
			// The notebook's current session: the last one started for it.
			getNotebookSessionForNotebookUri: (uri: URI) => sessions.findLast(session => session.metadata.notebookUri?.toString() === uri.toString()) as unknown as ILanguageRuntimeSession | undefined,
			restartSession,
			shutdownNotebookSession,
		} as Partial<IRuntimeSessionService>)
		.stub(IPositronNewUINotebooksService, { onDidChange: onDidChangeNotebooks.event, getOpenNotebooks: () => openNotebooks } as Partial<IPositronNewUINotebooksService>)
		.stub(IPositronConsoleService, { showNotebookConsole, deleteConsole } as Partial<IPositronConsoleService>)
		.stub(IWorkspaceContextService, {
			getWorkspace: () => ({ id: 'test', folders: folders.map((uri, index) => ({ uri, name: uri.path.split('/').pop()!, index, toResource: () => uri } as IWorkspaceFolder)) }),
			getWorkbenchState: () => folders.length > 1 ? WorkbenchState.WORKSPACE : folders.length === 1 ? WorkbenchState.FOLDER : WorkbenchState.EMPTY,
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchState: new Emitter<never>().event,
		} as Partial<IWorkspaceContextService>)
		.stub(ICommandService, { executeCommand, onWillExecuteCommand: new Emitter<never>().event, onDidExecuteCommand: new Emitter<never>().event } as Partial<ICommandService>)
		.stub(IEditorService, { openEditor } as Partial<IEditorService>)
		.stub(IHostService, { openWindow } as Partial<IHostService>)
		.stub(IHoverService, { showInstantHover, hideHover, setupDelayedHover } as Partial<IHoverService>)
		.stub(IWorkbenchLayoutService, { getSideBarPosition: () => sideBarPosition } as Partial<IWorkbenchLayoutService>)
		.stub(IResourceUsageHistoryService, { getHistory: async () => [] } as Partial<IResourceUsageHistoryService>)
		.stub(IViewsService, { openViewContainer, isViewContainerVisible: () => consoleVisible } as Partial<IViewsService>)
		.stub(IWorkspaceEditingService, { removeFolders } as Partial<IWorkspaceEditingService>)
		.stub(IWorkspaceTrustManagementService, {
			isWorkspaceTrusted: () => trusted,
			onDidChangeTrust: onDidChangeTrust.event,
			get workspaceTrustInitialized() { return trustInitialized; },
		})
		// The real service, so the list commands find the focused tree.
		.stub(IListService, new ListService())
		.build();

	let container: HTMLElement;
	let menus: { anchor: HTMLElement | { x: number; y: number }; items: readonly RowMenuItem[]; onClose: () => void }[];

	beforeEach(() => {
		sessions = [];
		foreground = undefined;
		folders = [FOLDER_A, FOLDER_B];
		consoleVisible = true;
		sideBarPosition = Position.LEFT;
		openNotebooks = [];
		trusted = true;
		trustInitialized = Promise.resolve();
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
			(anchor: HTMLElement | { x: number; y: number }, items: readonly RowMenuItem[], onClose: () => void) => menus.push({ anchor, items, onClose }),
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

	it('a click on a console session makes it the foreground session, and opens no view, even with the Console hidden', async () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		foreground = sessions[0];
		consoleVisible = false;
		createList();

		await userEvent.click(treeItem('R, Idle'));

		expect({ foreground: foreground?.sessionId, openViewContainer: openViewContainer.mock.calls, openEditor: openEditor.mock.calls }).toEqual({
			foreground: '2',
			openViewContainer: [],
			openEditor: [],
		});
	});

	it('Enter on a session row makes it the foreground session, and focus stays in the list', () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		foreground = sessions[0];
		consoleVisible = false;
		const list = createList();
		const sessionRows = list.tree.getNode().children[0].children[0].children;
		list.tree.setFocus([sessionRows[1].element]);

		runListCommand(list, 'list.select');

		expect({ foreground: foreground?.sessionId, openViewContainer: openViewContainer.mock.calls, focusInList: container.contains(document.activeElement) }).toEqual({
			foreground: '2',
			openViewContainer: [],
			focusInList: true,
		});
	});

	it('a click on a notebook session makes it the foreground session, without opening its notebook', async () => {
		const notebookUri = URI.file('/work/a/analysis.ipynb');
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'Python 3.12.4 (.venv)', { mode: LanguageRuntimeSessionMode.Notebook, notebookUri })];
		foreground = sessions[0];
		createList();

		await userEvent.click(treeItem('analysis.ipynb, Python 3.12.4 (.venv), Idle'));

		expect({ foreground: foreground?.sessionId, openEditor: openEditor.mock.calls, openViewContainer: openViewContainer.mock.calls }).toEqual({
			foreground: '2',
			openEditor: [],
			openViewContainer: [],
		});
	});

	it('names a notebook session or a Quarto session by its file, and a notebook session with no notebook by its own name', () => {
		sessions = [
			fakeSession('1', 'Python 3.12.4 (.venv)', { mode: LanguageRuntimeSessionMode.Notebook, notebookUri: URI.file('/work/a/analysis.ipynb') }),
			fakeSession('2', 'R 4.4.1', { mode: LanguageRuntimeSessionMode.Notebook, notebookUri: URI.file('/work/a/report.qmd') }),
			fakeSession('3', 'Python 3.14.7', { mode: LanguageRuntimeSessionMode.Notebook }),
		];
		createList();
		// A session row's only text is its name: the dot and the "..." button have none.
		const rowText = within(container).queryAllByRole('treeitem').filter(row => row.getAttribute('aria-label')?.endsWith('Idle')).map(row => row.textContent);

		expect({ labels: treeItemNames().filter(name => name.endsWith('Idle')), rowText }).toEqual({
			labels: ['analysis.ipynb, Python 3.12.4 (.venv), Idle', 'report.qmd, R 4.4.1, Idle', 'Python 3.14.7, Idle'],
			rowText: ['analysis.ipynb', 'report.qmd', 'Python 3.14.7'],
		});
	});

	it('renames a notebook session\'s row when its notebook is saved under a new name', () => {
		sessions = [fakeSession('1', 'Python', { mode: LanguageRuntimeSessionMode.Notebook, notebookUri: URI.from({ scheme: 'untitled', path: 'Untitled-1.ipynb' }) })];
		createList();
		const before = treeItemNames()[2];

		(sessions[0].metadata as { notebookUri?: URI }).notebookUri = URI.file('/work/a/sales.ipynb');
		onDidUpdateNotebookSessionUri.fire(undefined);

		expect({ before, after: treeItemNames()[2] }).toEqual({ before: 'Untitled-1.ipynb, Python, Idle', after: 'sales.ipynb, Python, Idle' });
	});

	it('Enter on New Session opens the interpreter picker for its folder, and Space on Add Folder to Workspace runs its command', () => {
		const list = createList();
		const rows = list.tree;

		rows.setFocus([rows.getNode(null).children[0].children[0].children[0].element!]);
		runListCommand(list, 'list.select');
		rows.focusLast();
		runListCommand(list, 'list.toggleExpand');

		expect(executeCommand.mock.calls.map(call => (call as unknown[]).slice(0, 2))).toEqual([
			[SHOW_NEW_SESSION_PICKER_COMMAND_ID, FOLDER_A.toString()],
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

		expect(menus.map(menu => menu.items.map(item => item.label))).toEqual([['Open in New Window', 'Close Folder']]);
		await menus[0].items[1].run();
		expect(removeFolders.mock.calls.map(call => (call as unknown as URI[][])[0].map(uri => uri.toString()))).toEqual([[FOLDER_A.toString()]]);
	});

	// The menu marks its parent element expanded while it is open, and removes aria-expanded when it
	// closes. A row as the parent would lose the tree's own expanded state, so the menu opens at a
	// point on the row instead.
	it('Shift+F10 on a folder opens its menu at the row, without making the row the menu\'s parent', async () => {
		const list = createList();
		list.tree.domFocus();
		list.tree.focusFirst();
		const tree = within(container).getByRole('tree');
		// eslint-disable-next-line testing-library/prefer-user-event -- the list reads keyCode, and user-event key events reach it with keyCode 0.
		fireEvent.keyDown(tree, { key: 'F10', code: 'F10', keyCode: 121, shiftKey: true });
		// eslint-disable-next-line testing-library/prefer-user-event -- as above.
		fireEvent.keyUp(tree, { key: 'F10', code: 'F10', keyCode: 121, shiftKey: true });

		expect(menus.map(menu => ({ items: menu.items.map(item => item.label), anchorIsElement: menu.anchor instanceof HTMLElement }))).toEqual([
			{ items: ['Open in New Window', 'Close Folder'], anchorIsElement: false },
		]);
	});

	it('Open in New Window opens the folder in a new window, and shows only in a window with several folders', async () => {
		createList();
		await userEvent.pointer({ keys: '[MouseRight]', target: treeItem(/^b/) });
		await menus[0].items[0].run();
		const opened = openWindow.mock.calls.map(([toOpen, options]) => ({ folders: toOpen.map(item => isFolderToOpen(item) ? item.folderUri.toString() : ''), options }));

		folders = [FOLDER_A];
		onDidChangeWorkspaceFolders.fire(undefined);
		await userEvent.pointer({ keys: '[MouseRight]', target: treeItem(/^a/) });

		expect({ opened, oneFolderMenu: menus[1].items.map(item => item.label) }).toEqual({
			opened: [{ folders: [FOLDER_B.toString()], options: { forceNewWindow: true } }],
			oneFolderMenu: ['Close Folder'],
		});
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

	/** The items of a menu as text: a separator is '-', and an unavailable or destructive item says so. */
	function menuText(items: readonly RowMenuItem[]): string[] {
		return items.flatMap(item => [
			...(item.separatorBefore ? ['-'] : []),
			item.label + (item.disabled ? ' (unavailable)' : '') + (item.destructive ? ' (destructive)' : ''),
		]);
	}

	/** Opens a row's menu with a right-click and returns it. */
	async function openMenu(row: string) {
		await userEvent.pointer({ keys: '[MouseRight]', target: treeItem(row) });
		return menus.at(-1)!;
	}

	function menuItem(menu: { items: readonly RowMenuItem[] }, label: string): RowMenuItem {
		return menu.items.find(item => item.label === label)!;
	}

	it('a session row has only the Session Actions button', () => {
		sessions = [fakeSession('1', 'Python')];
		foreground = sessions[0];
		createList();

		// eslint-disable-next-line no-restricted-syntax -- the row buttons are aria-hidden mouse shortcuts, so no role query reaches them
		expect([...treeItem('Python, Idle').querySelectorAll('button')].map(button => button.title)).toEqual(['Session Actions']);
	});

	it('a session\'s menu lists Session Details, Interrupt, Restart and Delete, and marks what the session cannot do', async () => {
		sessions = [
			fakeSession('1', 'Idle'),
			fakeSession('2', 'Busy', { state: RuntimeState.Busy }),
			fakeSession('3', 'Starting', { state: RuntimeState.Starting }),
		];
		createList();

		const idle = menuText((await openMenu('Idle, Idle')).items);
		const busy = menuText((await openMenu('Busy, Busy')).items);
		const starting = menuText((await openMenu('Starting, Starting')).items);

		expect({ idle, busy, starting }).toEqual({
			idle: ['Session Details', '-', 'Interrupt (unavailable)', 'Restart Session', '-', 'Delete Session (destructive)'],
			busy: ['Session Details', '-', 'Interrupt', 'Restart Session', '-', 'Delete Session (destructive)'],
			starting: ['Session Details', '-', 'Interrupt (unavailable)', 'Restart Session (unavailable)', '-', 'Delete Session (destructive)'],
		});
	});

	it('Restart Session restarts the session and moves focus to the row', async () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		foreground = sessions[1];
		const list = createList();

		await menuItem(await openMenu('Python, Idle'), 'Restart Session').run();

		expect({
			restarts: restartSession.mock.calls.map(call => call[0]),
			focus: list.tree.getFocus().map(node => node?.id),
			listHasFocus: list.tree.getHTMLElement().contains(document.activeElement),
		}).toEqual({ restarts: ['1'], focus: ['session:1'], listHasFocus: true });
	});

	it('Restart Session does nothing once the session has started to restart', async () => {
		sessions = [fakeSession('1', 'Python')];
		createList();
		const menu = await openMenu('Python, Idle');

		sessions[0].state = RuntimeState.Restarting;
		await menuItem(menu, 'Restart Session').run();

		expect(restartSession).not.toHaveBeenCalled();
	});

	it('a failed restart shows an error', async () => {
		sessions = [fakeSession('1', 'Python')];
		const error = vi.spyOn(ctx.get(INotificationService), 'error');
		restartSession.mockRejectedValueOnce(new Error('Cannot restart'));
		createList();

		await menuItem(await openMenu('Python, Idle'), 'Restart Session').run();

		expect(error.mock.calls.map(call => String(call[0]))).toEqual(['Error: Cannot restart']);
	});

	it('Interrupt interrupts a busy session', async () => {
		sessions = [fakeSession('1', 'Python', { state: RuntimeState.Busy })];
		createList();

		await menuItem(await openMenu('Python, Busy'), 'Interrupt').run();

		expect(interruptSession.mock.calls).toEqual([['1']]);
	});

	it('Delete Session deletes the session through the Console, as its trash button does', async () => {
		sessions = [fakeSession('1', 'Python')];
		const list = createList();

		await menuItem(await openMenu('Python, Idle'), 'Delete Session').run();

		expect({ deletes: deleteConsole.mock.calls, focus: list.tree.getFocus().map(node => node?.id) }).toEqual({ deletes: [['1']], focus: ['session:1'] });
	});

	it('Session Details shows the session\'s card beside the row, takes focus, and gives it back to the list on close', async () => {
		sessions = [fakeSession('1', 'Python')];
		createList();

		await menuItem(await openMenu('Python, Idle'), 'Session Details').run();
		const [options, focus] = showInstantHover.mock.calls[0];

		expect({
			hiddenFirst: hideHover.mock.calls,
			focus,
			target: options.target === treeItem('Python, Idle'),
			card: (options.content as HTMLElement).dataset.testid,
			position: options.position?.hoverPosition,
			sticky: options.persistence?.sticky,
			trapFocus: options.trapFocus,
		}).toEqual({ hiddenFirst: [[true]], focus: true, target: true, card: 'session-card', position: HoverPosition.RIGHT, sticky: true, trapFocus: true });
	});

	it('each session row shows its card on hover, on the side away from the window edge', () => {
		sessions = [fakeSession('1', 'Python'), fakeSession('2', 'R')];
		createList();
		// The list renders its rows more than once while it starts, so keep the last hover set up for each row.
		const hovers = () => [...new Map(setupDelayedHover.mock.calls.map(([target, options, lifecycle]) => {
			const resolved = typeof options === 'function' ? options() : options;
			return [target, { row: target.textContent, id: resolved.id, card: (resolved.content as HTMLElement).dataset.testid, position: resolved.position?.hoverPosition, group: lifecycle?.groupId }] as const;
		})).values()].sort((a, b) => (a.id ?? '').localeCompare(b.id ?? ''));
		const left = hovers();

		setupDelayedHover.mockClear();
		sideBarPosition = Position.RIGHT;
		createList();

		expect({ left, rightSideBar: hovers().map(hover => hover.position) }).toEqual({
			left: [
				{ row: 'Python', id: 'positron-session-card:1', card: 'session-card', position: HoverPosition.RIGHT, group: 'positron-session-list' },
				{ row: 'R', id: 'positron-session-card:2', card: 'session-card', position: HoverPosition.RIGHT, group: 'positron-session-list' },
			],
			rightSideBar: [HoverPosition.LEFT, HoverPosition.LEFT],
		});
	});

	describe('workspace trust', () => {
		const TRUST_ROW = 'Trust this folder to run code, Manage Workspace Trust';

		it('in a window that is not trusted, shows a two-line trust row under each folder once trust loads, and drops it when the window is trusted', async () => {
			trusted = false;
			let loadTrust!: () => void;
			trustInitialized = new Promise(resolve => loadTrust = resolve);
			createList();
			const beforeLoad = treeItemNames();

			loadTrust();
			await settle();
			const untrusted = treeItemNames();
			const row = within(container).getAllByRole('treeitem', { name: TRUST_ROW })[0];
			expect(row).toHaveStyle({ height: '36px' });
			expect(within(row).getByText('Trust this folder to run code')).toBeInTheDocument();
			expect(within(row).getByText('Manage')).toBeInTheDocument();

			trusted = true;
			onDidChangeTrust.fire(true);
			expect({ beforeLoad, untrusted, trusted: treeItemNames() }).toEqual({
				beforeLoad: ['a', 'Sessions', 'New Session', 'b', 'Sessions', 'New Session', 'Add Folder to Workspace...'],
				untrusted: ['a', TRUST_ROW, 'Sessions', 'New Session', 'b', TRUST_ROW, 'Sessions', 'New Session', 'Add Folder to Workspace...'],
				trusted: ['a', 'Sessions', 'New Session', 'b', 'Sessions', 'New Session', 'Add Folder to Workspace...'],
			});
		});

		it('Enter on the trust row opens the Manage Workspace Trust editor', async () => {
			trusted = false;
			const list = createList();
			await settle();

			list.tree.setFocus([list.tree.getNode(null).children[0].children[0].element!]);
			runListCommand(list, 'list.select');

			expect(executeCommand).toHaveBeenCalledWith(MANAGE_TRUST_COMMAND_ID);
		});
	});

	describe('notebooks', () => {
		const NOTEBOOK = URI.file('/work/a/analysis.ipynb');

		function notebookSession(id: string, state = RuntimeState.Idle) {
			return fakeSession(id, 'Python', { mode: LanguageRuntimeSessionMode.Notebook, notebookUri: NOTEBOOK, state });
		}

		function setConsoleActions(enabled: boolean) {
			(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('console.showNotebookConsoleActions', enabled);
		}

		afterEach(() => setConsoleActions(false));

		it('shows a row for an open notebook with no session, and drops it when a session starts or the notebook closes', () => {
			openNotebooks = [{ uri: NOTEBOOK, status: 'notStarted', kernelName: undefined }];
			createList();
			const before = treeItemNames();

			sessions = [notebookSession('1')];
			onWillStartSession.fire(undefined);
			const withSession = treeItemNames();

			sessions = [];
			openNotebooks = [];
			onDidChangeNotebooks.fire();

			expect({ before, withSession, closed: treeItemNames() }).toEqual({
				before: ['a', 'Sessions', 'analysis.ipynb, Not Started', 'New Session', 'b', 'Sessions', 'New Session', 'Add Folder to Workspace...'],
				withSession: ['a, 1 running', 'Sessions', 'analysis.ipynb, Python, Idle', 'New Session', 'b', 'Sessions', 'New Session', 'Add Folder to Workspace...'],
				closed: ['a', 'Sessions', 'New Session', 'b', 'Sessions', 'New Session', 'Add Folder to Workspace...'],
			});
		});

		it('names the selected kernel on a notebook row', () => {
			openNotebooks = [{ uri: NOTEBOOK, status: 'exited', kernelName: 'Python 3.12' }];
			createList();

			expect(treeItemNames()[2]).toBe('analysis.ipynb, Python 3.12, Kernel Exited');
		});

		it('a click on a notebook row with no session opens the notebook', async () => {
			openNotebooks = [{ uri: NOTEBOOK, status: 'unselected', kernelName: undefined }];
			createList();

			await userEvent.click(treeItem('analysis.ipynb, No Kernel Selected'));

			expect((openEditor.mock.calls as unknown as [{ resource: URI; options: object }][]).map(([input]) => [input.resource.toString(), input.options])).toEqual([[NOTEBOOK.toString(), { revealIfOpened: true }]]);
		});

		it('leaves out an exited notebook session when its notebook has another session', () => {
			sessions = [notebookSession('1', RuntimeState.Exited), notebookSession('2')];
			createList();

			expect(treeItemNames().slice(0, 4)).toEqual(['a, 1 running', 'Sessions', 'analysis.ipynb, Python, Idle', 'New Session']);
		});

		it('the menu of a running notebook session has the kernel actions, which act on its notebook', async () => {
			setConsoleActions(true);
			sessions = [notebookSession('1')];
			openNotebooks = [{ uri: NOTEBOOK, status: 'notStarted', kernelName: 'Python' }];
			const list = createList();
			await userEvent.pointer({ keys: '[MouseRight]', target: treeItem('analysis.ipynb, Python, Idle') });
			const [changeKernel, shutdown, console] = ['Change Kernel...', 'Shutdown Kernel', 'Open Notebook Console'].map(label => menuItem(menus[0], label));

			await changeKernel.run();
			await shutdown.run();
			await console.run();

			expect({
				labels: menuText(menus[0].items),
				commands: executeCommand.mock.calls.map(call => (call as unknown[]).map(arg => String(arg))),
				shutdowns: shutdownNotebookSession.mock.calls.map(call => [call[0].toString(), call[1]]),
				focus: list.tree.getFocus().map(node => node?.id),
				consoles: showNotebookConsole.mock.calls.map(call => [call[0].toString(), call[1]]),
			}).toEqual({
				labels: ['Session Details', '-', 'Interrupt (unavailable)', 'Restart Session', '-', 'Change Kernel...', 'Shutdown Kernel', 'Open Notebook Console', '-', 'Delete Session (destructive)'],
				commands: [[CHANGE_NOTEBOOK_KERNEL_COMMAND_ID, NOTEBOOK.toString()]],
				shutdowns: [[NOTEBOOK.toString(), RuntimeExitReason.Shutdown]],
				focus: ['session:1'],
				consoles: [[NOTEBOOK.toString(), true]],
			});
		});

		it('leaves out Open Notebook Console while its setting is off, and the kernel actions an exited session or closed notebook cannot use', async () => {
			sessions = [notebookSession('1'), fakeSession('2', 'R', { mode: LanguageRuntimeSessionMode.Notebook, notebookUri: URI.file('/work/a/other.ipynb'), state: RuntimeState.Exited })];
			openNotebooks = [{ uri: NOTEBOOK, status: 'notStarted', kernelName: 'Python' }];
			createList();

			await userEvent.pointer({ keys: '[MouseRight]', target: treeItem('analysis.ipynb, Python, Idle') });
			await userEvent.pointer({ keys: '[MouseRight]', target: treeItem('other.ipynb, R, Exited') });

			expect(menus.map(menu => menuText(menu.items))).toEqual([
				['Session Details', '-', 'Interrupt (unavailable)', 'Restart Session', '-', 'Change Kernel...', 'Shutdown Kernel', '-', 'Delete Session (destructive)'],
				['Session Details', '-', 'Interrupt (unavailable)', 'Restart Session', '-', 'Delete Session (destructive)'],
			]);
		});

		it('a failed shutdown shows an error that names the notebook', async () => {
			sessions = [notebookSession('1')];
			const error = vi.spyOn(ctx.get(INotificationService), 'error');
			shutdownNotebookSession.mockRejectedValueOnce(new Error('Kernel is busy'));
			createList();
			await userEvent.pointer({ keys: '[MouseRight]', target: treeItem('analysis.ipynb, Python, Idle') });

			await menus[0].items.find(item => item.label === 'Shutdown Kernel')!.run();

			expect(error.mock.calls.map(call => String(call[0]))).toEqual(['Shutting down the kernel of analysis.ipynb failed: Kernel is busy']);
		});

		it('the Session Actions button opens the row menu, on a session row and on a notebook row with no session', async () => {
			sessions = [fakeSession('1', 'R')];
			foreground = sessions[0];
			openNotebooks = [{ uri: NOTEBOOK, status: 'notStarted', kernelName: undefined }];
			createList();

			await userEvent.click(rowButton('R, Idle', 'Session Actions'));
			await userEvent.click(rowButton('analysis.ipynb, Not Started', 'Session Actions'));
			await menus[1].items[0].run();

			expect({
				menus: menus.map(menu => menu.items.map(item => item.label)),
				commands: executeCommand.mock.calls.map(call => (call as unknown[]).map(arg => String(arg))),
			}).toEqual({
				menus: [['Session Details', 'Interrupt', 'Restart Session', 'Delete Session'], ['Change Kernel...']],
				commands: [[CHANGE_NOTEBOOK_KERNEL_COMMAND_ID, NOTEBOOK.toString()]],
			});
		});
	});
});
