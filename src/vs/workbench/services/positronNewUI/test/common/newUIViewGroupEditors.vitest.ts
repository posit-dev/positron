/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { canViewGroupShowInEditorTab, editorGroupsToRemove, EDITOR_TAB_VIEW_GROUP_IDS, HISTORY_CONTAINER_ID, parseViewOnlyEditorGroups, SESSION_CONTAINER_ID, viewOnlyEditorGroups } from '../../common/newUIViewGroupEditors.js';

describe('canViewGroupShowInEditorTab', () => {
	it('setting off: no view group can show in an editor tab', () => {
		expect(EDITOR_TAB_VIEW_GROUP_IDS.map(id => canViewGroupShowInEditorTab(false, id))).toEqual([false, false]);
	});

	it('setting on: only the view groups on the list can', () => {
		expect({
			session: canViewGroupShowInEditorTab(true, SESSION_CONTAINER_ID),
			history: canViewGroupShowInEditorTab(true, HISTORY_CONTAINER_ID),
			console: canViewGroupShowInEditorTab(true, 'workbench.panel.positronConsole'),
			terminal: canViewGroupShowInEditorTab(true, 'terminal'),
		}).toEqual({ session: true, history: true, console: false, terminal: false });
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
