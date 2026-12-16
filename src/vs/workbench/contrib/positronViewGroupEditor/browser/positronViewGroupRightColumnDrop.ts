/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, EventHelper, EventType, getWindow, isAncestor } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';
import { DraggedEditorIdentifier } from '../../../browser/dnd.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { IPositronRightColumnDropTarget, positronRightColumnGroups } from '../../../services/positronNewUI/browser/newUIRightColumnGroups.js';
import { PositronViewGroupEditorInput } from './positronViewGroupEditorInput.js';
import { IPositronViewGroupEditorService } from './positronViewGroupEditorService.js';

/** The class the right column carries while a view group's editor tab is dragged over it. */
export const VIEW_GROUP_DROP_TARGET_CLASS = 'positron-view-group-drop-target';

/** The view group whose editor tab is being dragged, or undefined for every other drag. */
export function draggedViewGroupEditorTab(): string | undefined {
	const transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	const dragged = transfer.hasData(DraggedEditorIdentifier.prototype) ? transfer.getData(DraggedEditorIdentifier.prototype) : undefined;
	const editor = dragged?.length === 1 ? dragged[0].identifier.editor : undefined;
	return editor instanceof PositronViewGroupEditorInput ? editor.groupId : undefined;
}

/**
 * Lets the right column take a view group's editor tab that is dropped on it.
 * Every other drag passes through untouched.
 * @param rightColumn The right column's element.
 * @param moveToRightColumn Moves the view group back to the right column.
 */
export function registerViewGroupDropOnRightColumn(rightColumn: HTMLElement, moveToRightColumn: (groupId: string, target: IPositronRightColumnDropTarget | undefined) => void): IDisposable {
	const store = new DisposableStore();
	// With tab groups, the group and zone under the pointer show where the tab lands, and the
	// whole column is not highlighted.
	let groupsTarget: IPositronRightColumnDropTarget | undefined;
	const setHighlighted = (highlighted: boolean, event?: DragEvent) => {
		const host = positronRightColumnGroups.host;
		groupsTarget = highlighted && host && event ? host.dropTargetAt(event.clientX, event.clientY) : undefined;
		host?.showDropFeedback(groupsTarget);
		rightColumn.classList.toggle(VIEW_GROUP_DROP_TARGET_CLASS, highlighted && !host);
	};
	const accept = (event: DragEvent) => {
		if (draggedViewGroupEditorTab() === undefined) {
			return;
		}
		// The views inside the right column have their own drop handling for editor tabs.
		// The listeners run in the capture phase so that this drop wins.
		EventHelper.stop(event, true);
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = 'move';
		}
		setHighlighted(true, event);
	};
	store.add(addDisposableListener(rightColumn, EventType.DRAG_ENTER, accept, true));
	store.add(addDisposableListener(rightColumn, EventType.DRAG_OVER, accept, true));
	store.add(addDisposableListener(rightColumn, EventType.DRAG_LEAVE, event => {
		if (!(event.relatedTarget instanceof Node) || !isAncestor(event.relatedTarget, rightColumn)) {
			setHighlighted(false);
		}
	}, true));
	store.add(addDisposableListener(rightColumn, EventType.DROP, event => {
		const target = positronRightColumnGroups.host?.dropTargetAt(event.clientX, event.clientY);
		setHighlighted(false);
		const groupId = draggedViewGroupEditorTab();
		if (groupId === undefined) {
			return;
		}
		EventHelper.stop(event, true);
		// The move closes the dragged editor tab, and a removed element gets no drag end event.
		LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>().clearData(DraggedEditorIdentifier.prototype);
		moveToRightColumn(groupId, target);
	}, true));
	store.add(addDisposableListener(getWindow(rightColumn), EventType.DRAG_END, () => setHighlighted(false)));
	store.add({ dispose: () => setHighlighted(false) });
	return store;
}

/**
 * With the New UI on, a view group's editor tab can be dragged back to the
 * right column. With it off, this does nothing.
 */
export class PositronViewGroupRightColumnDropContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronViewGroupRightColumnDrop';

	constructor(
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IPositronViewGroupEditorService viewGroupEditorService: IPositronViewGroupEditorService,
	) {
		super();
		if (!isNewUIEnabled()) {
			return;
		}
		const rightColumn = layoutService.getContainer(mainWindow, Parts.AUXILIARYBAR_PART);
		if (rightColumn) {
			this._register(registerViewGroupDropOnRightColumn(rightColumn, (groupId, target) => void viewGroupEditorService.moveToRightColumn(groupId, target)));
		}
	}
}
