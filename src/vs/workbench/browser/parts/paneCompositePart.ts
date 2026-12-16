/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/paneCompositePart.css';
import { Event } from '../../../base/common/event.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IProgressIndicator } from '../../../platform/progress/common/progress.js';
import { PaneComposite, PaneCompositeDescriptor, PaneCompositeRegistry } from '../panecomposite.js';
import { IPaneComposite } from '../../common/panecomposite.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../common/views.js';
// --- Start Positron ---
// import { DisposableStore, IDisposable, MutableDisposable } from '../../../base/common/lifecycle.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
// --- End Positron ---
import { IView } from '../../../base/browser/ui/grid/grid.js';
import { IWorkbenchLayoutService, Parts, SINGLE_WINDOW_PARTS, getFloatingOuterGutterEdges, getFloatingPaneCompositeHorizontalMargins, getFloatingPaneCompositeVerticalMargins, getFloatingPaneCompositeVerticalOuterEdges } from '../../services/layout/browser/layoutService.js';
import { CompositePart, ICompositePartOptions, ICompositeTitleLabel } from './compositePart.js';
import { IPaneCompositeBarOptions, PaneCompositeBar } from './paneCompositeBar.js';
import { Dimension, EventHelper, trackFocus, $, addDisposableListener, EventType, prepend, getWindow, scheduleAtNextAnimationFrame, computeScreenAwareSize } from '../../../base/browser/dom.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
// --- Start Positron ---
// import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IStorageService, StorageScope } from '../../../platform/storage/common/storage.js';
// --- End Positron ---
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IContextKey, IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IExtensionService } from '../../services/extensions/common/extensions.js';
import { IComposite } from '../../common/composite.js';
import { localize } from '../../../nls.js';
import { CompositeDragAndDropObserver, toggleDropEffect } from '../dnd.js';
import { EDITOR_DRAG_AND_DROP_BACKGROUND } from '../../common/theme.js';
import { IMenuService, MenuId } from '../../../platform/actions/common/actions.js';
import { ActionsOrientation } from '../../../base/browser/ui/actionbar/actionbar.js';
import { Gesture, EventType as GestureEventType } from '../../../base/browser/touch.js';
import { StandardMouseEvent } from '../../../base/browser/mouseEvent.js';
import { IAction, SubmenuAction } from '../../../base/common/actions.js';
import { Composite } from '../composite.js';
import { ViewsSubMenu } from './views/viewPaneContainer.js';
import { getActionBarActions } from '../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../platform/actions/browser/toolbar.js';
import { DeferredPromise } from '../../../base/common/async.js';
// --- Start Positron ---
import { isNewUIEnabled } from '../../services/positronNewUI/common/newUIStartup.js';
import { positronTabAfterClose } from './positronTabClose.js';
import { PositronViewsListView } from './positronViewsList.js';
import { positronHostedViewGroups } from '../../services/positronNewUI/browser/newUIHostedViewGroups.js';
import { addPositronOpenViewButton, POSITRON_OPEN_VIEW_BUTTON_WIDTH, positronOpenViewMenuActions, positronShowsOpenViewButton } from './positronOpenViewButton.js';
import { PositronRightColumnGrid } from './auxiliarybar/positronRightColumnGrid.js';
import { createPositronRightColumnProgress } from './auxiliarybar/positronRightColumnProgress.js';
// --- End Positron ---

export enum CompositeBarPosition {
	TOP,
	TITLE,
	BOTTOM
}

export interface IPaneCompositePart extends IView {

	readonly partId: SINGLE_WINDOW_PARTS;
	readonly registryId: string;

	readonly onDidPaneCompositeOpen: Event<IPaneComposite>;
	readonly onDidPaneCompositeClose: Event<IPaneComposite>;

	/**
	 * Opens a viewlet with the given identifier and pass keyboard focus to it if specified.
	 */
	openPaneComposite(id: string | undefined, focus?: boolean): Promise<IPaneComposite | undefined>;

	/**
	 * Returns the current active viewlet if any.
	 */
	getActivePaneComposite(): IPaneComposite | undefined;

	/**
	 * Returns the viewlet by id.
	 */
	getPaneComposite(id: string): PaneCompositeDescriptor | undefined;

	/**
	 * Returns all enabled viewlets
	 */
	getPaneComposites(): PaneCompositeDescriptor[];

	/**
	 * Returns the progress indicator for the side bar.
	 */
	getProgressIndicator(id: string): IProgressIndicator | undefined;

	/**
	 * Hide the active viewlet.
	 */
	hideActivePaneComposite(): void;

	/**
	 * Return the last active viewlet id.
	 */
	getLastActivePaneCompositeId(): string;

	/**
	 * Returns id of pinned view containers following the visual order.
	 */
	getPinnedPaneCompositeIds(): string[];

	/**
	 * Returns id of visible view containers following the visual order.
	 */
	getVisiblePaneCompositeIds(): string[];

	/**
	 * Returns id of all view containers following the visual order.
	 */
	getPaneCompositeIds(): string[];

	// --- Start Positron ---
	/**
	 * Hides the active view group's content and shows the part's views list. The part stays
	 * visible. Only the right column has a views list, and only while the New UI is on.
	 * @param focus Whether to move keyboard focus to the views list.
	 */
	positronShowViewsList?(focus: boolean): void;
	// --- End Positron ---
}

export abstract class AbstractPaneCompositePart extends CompositePart<PaneComposite> implements IPaneCompositePart {

	private static readonly MIN_COMPOSITE_BAR_WIDTH = 50;

	get snap(): boolean {
		// Always allow snapping closed
		// Only allow dragging open if the panel contains view containers
		return this.layoutService.isVisible(this.partId) || !!this.paneCompositeBar.value?.getVisiblePaneCompositeIds().length;
	}

	get onDidPaneCompositeOpen(): Event<IPaneComposite> { return Event.map(this.onDidCompositeOpen.event, compositeEvent => <IPaneComposite>compositeEvent.composite); }
	readonly onDidPaneCompositeClose = this.onDidCompositeClose.event as Event<IPaneComposite>;

	private titleContainer: HTMLElement | undefined;
	private headerFooterCompositeBarContainer: HTMLElement | undefined;
	protected readonly headerFooterCompositeBarDispoables = this._register(new DisposableStore());
	private paneCompositeBarContainer: HTMLElement | undefined;
	private readonly paneCompositeBar = this._register(new MutableDisposable<PaneCompositeBar>());
	private readonly pendingCompositeBarLayout = this._register(new MutableDisposable<IDisposable>());
	private compositeBarPosition: CompositeBarPosition | undefined = undefined;
	private emptyPaneMessageElement: HTMLElement | undefined;
	// --- Start Positron ---
	/** The list the right column shows when no view group is open. Only with the New UI on. */
	private positronViewsList: PositronViewsListView | undefined;
	/** The button after the right column's tabs that opens a menu of view groups. Only with the New UI on. */
	private readonly positronOpenViewButton = this._register(new MutableDisposable<IDisposable>());
	/**
	 * Builds a view group's content if needed, without making it the active tab, so an
	 * editor tab can show it.
	 */
	private positronBuildViewGroup(id: string): { composite: PaneComposite; element: HTMLElement } | undefined {
		const built = this.positronBuildComposite(id);
		// A view group in a tab group carries its own progress bar at the top of its content.
		const progressElement = this.positronProgressElements.get(id);
		if (built && progressElement && progressElement.parentElement !== built.element) {
			built.element.prepend(progressElement);
		}
		return built ? { composite: built.composite as PaneComposite, element: built.element } : undefined;
	}

	/** The progress bar elements of view groups in the right column's tab groups. */
	private readonly positronProgressElements = new Map<string, HTMLElement>();

	protected override positronCreateProgressIndicator(id: string, disposables: DisposableStore): IProgressIndicator | undefined {
		if (!isNewUIEnabled() || this.partId !== Parts.AUXILIARYBAR_PART) {
			return undefined;
		}
		const progress = createPositronRightColumnProgress(id, disposables);
		this.positronProgressElements.set(id, progress.element);
		disposables.add(toDisposable(() => this.positronProgressElements.delete(id)));
		return progress.indicator;
	}

	/** The base class keeps its hover service private. */
	private readonly positronHoverService: IHoverService;
	/**
	 * The right column's tab groups. Only with the New UI on. While it exists, this part has no
	 * active view group: the groups show view groups, and opening one goes to them.
	 */
	private positronGrid: PositronRightColumnGrid | undefined;
	/** Keeps the tab groups following the composite bar, which is made again when its options change. */
	private readonly positronGridBarListener = this._register(new MutableDisposable<IDisposable>());
	// --- End Positron ---

	private globalToolBar: MenuWorkbenchToolBar | undefined;
	private blockOpening: DeferredPromise<PaneComposite | undefined> | undefined = undefined;
	protected contentDimension: Dimension | undefined;
	private floatingLayoutDimension: Dimension | undefined;

	constructor(
		readonly partId: SINGLE_WINDOW_PARTS,
		partOptions: ICompositePartOptions,
		activePaneCompositeSettingsKey: string,
		private readonly activePaneContextKey: IContextKey<string>,
		private paneFocusContextKey: IContextKey<boolean>,
		nameForTelemetry: string,
		compositeCSSClass: string,
		titleForegroundColor: string | undefined,
		titleBorderColor: string | undefined,
		protected readonly location: ViewContainerLocation,
		readonly registryId: string,
		private readonly globalActionsMenuId: MenuId,
		@INotificationService notificationService: INotificationService,
		@IStorageService storageService: IStorageService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IHoverService hoverService: IHoverService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@IContextKeyService protected readonly contextKeyService: IContextKeyService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IMenuService protected readonly menuService: IMenuService,
		@IConfigurationService protected readonly configurationService: IConfigurationService,
	) {
		super(
			notificationService,
			storageService,
			contextMenuService,
			layoutService,
			keybindingService,
			hoverService,
			instantiationService,
			themeService,
			Registry.as<PaneCompositeRegistry>(registryId),
			activePaneCompositeSettingsKey,
			viewDescriptorService.getDefaultViewContainer(location)?.id || '',
			nameForTelemetry,
			compositeCSSClass,
			titleForegroundColor,
			titleBorderColor,
			partId,
			partOptions
		);
		// --- Start Positron ---
		this.positronHoverService = hoverService;
		// The right column lends its view groups to editor tabs while the New UI is on.
		if (isNewUIEnabled() && partId === Parts.AUXILIARYBAR_PART) {
			positronHostedViewGroups.source = {
				groupIds: () => this.getPaneCompositeIds(),
				build: groupId => this.positronBuildViewGroup(groupId),
				closeTab: groupId => {
					if (this.positronGrid) {
						this.positronGrid.close(groupId, false);
					} else {
						PaneCompositeBar.compositeBarByPart.get(partId)?.positronCloseTab(groupId, 'keep');
					}
				},
				open: (groupId, focus) => this.openPaneComposite(groupId, focus),
			};
			this._register(toDisposable(() => positronHostedViewGroups.source = undefined));
		}
		// --- End Positron ---
		this.registerListeners();
	}

	private registerListeners(): void {
		this._register(this.onDidPaneCompositeOpen(composite => this.onDidOpen(composite)));
		this._register(this.onDidPaneCompositeClose(this.onDidClose, this));

		this._register(this.registry.onDidDeregister((viewletDescriptor: PaneCompositeDescriptor) => {

			const activeContainers = this.viewDescriptorService.getViewContainersByLocation(this.location)
				.filter(container => this.viewDescriptorService.getViewContainerModel(container).activeViewDescriptors.length > 0);

			if (activeContainers.length) {
				if (this.getActiveComposite()?.getId() === viewletDescriptor.id) {
					const defaultViewletId = this.viewDescriptorService.getDefaultViewContainer(this.location)?.id;
					// --- Start Positron ---
					// In the right column with the New UI on, the tab next to the removed one takes
					// over. The default view group may be one the user closed, and opening it would
					// bring its tab back.
					// const containerToOpen = activeContainers.filter(c => c.id === defaultViewletId)[0] || activeContainers[0];
					// With no open tab left, nothing opens and the views list shows.
					const positronClosableTabs = isNewUIEnabled() && this.partId === Parts.AUXILIARYBAR_PART;
					const positronNextTabId = positronClosableTabs
						? positronTabAfterClose(this.getPinnedPaneCompositeIds(), viewletDescriptor.id)
						: undefined;
					const containerToOpen = positronClosableTabs
						? activeContainers.filter(c => c.id === positronNextTabId)[0]
						: activeContainers.filter(c => c.id === defaultViewletId)[0] || activeContainers[0];
					if (containerToOpen) {
						this.doOpenPaneComposite(containerToOpen.id);
					} else {
						this.hideActiveComposite();
					}
					// this.doOpenPaneComposite(containerToOpen.id);
					// --- End Positron ---
				}
			} else {
				this.layoutService.setPartHidden(true, this.partId);
			}

			// --- Start Positron ---
			// A view group shown in an editor tab leaves the tab before it is disposed.
			if (positronHostedViewGroups.isHosted(viewletDescriptor.id)) {
				positronHostedViewGroups.host?.release(viewletDescriptor.id);
			}
			// A view group shown in a right column group leaves the group before it is disposed.
			this.positronGrid?.release(viewletDescriptor.id);
			// --- End Positron ---
			this.removeComposite(viewletDescriptor.id);
		}));

		this._register(this.extensionService.onDidRegisterExtensions(() => {
			this.layoutCompositeBar();
		}));
	}

	private onDidOpen(composite: IComposite): void {
		const compositeId = composite.getId();
		this.activePaneContextKey.set(compositeId);
		this.element.dataset.activeComposite = compositeId;
	}

	private onDidClose(composite: IComposite): void {
		const id = composite.getId();
		if (this.activePaneContextKey.get() === id) {
			this.activePaneContextKey.reset();
			delete this.element.dataset.activeComposite;
		}
	}

	protected override showComposite(composite: Composite): void {
		super.showComposite(composite);
		this.layoutCompositeBar();
		this.layoutEmptyMessage();
	}

	protected override hideActiveComposite(): Composite | undefined {
		const composite = super.hideActiveComposite();
		this.layoutCompositeBar();
		this.layoutEmptyMessage();
		return composite;
	}

	override create(parent: HTMLElement): void {
		this.element = parent;
		this.element.classList.add('pane-composite-part');

		super.create(parent);

		if (this.contentArea) {
			this.createEmptyPaneMessage(this.contentArea);
		}

		this.updateCompositeBar();

		// --- Start Positron ---
		if (isNewUIEnabled() && this.partId === Parts.AUXILIARYBAR_PART && this.contentArea) {
			this.positronCreateGrid(this.contentArea);
		}
		// --- End Positron ---

		const focusTracker = this._register(trackFocus(parent));
		this._register(focusTracker.onDidFocus(() => this.paneFocusContextKey.set(true)));
		this._register(focusTracker.onDidBlur(() => this.paneFocusContextKey.set(false)));
	}

	private createEmptyPaneMessage(parent: HTMLElement): void {
		this.emptyPaneMessageElement = $('.empty-pane-message-area');

		// --- Start Positron ---
		// The right column shows its views list here while the New UI is on.
		if (isNewUIEnabled() && this.partId === Parts.AUXILIARYBAR_PART) {
			this.emptyPaneMessageElement.classList.add('positron-views-list-area');
			this.positronViewsList = this._register(this.instantiationService.createInstance(
				PositronViewsListView,
				this.emptyPaneMessageElement,
				this.location,
				() => this.getPaneCompositeIds(),
				id => this.openPaneComposite(id, true),
			));
			parent.appendChild(this.emptyPaneMessageElement);
			return;
		}
		// --- End Positron ---

		const messageElement = $('.empty-pane-message');
		// --- Start Positron ---
		// The New UI locks view placement, so dragging is not an option there.
		// messageElement.textContent = localize('pane.emptyMessage', "Drag a view here to display.");
		messageElement.textContent = isNewUIEnabled()
			? localize('positron.newUI.emptyPane', "No views to show")
			: localize('pane.emptyMessage', "Drag a view here to display.");
		// --- End Positron ---

		this.emptyPaneMessageElement.appendChild(messageElement);
		parent.appendChild(this.emptyPaneMessageElement);

		const setDropBackgroundFeedback = (visible: boolean) => {
			const updateActivityBarBackground = !this.getActiveComposite() || !visible;
			const backgroundColor = visible ? this.theme.getColor(EDITOR_DRAG_AND_DROP_BACKGROUND)?.toString() || '' : '';

			if (this.titleContainer && updateActivityBarBackground) {
				this.titleContainer.style.backgroundColor = backgroundColor;
			}
			if (this.headerFooterCompositeBarContainer && updateActivityBarBackground) {
				this.headerFooterCompositeBarContainer.style.backgroundColor = backgroundColor;
			}

			this.emptyPaneMessageElement!.style.backgroundColor = backgroundColor;
		};

		if (this.viewDescriptorService.canMoveViews()) {
			this._register(CompositeDragAndDropObserver.INSTANCE.registerTarget(this.element, {
				onDragOver: (e) => {
					EventHelper.stop(e.eventData, true);
					if (this.paneCompositeBar.value) {
						const validDropTarget = this.paneCompositeBar.value.dndHandler.onDragEnter(e.dragAndDropData, undefined, e.eventData);
						toggleDropEffect(e.eventData.dataTransfer, 'move', validDropTarget);
					}
				},
				onDragEnter: (e) => {
					EventHelper.stop(e.eventData, true);
					if (this.paneCompositeBar.value) {
						const validDropTarget = this.paneCompositeBar.value.dndHandler.onDragEnter(e.dragAndDropData, undefined, e.eventData);
						setDropBackgroundFeedback(validDropTarget);
					}
				},
				onDragLeave: (e) => {
					EventHelper.stop(e.eventData, true);
					setDropBackgroundFeedback(false);
				},
				onDragEnd: (e) => {
					EventHelper.stop(e.eventData, true);
					setDropBackgroundFeedback(false);
				},
				onDrop: (e) => {
					EventHelper.stop(e.eventData, true);
					setDropBackgroundFeedback(false);
					if (this.paneCompositeBar.value) {
						this.paneCompositeBar.value.dndHandler.drop(e.dragAndDropData, undefined, e.eventData);
					} else {
						// Allow opening views/composites if the composite bar is hidden
						const dragData = e.dragAndDropData.getData();

						if (dragData.type === 'composite') {
							const currentContainer = this.viewDescriptorService.getViewContainerById(dragData.id)!;
							this.viewDescriptorService.moveViewContainerToLocation(currentContainer, this.location, undefined, 'dnd');
							this.openPaneComposite(currentContainer.id, true);
						}

						else if (dragData.type === 'view') {
							const viewToMove = this.viewDescriptorService.getViewDescriptorById(dragData.id)!;
							if (viewToMove.canMoveView) {
								this.viewDescriptorService.moveViewToLocation(viewToMove, this.location, 'dnd');

								const newContainer = this.viewDescriptorService.getViewContainerByViewId(viewToMove.id)!;

								this.openPaneComposite(newContainer.id, true).then(composite => {
									composite?.openView(viewToMove.id, true);
								});
							}
						}
					}
				},
			}));
		}
	}

	protected override createTitleArea(parent: HTMLElement): HTMLElement | undefined {
		const titleArea = super.createTitleArea(parent);
		if (!titleArea) {
			return undefined;
		}

		this._register(addDisposableListener(titleArea, EventType.CONTEXT_MENU, e => {
			this.onTitleAreaContextMenu(new StandardMouseEvent(getWindow(titleArea), e));
		}));
		this._register(Gesture.addTarget(titleArea));
		this._register(addDisposableListener(titleArea, GestureEventType.Contextmenu, e => {
			this.onTitleAreaContextMenu(new StandardMouseEvent(getWindow(titleArea), e));
		}));

		const globalTitleActionsContainer = titleArea.appendChild($('.global-actions'));

		// Global Actions Toolbar
		this.globalToolBar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar,
			globalTitleActionsContainer,
			this.globalActionsMenuId,
			{
				actionViewItemProvider: (action, options) => this.actionViewItemProvider(action, options),
				orientation: ActionsOrientation.HORIZONTAL,
				getKeyBinding: action => this.keybindingService.lookupKeybinding(action.id),
				anchorAlignmentProvider: () => this.getTitleAreaDropDownAnchorAlignment(),
				toggleMenuTitle: localize('moreActions', "More Actions..."),
				hoverDelegate: this.toolbarHoverDelegate,
				hiddenItemStrategy: HiddenItemStrategy.NoHide,
				highlightToggledItems: true,
				telemetrySource: this.nameForTelemetry
			}
		));

		return titleArea;
	}

	protected override createTitleLabel(parent: HTMLElement): ICompositeTitleLabel {
		this.titleContainer = parent;

		const titleLabel = super.createTitleLabel(parent);
		this.titleLabelElement!.draggable = this.viewDescriptorService.canMoveViews();
		const draggedItemProvider = (): { type: 'view' | 'composite'; id: string } => {
			const activeViewlet = this.getActivePaneComposite()!;
			return { type: 'composite', id: activeViewlet.getId() };
		};
		this._register(CompositeDragAndDropObserver.INSTANCE.registerDraggable(this.titleLabelElement!, draggedItemProvider, {}));

		return titleLabel;
	}

	protected updateCompositeBar(updateCompositeBarOption: boolean = false): void {
		const wasCompositeBarVisible = this.compositeBarPosition !== undefined;
		const isCompositeBarVisible = this.shouldShowCompositeBar();
		const previousPosition = this.compositeBarPosition;
		const newPosition = isCompositeBarVisible ? this.getCompositeBarPosition() : undefined;

		// Only update if the visibility or position has changed or if the composite bar options should be updated
		if (!updateCompositeBarOption && previousPosition === newPosition) {
			return;
		}

		// Remove old composite bar
		if (wasCompositeBarVisible) {
			const previousCompositeBarContainer = previousPosition === CompositeBarPosition.TITLE ? this.titleContainer : this.headerFooterCompositeBarContainer;
			if (!this.paneCompositeBarContainer || !this.paneCompositeBar.value || !previousCompositeBarContainer) {
				throw new Error('Composite bar containers should exist when removing the previous composite bar');
			}

			// --- Start Positron ---
			this.positronOpenViewButton.clear();
			// --- End Positron ---
			this.paneCompositeBarContainer.remove();
			this.paneCompositeBarContainer = undefined;
			this.paneCompositeBar.value = undefined;

			previousCompositeBarContainer.classList.remove('has-composite-bar');

			if (previousPosition === CompositeBarPosition.TOP) {
				this.removeFooterHeaderArea(true);
			} else if (previousPosition === CompositeBarPosition.BOTTOM) {
				this.removeFooterHeaderArea(false);
			}
		}

		// Create new composite bar
		let newCompositeBarContainer;
		switch (newPosition) {
			case CompositeBarPosition.TOP: newCompositeBarContainer = this.createHeaderArea(); break;
			case CompositeBarPosition.TITLE: newCompositeBarContainer = this.titleContainer; break;
			case CompositeBarPosition.BOTTOM: newCompositeBarContainer = this.createFooterArea(); break;
		}
		if (isCompositeBarVisible) {

			if (this.paneCompositeBarContainer || this.paneCompositeBar.value || !newCompositeBarContainer) {
				throw new Error('Invalid composite bar state when creating the new composite bar');
			}

			newCompositeBarContainer.classList.add('has-composite-bar');
			this.paneCompositeBarContainer = prepend(newCompositeBarContainer, $('.composite-bar-container'));
			this.paneCompositeBar.value = this.createCompositeBar();
			this.paneCompositeBar.value.create(this.paneCompositeBarContainer);
			// --- Start Positron ---
			// The right column gets an Open View button after its tabs while the New UI is on.
			if (positronShowsOpenViewButton(isNewUIEnabled(), this.partId, newPosition === CompositeBarPosition.TITLE)) {
				this.paneCompositeBarContainer.classList.add('positron-has-open-view-button');
				this.positronOpenViewButton.value = addPositronOpenViewButton(
					this.paneCompositeBarContainer,
					() => positronOpenViewMenuActions(this.positronViewsList?.rows() ?? [], this.getPinnedPaneCompositeIds(), id => this.openPaneComposite(id, true)),
					this.contextMenuService,
					this.positronHoverService,
				);
			}
			// The tab groups follow the new composite bar, and draw their tabs again for its options.
			this.positronWatchCompositeBar();
			// --- End Positron ---

			if (newPosition === CompositeBarPosition.TOP) {
				this.setHeaderArea(newCompositeBarContainer);
			} else if (newPosition === CompositeBarPosition.BOTTOM) {
				this.setFooterArea(newCompositeBarContainer);
			}
		}

		this.compositeBarPosition = newPosition;

		if (updateCompositeBarOption) {
			this.layoutCompositeBar();
		}
	}

	protected override createHeaderArea(): HTMLElement {
		const headerArea = super.createHeaderArea();

		return this.createHeaderFooterCompositeBarArea(headerArea);
	}

	protected override createFooterArea(): HTMLElement {
		const footerArea = super.createFooterArea();

		return this.createHeaderFooterCompositeBarArea(footerArea);
	}

	protected createHeaderFooterCompositeBarArea(area: HTMLElement): HTMLElement {
		if (this.headerFooterCompositeBarContainer) {
			// A pane composite part has either a header or a footer, but not both
			throw new Error('Header or Footer composite bar already exists');
		}
		this.headerFooterCompositeBarContainer = area;

		this.headerFooterCompositeBarDispoables.add(addDisposableListener(area, EventType.CONTEXT_MENU, e => {
			this.onCompositeBarAreaContextMenu(new StandardMouseEvent(getWindow(area), e));
		}));
		this.headerFooterCompositeBarDispoables.add(Gesture.addTarget(area));
		this.headerFooterCompositeBarDispoables.add(addDisposableListener(area, GestureEventType.Contextmenu, e => {
			this.onCompositeBarAreaContextMenu(new StandardMouseEvent(getWindow(area), e));
		}));

		return area;
	}

	private removeFooterHeaderArea(header: boolean): void {
		this.headerFooterCompositeBarContainer = undefined;
		this.headerFooterCompositeBarDispoables.clear();
		if (header) {
			this.removeHeaderArea();
		} else {
			this.removeFooterArea();
		}
	}

	protected createCompositeBar(): PaneCompositeBar {
		return this.instantiationService.createInstance(PaneCompositeBar, this.location, this.getCompositeBarOptions(), this.partId, this);
	}

	protected override onTitleAreaUpdate(compositeId: string): void {
		// --- Start Positron ---
		// A view group shown in an editor tab does not write its title into this part.
		if (positronHostedViewGroups.isHosted(compositeId)) {
			return;
		}
		// --- End Positron ---
		super.onTitleAreaUpdate(compositeId);

		if (!this.pendingCompositeBarLayout.value) {
			this.pendingCompositeBarLayout.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => {
				this.pendingCompositeBarLayout.clear();
				this.layoutCompositeBar();
			});
		}
	}

	async openPaneComposite(id?: string, focus?: boolean): Promise<PaneComposite | undefined> {
		if (typeof id === 'string' && this.getPaneComposite(id)) {
			return this.doOpenPaneComposite(id, focus);
		}

		await this.extensionService.whenInstalledExtensionsRegistered();

		if (typeof id === 'string' && this.getPaneComposite(id)) {
			return this.doOpenPaneComposite(id, focus);
		}

		return undefined;
	}

	private async doOpenPaneComposite(id: string, focus?: boolean): Promise<PaneComposite | undefined> {
		if (this.blockOpening) {
			// Workaround against a potential race condition when calling
			// `setPartHidden` we may end up in `openPaneComposite` again.
			// But we still want to return the result of the original call,
			// so we return the promise of the original call.
			return this.blockOpening.p;
		}

		// --- Start Positron ---
		// A view group shown in an editor tab stays there. Opening it shows that tab and
		// leaves this part as it is, hidden or not.
		if (positronHostedViewGroups.isHosted(id)) {
			// Wait until the tab shows. A caller that asked for focus focuses a view next, and
			// the Terminal view, when focused while not visible, opens itself again without end.
			await positronHostedViewGroups.host?.reveal(id, !!focus);
			if (!positronHostedViewGroups.isHosted(id) || (focus && !positronHostedViewGroups.isVisible(id))) {
				return undefined;
			}
			return this.positronBuildViewGroup(id)?.composite;
		}
		// --- End Positron ---

		let blockOpening: DeferredPromise<PaneComposite | undefined> | undefined;
		if (!this.layoutService.isVisible(this.partId)) {
			try {
				blockOpening = this.blockOpening = new DeferredPromise<PaneComposite | undefined>();
				this.layoutService.setPartHidden(false, this.partId);
			} finally {
				this.blockOpening = undefined;
			}
		}

		// --- Start Positron ---
		// If we're opening a view in the panel and it is minimized, restore it.
		if (this.partId === Parts.PANEL_PART && this.layoutService.isRestored() && this.layoutService.isPanelMinimized()) {
			this.layoutService.restorePanel();
		}

		// The right column's tab groups show the view group.
		if (this.positronGrid) {
			const result = this.positronGrid.open(id, !!focus);
			blockOpening?.complete(result);
			return result;
		}
		// --- End Positron ---

		try {
			const result = this.openComposite(id, focus) as PaneComposite | undefined;
			blockOpening?.complete(result);

			return result;
		} catch (error) {
			blockOpening?.error(error);
			throw error;
		}
	}

	getPaneComposite(id: string): PaneCompositeDescriptor | undefined {
		return (this.registry as PaneCompositeRegistry).getPaneComposite(id);
	}

	getPaneComposites(): PaneCompositeDescriptor[] {
		return (this.registry as PaneCompositeRegistry).getPaneComposites()
			.sort((v1, v2) => {
				if (typeof v1.order !== 'number') {
					return 1;
				}

				if (typeof v2.order !== 'number') {
					return -1;
				}

				return v1.order - v2.order;
			});
	}

	getPinnedPaneCompositeIds(): string[] {
		return this.paneCompositeBar.value?.getPinnedPaneCompositeIds() ?? [];
	}

	getVisiblePaneCompositeIds(): string[] {
		return this.paneCompositeBar.value?.getVisiblePaneCompositeIds() ?? [];
	}

	getPaneCompositeIds(): string[] {
		return this.paneCompositeBar.value?.getPaneCompositeIds() ?? [];
	}

	getActivePaneComposite(): IPaneComposite | undefined {
		return <IPaneComposite>this.getActiveComposite();
	}

	getLastActivePaneCompositeId(): string {
		return this.getLastActiveCompositeId();
	}

	// --- Start Positron ---
	positronShowViewsList(focus: boolean): void {
		this.hideActiveComposite();
		if (focus) {
			this.positronFocusViewsList();
		}
	}

	/** Moves keyboard focus to the first row of the views list, when the part shows one. */
	positronFocusViewsList(): void {
		if (this.positronGrid ? this.positronGrid.isEmpty() : !this.getActiveComposite()) {
			this.positronViewsList?.focus();
		}
	}

	/**
	 * Moves keyboard focus into the right column's tab groups: the group the user focused
	 * last, or the views list when no group has a tab.
	 * @returns False if the part has no tab groups.
	 */
	positronFocusGroups(): boolean {
		if (!this.positronGrid) {
			return false;
		}
		if (this.positronGrid.isEmpty()) {
			this.positronViewsList?.focus();
		} else {
			this.positronGrid.focus();
		}
		return true;
	}

	/** The view groups the right column's tab groups show, one per group. Undefined without groups. */
	positronShownViewGroupIds(): string[] | undefined {
		return this.positronGrid?.shownViewGroupIds();
	}

	/**
	 * Moves the shown tab of the last focused group into a new group below it or to its right.
	 * @returns Whether a new group was made.
	 */
	positronSplitGroup(direction: 'down' | 'right'): boolean {
		return this.positronGrid?.split(direction) ?? false;
	}

	private positronWatchCompositeBar(): void {
		const grid = this.positronGrid;
		const compositeBar = PaneCompositeBar.compositeBarByPart.get(this.partId);
		if (!grid || !compositeBar) {
			return;
		}
		this.positronGridBarListener.value = compositeBar.onDidChange(() => grid.sync(this.getPinnedPaneCompositeIds()));
		grid.redrawTabs();
	}

	private positronCreateGrid(contentArea: HTMLElement): void {
		const partId = this.partId;
		const grid = this.positronGrid = this._register(this.instantiationService.createInstance(PositronRightColumnGrid, {
			build: id => this.positronBuildViewGroup(id),
			getName: id => this.getPaneComposite(id)?.name ?? id,
			getIcon: id => {
				const container = this.viewDescriptorService.getViewContainerById(id);
				return container ? this.viewDescriptorService.getViewContainerModel(container).icon : undefined;
			},
			isPartVisible: () => this.layoutService.isVisible(partId),
			pin: id => { PaneCompositeBar.compositeBarByPart.get(partId)?.pin(id); },
			unpin: id => { PaneCompositeBar.compositeBarByPart.get(partId)?.positronCloseTab(id, 'keep'); },
			isRegistered: id => !!this.getPaneComposite(id),
			showLabels: () => !this.getCompositeBarOptions().icon,
			isRemovedPermanently: id => this.viewDescriptorService.isViewContainerRemovedPermanently(id),
			openViewMenuActions: () => positronOpenViewMenuActions(this.positronViewsList?.rows() ?? [], this.getPinnedPaneCompositeIds(), id => this.openPaneComposite(id, true)),
			tabMenuActions: id => this.getCompositeBarOptions().transformContextMenuActionsForComposite?.([], id) ?? [],
			emptyContent: () => this.emptyPaneMessageElement,
			focusEmptyContent: () => this.positronViewsList?.focus(),
		}));
		this.element.classList.add('positron-has-rc-groups');
		contentArea.appendChild(grid.element);
		this._register(grid.onDidChangeEmpty(() => this.layoutEmptyMessage()));
		this._register(this.onDidVisibilityChange(visible => grid.setVisible(visible)));

		// The groups follow the saved list of open tabs, which changes when a view group goes
		// away and when another window opens or closes a tab.
		const sync = () => grid.sync(this.getPinnedPaneCompositeIds());
		this.positronWatchCompositeBar();
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, this.getCompositeBarOptions().pinnedViewContainersKey, this._store)(() => sync()));
		this._register(this.extensionService.onDidRegisterExtensions(sync));
		sync();
	}
	// --- End Positron ---

	hideActivePaneComposite(): void {
		if (this.layoutService.isVisible(this.partId)) {
			this.layoutService.setPartHidden(true, this.partId);
		}

		this.hideActiveComposite();
	}

	protected focusCompositeBar(): void {
		this.paneCompositeBar.value?.focus();
	}

	override layout(width: number, height: number, top: number, left: number): void {
		if (!this.layoutService.isVisible(this.partId)) {
			return;
		}

		// Remember the dimension as provided by the grid (before the floating inset is
		// applied) so relayouts triggered by internal changes (title/header/footer) feed
		// back this original dimension instead of a repeatedly shrunk one.
		this.floatingLayoutDimension = new Dimension(width, height);

		// When the floating panels experiment is enabled, shrink the content to
		// leave room for the card margin and border applied via CSS on the part.
		const floatingInset = this.getFloatingInset();
		this.element.style.height = this.layoutService.isFloatingPanelsEnabled()
			? `calc(100% - ${floatingInset.verticalMargin}px)`
			: '';
		if (floatingInset.width > 0 || floatingInset.height > 0) {
			width = Math.max(0, width - floatingInset.width);
			height = Math.max(0, height - floatingInset.height);
		}

		this.contentDimension = new Dimension(width, height);

		// Reflect which cluster edges this part is the outermost floating card on so the
		// matching outer gutter and corner radius can be applied in CSS (kept in sync with
		// `getFloatingInset`).
		const outerGutter = this.getFloatingOuterGutterEdges();
		const verticalOuterEdges = getFloatingPaneCompositeVerticalOuterEdges(this.layoutService, this.partId, getWindow(this.element));
		this.element.classList.toggle('floating-part-outer-left', outerGutter.left);
		this.element.classList.toggle('floating-part-outer-right', outerGutter.right);
		this.element.classList.toggle('floating-part-outer-top', verticalOuterEdges.top);
		this.element.classList.toggle('floating-part-outer-bottom', verticalOuterEdges.bottom);

		// Mirror the panel's outer-edge state onto the workbench container so the
		// horizontal grid sash highlight can match the panel card's outer
		// gutter by selecting a direct class, rather than a `:has()` query on the
		// workbench root (which would force selector invalidation across the whole
		// workbench on every DOM change). Updated here in lockstep with the part-level
		// classes above, so the timing is identical.
		if (this.partId === Parts.PANEL_PART) {
			const workbenchContainer = this.layoutService.getContainer(getWindow(this.element));
			workbenchContainer.classList.toggle('floating-panel-outer-left', outerGutter.left);
			workbenchContainer.classList.toggle('floating-panel-outer-right', outerGutter.right);
		}

		// Layout contents
		super.layout(this.contentDimension.width, this.contentDimension.height, top, left);
		// --- Start Positron ---
		if (this.positronGrid) {
			const contentSize = this.layoutContents(this.contentDimension.width, this.contentDimension.height).contentSize;
			this.positronGrid.layout(contentSize.width, contentSize.height);
		}
		// --- End Positron ---

		// Layout composite bar
		this.layoutCompositeBar();

		// Add empty pane message
		this.layoutEmptyMessage();
	}

	/**
	 * The horizontal cluster edges on which this part is the outermost floating card and
	 * therefore adopts the density-specific outer gutter. Applies
	 * to the primary side bar, the secondary side bar and the panel; a horizontal panel
	 * can own both edges at once.
	 */
	private getFloatingOuterGutterEdges(): { left: boolean; right: boolean } {
		return getFloatingOuterGutterEdges(this.layoutService, this.partId);
	}

	protected override getRelayoutDimension(): Dimension | undefined {
		return this.floatingLayoutDimension ?? super.getRelayoutDimension();
	}

	protected getFloatingBorderWidth(): number {
		return computeScreenAwareSize(getWindow(this.element), 1);
	}

	/**
	 * Amount (in pixels) to subtract from each axis when the floating panels
	 * experiment is enabled: a margin on each side plus a 1px border on each side
	 * (the border is drawn inside the box, as `.monaco-workbench .part` is
	 * `box-sizing: border-box` in `part.css`). On each cluster edge this part is the outermost
	 * floating card on (see {@link getFloatingOuterGutterEdges}) it gets the outer
	 * margin, so its width inset is larger on that side.
	 */
	private getFloatingInset(): { width: number; height: number; verticalMargin: number } {
		if (!this.layoutService.isFloatingPanelsEnabled()) {
			return { width: 0, height: 0, verticalMargin: 0 };
		}

		const borderTotal = this.getFloatingBorderWidth() * 2;
		const { top, bottom } = getFloatingPaneCompositeVerticalMargins(this.layoutService, this.partId, getWindow(this.element));
		const { left, right } = getFloatingPaneCompositeHorizontalMargins(this.layoutService, this.partId);
		return {
			width: left + right + borderTotal,
			height: top + bottom + borderTotal,
			verticalMargin: top + bottom
		};
	}

	private layoutCompositeBar(): void {
		this.pendingCompositeBarLayout.clear();

		if (this.contentDimension && this.dimension && this.paneCompositeBar.value) {
			const padding = this.compositeBarPosition === CompositeBarPosition.TITLE ? 16 : 8;
			const borderWidth = this.partId === Parts.PANEL_PART ? 0 : 1;
			let availableWidth = this.contentDimension.width - padding - borderWidth;
			// --- Start Positron ---
			// The Open View button takes its width from the tab row.
			// availableWidth = Math.max(AbstractPaneCompositePart.MIN_COMPOSITE_BAR_WIDTH, availableWidth - this.getToolbarWidth());
			availableWidth = Math.max(AbstractPaneCompositePart.MIN_COMPOSITE_BAR_WIDTH, availableWidth - this.getToolbarWidth() - (this.positronOpenViewButton.value ? POSITRON_OPEN_VIEW_BUTTON_WIDTH : 0));
			// --- End Positron ---
			this.paneCompositeBar.value.layout(availableWidth, this.dimension.height);
		}
	}

	private layoutEmptyMessage(): void {
		// --- Start Positron ---
		// With tab groups, the views list shows when no group has a tab.
		// const visible = !this.getActiveComposite();
		const visible = this.positronGrid ? this.positronGrid.isEmpty() : !this.getActiveComposite();
		// --- End Positron ---
		this.element.classList.toggle('empty', visible);
		// --- Start Positron ---
		// The views list follows the tab order, which can change while the list is hidden.
		if (visible) {
			this.positronViewsList?.render();
		}
		// --- End Positron ---
		if (visible) {
			this.titleLabel?.updateTitle('', '');
		}
	}

	protected getToolbarWidth(): number {
		if (!this.toolBar || this.compositeBarPosition !== CompositeBarPosition.TITLE) {
			return 0;
		}

		const activePane = this.getActivePaneComposite();
		if (!activePane) {
			return 0;
		}

		// Each toolbar item has 4px margin
		const toolBarWidth = this.toolBar.getItemsWidth() + this.toolBar.getItemsLength() * 4;
		const globalToolBarWidth = this.globalToolBar ? this.globalToolBar.getItemsWidth() + this.globalToolBar.getItemsLength() * 4 : 0;
		return toolBarWidth + globalToolBarWidth + 8; // 8px padding left
	}

	private onTitleAreaContextMenu(event: StandardMouseEvent): void {
		if (this.shouldShowCompositeBar() && this.getCompositeBarPosition() === CompositeBarPosition.TITLE) {
			return this.onCompositeBarContextMenu(event);
		} else {
			const activePaneComposite = this.getActivePaneComposite() as PaneComposite;
			const activePaneCompositeActions = activePaneComposite ? activePaneComposite.getContextMenuActions() : [];
			if (activePaneCompositeActions.length) {
				this.contextMenuService.showContextMenu({
					getAnchor: () => event,
					getActions: () => activePaneCompositeActions,
					getActionViewItem: (action, options) => this.actionViewItemProvider(action, options),
					actionRunner: activePaneComposite.getActionRunner(),
					skipTelemetry: true
				});
			}
		}
	}

	private onCompositeBarAreaContextMenu(event: StandardMouseEvent): void {
		return this.onCompositeBarContextMenu(event);
	}

	private onCompositeBarContextMenu(event: StandardMouseEvent): void {
		if (this.paneCompositeBar.value) {
			const actions: IAction[] = [...this.paneCompositeBar.value.getContextMenuActions()];
			if (actions.length) {
				this.contextMenuService.showContextMenu({
					getAnchor: () => event,
					getActions: () => actions,
					skipTelemetry: true
				});
			}
		}
	}

	protected getViewsSubmenuAction(): SubmenuAction | undefined {
		const viewPaneContainer = (this.getActivePaneComposite() as PaneComposite)?.getViewPaneContainer();
		if (viewPaneContainer) {
			const disposables = new DisposableStore();
			const scopedContextKeyService = disposables.add(this.contextKeyService.createScoped(this.element));
			scopedContextKeyService.createKey('viewContainer', viewPaneContainer.viewContainer.id);
			const menu = this.menuService.getMenuActions(ViewsSubMenu, scopedContextKeyService, { shouldForwardArgs: true, renderShortTitle: true });
			const viewsActions = getActionBarActions(menu, () => true).primary;
			disposables.dispose();
			return viewsActions.length > 1 && viewsActions.some(a => a.enabled) ? new SubmenuAction('views', localize('views', "Views"), viewsActions) : undefined;
		}
		return undefined;
	}

	protected abstract shouldShowCompositeBar(): boolean;
	protected abstract getCompositeBarOptions(): IPaneCompositeBarOptions;
	protected abstract getCompositeBarPosition(): CompositeBarPosition;
}
