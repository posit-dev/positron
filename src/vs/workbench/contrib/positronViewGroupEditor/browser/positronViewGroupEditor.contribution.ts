/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { ActiveEditorContext, ResourceContextKey } from '../../../common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions } from '../../../common/editor.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../common/views.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { PositronNewUIEnabledContext } from '../../../services/positronNewUI/common/newUIContextKeys.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { editorGroupsToRemove, MOVE_VIEW_GROUP_TO_EDITOR_COMMAND_ID, MOVE_VIEW_GROUP_TO_RIGHT_COLUMN_COMMAND_ID, parseViewOnlyEditorGroups, VIEW_GROUP_EDITOR_SCHEME, VIEW_ONLY_EDITOR_GROUPS_KEY } from '../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { PositronViewGroupEditorInput } from './positronViewGroupEditorInput.js';
import { PositronViewGroupEditorPane } from './positronViewGroupEditorPane.js';
import { IPositronViewGroupEditorService, PositronViewGroupEditorService, summarizeEditorGroups } from './positronViewGroupEditorService.js';
import { PositronViewGroupRightColumnDropContribution } from './positronViewGroupRightColumnDrop.js';

registerSingleton(IPositronViewGroupEditorService, PositronViewGroupEditorService, InstantiationType.Delayed);

/**
 * Removes the editor groups that a view group tab left empty. A view group
 * tab is not saved with the editor layout, so an editor group that held only
 * such tabs comes back as an empty split after a restart.
 *
 * This runs with the New UI on or off, so a user who turns the setting off
 * does not keep an empty split. With the setting off and nothing remembered,
 * it reads one storage key and does nothing else.
 * @returns Whether anything was remembered.
 */
export async function removeViewOnlyEditorGroups(storageService: IStorageService, editorGroupsService: IEditorGroupsService): Promise<boolean> {
	const raw = storageService.get(VIEW_ONLY_EDITOR_GROUPS_KEY, StorageScope.WORKSPACE);
	if (raw === undefined) {
		return false;
	}
	await editorGroupsService.whenRestored;
	const remove = editorGroupsToRemove(parseViewOnlyEditorGroups(raw), summarizeEditorGroups(editorGroupsService.groups));
	for (const id of remove) {
		const group = editorGroupsService.getGroup(id);
		if (group && group.count === 0 && editorGroupsService.count > 1) {
			editorGroupsService.removeGroup(group);
		}
	}
	storageService.remove(VIEW_ONLY_EDITOR_GROUPS_KEY, StorageScope.WORKSPACE);
	return true;
}

/** Says that a view group cannot move to the editor area. Screen readers announce it too. */
function showCannotMove(accessor: ServicesAccessor, groupId: string): void {
	const viewDescriptorService = accessor.get(IViewDescriptorService);
	const viewContainer = viewDescriptorService.getViewContainerById(groupId);
	const title = viewContainer ? viewDescriptorService.getViewContainerModel(viewContainer).title : groupId;
	status(localize('positron.newUI.cannotMoveViewGroup', "{0} cannot move to the editor area.", title));
}

interface ViewGroupPickItem extends IQuickPickItem {
	readonly groupId: string;
}

/**
 * Move View to Editor Area. With a view group named, it moves that one. With
 * focus in the right column, it moves the active view group, or says that it
 * cannot move. Otherwise it asks which view group to move.
 */
class MoveViewGroupToEditorAction extends Action2 {
	constructor() {
		super({
			id: MOVE_VIEW_GROUP_TO_EDITOR_COMMAND_ID,
			title: localize2('positron.newUI.moveViewGroupToEditor', "Move View to Editor Area"),
			category: Categories.View,
			f1: true,
			precondition: PositronNewUIEnabledContext,
		});
	}

	async run(accessor: ServicesAccessor, groupId?: string): Promise<void> {
		if (!isNewUIEnabled()) {
			return;
		}
		const service = accessor.get(IPositronViewGroupEditorService);
		const layoutService = accessor.get(IWorkbenchLayoutService);
		const paneCompositePartService = accessor.get(IPaneCompositePartService);
		const viewDescriptorService = accessor.get(IViewDescriptorService);
		const quickInputService = accessor.get(IQuickInputService);
		const instantiationService = accessor.get(IInstantiationService);

		if (typeof groupId !== 'string' && layoutService.hasFocus(Parts.AUXILIARYBAR_PART)) {
			groupId = paneCompositePartService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)?.getId();
		}
		if (typeof groupId === 'string') {
			if (service.canMoveToEditor(groupId)) {
				await service.moveToEditor(groupId);
			} else {
				const id = groupId;
				instantiationService.invokeFunction(inner => showCannotMove(inner, id));
			}
			return;
		}

		const items: ViewGroupPickItem[] = paneCompositePartService.getPaneCompositeIds(ViewContainerLocation.AuxiliaryBar)
			.concat(paneCompositePartService.getPaneComposites(ViewContainerLocation.AuxiliaryBar).map(composite => composite.id))
			.filter((id, index, ids) => ids.indexOf(id) === index)
			.filter(id => service.canMoveToEditor(id) && !service.isHosted(id))
			.map(id => {
				const viewContainer = viewDescriptorService.getViewContainerById(id);
				return { groupId: id, label: viewContainer ? viewDescriptorService.getViewContainerModel(viewContainer).title : id };
			});
		const picked = await quickInputService.pick(items, { placeHolder: localize('positron.newUI.pickViewGroupToMove', "Select a view to move to the editor area") });
		if (picked) {
			await service.moveToEditor(picked.groupId);
		}
	}
}

/**
 * Move View to Right Column. It moves the view group of an editor tab back to
 * the right column: the tab the menu was opened on, or else the active tab.
 * A tab's menu offers it for any view group tab, in front or not. The Command
 * Palette has no tab to go by, so it lists it only while such a tab is active.
 */
class MoveViewGroupToRightColumnAction extends Action2 {
	constructor() {
		super({
			id: MOVE_VIEW_GROUP_TO_RIGHT_COLUMN_COMMAND_ID,
			title: localize2('positron.newUI.moveViewGroupToRightColumn', "Move View to Right Column"),
			category: Categories.View,
			precondition: PositronNewUIEnabledContext,
			menu: [{
				id: MenuId.EditorTitleContext,
				when: ContextKeyExpr.and(PositronNewUIEnabledContext, ResourceContextKey.Scheme.isEqualTo(VIEW_GROUP_EDITOR_SCHEME)),
				group: '0_positronNewUI',
			}, {
				id: MenuId.CommandPalette,
				when: ContextKeyExpr.and(PositronNewUIEnabledContext, ActiveEditorContext.isEqualTo(PositronViewGroupEditorInput.EDITOR_ID)),
			}],
		});
	}

	async run(accessor: ServicesAccessor, resource?: URI): Promise<void> {
		if (!isNewUIEnabled()) {
			return;
		}
		const service = accessor.get(IPositronViewGroupEditorService);
		const activeEditor = accessor.get(IEditorService).activeEditor;
		const groupId = PositronViewGroupEditorInput.groupIdOf(URI.isUri(resource) ? resource : undefined)
			?? (activeEditor instanceof PositronViewGroupEditorInput ? activeEditor.groupId : undefined);
		if (groupId !== undefined) {
			await service.moveToRightColumn(groupId);
		}
	}
}

/**
 * Sets up view groups in editor tabs. With the New UI off, it only runs the
 * cleanup check: no editor pane, command, or menu item is registered. The
 * service that moves view groups does nothing with the New UI off.
 */
export class PositronViewGroupEditorContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronViewGroupEditor';

	constructor(
		@IStorageService storageService: IStorageService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		if (!isNewUIEnabled()) {
			void removeViewOnlyEditorGroups(storageService, editorGroupsService);
			return;
		}

		this._register(Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
			EditorPaneDescriptor.create(PositronViewGroupEditorPane, PositronViewGroupEditorInput.EDITOR_ID, localize('positron.newUI.viewGroupEditor', "View")),
			[new SyncDescriptor(PositronViewGroupEditorInput)]
		));
		this._register(registerAction2(MoveViewGroupToEditorAction));
		this._register(registerAction2(MoveViewGroupToRightColumnAction));

		void this.restore(storageService, editorGroupsService, instantiationService);
	}

	/**
	 * Puts the view groups back into their editor tabs, then removes the
	 * editor groups that are still empty, then starts tracking editor groups.
	 */
	private async restore(storageService: IStorageService, editorGroupsService: IEditorGroupsService, instantiationService: IInstantiationService): Promise<void> {
		await editorGroupsService.whenRestored;
		if (this._store.isDisposed) {
			return;
		}
		const service = instantiationService.invokeFunction(accessor => accessor.get(IPositronViewGroupEditorService));
		await service.restoreViewGroupTabs();
		await removeViewOnlyEditorGroups(storageService, editorGroupsService);
		if (!this._store.isDisposed) {
			service.saveViewOnlyEditorGroups();
		}
	}
}

registerWorkbenchContribution2(PositronViewGroupEditorContribution.ID, PositronViewGroupEditorContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(PositronViewGroupRightColumnDropContribution.ID, PositronViewGroupRightColumnDropContribution, WorkbenchPhase.AfterRestored);
