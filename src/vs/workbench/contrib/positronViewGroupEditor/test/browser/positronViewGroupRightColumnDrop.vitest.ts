/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { LocalSelectionTransfer } from '../../../../../platform/dnd/browser/dnd.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { DraggedEditorIdentifier } from '../../../../browser/dnd.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { IPositronRightColumnDropTarget, IPositronRightColumnGroupsHost, positronRightColumnGroups } from '../../../../services/positronNewUI/browser/newUIRightColumnGroups.js';
import { PositronViewGroupEditorInput } from '../../browser/positronViewGroupEditorInput.js';
import { IPositronViewGroupEditorService } from '../../browser/positronViewGroupEditorService.js';
import { draggedViewGroupEditorTab, PositronViewGroupRightColumnDropContribution, registerViewGroupDropOnRightColumn, VIEW_GROUP_DROP_TARGET_CLASS } from '../../browser/positronViewGroupRightColumnDrop.js';

const SESSION_ID = 'workbench.panel.positronSession';

describe('an editor tab dragged over the right column', () => {
	ensureNoLeakedDisposables();

	const disposables = new DisposableStore();
	const transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	const moveToRightColumn = vi.fn<(groupId: string, target: IPositronRightColumnDropTarget | undefined) => void>();
	let rightColumn: HTMLElement;
	/** A view inside the right column. Drag events start here. */
	let view: HTMLElement;
	/** The drag events that reached the view's own listeners. */
	let seenByView: string[];

	/** Starts the drag of editor tabs, the way the editor tab row does. */
	function dragEditorTabs(...editors: EditorInput[]): void {
		transfer.setData(editors.map(editor => new DraggedEditorIdentifier({ groupId: 1, editor })), DraggedEditorIdentifier.prototype);
	}

	/** Fires a drag event on the view and returns whether a listener accepted it. */
	function fire(type: 'dragover' | 'drop' | 'dragleave'): boolean {
		return !view.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
	}

	beforeEach(() => {
		rightColumn = document.createElement('div');
		view = rightColumn.appendChild(document.createElement('div'));
		document.body.appendChild(rightColumn);
		seenByView = [];
		for (const type of ['dragover', 'drop']) {
			view.addEventListener(type, () => seenByView.push(type));
		}
		disposables.add(registerViewGroupDropOnRightColumn(rightColumn, moveToRightColumn));
	});

	afterEach(() => {
		disposables.clear();
		rightColumn.remove();
		transfer.clearData(DraggedEditorIdentifier.prototype);
		setNewUIEnabled(false);
		positronRightColumnGroups.host = undefined;
		moveToRightColumn.mockClear();
	});

	it('a view group tab is accepted, highlighted, and moved back on drop', () => {
		dragEditorTabs(disposables.add(new PositronViewGroupEditorInput(SESSION_ID, 'Session', undefined)));

		expect(fire('dragover')).toBe(true);
		expect(rightColumn).toHaveClass(VIEW_GROUP_DROP_TARGET_CLASS);

		expect(fire('drop')).toBe(true);
		expect(moveToRightColumn).toHaveBeenCalledExactlyOnceWith(SESSION_ID, undefined);
		expect(rightColumn).not.toHaveClass(VIEW_GROUP_DROP_TARGET_CLASS);
		// The drag is over, and the view's own drop handling never saw it.
		expect(draggedViewGroupEditorTab()).toBeUndefined();
		expect(seenByView).toEqual([]);
	});

	it('with tab groups, the group under the pointer shows where the tab lands, and the drop goes there', () => {
		const target: IPositronRightColumnDropTarget = { groupId: 2, zone: { kind: 'edge', side: 'down' } };
		const feedback: (IPositronRightColumnDropTarget | undefined)[] = [];
		positronRightColumnGroups.host = stubInterface<IPositronRightColumnGroupsHost>({
			dropTargetAt: () => target,
			showDropFeedback: shown => { feedback.push(shown); },
		});
		dragEditorTabs(disposables.add(new PositronViewGroupEditorInput(SESSION_ID, 'Session', undefined)));

		view.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }));
		const highlightedColumn = rightColumn.classList.contains(VIEW_GROUP_DROP_TARGET_CLASS);
		view.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }));

		expect({ highlightedColumn, feedback, moved: moveToRightColumn.mock.calls }).toEqual({
			highlightedColumn: false,
			feedback: [target, undefined],
			moved: [[SESSION_ID, target]],
		});
	});

	it('leaving the right column removes the highlight', () => {
		dragEditorTabs(disposables.add(new PositronViewGroupEditorInput(SESSION_ID, 'Session', undefined)));
		fire('dragover');

		fire('dragleave');

		expect(rightColumn).not.toHaveClass(VIEW_GROUP_DROP_TARGET_CLASS);
	});

	it('any other editor tab passes through to the view untouched', () => {
		dragEditorTabs(stubInterface<EditorInput>({}));

		expect(fire('dragover')).toBe(false);
		expect(fire('drop')).toBe(false);

		expect(rightColumn).not.toHaveClass(VIEW_GROUP_DROP_TARGET_CLASS);
		expect(moveToRightColumn).not.toHaveBeenCalled();
		expect(seenByView).toEqual(['dragover', 'drop']);
	});

	it('several dragged tabs are not a view group tab', () => {
		const input = disposables.add(new PositronViewGroupEditorInput(SESSION_ID, 'Session', undefined));
		dragEditorTabs(input, stubInterface<EditorInput>({}));

		expect(draggedViewGroupEditorTab()).toBeUndefined();
	});

	it('setting off: the contribution adds no drop target and uses no service', () => {
		setNewUIEnabled(false);

		// A stub with no members throws on any use.
		const contribution = disposables.add(new PositronViewGroupRightColumnDropContribution(
			stubInterface<IWorkbenchLayoutService>({}),
			stubInterface<IPositronViewGroupEditorService>({}),
		));

		expect(contribution).toBeDefined();
	});

	it('setting on: the contribution moves a dropped view group tab back', () => {
		setNewUIEnabled(true);
		const column = document.createElement('div');
		const moveBack = vi.fn<IPositronViewGroupEditorService['moveToRightColumn']>(async () => true);
		disposables.add(new PositronViewGroupRightColumnDropContribution(
			stubInterface<IWorkbenchLayoutService>({ getContainer: (() => column) as IWorkbenchLayoutService['getContainer'] }),
			stubInterface<IPositronViewGroupEditorService>({ moveToRightColumn: moveBack }),
		));
		dragEditorTabs(disposables.add(new PositronViewGroupEditorInput(SESSION_ID, 'Session', undefined)));

		column.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));

		expect(moveBack).toHaveBeenCalledExactlyOnceWith(SESSION_ID, undefined);
	});
});
