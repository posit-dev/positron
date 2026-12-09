/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DEBUG_CONTAINER_ID, POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID } from '../../common/newUIViewGroups.js';
import { canViewGroupShowInEditorTab, editorGroupsToRemove, EDITOR_TAB_VIEW_GROUP_IDS, HISTORY_CONTAINER_ID, hostedViewGroupsToRestore, parseHostedViewGroups, parseViewOnlyEditorGroups, SESSION_CONTAINER_ID, viewOnlyEditorGroups } from '../../common/newUIViewGroupEditors.js';

describe('canViewGroupShowInEditorTab', () => {
	it('setting off: no view group can show in an editor tab', () => {
		expect(EDITOR_TAB_VIEW_GROUP_IDS.filter(id => canViewGroupShowInEditorTab(false, id))).toEqual([]);
	});

	it('setting on: only the view groups on the list can', () => {
		expect({
			onTheList: EDITOR_TAB_VIEW_GROUP_IDS.filter(id => canViewGroupShowInEditorTab(true, id)),
			console: canViewGroupShowInEditorTab(true, 'workbench.panel.positronConsole'),
			terminal: canViewGroupShowInEditorTab(true, 'terminal'),
			chat: canViewGroupShowInEditorTab(true, 'workbench.panel.chat'),
			outline: canViewGroupShowInEditorTab(true, POSITRON_OUTLINE_CONTAINER_ID),
			timeline: canViewGroupShowInEditorTab(true, POSITRON_TIMELINE_CONTAINER_ID),
			runAndDebug: canViewGroupShowInEditorTab(true, DEBUG_CONTAINER_ID),
			fromAnExtension: canViewGroupShowInEditorTab(true, 'workbench.view.extension.someExtension'),
		}).toEqual({
			onTheList: [
				'workbench.panel.positronSession',
				'workbench.panel.positronHistory',
				'workbench.panel.positronHelp',
				'workbench.panel.positronPlotsContainer',
				'workbench.panel.positronPreview',
				'workbench.panel.markers',
				'workbench.panel.output',
				'workbench.panel.repl',
				'~remote.forwardedPortsContainer',
				'workbench.viewContainer.positronPackages',
				'workbench.view.extension.test',
			],
			console: false,
			terminal: false,
			chat: false,
			outline: false,
			timeline: false,
			runAndDebug: false,
			fromAnExtension: false,
		});
	});
});

describe('view-only editor groups are tracked', () => {
	it('lists an editor group only while it has tabs and all of them are view group tabs', () => {
		expect({
			mixed: viewOnlyEditorGroups([{ id: 1, tabCount: 2, viewGroupTabCount: 1 }]),
			allViewGroupTabs: viewOnlyEditorGroups([{ id: 1, tabCount: 2, viewGroupTabCount: 1 }, { id: 2, tabCount: 2, viewGroupTabCount: 2 }]),
			empty: viewOnlyEditorGroups([{ id: 1, tabCount: 0, viewGroupTabCount: 0 }]),
		}).toEqual({
			mixed: { groupIds: [], groupCount: 1 },
			allViewGroupTabs: { groupIds: [2], groupCount: 2 },
			empty: { groupIds: [], groupCount: 1 },
		});
	});

	it('reads back what it wrote, and treats anything else as absent', () => {
		const value = { groupIds: [2, 5], groupCount: 3 };
		expect({
			written: parseViewOnlyEditorGroups(JSON.stringify(value)),
			absent: parseViewOnlyEditorGroups(undefined),
			notJson: parseViewOnlyEditorGroups('{'),
			wrongShape: parseViewOnlyEditorGroups(JSON.stringify({ groupIds: ['2'], groupCount: 3 })),
		}).toEqual({ written: value, absent: undefined, notJson: undefined, wrongShape: undefined });
	});
});

describe('editorGroupsToRemove', () => {
	const empty = (id: number) => ({ id, tabCount: 0, viewGroupTabCount: 0 });
	const withTabs = (id: number) => ({ id, tabCount: 2, viewGroupTabCount: 0 });

	it('nothing remembered: no editor group is touched', () => {
		expect(editorGroupsToRemove(undefined, [withTabs(1), empty(2)])).toEqual([]);
	});

	it('removes only the remembered editor groups that came back empty', () => {
		expect(editorGroupsToRemove({ groupIds: [2, 3], groupCount: 4 }, [withTabs(1), empty(2), withTabs(3), empty(4)])).toEqual([2]);
	});

	it('keeps the last editor group', () => {
		expect({
			onlyGroup: editorGroupsToRemove({ groupIds: [1], groupCount: 1 }, [empty(1)]),
			everyGroup: editorGroupsToRemove({ groupIds: [1, 2], groupCount: 2 }, [empty(1), empty(2)]),
		}).toEqual({ onlyGroup: [], everyGroup: [2] });
	});

	it('editor group count differs: nothing is removed', () => {
		expect(editorGroupsToRemove({ groupIds: [2], groupCount: 3 }, [withTabs(1), empty(2)])).toEqual([]);
	});
});

describe('view group editor tabs remembered across a restart', () => {
	const session = { groupId: SESSION_CONTAINER_ID, editorGroupId: 2, index: 1, active: false };
	const history = { groupId: HISTORY_CONTAINER_ID, editorGroupId: 2, index: 0, active: true };

	it('reads only well-formed entries', () => {
		expect({
			nothing: parseHostedViewGroups(undefined),
			notJson: parseHostedViewGroups('{'),
			notAList: parseHostedViewGroups('{"groupId":"a"}'),
			mixed: parseHostedViewGroups(JSON.stringify([session, { groupId: 'x' }, null, { ...history, extra: 1 }])),
		}).toEqual({ nothing: [], notJson: [], notAList: [], mixed: [session, history] });
	});

	it('setting off: nothing is opened again', () => {
		expect(hostedViewGroupsToRestore(false, [session, history])).toEqual([]);
	});

	it('opens tabs from left to right within an editor group', () => {
		const inFirstGroup = { ...session, editorGroupId: 1, index: 3 };

		expect(hostedViewGroupsToRestore(true, [session, history])).toEqual([history, session]);
		expect(hostedViewGroupsToRestore(true, [history, inFirstGroup])).toEqual([inFirstGroup, history]);
	});

	it('leaves out a view group that cannot show in an editor tab, and a second entry for one view group', () => {
		const consoleTab = { groupId: 'workbench.panel.positronConsole', editorGroupId: 1, index: 0, active: true };

		expect(hostedViewGroupsToRestore(true, [consoleTab, session, { ...session, index: 5 }])).toEqual([session]);
	});
});
