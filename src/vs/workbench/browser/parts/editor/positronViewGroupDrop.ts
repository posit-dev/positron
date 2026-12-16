/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { positronHostedViewGroups } from '../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { CompositeDragAndDropObserver, DraggedCompositeIdentifier } from '../../dnd.js';

/**
 * Whether a dragged tab or view can be dropped on the editor area. Only a
 * right column tab whose view group can show in an editor tab can, and only
 * with the New UI on.
 * @param dragged What is being dragged: a view group tab ('composite') or a single view.
 */
export function positronCanDropOnEditorArea(dragged: { readonly type: 'view' | 'composite'; readonly id: string }, newUI = isNewUIEnabled()): boolean {
	return newUI && dragged.type === 'composite' && positronHostedViewGroups.canMoveToEditor(dragged.id);
}

/**
 * The view group whose tab is being dragged, if it can be dropped on the
 * editor area. Undefined for every other drag, and always with the New UI off.
 */
export function positronDraggedViewGroupId(newUI = isNewUIEnabled()): string | undefined {
	if (!newUI) {
		return undefined;
	}
	const transfer = LocalSelectionTransfer.getInstance<DraggedCompositeIdentifier>();
	const id = transfer.hasData(DraggedCompositeIdentifier.prototype) ? transfer.getData(DraggedCompositeIdentifier.prototype)?.[0]?.id : undefined;
	return id !== undefined && positronCanDropOnEditorArea({ type: 'composite', id }, newUI) ? id : undefined;
}

/**
 * Moves a dropped view group into an editor tab of the given editor group.
 * @param event The drop event.
 * @param index The tab's position, when the drop was on the editor group's tab row. Last by default.
 */
export function positronDropViewGroup(groupId: string, editorGroup: IEditorGroup, event: DragEvent, index?: number): void {
	CompositeDragAndDropObserver.INSTANCE.positronEndCompositeDrag(event);
	void positronHostedViewGroups.host?.moveToEditor(groupId, editorGroup, undefined, index);
}

/**
 * Calls the listener when the drag of a right column tab ends. A tab that is
 * dropped on the editor area is removed by the drop, and a removed element
 * gets no drag end event from the browser. The editor area uses this to take
 * its drop highlight away. With the New UI off, nothing is listened to.
 */
export function positronOnDidEndViewGroupDrag(listener: () => void, newUI = isNewUIEnabled()): IDisposable {
	return newUI ? CompositeDragAndDropObserver.INSTANCE.positronOnDidEndDrag(listener) : Disposable.None;
}
