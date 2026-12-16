/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { editorBesideViewGroupTabs, editorGroupsToRemove, HISTORY_CONTAINER_ID, hostedViewGroupsToRestore, isViewGroupEditor, parseHostedViewGroups, parseViewOnlyEditorGroups, SESSION_CONTAINER_ID, VIEW_GROUP_EDITOR_TYPE_ID, viewOnlyEditorGroups } from '../../common/newUIViewGroupEditors.js';

describe('the editor that Outline and Timeline follow', () => {
	const file = { typeId: 'workbench.editors.files.fileEditorInput', name: 'file' };
	const otherFile = { typeId: 'workbench.editors.files.fileEditorInput', name: 'other file' };
	const viewTab = { typeId: VIEW_GROUP_EDITOR_TYPE_ID, name: 'view tab' };
	const follow = (active: typeof file | undefined, visible: typeof file[]) => editorBesideViewGroupTabs(active, visible, editor => editor)?.name;

	it('setting off: there are no view group tabs, so it is always the active editor', () => {
		expect({
			file: follow(file, [otherFile, file]),
			none: follow(undefined, [file]),
			isViewGroupEditor: [file, undefined, null].map(editor => isViewGroupEditor(editor)),
		}).toEqual({ file: 'file', none: undefined, isViewGroupEditor: [false, false, false] });
	});

	it('with a view group tab active, it is the first visible editor that is not such a tab', () => {
		expect({
			besideAFile: follow(viewTab, [viewTab, otherFile, file]),
			alone: follow(viewTab, [viewTab]),
			isViewGroupEditor: isViewGroupEditor(viewTab),
		}).toEqual({ besideAFile: 'other file', alone: undefined, isViewGroupEditor: true });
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

	it('keeps every view group, and leaves out a second entry for one view group', () => {
		const consoleTab = { groupId: 'workbench.panel.positronConsole', editorGroupId: 1, index: 0, active: true };

		expect(hostedViewGroupsToRestore(true, [consoleTab, session, { ...session, index: 5 }])).toEqual([consoleTab, session]);
	});
});
