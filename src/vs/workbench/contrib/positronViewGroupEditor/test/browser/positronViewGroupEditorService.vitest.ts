/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { PaneComposite } from '../../../../browser/panecomposite.js';
import { GroupModelChangeKind, IVisibleEditorPane } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IEditorsChangeEvent, IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IPositronViewGroupSource, positronHostedViewGroups } from '../../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { HISTORY_CONTAINER_ID, HOSTED_VIEW_GROUPS_KEY, SESSION_CONTAINER_ID, VIEW_ONLY_EDITOR_GROUPS_KEY } from '../../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { PositronViewGroupEditorInput } from '../../browser/positronViewGroupEditorInput.js';
import { PositronViewGroupEditorService } from '../../browser/positronViewGroupEditorService.js';

const CONSOLE_ID = 'workbench.panel.positronConsole';
/** A side bar view group. The right column does not have it. */
const EXPLORER_ID = 'workbench.view.explorer';

describe('PositronViewGroupEditorService', () => {
	ensureNoLeakedDisposables();

	const disposables = new DisposableStore();
	/** Fires when a tab opens, closes, moves, or becomes the shown one. */
	const editorsChange = new Emitter<IEditorsChangeEvent>();
	/** The tab the one editor group shows. */
	let activeTab: EditorInput | undefined;
	let element: HTMLElement;
	let setVisible: ReturnType<typeof vi.fn<(visible: boolean) => void>>;
	let source: { [K in keyof IPositronViewGroupSource]: ReturnType<typeof vi.fn<IPositronViewGroupSource[K]>> };
	/** The tabs of the one editor group. */
	let tabs: EditorInput[];
	let openResult: 'opens' | 'fails';
	let closeResult: boolean;
	let maximized: boolean;
	let groupWindowId: number;
	let setAuxiliaryBarMaximized: ReturnType<typeof vi.fn<(maximized: boolean) => boolean>>;
	let openEditor: ReturnType<typeof vi.fn<(input: EditorInput, options: { index?: number; inactive?: boolean }, group: IEditorGroup) => Promise<IVisibleEditorPane | undefined>>>;
	let stored: Map<string, string>;
	let group: IEditorGroup;
	/** Every editor group. */
	let groups: IEditorGroup[];
	/** The view groups that are registered. Undefined means every one is. */
	let registeredGroupIds: string[] | undefined;
	/** Resolves when the extensions are in. */
	let extensionsRegistered: Promise<boolean>;

	function createService(): PositronViewGroupEditorService {
		return disposables.add(new PositronViewGroupEditorService(
			stubInterface<IEditorService>({ openEditor: openEditor as unknown as IEditorService['openEditor'], onDidEditorsChange: editorsChange.event }),
			stubInterface<IEditorGroupsService>({ get groups() { return groups; }, activeGroup: group, getGroup: id => id === group.id ? group : undefined, onDidAddGroup: Event.None, onDidRemoveGroup: Event.None }),
			stubInterface<IWorkbenchLayoutService>({ isAuxiliaryBarMaximized: () => maximized, setAuxiliaryBarMaximized }),
			stubInterface<IViewDescriptorService>({
				getViewContainerById: id => registeredGroupIds && !registeredGroupIds.includes(id) ? null : stubInterface<ViewContainer>({ id, icon: Codicon.variableGroup }),
				getViewContainerLocation: viewContainer => viewContainer.id === EXPLORER_ID ? ViewContainerLocation.Sidebar : ViewContainerLocation.AuxiliaryBar,
				getViewContainerModel: () => stubInterface<IViewContainerModel>({ title: 'Session' }),
			}),
			stubInterface<IStorageService>({
				get: ((key: string) => stored.get(key)) as IStorageService['get'],
				store: (key: string, value: string) => { stored.set(key, value); },
				remove: (key: string) => { stored.delete(key); },
			}),
			stubInterface<IExtensionService>({ whenInstalledExtensionsRegistered: () => extensionsRegistered }),
		));
	}

	/** A tab change that is not a tab opening. */
	function tabChange(): IEditorsChangeEvent {
		return { groupId: 1, event: { kind: GroupModelChangeKind.EDITOR_ACTIVE } };
	}

	/** The editor tab of a view group, if it is open. */
	function tabOf(groupId: string): PositronViewGroupEditorInput | undefined {
		return tabs.find((tab): tab is PositronViewGroupEditorInput => tab instanceof PositronViewGroupEditorInput && tab.groupId === groupId);
	}

	beforeEach(() => {
		setNewUIEnabled(true);
		element = document.createElement('div');
		document.body.appendChild(element);
		setVisible = vi.fn();
		const composite = stubInterface<PaneComposite>({ setVisible, getViewPaneContainer: () => undefined });
		source = {
			groupIds: vi.fn(() => [SESSION_CONTAINER_ID, CONSOLE_ID]),
			build: vi.fn(() => ({ composite, element })),
			closeTab: vi.fn(),
			open: vi.fn(async () => composite),
		};
		positronHostedViewGroups.source = source;
		tabs = [];
		activeTab = undefined;
		openResult = 'opens';
		closeResult = true;
		maximized = false;
		groupWindowId = mainWindow.vscodeWindowId;
		stored = new Map();
		extensionsRegistered = Promise.resolve(true);
		setAuxiliaryBarMaximized = vi.fn(() => true);
		group = stubInterface<IEditorGroup>({
			id: 1,
			get windowId() { return groupWindowId; },
			get count() { return tabs.length; },
			get editors() { return tabs; },
			get activeEditor() { return activeTab ?? null; },
			getIndexOfEditor: editor => tabs.indexOf(editor),
			contains: candidate => tabs.includes(candidate as EditorInput),
			closeEditor: async editor => {
				if (closeResult && editor) {
					tabs = tabs.filter(tab => tab !== editor);
					editor.dispose();
				}
				return closeResult;
			},
			openEditor: vi.fn(async () => undefined),
		});
		groups = [group];
		registeredGroupIds = undefined;
		openEditor = vi.fn(async (input: EditorInput, options: { index?: number; inactive?: boolean }) => {
			if (openResult === 'fails') {
				return undefined;
			}
			tabs.splice(options.index ?? tabs.length, 0, input);
			if (options.inactive) {
				// A tab that opens behind another one has no pane.
				return undefined;
			}
			activeTab = input;
			return stubInterface<IVisibleEditorPane>();
		});
	});

	afterEach(() => {
		tabs.forEach(tab => tab.dispose());
		disposables.clear();
		element.remove();
		positronHostedViewGroups.source = undefined;
		setNewUIEnabled(false);
	});

	it('setting off: no view group can move, nothing opens, and the parts see no host', async () => {
		setNewUIEnabled(false);
		const service = createService();

		expect({
			canMove: service.canMoveToEditor(SESSION_CONTAINER_ID),
			moved: await service.moveToEditor(SESSION_CONTAINER_ID),
			host: positronHostedViewGroups.host,
			opened: openEditor.mock.calls.length,
			tabClosed: source.closeTab.mock.calls.length,
			stored: [...stored.keys()],
		}).toEqual({ canMove: false, moved: false, host: undefined, opened: 0, tabClosed: 0, stored: [] });
	});

	it('moveToEditor closes the right column tab and opens a kept editor tab in the active editor group', async () => {
		const service = createService();

		const moved = await service.moveToEditor(SESSION_CONTAINER_ID);

		expect({
			moved,
			hosted: service.isHosted(SESSION_CONTAINER_ID),
			tabClosed: source.closeTab.mock.calls,
			tab: { name: tabOf(SESSION_CONTAINER_ID)?.getName(), icon: tabOf(SESSION_CONTAINER_ID)?.getIcon()?.id },
			openOptions: openEditor.mock.calls[0][1],
			openGroup: openEditor.mock.calls[0][2] === group,
		}).toEqual({
			moved: true,
			hosted: true,
			tabClosed: [[SESSION_CONTAINER_ID]],
			tab: { name: 'Session', icon: Codicon.variableGroup.id },
			openOptions: { pinned: true },
			openGroup: true,
		});
	});

	it('every right column view group can move, and a view group the right column does not have cannot', async () => {
		const service = createService();

		expect({
			console: await service.moveToEditor(CONSOLE_ID),
			explorer: await service.moveToEditor(EXPLORER_ID),
			tabs: tabs.map(tab => (tab as PositronViewGroupEditorInput).groupId),
			tabClosed: source.closeTab.mock.calls,
		}).toEqual({ console: true, explorer: false, tabs: [CONSOLE_ID], tabClosed: [[CONSOLE_ID]] });
	});

	it('moving out of a maximized column shows the editor area', async () => {
		maximized = true;
		const service = createService();

		await service.moveToEditor(SESSION_CONTAINER_ID);

		expect(setAuxiliaryBarMaximized.mock.calls).toEqual([[false]]);
	});

	it('moving to an editor group in a separate window keeps the column maximized', async () => {
		maximized = true;
		groupWindowId = mainWindow.vscodeWindowId + 1;
		const service = createService();

		const moved = await service.moveToEditor(SESSION_CONTAINER_ID);

		expect({ moved, unmaximized: setAuxiliaryBarMaximized.mock.calls.length }).toEqual({ moved: true, unmaximized: 0 });
	});

	it('an editor tab that fails to open puts the view group back in the right column', async () => {
		openResult = 'fails';
		const service = createService();

		const moved = await service.moveToEditor(SESSION_CONTAINER_ID);

		expect({ moved, hosted: service.isHosted(SESSION_CONTAINER_ID), reopened: source.open.mock.calls })
			.toEqual({ moved: false, hosted: false, reopened: [[SESSION_CONTAINER_ID, true]] });
	});

	it('closing a hosted tab closes the group', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);

		await group.closeEditor(tabOf(SESSION_CONTAINER_ID));

		expect({
			hosted: service.isHosted(SESSION_CONTAINER_ID),
			hidden: setVisible.mock.calls,
			elementAttached: element.isConnected,
			reopened: source.open.mock.calls.length,
		}).toEqual({ hosted: false, hidden: [[false]], elementAttached: false, reopened: 0 });
	});

	it('move back focuses the right column', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);

		const moved = await service.moveToRightColumn(SESSION_CONTAINER_ID);

		expect({ moved, hosted: service.isHosted(SESSION_CONTAINER_ID), tab: tabOf(SESSION_CONTAINER_ID), reopened: source.open.mock.calls })
			.toEqual({ moved: true, hosted: false, tab: undefined, reopened: [[SESSION_CONTAINER_ID, true]] });
	});

	it('a refused close keeps the view group in its editor tab', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);
		closeResult = false;

		const moved = await service.moveToRightColumn(SESSION_CONTAINER_ID);

		expect({ moved, hosted: service.isHosted(SESSION_CONTAINER_ID), reopened: source.open.mock.calls.length })
			.toEqual({ moved: false, hosted: true, reopened: 0 });
	});

	it('opening a hosted group reveals its editor tab', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);

		service.reveal(SESSION_CONTAINER_ID, false);
		await service.moveToEditor(SESSION_CONTAINER_ID);

		expect({
			reveals: vi.mocked(group.openEditor).mock.calls.map(([input, options]) => [input === tabOf(SESSION_CONTAINER_ID), options]),
			editorsOpened: openEditor.mock.calls.length,
		}).toEqual({ reveals: [[true, { preserveFocus: true }], [true, { preserveFocus: false }]], editorsOpened: 1 });
	});

	it('an open without focus leaves a file in front, and an open with focus shows the tab', async () => {
		const service = createService();
		await service.moveToEditor(CONSOLE_ID);
		activeTab = stubInterface<EditorInput>();

		service.reveal(CONSOLE_ID, false);
		const afterAutomaticOpen = vi.mocked(group.openEditor).mock.calls.length;
		service.reveal(CONSOLE_ID, true);

		expect({ afterAutomaticOpen, reveals: vi.mocked(group.openEditor).mock.calls.map(call => call[1]) })
			.toEqual({ afterAutomaticOpen: 0, reveals: [{ preserveFocus: false }] });
	});

	it('deregister closes the hosted tab', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);

		// The right column has dropped the view group by the time it releases it.
		source.build.mockReturnValue(undefined);
		service.release(SESSION_CONTAINER_ID);

		expect({
			hosted: service.isHosted(SESSION_CONTAINER_ID),
			elementAttached: element.isConnected,
			tab: tabOf(SESSION_CONTAINER_ID),
			// The right column disposes the view group, so nothing may call into it.
			groupTouched: setVisible.mock.calls.length,
		}).toEqual({ hosted: false, elementAttached: false, tab: undefined, groupTouched: 0 });
	});

	it('view-only editor groups are saved, and the key is removed when there is none', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);
		service.saveViewOnlyEditorGroups();
		const withHostedTab = stored.get(VIEW_ONLY_EDITOR_GROUPS_KEY);

		await group.closeEditor(tabOf(SESSION_CONTAINER_ID));
		service.saveViewOnlyEditorGroups();

		expect({ withHostedTab, afterClose: stored.has(VIEW_ONLY_EDITOR_GROUPS_KEY) })
			.toEqual({ withHostedTab: JSON.stringify({ groupIds: [1], groupCount: 1 }), afterClose: false });
	});

	it('view-only editor groups are not saved before the first save, so the cleanup reads the last session\'s', async () => {
		const lastSession = JSON.stringify({ groupIds: [2], groupCount: 2 });
		stored.set(VIEW_ONLY_EDITOR_GROUPS_KEY, lastSession);
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);

		editorsChange.fire(tabChange());
		const beforeFirstSave = stored.get(VIEW_ONLY_EDITOR_GROUPS_KEY);
		service.saveViewOnlyEditorGroups();
		await group.closeEditor(tabOf(SESSION_CONTAINER_ID));
		editorsChange.fire(tabChange());

		expect({ beforeFirstSave, afterFirstSave: stored.has(VIEW_ONLY_EDITOR_GROUPS_KEY) }).toEqual({ beforeFirstSave: lastSession, afterFirstSave: false });
	});

	it('a copy of a view group tab in another editor group closes the older tab', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);
		const tab = tabOf(SESSION_CONTAINER_ID);
		const closeOlderTab = vi.fn<IEditorGroup['closeEditor']>(async () => true);
		groups.push(stubInterface<IEditorGroup>({ id: 2, contains: () => true, closeEditor: closeOlderTab }));

		editorsChange.fire({ groupId: 1, event: { kind: GroupModelChangeKind.EDITOR_ACTIVE, editor: tab } });
		await Promise.resolve();
		const afterOtherChange = closeOlderTab.mock.calls.length;
		editorsChange.fire({ groupId: 1, event: { kind: GroupModelChangeKind.EDITOR_OPEN, editor: tab } });
		await Promise.resolve();

		expect({ afterOtherChange, closed: closeOlderTab.mock.calls.map(([input, options]) => [input === tab, options]), hosted: service.isHosted(SESSION_CONTAINER_ID) })
			.toEqual({ afterOtherChange: 0, closed: [[true, { preserveFocus: true }]], hosted: true });
	});

	it('the place of each view group tab is saved on every tab change, and the key is removed when there is none', async () => {
		const service = createService();
		tabs.push(disposables.add(new PositronViewGroupEditorInput('some.file', 'File', undefined)));
		await service.moveToEditor(SESSION_CONTAINER_ID);
		editorsChange.fire(tabChange());
		const whileHosted = stored.get(HOSTED_VIEW_GROUPS_KEY);

		await group.closeEditor(tabOf(SESSION_CONTAINER_ID));
		editorsChange.fire(tabChange());

		expect({ whileHosted, afterClose: stored.has(HOSTED_VIEW_GROUPS_KEY) }).toEqual({
			whileHosted: JSON.stringify([{ groupId: SESSION_CONTAINER_ID, editorGroupId: 1, index: 1, active: true }]),
			afterClose: false,
		});
	});

	it('after a restart the tabs open at their old place, and focus and the layout stay as they were', async () => {
		maximized = true;
		stored.set(HOSTED_VIEW_GROUPS_KEY, JSON.stringify([
			{ groupId: SESSION_CONTAINER_ID, editorGroupId: 1, index: 1, active: false },
			{ groupId: HISTORY_CONTAINER_ID, editorGroupId: 1, index: 0, active: true },
			// The right column no longer has this view group.
			{ groupId: EXPLORER_ID, editorGroupId: 1, index: 2, active: false },
		]));
		source.groupIds.mockReturnValue([SESSION_CONTAINER_ID, HISTORY_CONTAINER_ID]);
		const service = createService();

		await service.restoreViewGroupTabs();

		expect({
			tabs: tabs.map(tab => (tab as PositronViewGroupEditorInput).groupId),
			active: (activeTab as PositronViewGroupEditorInput).groupId,
			openOptions: openEditor.mock.calls.map(call => call[1]),
			unmaximized: setAuxiliaryBarMaximized.mock.calls.length,
			openedInRightColumn: source.open.mock.calls.length,
			saved: stored.get(HOSTED_VIEW_GROUPS_KEY),
		}).toEqual({
			tabs: [HISTORY_CONTAINER_ID, SESSION_CONTAINER_ID],
			active: HISTORY_CONTAINER_ID,
			openOptions: [
				{ pinned: true, index: 0, inactive: false, preserveFocus: true },
				{ pinned: true, index: 1, inactive: true, preserveFocus: true },
			],
			unmaximized: 0,
			openedInRightColumn: 0,
			saved: JSON.stringify([
				{ groupId: HISTORY_CONTAINER_ID, editorGroupId: 1, index: 0, active: true },
				{ groupId: SESSION_CONTAINER_ID, editorGroupId: 1, index: 1, active: false },
			]),
		});
	});

	it('a tab change while the tabs are being put back does not overwrite what was remembered', async () => {
		const remembered = JSON.stringify([
			{ groupId: HISTORY_CONTAINER_ID, editorGroupId: 1, index: 0, active: true },
			{ groupId: SESSION_CONTAINER_ID, editorGroupId: 1, index: 1, active: false },
		]);
		stored.set(HOSTED_VIEW_GROUPS_KEY, remembered);
		source.groupIds.mockReturnValue([SESSION_CONTAINER_ID, HISTORY_CONTAINER_ID]);
		const service = createService();
		const savedMidway: (string | undefined)[] = [];
		openEditor.mockImplementationOnce(async (input: EditorInput) => {
			tabs.push(input);
			activeTab = input;
			editorsChange.fire(tabChange());
			savedMidway.push(stored.get(HOSTED_VIEW_GROUPS_KEY));
			return stubInterface<IVisibleEditorPane>();
		});

		await service.restoreViewGroupTabs();

		expect(savedMidway).toEqual([remembered]);
	});

	it('an editor group that is gone sends the tab to the active editor group', async () => {
		stored.set(HOSTED_VIEW_GROUPS_KEY, JSON.stringify([{ groupId: SESSION_CONTAINER_ID, editorGroupId: 9, index: 0, active: true }]));
		const service = createService();

		await service.restoreViewGroupTabs();

		expect({ openGroup: openEditor.mock.calls[0][2] === group, hosted: service.isHosted(SESSION_CONTAINER_ID) }).toEqual({ openGroup: true, hosted: true });
	});

	it('a tab that cannot be put back leaves its view group closed', async () => {
		stored.set(HOSTED_VIEW_GROUPS_KEY, JSON.stringify([{ groupId: SESSION_CONTAINER_ID, editorGroupId: 1, index: 0, active: true }]));
		openResult = 'fails';
		const service = createService();

		await service.restoreViewGroupTabs();

		expect({ hosted: service.isHosted(SESSION_CONTAINER_ID), openedInRightColumn: source.open.mock.calls.length, saved: stored.has(HOSTED_VIEW_GROUPS_KEY) })
			.toEqual({ hosted: false, openedInRightColumn: 0, saved: false });
	});

	it('a right column view group that has no view yet is put back at once', async () => {
		stored.set(HOSTED_VIEW_GROUPS_KEY, JSON.stringify([{ groupId: SESSION_CONTAINER_ID, editorGroupId: 1, index: 0, active: true }]));
		// The right column lists a view group only once it has a view.
		source.groupIds.mockReturnValue([]);
		const service = createService();

		await service.restoreViewGroupTabs();

		expect({ hosted: service.isHosted(SESSION_CONTAINER_ID), tab: tabOf(SESSION_CONTAINER_ID)?.groupId, canMoveByHand: service.canMoveToEditor(SESSION_CONTAINER_ID) })
			.toEqual({ hosted: true, tab: SESSION_CONTAINER_ID, canMoveByHand: false });
	});

	it('a view group from an extension that is not there yet keeps its place and opens when the extensions are in', async () => {
		const remembered = JSON.stringify([{ groupId: CONSOLE_ID, editorGroupId: 1, index: 0, active: true }]);
		stored.set(HOSTED_VIEW_GROUPS_KEY, remembered);
		registeredGroupIds = [];
		let registerExtensions = () => { };
		extensionsRegistered = new Promise(resolve => registerExtensions = () => resolve(true));
		const service = createService();

		const restored = service.restoreViewGroupTabs();
		await timeout(0);
		const whileWaiting = { hosted: service.isHosted(CONSOLE_ID), saved: stored.get(HOSTED_VIEW_GROUPS_KEY) };
		registeredGroupIds = [CONSOLE_ID];
		registerExtensions();
		await restored;

		expect({ whileWaiting, hosted: service.isHosted(CONSOLE_ID), saved: stored.get(HOSTED_VIEW_GROUPS_KEY) })
			.toEqual({ whileWaiting: { hosted: false, saved: remembered }, hosted: true, saved: remembered });
	});

	it('setting off: the remembered tabs are neither read nor written', async () => {
		setNewUIEnabled(false);
		const get = vi.fn<(key: string) => string | undefined>();
		const service = disposables.add(new PositronViewGroupEditorService(
			stubInterface<IEditorService>({}),
			stubInterface<IEditorGroupsService>({}),
			stubInterface<IWorkbenchLayoutService>({}),
			stubInterface<IViewDescriptorService>({}),
			// Any write throws, because the stub has no `store` or `remove`.
			stubInterface<IStorageService>({ get: get as IStorageService['get'] }),
			stubInterface<IExtensionService>({}),
		));

		await service.restoreViewGroupTabs();

		expect(get).not.toHaveBeenCalled();
	});
});
