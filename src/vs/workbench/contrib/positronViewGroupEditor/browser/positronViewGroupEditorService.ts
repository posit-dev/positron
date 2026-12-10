/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { PaneComposite } from '../../../browser/panecomposite.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { IPositronViewGroupHost, IPositronViewGroupTabPlacement, positronHostedViewGroups } from '../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { EditorGroupSummary, HOSTED_VIEW_GROUPS_KEY, HostedViewGroupEntry, hostedViewGroupsToRestore, parseHostedViewGroups, VIEW_ONLY_EDITOR_GROUPS_KEY, viewOnlyEditorGroups } from '../../../services/positronNewUI/common/newUIViewGroupEditors.js';
import { PositronViewGroupEditorInput } from './positronViewGroupEditorInput.js';

export const IPositronViewGroupEditorService = createDecorator<IPositronViewGroupEditorService>('positronViewGroupEditorService');

/**
 * Moves a right column view group into an editor tab and back. The view
 * group's content is the same object in both places: only its element moves.
 */
export interface IPositronViewGroupEditorService {
	readonly _serviceBrand: undefined;

	/** Whether the view group can show in an editor tab. */
	canMoveToEditor(groupId: string): boolean;

	/** Whether the view group is in an editor tab now. */
	isHosted(groupId: string): boolean;

	/**
	 * Moves a view group from the right column into an editor tab and focuses
	 * it. Its right column tab closes. If the view group is in an editor tab
	 * already, that tab shows.
	 * @param editorGroup The editor group to open the tab in. The active one by default.
	 * @param placement Puts the tab at a known position without moving focus. Used after a restart.
	 * @param index The tab's position in the editor group, when the user chose one. Last by default.
	 * @returns Whether the view group is in an editor tab afterward.
	 */
	moveToEditor(groupId: string, editorGroup?: IEditorGroup, placement?: IPositronViewGroupTabPlacement, index?: number): Promise<boolean>;

	/**
	 * Moves a view group from its editor tab back to the right column and
	 * focuses it there.
	 * @returns Whether the view group is in the right column afterward.
	 */
	moveToRightColumn(groupId: string): Promise<boolean>;

	/** Writes down which editor groups hold only view group tabs, for the cleanup at the next start. */
	saveViewOnlyEditorGroups(): void;

	/**
	 * Opens the editor tabs of the view groups that were in editor tabs when
	 * the window closed. Focus does not move. Call it once, after the editor
	 * groups are restored.
	 */
	restoreViewGroupTabs(): Promise<void>;
}

/** Summarizes the editor groups for the cleanup rules. */
export function summarizeEditorGroups(groups: readonly IEditorGroup[]): EditorGroupSummary[] {
	return groups.map(group => ({
		id: group.id,
		tabCount: group.count,
		viewGroupTabCount: group.editors.filter(editor => editor instanceof PositronViewGroupEditorInput).length,
	}));
}

export class PositronViewGroupEditorService extends Disposable implements IPositronViewGroupEditorService, IPositronViewGroupHost {
	declare readonly _serviceBrand: undefined;

	/** The view groups that are in an editor tab, with their tab and their content. */
	private readonly hosted = new Map<string, { readonly input: PositronViewGroupEditorInput; readonly composite: PaneComposite }>();
	private readonly inputListeners = this._register(new DisposableMap<string, DisposableStore>());
	/** True while the tabs from before the restart are opened. Nothing is saved until all are open. */
	private restoring = false;
	/** The remembered tabs that did not open at startup and are tried again when the extensions are in. */
	private waitingForExtensions: HostedViewGroupEntry[] = [];

	constructor(
		@IEditorService private readonly editorService: IEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@IStorageService private readonly storageService: IStorageService,
		@IExtensionService private readonly extensionService: IExtensionService,
	) {
		super();
		if (!isNewUIEnabled()) {
			return;
		}
		positronHostedViewGroups.host = this;
		this._register({ dispose: () => positronHostedViewGroups.host = undefined });
		this._register(this.editorService.onDidEditorsChange(() => {
			this.saveViewOnlyEditorGroups();
			this.saveViewGroupTabs();
		}));
		this._register(this.editorGroupsService.onDidAddGroup(() => this.saveViewOnlyEditorGroups()));
		this._register(this.editorGroupsService.onDidRemoveGroup(() => this.saveViewOnlyEditorGroups()));
	}

	canMoveToEditor(groupId: string): boolean {
		return isNewUIEnabled() && !!positronHostedViewGroups.source?.groupIds().includes(groupId);
	}

	isHosted(groupId: string): boolean {
		return this.hosted.has(groupId);
	}

	async moveToEditor(groupId: string, editorGroup?: IEditorGroup, placement?: IPositronViewGroupTabPlacement, index?: number): Promise<boolean> {
		if (this.hosted.has(groupId)) {
			this.reveal(groupId, !placement);
			return true;
		}
		if (!this.canMoveToEditor(groupId)) {
			return false;
		}
		const source = positronHostedViewGroups.source;
		const built = source?.build(groupId);
		const viewContainer = this.viewDescriptorService.getViewContainerById(groupId);
		if (!source || !built || !viewContainer) {
			return false;
		}

		const input = new PositronViewGroupEditorInput(
			groupId,
			this.viewDescriptorService.getViewContainerModel(viewContainer).title,
			ThemeIcon.isThemeIcon(viewContainer.icon) ? viewContainer.icon : undefined,
		);
		this.hosted.set(groupId, { input, composite: built.composite });
		const listeners = new DisposableStore();
		listeners.add(input.onWillDispose(() => this.onDidCloseTab(groupId, input)));
		this.inputListeners.set(groupId, listeners);

		// The right column tab closes first. If it was the active one, the next tab or the
		// views list shows, and the view group's element leaves the right column.
		source.closeTab(groupId);
		this.setHeadersShown(built.composite, true);

		const targetGroup = editorGroup ?? this.editorGroupsService.activeGroup;
		if (placement) {
			// After a restart the layout and the focus stay as they were restored.
			await this.editorService.openEditor(input, { pinned: true, index: placement.index, inactive: !placement.active, preserveFocus: true }, targetGroup);
			if (targetGroup.contains(input)) {
				return true;
			}
		} else {
			// A maximized right column hides the editor area.
			this.showEditorArea(targetGroup);
		}
		const pane = placement ? undefined : await this.editorService.openEditor(input, { pinned: true, index }, targetGroup);
		if (!pane) {
			// The open failed or was cancelled. Put the view group back where it was.
			if (this.hosted.get(groupId)?.input === input) {
				input.dispose();
				if (!placement) {
					await source.open(groupId, true);
				}
			}
			return false;
		}
		return true;
	}

	async moveToRightColumn(groupId: string): Promise<boolean> {
		const entry = this.hosted.get(groupId);
		const source = positronHostedViewGroups.source;
		if (!entry || !source) {
			return false;
		}
		for (const group of this.editorGroupsService.groups) {
			if (group.contains(entry.input) && !await group.closeEditor(entry.input)) {
				// The close was refused. The view group stays in its editor tab.
				return false;
			}
		}
		// Closing the last tab disposes the input, which ends the hosting. If no editor group
		// held the tab, end it here.
		if (this.hosted.get(groupId)?.input === entry.input) {
			entry.input.dispose();
		}
		return !!await source.open(groupId, true);
	}

	reveal(groupId: string, focus: boolean): void {
		const entry = this.hosted.get(groupId);
		if (!entry) {
			return;
		}
		const group = this.editorGroupsService.groups.find(candidate => candidate.contains(entry.input)) ?? this.editorGroupsService.activeGroup;
		// Many opens are automatic: running code shows the Console, a new plot shows Plots.
		// Such an open does not take the place of a file the user has in front in the same
		// editor group.
		if (!focus && group.activeEditor && group.activeEditor !== entry.input && !(group.activeEditor instanceof PositronViewGroupEditorInput)) {
			return;
		}
		this.showEditorArea(group);
		void group.openEditor(entry.input, { preserveFocus: !focus });
	}

	close(groupId: string): void {
		const entry = this.hosted.get(groupId);
		if (!entry) {
			return;
		}
		for (const group of this.editorGroupsService.groups) {
			if (group.contains(entry.input)) {
				void group.closeEditor(entry.input);
			}
		}
	}

	release(groupId: string): void {
		const entry = this.hosted.get(groupId);
		if (!entry) {
			return;
		}
		// The view group is about to be disposed. Forget it first, so that nothing touches
		// it while its tab closes.
		this.hosted.delete(groupId);
		this.inputListeners.deleteAndDispose(groupId);
		positronHostedViewGroups.forget(groupId);
		positronHostedViewGroups.source?.build(groupId)?.element.remove();
		for (const group of this.editorGroupsService.groups) {
			if (group.contains(entry.input)) {
				void group.closeEditor(entry.input);
			}
		}
	}

	saveViewOnlyEditorGroups(): void {
		const value = viewOnlyEditorGroups(summarizeEditorGroups(this.editorGroupsService.groups));
		if (value.groupIds.length === 0) {
			this.storageService.remove(VIEW_ONLY_EDITOR_GROUPS_KEY, StorageScope.WORKSPACE);
		} else {
			this.storageService.store(VIEW_ONLY_EDITOR_GROUPS_KEY, JSON.stringify(value), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	async restoreViewGroupTabs(): Promise<void> {
		if (!isNewUIEnabled()) {
			return;
		}
		const remembered = hostedViewGroupsToRestore(isNewUIEnabled(), parseHostedViewGroups(this.storageService.get(HOSTED_VIEW_GROUPS_KEY, StorageScope.WORKSPACE)));
		this.waitingForExtensions = await this.openRememberedTabs(remembered);
		this.saveViewGroupTabs();
		if (this.waitingForExtensions.length === 0) {
			return;
		}
		// A view group from an extension may not exist yet this early. Try once more when
		// the extensions are in. Until then its place stays remembered.
		await this.extensionService.whenInstalledExtensionsRegistered();
		if (this._store.isDisposed) {
			return;
		}
		const waiting = this.waitingForExtensions;
		this.waitingForExtensions = [];
		await this.openRememberedTabs(waiting);
		this.saveViewGroupTabs();
	}

	/**
	 * Opens the remembered editor tabs of view groups.
	 * @returns The entries whose tab did not open.
	 */
	private async openRememberedTabs(remembered: readonly HostedViewGroupEntry[]): Promise<HostedViewGroupEntry[]> {
		const failed: HostedViewGroupEntry[] = [];
		this.restoring = true;
		try {
			for (const entry of remembered) {
				// An editor group that is gone sends the tab to the active editor group.
				if (!await this.moveToEditor(entry.groupId, this.editorGroupsService.getGroup(entry.editorGroupId), { index: entry.index, active: entry.active })) {
					failed.push(entry);
				}
			}
		} finally {
			this.restoring = false;
		}
		return failed;
	}

	/** Writes down where each view group's editor tab is, to open it again after a restart. */
	private saveViewGroupTabs(): void {
		if (this.restoring) {
			return;
		}
		const entries: HostedViewGroupEntry[] = this.waitingForExtensions.filter(entry => !this.hosted.has(entry.groupId));
		for (const [groupId, { input }] of this.hosted) {
			const editorGroup = this.editorGroupsService.groups.find(candidate => candidate.contains(input));
			if (editorGroup) {
				entries.push({ groupId, editorGroupId: editorGroup.id, index: editorGroup.getIndexOfEditor(input), active: editorGroup.activeEditor === input });
			}
		}
		if (entries.length === 0) {
			this.storageService.remove(HOSTED_VIEW_GROUPS_KEY, StorageScope.WORKSPACE);
		} else {
			this.storageService.store(HOSTED_VIEW_GROUPS_KEY, JSON.stringify(entries), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	/** The editor tab closed in every editor group. The view group ends up closed. */
	private onDidCloseTab(groupId: string, input: PositronViewGroupEditorInput): void {
		const entry = this.hosted.get(groupId);
		if (entry?.input !== input) {
			return;
		}
		this.hosted.delete(groupId);
		this.inputListeners.deleteAndDispose(groupId);
		positronHostedViewGroups.forget(groupId);
		entry.composite.setVisible(false);
		positronHostedViewGroups.source?.build(groupId)?.element.remove();
		this.setHeadersShown(entry.composite, false);
	}

	/** In an editor tab each view keeps its own header, because there is no part title to merge it into. */
	private setHeadersShown(composite: PaneComposite, shown: boolean): void {
		const viewPaneContainer = composite.getViewPaneContainer();
		if (viewPaneContainer instanceof ViewPaneContainer) {
			viewPaneContainer.positronSetHosted(shown);
		}
	}

	/** Shows the main window's editor area when the editor group is in it. A separate window always shows its own. */
	private showEditorArea(editorGroup: IEditorGroup): void {
		if (editorGroup.windowId === mainWindow.vscodeWindowId && this.layoutService.isAuxiliaryBarMaximized()) {
			this.layoutService.setAuxiliaryBarMaximized(false);
		}
	}
}
