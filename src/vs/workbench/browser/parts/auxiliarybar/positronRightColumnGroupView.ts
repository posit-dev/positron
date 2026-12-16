/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventType, getActiveElement, getWindow, isAncestor, show, trackFocus } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { ActionsOrientation, prepareActions } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { ISerializableView, IViewSize } from '../../../../base/browser/ui/grid/grid.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar, WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronRightColumnTabFocusedContext } from '../../../services/positronNewUI/common/newUIContextKeys.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IPositronBuiltViewGroup } from '../../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { positronRightColumnGroups } from '../../../services/positronNewUI/browser/newUIRightColumnGroups.js';
import { addPositronTabCloseButton, setPositronTabIcon } from '../positronTabClose.js';
import { addPositronOpenViewButton } from '../positronOpenViewButton.js';
import { CompositeDragAndDropObserver, DraggedCompositeIdentifier } from '../../dnd.js';
import { LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';
import { IPositronRightColumnGroupState, positronRightColumnBodyZone, PositronRightColumnDropZone } from './positronRightColumnGroupsModel.js';

/** A string that changes when a tab's icon changes. */
function iconKey(icon: URI | ThemeIcon | undefined): string {
	return !icon ? '' : ThemeIcon.isThemeIcon(icon) ? icon.id : icon.toString();
}

/** What a group asks of the grid that holds it. */
export interface IPositronRightColumnGroupDelegate {
	/** Builds a view group's content if needed. Undefined if the view group is gone. */
	build(viewGroupId: string): IPositronBuiltViewGroup | undefined;
	getName(viewGroupId: string): string;
	getIcon(viewGroupId: string): URI | ThemeIcon | undefined;
	/** Whether tabs show their names. With names off, a tab shows its icon only. */
	showLabels(): boolean;
	/** Whether the view group is registered. A group draws no tab for one that is not, yet. */
	isRegistered(viewGroupId: string): boolean;
	/** Whether the right column is on screen. */
	isPartVisible(): boolean;
	/** The user picked a tab. */
	showTab(groupId: number, viewGroupId: string, focus: boolean): void;
	/** The user closed a tab. */
	closeTab(viewGroupId: string, fromKeyboard: boolean): void;
	/** Focus moved into the group. */
	onDidFocus(groupId: number): void;
	/** The items of the Open View menu. */
	openViewMenuActions(): IAction[];
	/** Extra items for a tab's context menu, such as Move to Editor Area. */
	tabMenuActions(viewGroupId: string): IAction[];
	/** Whether a dragged tab of this view group can drop on a group. */
	canDrop(viewGroupId: string): boolean;
	/** A tab was dropped on a group. */
	drop(viewGroupId: string, groupId: number, zone: PositronRightColumnDropZone): void;
}

/**
 * One tab group in the right column: a row of tabs, the shown view group's
 * own actions, and the shown view group's content below them. The right
 * column part owns the view groups. A group borrows the element of the view
 * group it shows, as an editor tab does.
 */
export class PositronRightColumnGroupView extends Disposable implements ISerializableView {
	/** The height of the tab row. Matches the CSS. */
	static readonly HEADER_HEIGHT = 35;

	readonly element: HTMLElement;
	readonly minimumWidth = 120;
	readonly maximumWidth = Number.POSITIVE_INFINITY;
	readonly minimumHeight = PositronRightColumnGroupView.HEADER_HEIGHT + 60;
	readonly maximumHeight = Number.POSITIVE_INFINITY;

	private readonly _onDidChange = this._register(new Emitter<IViewSize | undefined>());
	readonly onDidChange: Event<IViewSize | undefined> = this._onDidChange.event;

	private readonly tabList: HTMLElement;
	private readonly actionsContainer: HTMLElement;
	private readonly globalActionsContainer: HTMLElement;
	private readonly openViewButtonContainer: HTMLElement;
	private readonly globalActions = this._register(new MutableDisposable<MenuWorkbenchToolBar>());
	private readonly body: HTMLElement;
	private readonly dropOverlay: HTMLElement;
	private readonly tabDisposables = this._register(new DisposableStore());
	private readonly shownDisposables = this._register(new DisposableStore());

	private tabs: readonly string[] = [];
	/** What the tab row was drawn from last, so it is drawn again only when that changes. */
	private renderedTabsKey: string | undefined;
	/** The view group this group shows now, and its content. */
	private shown: { readonly viewGroupId: string; readonly built: IPositronBuiltViewGroup } | undefined;
	private dimension: Dimension | undefined;

	constructor(
		readonly id: number,
		private readonly delegate: IPositronRightColumnGroupDelegate,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@INotificationService private readonly notificationService: INotificationService,
		@IHoverService private readonly hoverService: IHoverService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		// The modern-ui-editor-tab classes give the group the Modern UI tab look, Pill or
		// Connected, that the editor tab style setting picks. They do nothing with Modern UI off.
		this.element = $('.positron-rc-group.modern-ui-editor-tab-group');
		const header = append(this.element, $('.positron-rc-group-header.modern-ui-editor-tab-strip'));
		this.tabList = append(header, $('.positron-rc-group-tabs.modern-ui-editor-tab-list'));
		this.tabList.setAttribute('role', 'tablist');
		this.tabList.setAttribute('aria-label', localize('positron.newUI.rightColumnGroupTabs', "Right Column Tabs"));
		this.openViewButtonContainer = append(header, $('.positron-rc-group-open-view'));
		this._register(addPositronOpenViewButton(this.openViewButtonContainer, () => this.delegate.openViewMenuActions(), this.contextMenuService, hoverService));
		this.actionsContainer = append(header, $('.positron-rc-group-actions'));
		this.globalActionsContainer = append(header, $('.positron-rc-group-global-actions'));
		this.body = append(this.element, $('.positron-rc-group-body.modern-ui-editor-tab-content'));
		this.body.setAttribute('role', 'tabpanel');
		this.body.id = `positron-rc-group-body-${id}`;
		this.dropOverlay = append(this.element, $('.positron-rc-drop-overlay'));
		this.dropOverlay.setAttribute('aria-hidden', 'true');
		this.registerDropTarget();

		const focusTracker = this._register(trackFocus(this.element));
		this._register(focusTracker.onDidFocus(() => this.delegate.onDidFocus(this.id)));
		this._register(addDisposableListener(this.tabList, EventType.KEY_DOWN, e => this.onTabListKeyDown(e)));
		// Delete closes the focused tab while focus is in a tab row.
		const tabFocused = PositronRightColumnTabFocusedContext.bindTo(contextKeyService);
		const tabListFocusTracker = this._register(trackFocus(this.tabList));
		this._register(tabListFocusTracker.onDidFocus(() => tabFocused.set(true)));
		this._register(tabListFocusTracker.onDidBlur(() => tabFocused.set(false)));
	}

	/** The view group this group shows. */
	get shownViewGroupId(): string | undefined {
		return this.shown?.viewGroupId;
	}

	/**
	 * Draws the group's tabs and shows its shown tab. When the shown tab
	 * changes, the old view group is hidden first.
	 */
	update(state: IPositronRightColumnGroupState): void {
		this.tabs = state.tabs;
		if (this.shown?.viewGroupId !== state.shown) {
			this.detach();
			if (state.shown) {
				this.attach(state.shown);
			}
		}
		this.renderTabs();
	}

	/** Marks the group as the one the user focused last, which Modern UI tabs draw as active. */
	setActive(active: boolean): void {
		this.element.classList.toggle('modern-ui-editor-tab-group-active', active);
	}

	/** Tells the shown view group whether the right column is on screen. */
	setPartVisible(visible: boolean): void {
		if (!this.shown || !this.isOwnElement()) {
			return;
		}
		if (visible) {
			this.showContent();
		} else {
			this.shown.built.composite.setVisible(false);
			positronRightColumnGroups.fireVisibility(this.shown.viewGroupId, false);
		}
	}

	layout(width: number, height: number): void {
		this.dimension = new Dimension(width, height);
		if (this.shown && this.isOwnElement()) {
			this.shown.built.composite.layout(this.contentDimension());
		}
	}

	/** Moves focus into the shown view group, or to the tab row when the group has none. */
	focus(): void {
		if (this.shown && this.isOwnElement()) {
			this.shown.built.composite.focus();
		} else {
			this.focusTab();
		}
	}

	/** Moves focus to the shown tab, or to the first tab. */
	focusTab(): void {
		const tab = this.tabElements().find(t => t.getAttribute('aria-selected') === 'true') ?? this.tabElements()[0];
		tab?.focus();
	}

	/**
	 * Shows or hides the right column's own actions, such as Maximize and Hide, at the end of the
	 * tab row. The grid shows them in one group only, the top right one.
	 */
	setShowsGlobalActions(shows: boolean): void {
		// The Open View button is one per column too, so it goes with these actions.
		this.openViewButtonContainer.classList.toggle('shown', shows);
		if (!shows) {
			this.globalActions.clear();
			return;
		}
		if (this.globalActions.value) {
			return;
		}
		this.globalActions.value = this.instantiationService.createInstance(MenuWorkbenchToolBar, this.globalActionsContainer, MenuId.AuxiliaryBarTitle, {
			orientation: ActionsOrientation.HORIZONTAL,
			getKeyBinding: action => this.keybindingService.lookupKeybinding(action.id),
			toggleMenuTitle: localize('moreActions', "More Actions..."),
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			highlightToggledItems: true,
		});
	}

	/** Shows an element, such as the views list, in the body of a group that has no tabs. */
	setEmptyContent(element: HTMLElement): void {
		if (element.parentElement !== this.body) {
			this.body.appendChild(element);
		}
	}

	toJSON(): object {
		return { id: this.id };
	}

	override dispose(): void {
		this.detach();
		super.dispose();
	}

	/** Hides the shown view group and gives its element back. */
	detach(): void {
		const shown = this.shown;
		this.shown = undefined;
		this.shownDisposables.clear();
		clearNode(this.actionsContainer);
		if (!shown) {
			return;
		}
		// Another place shows the view group now, such as an editor tab. Leave it alone.
		if (shown.built.element.parentElement && shown.built.element.parentElement !== this.body) {
			return;
		}
		if (positronRightColumnGroups.isGrouped(shown.viewGroupId) || shown.built.element.parentElement === this.body) {
			shown.built.composite.setVisible(false);
		}
		shown.built.element.remove();
		positronRightColumnGroups.fireVisibility(shown.viewGroupId, false);
	}

	private attach(viewGroupId: string): void {
		const built = this.delegate.build(viewGroupId);
		if (!built) {
			return;
		}
		this.shown = { viewGroupId, built };
		this.body.appendChild(built.element);
		// The part hides the element when a view group closes. Hiding also takes it away from screen readers.
		show(built.element);
		this.createActions(built);
		if (this.delegate.isPartVisible()) {
			this.showContent();
		}
	}

	/** Tells the view group it is on screen and gives it this group's size. */
	private showContent(): void {
		if (!this.shown) {
			return;
		}
		// The Terminal asks whether it is visible while it is being shown.
		positronRightColumnGroups.willShow(this.shown.viewGroupId);
		this.shown.built.composite.setVisible(true);
		if (this.dimension) {
			this.shown.built.composite.layout(this.contentDimension());
		}
		positronRightColumnGroups.fireVisibility(this.shown.viewGroupId, true);
	}

	private isOwnElement(): boolean {
		return !!this.shown && this.shown.built.element.parentElement === this.body;
	}

	private contentDimension(): Dimension {
		const dimension = this.dimension ?? new Dimension(0, 0);
		return new Dimension(dimension.width, Math.max(0, dimension.height - PositronRightColumnGroupView.HEADER_HEIGHT));
	}

	/** Fills the header with the shown view group's own actions, and keeps them current. */
	private createActions(built: IPositronBuiltViewGroup): void {
		const composite = built.composite;
		const toolBar = this.shownDisposables.add(this.instantiationService.createInstance(WorkbenchToolBar, this.actionsContainer, {
			actionViewItemProvider: (action, options) => composite.getActionViewItem(action, options),
			orientation: ActionsOrientation.HORIZONTAL,
			getKeyBinding: action => this.keybindingService.lookupKeybinding(action.id),
			toggleMenuTitle: localize('positron.newUI.viewGroupMoreActions', "Views and More Actions..."),
		}));
		toolBar.setAriaLabel(localize('positron.newUI.viewGroupActions', "{0} actions", composite.getTitle() ?? ''));
		this.shownDisposables.add(toolBar.actionRunner.onDidRun(e => {
			if (e.error && !isCancellationError(e.error)) {
				this.notificationService.error(e.error);
			}
		}));
		const update = () => {
			toolBar.context = composite.getActionsContext();
			toolBar.setActions(prepareActions(composite.getActions().slice()), prepareActions(composite.getSecondaryActions().slice()), composite.getMenuIds());
		};
		update();
		this.shownDisposables.add(composite.onTitleAreaUpdate(update));
	}

	private renderTabs(): void {
		// Drawing the row again replaces the tab elements, which would end a drag that started
		// on one of them. Skip it when nothing the row shows has changed.
		const visibleTabs = this.tabs.filter(id => this.delegate.isRegistered(id));
		const key = JSON.stringify([visibleTabs.map(id => [id, this.delegate.getName(id), iconKey(this.delegate.getIcon(id))]), this.shown?.viewGroupId, this.delegate.showLabels()]);
		if (key === this.renderedTabsKey) {
			return;
		}
		this.renderedTabsKey = key;
		// Keep focus on the tab row when it is drawn again, as after a tab closes from the keyboard.
		const focusedId = this.focusedTabId();
		this.tabDisposables.clear();
		clearNode(this.tabList);
		for (const viewGroupId of visibleTabs) {
			const selected = viewGroupId === this.shown?.viewGroupId;
			const tab = append(this.tabList, $('.positron-rc-tab.modern-ui-editor-tab'));
			append(tab, $('span.modern-ui-editor-tab-fill', { 'aria-hidden': 'true' }));
			append(tab, $('span.tab-connected-edge', { 'aria-hidden': 'true' }));
			tab.id = `positron-rc-tab-${this.id}-${viewGroupId}`;
			tab.dataset.viewGroupId = viewGroupId;
			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-selected', String(selected));
			tab.setAttribute('aria-controls', this.body.id);
			tab.tabIndex = selected ? 0 : -1;
			tab.classList.toggle('checked', selected);
			tab.classList.toggle('active', selected);
			tab.classList.toggle('icon', !this.delegate.showLabels());
			const label = append(tab, $('span.positron-rc-tab-label.modern-ui-editor-tab-label'));
			label.textContent = this.delegate.getName(viewGroupId);
			// The close button inside the tab would otherwise join the tab's name.
			tab.setAttribute('aria-label', label.textContent);
			setPositronTabIcon(tab, this.delegate.getIcon(viewGroupId));
			if (selected) {
				this.body.setAttribute('aria-labelledby', tab.id);
			}
			this.tabDisposables.add(addPositronTabCloseButton(tab, () => this.delegate.getName(viewGroupId), fromKeyboard => this.delegate.closeTab(viewGroupId, fromKeyboard), this.hoverService));
			this.tabDisposables.add(addDisposableListener(tab, EventType.MOUSE_DOWN, e => {
				// The middle button closes a tab, as in the editor area.
				if (e.button === 1) {
					EventHelper.stop(e, true);
				}
			}));
			this.tabDisposables.add(addDisposableListener(tab, EventType.AUXCLICK, e => {
				if (e.button === 1) {
					EventHelper.stop(e, true);
					this.delegate.closeTab(viewGroupId, false);
				}
			}));
			this.tabDisposables.add(addDisposableListener(tab, EventType.CLICK, () => this.delegate.showTab(this.id, viewGroupId, true)));
			this.tabDisposables.add(CompositeDragAndDropObserver.INSTANCE.registerDraggable(tab, () => ({ type: 'composite', id: viewGroupId }), {}));
			this.tabDisposables.add(addDisposableListener(tab, EventType.CONTEXT_MENU, e => {
				EventHelper.stop(e, true);
				this.showTabMenu(viewGroupId, e.clientX === 0 && e.clientY === 0 ? tab : { x: e.clientX, y: e.clientY });
			}));
		}
		if (this.tabs.length === 0) {
			this.body.removeAttribute('aria-labelledby');
		}
		if (focusedId !== undefined) {
			(this.tabElements().find(t => t.dataset.viewGroupId === focusedId) ?? this.tabElements().find(t => t.tabIndex === 0))?.focus();
		}
	}

	/** Shows a tab's context menu: Close, then the items the right column adds. */
	private showTabMenu(viewGroupId: string, anchor: HTMLElement | { x: number; y: number }): void {
		const name = this.delegate.getName(viewGroupId);
		const close = toAction({
			id: 'positron.newUI.closeRightColumnTab',
			label: localize('positron.newUI.closeTabMenu', "Close {0}", name),
			run: () => this.delegate.closeTab(viewGroupId, false),
		});
		const extra = this.delegate.tabMenuActions(viewGroupId).filter(action => !(action instanceof Separator));
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => extra.length ? [close, new Separator(), ...extra] : [close],
		});
	}

	/**
	 * Lets a right column tab dragged from any group drop on this group, and shows where it will
	 * land. The listeners run in the capture phase, because views such as the Console handle drag
	 * events of their own and would keep them from reaching the group.
	 */
	private registerDropTarget(): void {
		const draggedId = () => {
			const transfer = LocalSelectionTransfer.getInstance<DraggedCompositeIdentifier>();
			const id = transfer.hasData(DraggedCompositeIdentifier.prototype) ? transfer.getData(DraggedCompositeIdentifier.prototype)?.[0]?.id : undefined;
			return id !== undefined && this.delegate.canDrop(id) ? id : undefined;
		};
		const accept = (e: DragEvent) => {
			if (draggedId() === undefined) {
				return;
			}
			EventHelper.stop(e, true);
			if (e.dataTransfer) {
				e.dataTransfer.dropEffect = 'move';
			}
			this.showDropOverlay(this.zoneAt(e.clientX, e.clientY));
		};
		this._register(addDisposableListener(this.element, EventType.DRAG_ENTER, accept, true));
		this._register(addDisposableListener(this.element, EventType.DRAG_OVER, accept, true));
		this._register(addDisposableListener(this.element, EventType.DRAG_LEAVE, e => {
			if (!(e.relatedTarget instanceof Node) || !isAncestor(e.relatedTarget, this.element)) {
				this.hideDropOverlay();
			}
		}, true));
		this._register(addDisposableListener(this.element, EventType.DROP, e => {
			this.hideDropOverlay();
			const viewGroupId = draggedId();
			if (viewGroupId === undefined) {
				return;
			}
			EventHelper.stop(e, true);
			const zone = this.zoneAt(e.clientX, e.clientY);
			// The move can remove the dragged tab, and a removed element gets no drag end event.
			CompositeDragAndDropObserver.INSTANCE.positronEndCompositeDrag(e);
			this.delegate.drop(viewGroupId, this.id, zone);
		}, true));
		this._register(addDisposableListener(getWindow(this.element), EventType.DRAG_END, () => this.hideDropOverlay()));
	}

	/** The drop zone at a point in this group, in client coordinates. */
	zoneAt(clientX: number, clientY: number): PositronRightColumnDropZone {
		const header = this.tabList.parentElement;
		if (header && clientY < header.getBoundingClientRect().bottom) {
			const tabs = this.tabElements();
			const index = tabs.findIndex(tab => {
				const box = tab.getBoundingClientRect();
				return clientX < box.left + box.width / 2;
			});
			return { kind: 'tabs', index: index === -1 ? tabs.length : index };
		}
		const box = this.body.getBoundingClientRect();
		if (box.width === 0 || box.height === 0) {
			return { kind: 'center' };
		}
		return positronRightColumnBodyZone((clientX - box.left) / box.width, (clientY - box.top) / box.height);
	}

	/** Whether a point, in client coordinates, is in this group. */
	contains(clientX: number, clientY: number): boolean {
		const box = this.element.getBoundingClientRect();
		return clientX >= box.left && clientX < box.right && clientY >= box.top && clientY < box.bottom;
	}

	/** Shows where a dragged tab will land in this group. */
	showDropOverlay(zone: PositronRightColumnDropZone): void {
		this.dropOverlay.className = 'positron-rc-drop-overlay shown';
		this.dropOverlay.classList.add(zone.kind === 'edge' ? `edge-${zone.side}` : zone.kind);
		this.element.classList.add('positron-rc-drag-over');
	}

	/** Hides where a dragged tab will land. */
	hideDropOverlay(): void {
		this.dropOverlay.className = 'positron-rc-drop-overlay';
		this.element.classList.remove('positron-rc-drag-over');
	}

	private tabElements(): HTMLElement[] {
		return Array.from(this.tabList.children) as HTMLElement[];
	}

	/** The view group whose tab has keyboard focus. */
	focusedTabId(): string | undefined {
		const active = getActiveElement();
		return this.tabElements().find(tab => isAncestor(active, tab))?.dataset.viewGroupId;
	}

	/** Left, Right, Home and End move between tabs. Enter and Space show the focused tab. */
	private onTabListKeyDown(e: KeyboardEvent): void {
		const event = new StandardKeyboardEvent(e);
		const tabs = this.tabElements();
		const index = tabs.findIndex(tab => isAncestor(getActiveElement(), tab));
		if (index === -1) {
			return;
		}
		let next: number | undefined;
		if (event.equals(KeyCode.RightArrow)) {
			next = (index + 1) % tabs.length;
		} else if (event.equals(KeyCode.LeftArrow)) {
			next = (index - 1 + tabs.length) % tabs.length;
		} else if (event.equals(KeyCode.Home)) {
			next = 0;
		} else if (event.equals(KeyCode.End)) {
			next = tabs.length - 1;
		} else if ((event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) && getActiveElement() === tabs[index]) {
			EventHelper.stop(e, true);
			const viewGroupId = tabs[index].dataset.viewGroupId;
			if (viewGroupId) {
				this.delegate.showTab(this.id, viewGroupId, false);
			}
			return;
		}
		if (next !== undefined) {
			EventHelper.stop(e, true);
			for (const tab of tabs) {
				tab.tabIndex = -1;
			}
			tabs[next].tabIndex = 0;
			tabs[next].focus();
		}
	}
}
