/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronRightColumnGroups.css';
import { Direction, GridNode, isGridBranchNode, ISerializedGrid, SerializableGrid, Sizing } from '../../../../base/browser/ui/grid/grid.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IAction } from '../../../../base/common/actions.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../platform/storage/common/storage.js';
import { newUIStorageKey } from '../../../services/positronNewUI/common/newUIStorageKeys.js';
import { PaneComposite } from '../../panecomposite.js';
import { IPositronBuiltViewGroup } from '../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { positronRightColumnGroups } from '../../../services/positronNewUI/browser/newUIRightColumnGroups.js';
import { PositronRightColumnDropZone, PositronRightColumnGroupsModel } from './positronRightColumnGroupsModel.js';
import { PositronRightColumnGroupView } from './positronRightColumnGroupView.js';

/** What the grid asks of the right column part. */
export interface IPositronRightColumnGridDelegate {
	/** Builds a view group's content if needed. Undefined if the view group is gone. */
	build(viewGroupId: string): IPositronBuiltViewGroup | undefined;
	getName(viewGroupId: string): string;
	getIcon(viewGroupId: string): URI | ThemeIcon | undefined;
	/** Whether the right column is on screen. */
	isPartVisible(): boolean;
	/** Adds a view group to the saved list of open tabs. */
	pin(viewGroupId: string): void;
	/** Takes a view group off the saved list of open tabs. */
	unpin(viewGroupId: string): void;
	/** Whether tabs show their names. With names off, a tab shows its icon only. */
	showLabels(): boolean;
	/** Whether the view group is registered. One from an extension registers after startup. */
	isRegistered(viewGroupId: string): boolean;
	/** Whether the view group will not come back, as when its extension was uninstalled. */
	isRemovedPermanently(viewGroupId: string): boolean;
	/** The items of the Open View menu. */
	openViewMenuActions(): IAction[];
	/** Extra items for a tab's context menu, such as Move to Editor Area. */
	tabMenuActions(viewGroupId: string): IAction[];
	/** What the column shows when no group has a tab: the views list. */
	emptyContent(): HTMLElement | undefined;
	/** Moves focus to the views list. */
	focusEmptyContent(): void;
}

/** The saved layout of the groups. */
interface IPositronRightColumnSavedLayout {
	readonly grid: ISerializedGrid;
	readonly groups: readonly { readonly id: number; readonly tabs: readonly string[]; readonly shown: string | undefined }[];
	readonly lastFocusedId: number;
}

/** Where a tab goes when the user splits a group. */
export type PositronRightColumnSplitDirection = 'down' | 'right';

/**
 * The right column's tab groups on screen, with the New UI on. Groups sit in
 * a grid and can split top to bottom or side by side, as editor groups do.
 *
 * The part's composite bar keeps the saved list of open tabs. This grid keeps
 * which group holds each tab. A view group that opens for the first time gets
 * a new group of its own, below the group the user focused last. A group with
 * no tabs left goes away, unless it is the only group.
 */
export class PositronRightColumnGrid extends Disposable {
	/** Where the layout of the groups is saved, per workspace. */
	static readonly LAYOUT_STORAGE_KEY = newUIStorageKey('auxiliarybar.groupsLayout');

	readonly element: HTMLElement;

	private readonly model = new PositronRightColumnGroupsModel();
	private readonly views = new Map<number, PositronRightColumnGroupView>();
	private readonly grid: SerializableGrid<PositronRightColumnGroupView>;
	private dimension: { width: number; height: number } | undefined;

	private readonly _onDidChangeEmpty = this._register(new Emitter<boolean>());
	/** Fires when the grid gets its first tab or loses its last one. */
	readonly onDidChangeEmpty = this._onDidChangeEmpty.event;

	constructor(
		private readonly delegate: IPositronRightColumnGridDelegate,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.grid = this._register(this.restoreGrid() ?? new SerializableGrid(this.createView(this.model.lastFocusedGroupId), { proportionalLayout: true }));
		this.element = this.grid.element;
		this._register(this.storageService.onWillSaveState(e => {
			if (e.reason === WillSaveStateReason.SHUTDOWN || e.reason === WillSaveStateReason.NONE) {
				this.saveLayout();
			}
		}));
		this.element.classList.add('positron-rc-grid');

		positronRightColumnGroups.host = {
			isGrouped: viewGroupId => this.model.findGroupOf(viewGroupId) !== undefined,
			close: viewGroupId => this.close(viewGroupId, false),
			split: direction => this.split(direction),
			joinAll: () => this.joinAll(),
			closeFocusedTab: () => this.closeFocusedTab(),
			dropTargetAt: (clientX, clientY) => {
				const view = [...this.views.values()].find(v => v.contains(clientX, clientY));
				return view ? { groupId: view.id, zone: view.zoneAt(clientX, clientY) } : undefined;
			},
			showDropFeedback: target => {
				for (const view of this.views.values()) {
					if (target && view.id === target.groupId) {
						view.showDropOverlay(target.zone);
					} else {
						view.hideDropOverlay();
					}
				}
			},
			openAt: (viewGroupId, target) => {
				this.moveTab(viewGroupId, target.groupId, target.zone);
				return this.model.findGroupOf(viewGroupId) !== undefined;
			},
		};
		this._register(toDisposable(() => {
			positronRightColumnGroups.host = undefined;
			for (const view of this.views.values()) {
				view.dispose();
			}
			this.views.clear();
		}));
	}

	isEmpty(): boolean {
		return this.model.isEmpty();
	}

	/** Whether a group holds the view group's tab. */
	has(viewGroupId: string): boolean {
		return this.model.findGroupOf(viewGroupId) !== undefined;
	}

	/** The number of groups on screen. */
	get groupCount(): number {
		return this.views.size;
	}

	/** The view groups the groups show, one per group. */
	shownViewGroupIds(): string[] {
		return this.model.getGroups().map(group => group.shown).filter((id): id is string => id !== undefined);
	}

	/**
	 * Shows a view group. If no group holds it yet, it gets a group of its own.
	 * @returns The view group's composite, or undefined if it could not be built.
	 */
	open(viewGroupId: string, focus: boolean): PaneComposite | undefined {
		const wasEmpty = this.model.isEmpty();
		let groupId = this.model.findGroupOf(viewGroupId);
		if (groupId === undefined) {
			groupId = this.groupForNewTab();
			this.model.addTab(viewGroupId, groupId);
			this.delegate.pin(viewGroupId);
		} else {
			this.model.showTab(viewGroupId);
		}
		this.refresh(groupId);
		const view = this.views.get(groupId);
		if (focus) {
			this.model.setLastFocused(groupId);
			view?.focus();
		}
		this.fireEmptyChange(wasEmpty);
		return view?.shownViewGroupId === viewGroupId ? this.delegate.build(viewGroupId)?.composite : undefined;
	}

	/**
	 * Closes a view group's tab and takes it off the list of open tabs.
	 * @param fromKeyboard Whether to move focus to the tab row of the group, as after a key press.
	 */
	close(viewGroupId: string, fromKeyboard: boolean): void {
		if (this.remove(viewGroupId, fromKeyboard)) {
			this.delegate.unpin(viewGroupId);
		}
	}

	/** Takes away the tab of a view group that is gone, such as after its extension was removed. */
	release(viewGroupId: string): void {
		this.remove(viewGroupId, false);
	}

	/**
	 * Matches the groups to the saved list of open tabs, which can change in another window or
	 * when a view group goes away. Tabs the groups do not have yet join the last focused group.
	 */
	sync(openTabIds: readonly string[]): void {
		const wasEmpty = this.model.isEmpty();
		const open = new Set(openTabIds);
		for (const viewGroupId of this.model.allTabs()) {
			// A view group from an extension registers after startup. Its tab keeps its place.
			const gone = this.delegate.isRegistered(viewGroupId) ? !open.has(viewGroupId) : this.delegate.isRemovedPermanently(viewGroupId);
			if (gone) {
				this.remove(viewGroupId, false);
			}
		}
		const target = this.model.lastFocusedGroupId;
		for (const viewGroupId of openTabIds) {
			if (this.model.findGroupOf(viewGroupId) === undefined) {
				this.model.addTab(viewGroupId, target, undefined, false);
			}
		}
		// Draw every group again: a view group that registered since can now show.
		for (const group of this.model.getGroups()) {
			this.refresh(group.id);
		}
		this.fireEmptyChange(wasEmpty);
	}

	/**
	 * Puts every tab in one group, the last focused one.
	 * @returns Whether there was more than one group.
	 */
	joinAll(): boolean {
		if (this.views.size <= 1) {
			return false;
		}
		const targetId = this.model.joinAll();
		for (const [id, view] of [...this.views]) {
			if (id !== targetId) {
				view.detach();
				this.grid.removeView(view, Sizing.Distribute);
				this.views.delete(id);
				view.dispose();
			}
		}
		this.refresh(targetId);
		if (this.dimension) {
			this.layout(this.dimension.width, this.dimension.height);
		}
		this.views.get(targetId)?.focus();
		return true;
	}

	/**
	 * Moves the shown tab of the last focused group into a new group below it or to its right.
	 * Does nothing when the group has fewer than two tabs.
	 * @returns Whether a new group was made.
	 */
	split(direction: PositronRightColumnSplitDirection): boolean {
		const sourceId = this.model.lastFocusedGroupId;
		const source = this.model.getGroup(sourceId);
		const sourceView = this.views.get(sourceId);
		if (!source?.shown || source.tabs.length < 2 || !sourceView) {
			return false;
		}
		const moved = source.shown;
		const targetId = this.model.addGroup().id;
		const targetView = this.createView(targetId);
		this.grid.addView(targetView, Sizing.Split, sourceView, direction === 'down' ? Direction.Down : Direction.Right);
		this.updateGlobalActions();
		this.model.addTab(moved, targetId);
		// The source lets go of the moved view group before the new group takes it.
		this.refresh(sourceId);
		this.refresh(targetId);
		this.model.setLastFocused(targetId);
		targetView.focus();
		return true;
	}

	/**
	 * Moves a tab to a group, or to a new group on one side of it. A view group with no tab yet,
	 * such as one dragged from another place, gets its tab there.
	 * @returns Whether the tab moved.
	 */
	moveTab(viewGroupId: string, targetGroupId: number, zone: PositronRightColumnDropZone): boolean {
		const target = this.model.getGroup(targetGroupId);
		const targetView = this.views.get(targetGroupId);
		if (!target || !targetView) {
			return false;
		}
		const wasEmpty = this.model.isEmpty();
		const sourceId = this.model.findGroupOf(viewGroupId);
		// A tab dropped in the middle of its own group stays where it is.
		if (zone.kind === 'center' && sourceId === targetGroupId) {
			this.open(viewGroupId, true);
			return false;
		}
		let destinationId = targetGroupId;
		if (zone.kind === 'edge') {
			// A group's only tab dropped on that group's own edge has nowhere new to go.
			if (sourceId === targetGroupId && target.tabs.length === 1) {
				return false;
			}
			destinationId = this.model.addGroup().id;
			const direction = { up: Direction.Up, down: Direction.Down, left: Direction.Left, right: Direction.Right }[zone.side];
			this.grid.addView(this.createView(destinationId), Sizing.Split, targetView, direction);
		}
		// A tab moved to the right of itself in its own row lands one place earlier, because it
		// leaves its old place first.
		let index = zone.kind === 'tabs' ? zone.index : undefined;
		if (index !== undefined && sourceId === destinationId && target.tabs.indexOf(viewGroupId) < index) {
			index--;
		}
		const result = this.model.addTab(viewGroupId, destinationId, index);
		if (sourceId === undefined) {
			this.delegate.pin(viewGroupId);
		}
		// The group the tab left lets go of it before its new group takes it.
		if (sourceId !== undefined && sourceId !== destinationId) {
			if (result.emptiedGroupIds.includes(sourceId) && !this.model.getGroup(sourceId)) {
				this.removeView(sourceId);
			} else {
				this.refresh(sourceId);
			}
		}
		this.refresh(destinationId);
		this.updateGlobalActions();
		if (this.dimension) {
			this.layout(this.dimension.width, this.dimension.height);
		}
		this.model.setLastFocused(destinationId);
		this.views.get(destinationId)?.focus();
		this.fireEmptyChange(wasEmpty);
		return true;
	}

	/** Draws every group's tabs again, as after the tab options changed. */
	redrawTabs(): void {
		for (const group of this.model.getGroups()) {
			this.refresh(group.id);
		}
	}

	/**
	 * Closes the tab that has keyboard focus, and moves focus to the tab that takes over.
	 * @returns Whether a tab closed.
	 */
	closeFocusedTab(): boolean {
		for (const view of this.views.values()) {
			const viewGroupId = view.focusedTabId();
			if (viewGroupId !== undefined) {
				this.close(viewGroupId, true);
				return true;
			}
		}
		return false;
	}

	/** Tells the shown view groups whether the right column is on screen. */
	setVisible(visible: boolean): void {
		for (const view of this.views.values()) {
			view.setPartVisible(visible);
		}
	}

	layout(width: number, height: number): void {
		this.dimension = { width, height };
		this.grid.layout(width, height);
		this.updateGlobalActions();
	}

	/** Moves focus into the group the user focused last. */
	focus(): void {
		this.views.get(this.model.lastFocusedGroupId)?.focus();
	}

	/** Moves focus to the tab row of the group the user focused last. */
	focusTabs(): void {
		this.views.get(this.model.lastFocusedGroupId)?.focusTab();
	}

	/** Saves the layout of the groups for the next time this workspace opens. */
	private saveLayout(): void {
		const saved: IPositronRightColumnSavedLayout = {
			grid: this.grid.serialize(),
			groups: this.model.getGroups(),
			lastFocusedId: this.model.lastFocusedGroupId,
		};
		this.storageService.store(PositronRightColumnGrid.LAYOUT_STORAGE_KEY, JSON.stringify(saved), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/**
	 * Reads the saved layout of the groups. Undefined when there is none, or when it does not
	 * match itself, as after a crash during a save.
	 */
	private restoreGrid(): SerializableGrid<PositronRightColumnGroupView> | undefined {
		const raw = this.storageService.get(PositronRightColumnGrid.LAYOUT_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return undefined;
		}
		try {
			const saved = JSON.parse(raw) as IPositronRightColumnSavedLayout;
			const leafIds: number[] = [];
			const visit = (node: ISerializedGrid['root']) => {
				if (node.type === 'branch') {
					node.data.forEach(visit);
				} else {
					leafIds.push((node.data as { id: number }).id);
				}
			};
			visit(saved.grid.root);
			const groupIds = saved.groups.map(group => group.id);
			if (leafIds.length === 0 || leafIds.length !== groupIds.length || leafIds.some(id => !groupIds.includes(id))) {
				return undefined;
			}
			this.model.restore(saved.groups, saved.lastFocusedId);
			return SerializableGrid.deserialize(saved.grid, {
				fromJSON: (data: { id: number }) => this.createView(data.id),
			}, { proportionalLayout: true });
		} catch (error) {
			this.logService.warn('Could not read the saved layout of the right column groups', error);
			this.model.restore([], undefined);
			for (const view of this.views.values()) {
				view.dispose();
			}
			this.views.clear();
			return undefined;
		}
	}

	private remove(viewGroupId: string, fromKeyboard: boolean): boolean {
		const wasEmpty = this.model.isEmpty();
		const result = this.model.closeTab(viewGroupId);
		if (result.groupId === undefined) {
			return false;
		}
		if (result.groupRemoved) {
			this.removeView(result.groupId);
		} else {
			this.refresh(result.groupId);
		}
		this.fireEmptyChange(wasEmpty);
		if (fromKeyboard) {
			if (this.model.isEmpty()) {
				this.delegate.focusEmptyContent();
			} else {
				const focusGroup = result.groupRemoved ? this.model.lastFocusedGroupId : result.groupId;
				this.views.get(focusGroup)?.focusTab();
			}
		}
		return true;
	}

	/** The group a view group that opens for the first time goes to. */
	private groupForNewTab(): number {
		const lastFocusedId = this.model.lastFocusedGroupId;
		const lastFocused = this.model.getGroup(lastFocusedId);
		const lastFocusedView = this.views.get(lastFocusedId);
		if (!lastFocused || lastFocused.tabs.length === 0 || !lastFocusedView) {
			return lastFocusedId;
		}
		const id = this.model.addGroup().id;
		this.grid.addView(this.createView(id), Sizing.Split, lastFocusedView, Direction.Down);
		this.updateGlobalActions();
		return id;
	}

	private createView(groupId: number): PositronRightColumnGroupView {
		const view = this.instantiationService.createInstance(PositronRightColumnGroupView, groupId, {
			build: viewGroupId => this.delegate.build(viewGroupId),
			getName: viewGroupId => this.delegate.getName(viewGroupId),
			getIcon: viewGroupId => this.delegate.getIcon(viewGroupId),
			isRegistered: viewGroupId => this.delegate.isRegistered(viewGroupId),
			showLabels: () => this.delegate.showLabels(),
			isPartVisible: () => this.delegate.isPartVisible(),
			showTab: (id, viewGroupId, focus) => {
				if (this.model.findGroupOf(viewGroupId) === id) {
					this.open(viewGroupId, focus);
				}
			},
			closeTab: (viewGroupId, fromKeyboard) => this.close(viewGroupId, fromKeyboard),
			onDidFocus: id => {
				this.model.setLastFocused(id);
				this.updateActiveGroup();
			},
			openViewMenuActions: () => this.delegate.openViewMenuActions(),
			tabMenuActions: viewGroupId => this.delegate.tabMenuActions(viewGroupId),
			canDrop: viewGroupId => this.delegate.isRegistered(viewGroupId),
			drop: (viewGroupId, groupId, zone) => this.moveTab(viewGroupId, groupId, zone),
		});
		this.views.set(groupId, view);
		return view;
	}

	private removeView(groupId: number): void {
		const view = this.views.get(groupId);
		if (!view) {
			return;
		}
		view.detach();
		this.grid.removeView(view, Sizing.Distribute);
		this.views.delete(groupId);
		view.dispose();
		if (this.dimension) {
			this.layout(this.dimension.width, this.dimension.height);
		}
	}

	/** Shows the right column's own actions in the top right group only. */
	private updateGlobalActions(): void {
		let topRight: { view: PositronRightColumnGroupView; left: number } | undefined;
		const visit = (node: GridNode<PositronRightColumnGroupView>) => {
			if (isGridBranchNode(node)) {
				node.children.forEach(visit);
			} else if (node.box.top === 0 && (!topRight || node.box.left > topRight.left)) {
				topRight = { view: node.view, left: node.box.left };
			}
		};
		visit(this.grid.getViews());
		for (const view of this.views.values()) {
			view.setShowsGlobalActions(view === topRight?.view);
		}
	}

	private refresh(groupId: number): void {
		const state = this.model.getGroup(groupId);
		if (state) {
			this.views.get(groupId)?.update(state);
		}
		this.updateActiveGroup();
	}

	/** Marks the group the user focused last. */
	private updateActiveGroup(): void {
		for (const view of this.views.values()) {
			view.setActive(view.id === this.model.lastFocusedGroupId);
		}
	}

	private fireEmptyChange(wasEmpty: boolean): void {
		// The views list shows in the one group that is left, under its tab row, so the Open View
		// button and the column's own actions stay.
		const emptyContent = this.delegate.emptyContent();
		if (this.model.isEmpty() && emptyContent) {
			this.views.get(this.model.lastFocusedGroupId)?.setEmptyContent(emptyContent);
		}
		if (wasEmpty !== this.model.isEmpty()) {
			this._onDidChangeEmpty.fire(this.model.isEmpty());
		}
	}
}
