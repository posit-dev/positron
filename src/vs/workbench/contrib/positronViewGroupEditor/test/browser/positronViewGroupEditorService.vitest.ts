/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { PaneComposite } from '../../../../browser/panecomposite.js';
import { IVisibleEditorPane } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IViewContainerModel, IViewDescriptorService, ViewContainer } from '../../../../common/views.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IPositronViewGroupSource, positronHostedViewGroups } from '../../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { SESSION_CONTAINER_ID, VIEW_ONLY_EDITOR_GROUPS_KEY } from '../../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { PositronViewGroupEditorInput } from '../../browser/positronViewGroupEditorInput.js';
import { PositronViewGroupEditorService } from '../../browser/positronViewGroupEditorService.js';

const CONSOLE_ID = 'workbench.panel.positronConsole';

describe('PositronViewGroupEditorService', () => {
	ensureNoLeakedDisposables();

	const disposables = new DisposableStore();
	let element: HTMLElement;
	let setVisible: ReturnType<typeof vi.fn<(visible: boolean) => void>>;
	let source: { [K in keyof IPositronViewGroupSource]: ReturnType<typeof vi.fn<IPositronViewGroupSource[K]>> };
	/** The tabs of the one editor group. */
	let tabs: EditorInput[];
	let openResult: 'opens' | 'fails';
	let closeResult: boolean;
	let maximized: boolean;
	let setAuxiliaryBarMaximized: ReturnType<typeof vi.fn<(maximized: boolean) => boolean>>;
	let openEditor: ReturnType<typeof vi.fn<(input: EditorInput, options: object, group: IEditorGroup) => Promise<IVisibleEditorPane | undefined>>>;
	let stored: Map<string, string>;
	let group: IEditorGroup;

	function createService(): PositronViewGroupEditorService {
		return disposables.add(new PositronViewGroupEditorService(
			stubInterface<IEditorService>({ openEditor: openEditor as unknown as IEditorService['openEditor'], onDidEditorsChange: Event.None }),
			stubInterface<IEditorGroupsService>({ groups: [group], activeGroup: group, onDidAddGroup: Event.None, onDidRemoveGroup: Event.None }),
			stubInterface<IWorkbenchLayoutService>({ isAuxiliaryBarMaximized: () => maximized, setAuxiliaryBarMaximized }),
			stubInterface<IViewDescriptorService>({
				getViewContainerById: id => stubInterface<ViewContainer>({ id, icon: Codicon.variableGroup }),
				getViewContainerModel: () => stubInterface<IViewContainerModel>({ title: 'Session' }),
			}),
			stubInterface<IStorageService>({
				store: (key: string, value: string) => { stored.set(key, value); },
				remove: (key: string) => { stored.delete(key); },
			}),
		));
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
		openResult = 'opens';
		closeResult = true;
		maximized = false;
		stored = new Map();
		setAuxiliaryBarMaximized = vi.fn(() => true);
		group = stubInterface<IEditorGroup>({
			id: 1,
			get count() { return tabs.length; },
			get editors() { return tabs; },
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
		openEditor = vi.fn(async (input: EditorInput) => {
			if (openResult === 'fails') {
				return undefined;
			}
			tabs.push(input);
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

	it('a view group that is not on the list does not move', async () => {
		const service = createService();

		expect({ moved: await service.moveToEditor(CONSOLE_ID), opened: openEditor.mock.calls.length, tabClosed: source.closeTab.mock.calls.length })
			.toEqual({ moved: false, opened: 0, tabClosed: 0 });
	});

	it('moving out of a maximized column shows the editor area', async () => {
		maximized = true;
		const service = createService();

		await service.moveToEditor(SESSION_CONTAINER_ID);

		expect(setAuxiliaryBarMaximized.mock.calls).toEqual([[false]]);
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

	it('deregister closes the hosted tab', async () => {
		const service = createService();
		await service.moveToEditor(SESSION_CONTAINER_ID);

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
});
