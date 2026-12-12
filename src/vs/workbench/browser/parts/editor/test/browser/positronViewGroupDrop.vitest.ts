/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { LocalSelectionTransfer } from '../../../../../../platform/dnd/browser/dnd.js';
import { stubInterface } from '../../../../../../test/vitest/stubInterface.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { IPositronViewGroupHost, positronHostedViewGroups } from '../../../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { setNewUIEnabled } from '../../../../../services/positronNewUI/common/newUIStartup.js';
import { DraggedCompositeIdentifier, DraggedViewIdentifier } from '../../../../dnd.js';
import { positronCanDropOnEditorArea, positronDraggedViewGroupId, positronDropViewGroup, positronOnDidEndViewGroupDrag } from '../../positronViewGroupDrop.js';

const SESSION_ID = 'workbench.panel.positronSession';
const CONSOLE_ID = 'workbench.panel.positronConsole';

describe('a right column tab dragged over the editor area', () => {
	const compositeTransfer = LocalSelectionTransfer.getInstance<DraggedCompositeIdentifier>();
	const viewTransfer = LocalSelectionTransfer.getInstance<DraggedViewIdentifier>();
	const moveToEditor = vi.fn<IPositronViewGroupHost['moveToEditor']>(async () => true);

	/** Starts the drag of a view group's tab, the way the tab row does. */
	function dragTab(groupId: string): void {
		compositeTransfer.setData([new DraggedCompositeIdentifier(groupId)], DraggedCompositeIdentifier.prototype);
	}

	beforeEach(() => {
		setNewUIEnabled(true);
		// Session is the one view group that can show in an editor tab.
		positronHostedViewGroups.host = stubInterface<IPositronViewGroupHost>({ canMoveToEditor: groupId => groupId === SESSION_ID, moveToEditor });
	});

	afterEach(() => {
		setNewUIEnabled(false);
		positronHostedViewGroups.host = undefined;
		compositeTransfer.clearData(DraggedCompositeIdentifier.prototype);
		viewTransfer.clearData(DraggedViewIdentifier.prototype);
	});

	it('setting off: every drag is refused, so the editor area blocks it as on main', () => {
		setNewUIEnabled(false);
		dragTab(SESSION_ID);

		expect({
			tab: positronCanDropOnEditorArea({ type: 'composite', id: SESSION_ID }),
			view: positronCanDropOnEditorArea({ type: 'view', id: SESSION_ID }),
			draggedViewGroup: positronDraggedViewGroupId(),
		}).toEqual({ tab: false, view: false, draggedViewGroup: undefined });
	});

	it('setting on: only the tab of a view group that can move is accepted', () => {
		expect({
			session: positronCanDropOnEditorArea({ type: 'composite', id: SESSION_ID }),
			console: positronCanDropOnEditorArea({ type: 'composite', id: CONSOLE_ID }),
			singleView: positronCanDropOnEditorArea({ type: 'view', id: SESSION_ID }),
		}).toEqual({ session: true, console: false, singleView: false });
	});

	it('setting on, before any view group service exists: the drag is refused', () => {
		positronHostedViewGroups.host = undefined;

		expect(positronCanDropOnEditorArea({ type: 'composite', id: SESSION_ID })).toBe(false);
	});

	it('names the dragged view group only while its tab is dragged', () => {
		expect(positronDraggedViewGroupId()).toBeUndefined();

		dragTab(CONSOLE_ID);
		expect(positronDraggedViewGroupId()).toBeUndefined();

		dragTab(SESSION_ID);
		expect(positronDraggedViewGroupId()).toBe(SESSION_ID);
	});

	it('a single dragged view is not a view group tab', () => {
		viewTransfer.setData([new DraggedViewIdentifier(SESSION_ID)], DraggedViewIdentifier.prototype);

		expect(positronDraggedViewGroupId()).toBeUndefined();
	});

	it('a drop moves the view group into the editor group it was dropped on and ends the drag', () => {
		const editorGroup = stubInterface<IEditorGroup>({ id: 7 });
		dragTab(SESSION_ID);

		positronDropViewGroup(SESSION_ID, editorGroup, new Event('drop') as DragEvent);

		expect(moveToEditor).toHaveBeenCalledExactlyOnceWith(SESSION_ID, editorGroup, undefined, undefined);
		expect(positronDraggedViewGroupId()).toBeUndefined();
	});

	it('a drop on the tab row passes on the position the tab was dropped at', () => {
		const editorGroup = stubInterface<IEditorGroup>({ id: 7 });
		dragTab(SESSION_ID);

		positronDropViewGroup(SESSION_ID, editorGroup, new Event('drop') as DragEvent, 1);

		expect(moveToEditor).toHaveBeenCalledExactlyOnceWith(SESSION_ID, editorGroup, undefined, 1);
	});

	it('a drop tells the editor area that the drag ended', () => {
		const ended = vi.fn();
		const listener = positronOnDidEndViewGroupDrag(ended);
		dragTab(SESSION_ID);

		positronDropViewGroup(SESSION_ID, stubInterface<IEditorGroup>({ id: 7 }), new Event('drop') as DragEvent);
		listener.dispose();

		expect(ended).toHaveBeenCalledOnce();
	});

	it('setting off: the editor area does not listen for the end of a tab drag', () => {
		setNewUIEnabled(false);
		const ended = vi.fn();
		const listener = positronOnDidEndViewGroupDrag(ended);
		dragTab(SESSION_ID);

		positronDropViewGroup(SESSION_ID, stubInterface<IEditorGroup>({ id: 7 }), new Event('drop') as DragEvent);
		listener.dispose();

		expect(ended).not.toHaveBeenCalled();
	});
});
