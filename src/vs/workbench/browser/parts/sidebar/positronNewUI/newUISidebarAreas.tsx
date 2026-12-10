/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISidebar.css';
import { $, append } from '../../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../../base/browser/positronReactRenderer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { isAIEnabled, isDataConnectionsEnabled, SetupRowDefinition, visibleSetupRows } from '../../../../services/positronNewUI/common/newUISetup.js';
import { HIDDEN_CORE_ROWS_STORAGE_KEY, moreMenuGroups, otherViewGroupIds, parseStoredRowIds, PINNED_ROWS_STORAGE_KEY, REMOTE_CONTAINER_ID, SidebarRowChoices, sidebarRows, SidebarRows, SidebarViewGroup, TOP_ROW_CONTAINER_IDS, withRowShown } from '../../../../services/positronNewUI/common/newUIViewRows.js';
import { IPaneCompositePart } from '../../paneCompositePart.js';
import { FOOTER_ROW_HEIGHT, NewUIFooterRow } from './newUIFooterRow.js';
import { EditSidebarItem, showEditSidebar } from './newUIEditSidebar.js';
import { moreMenuEntries, showMoreMenu, ViewGroupLabel } from './newUIMoreButton.js';
import { showSetupMenu } from './newUISetupMenu.js';
import { NewUISidebarTop, SIDEBAR_TOP_HEIGHT } from './newUISidebarTop.js';
import { NEW_UI_CONTENT_ID, NewUIViewList, NewUIViewRow, viewListHeight, viewRowElementId } from './newUIViewList.js';

/** The command the Command Palette button runs. */
const SHOW_COMMANDS_COMMAND_ID = 'workbench.action.showCommands';

/** How much the Command Palette row pulls the view list up, in pixels. Keep in sync with newUISidebarTop.css. */
const VIEW_LIST_TOP_OVERLAP = 4;

/** The class the side bar gets while the New UI is on. The CSS hangs off it. */
export const NEW_UI_SIDEBAR_CLASS = 'positron-new-ui';

/** What the areas need from the side bar part. */
export type NewUISidebarPart = Pick<IPaneCompositePart, 'onDidPaneCompositeOpen' | 'onDidPaneCompositeClose' | 'getActivePaneComposite' | 'openPaneComposite' | 'positronShowViewsList'>;

/**
 * The header and footer of the left column while the New UI is on. The
 * header holds the Command Palette row, the view rows, and More. The footer
 * is one row: Setup, the app menu, Manage, and Accounts.
 *
 * Heights come from row counts and fixed row heights, never from measuring
 * the DOM. The side bar reads them on every layout, and a DOM read there
 * would make the browser lay out the whole page again.
 */
export class NewUISidebarAreas extends Disposable {

	/** The element that goes in the side bar's header area. */
	readonly header: HTMLElement = $('.positron-new-ui-header');

	/** The element that goes in the side bar's footer area. */
	readonly footer: HTMLElement = $('.positron-new-ui-footer');

	private _headerHeight = 0;
	private _footerHeight = 0;

	private readonly _topRenderer: PositronReactRenderer;
	private readonly _viewListRenderer: PositronReactRenderer;

	/** Read once: the Data Connections feature itself needs a reload to change. */
	private readonly _dataConnectionsEnabled: boolean;

	/** Listens to the view count of each side bar view group. A group with no views has no row. */
	private readonly _viewCountListeners = this._register(new DisposableStore());

	/** The row that is the Tab stop: the selected row, else the first row, else More. */
	private _tabStopRow: HTMLElement | null = null;

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	/** Fires when the header or footer height changes. The side bar lays out again. */
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	/**
	 * @param contentArea The side bar's content element. While the New UI is
	 * on, it is the panel the view rows control.
	 * @param _part The side bar part, which opens view groups and says which is active.
	 */
	constructor(
		private readonly _contentArea: HTMLElement | undefined,
		private readonly _part: NewUISidebarPart,
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
	) {
		super();

		// The Command Palette row.
		const topContainer = append(this.header, $('.positron-new-ui-sidebar-top-container'));
		this._topRenderer = this._register(new PositronReactRenderer(topContainer));
		this._register(this._keybindingService.onDidUpdateKeybindings(() => {
			this.renderTop();
			this.renderViewList();
		}));

		// The view rows and More.
		const viewListContainer = append(this.header, $('.positron-new-ui-view-list-container'));
		this._viewListRenderer = this._register(new PositronReactRenderer(viewListContainer));
		this._register(Event.any(
			this._part.onDidPaneCompositeOpen,
			this._part.onDidPaneCompositeClose,
			this._viewDescriptorService.onDidChangeViewContainers,
		)(() => this.update()));
		this._register(this._viewDescriptorService.onDidChangeViewContainers(() => this.listenToViewCounts()));
		this.listenToViewCounts();

		// Edit Sidebar writes these keys. Another window of the same profile can write them too.
		const rowChoicesChanged = this._register(new DisposableStore());
		this._register(Event.any(
			this._storageService.onDidChangeValue(StorageScope.PROFILE, HIDDEN_CORE_ROWS_STORAGE_KEY, rowChoicesChanged),
			this._storageService.onDidChangeValue(StorageScope.PROFILE, PINNED_ROWS_STORAGE_KEY, rowChoicesChanged),
		)(() => this.update()));

		// The footer row: Setup, the app menu, Manage, and Accounts.
		this._dataConnectionsEnabled = isDataConnectionsEnabled(this._configurationService);
		const footerRow = this._register(instantiationService.createInstance(
			NewUIFooterRow,
			(anchor: HTMLElement, onClose: () => void) => showSetupMenu(anchor, this.setupRows, row => this.openSetupRow(row), onClose),
		));
		this.footer.appendChild(footerRow.element);

		if (this._contentArea) {
			this._contentArea.id = NEW_UI_CONTENT_ID;
			this._contentArea.setAttribute('role', 'tabpanel');
		}

		this.renderTop();
		this.renderViewList();
		this.updateHeights(false);
	}

	get headerHeight(): number {
		return this._headerHeight;
	}

	get footerHeight(): number {
		return this._footerHeight;
	}

	/** Moves focus to the selected row, or the first row when none is selected. */
	focusSelectedRow(): void {
		this._tabStopRow?.focus();
	}

	private get activeContainerId(): string | undefined {
		return this._part.getActivePaneComposite()?.getId();
	}

	/** Draws the rows again and works out the new heights, after the active view group changed. */
	private update(): void {
		this.renderViewList();
		this.updateHeights(true);
	}

	private renderTop(): void {
		this._topRenderer.render(
			<NewUISidebarTop
				shortcut={this._keybindingService.lookupKeybinding(SHOW_COMMANDS_COMMAND_ID)?.getLabel() ?? undefined}
				onOpenCommandPalette={() => this.runCommand(SHOW_COMMANDS_COMMAND_ID)}
			/>
		);
	}

	/** Runs a command. A failed command shows an error, and focus stays where it was. */
	private async runCommand(commandId: string): Promise<void> {
		try {
			await this._commandService.executeCommand(commandId);
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	/** The user's Edit Sidebar choices. */
	private get rowChoices(): SidebarRowChoices {
		return {
			hiddenCoreIds: parseStoredRowIds(this._storageService.get(HIDDEN_CORE_ROWS_STORAGE_KEY, StorageScope.PROFILE)),
			pinnedIds: parseStoredRowIds(this._storageService.get(PINNED_ROWS_STORAGE_KEY, StorageScope.PROFILE)),
		};
	}

	/** The side bar's view groups, and whether each has views to show. */
	private get viewGroups(): SidebarViewGroup[] {
		return this._viewDescriptorService.getViewContainersByLocation(ViewContainerLocation.Sidebar).map(container => ({
			id: container.id,
			hasViews: this._viewDescriptorService.getViewContainerModel(container).activeViewDescriptors.length > 0,
		}));
	}

	/** The rows of the card above More. */
	private get rows(): SidebarRows {
		return sidebarRows(this.activeContainerId, this.rowChoices, this.viewGroups);
	}

	/** Draws the rows again when a view group gains its first view or loses its last one. */
	private listenToViewCounts(): void {
		this._viewCountListeners.clear();
		for (const container of this._viewDescriptorService.getViewContainersByLocation(ViewContainerLocation.Sidebar)) {
			this._viewCountListeners.add(this._viewDescriptorService.getViewContainerModel(container).onDidChangeActiveViewDescriptors(() => this.update()));
		}
	}

	/** The title, icon and open command of a view group. */
	private viewGroupLabel(containerId: string): ViewGroupLabel {
		const container = this._viewDescriptorService.getViewContainerById(containerId);
		const model = container ? this._viewDescriptorService.getViewContainerModel(container) : undefined;
		return { title: model?.title ?? containerId, icon: model?.icon, openCommandId: container?.openCommandActionDescriptor?.id };
	}

	private renderViewList(): void {
		const activeContainerId = this.activeContainerId;
		const { core, pinned, temporary } = this.rows;
		const row = (containerId: string, kind: 'core' | 'pinned' | 'temporary'): NewUIViewRow => {
			const { title, icon, openCommandId } = this.viewGroupLabel(containerId);
			return {
				containerId,
				title,
				icon,
				temporary: kind === 'temporary',
				pinned: kind === 'pinned',
				shortcut: this._keybindingService.lookupKeybinding(openCommandId ?? containerId)?.getLabel() ?? undefined,
			};
		};
		const rows: NewUIViewRow[] = [
			...core.map(id => row(id, 'core')),
			...pinned.map(id => row(id, 'pinned')),
			...(temporary === undefined ? [] : [row(temporary, 'temporary')]),
		];

		this._viewListRenderer.render(
			<NewUIViewList
				activeContainerId={activeContainerId}
				rows={rows}
				onOpenMore={anchor => this.showMore(anchor)}
				onOpenRow={(containerId, selected) => this.openContainer(containerId, selected)}
				onTabStopRow={element => this._tabStopRow = element}
			/>
		);

		// The content is the panel of the selected row. With no active group,
		// leave it unlabelled rather than point at nothing.
		if (this._contentArea) {
			const selected = rows.find(row => row.containerId === activeContainerId);
			if (selected) {
				this._contentArea.setAttribute('aria-labelledby', viewRowElementId(selected.containerId, selected.temporary));
			} else {
				this._contentArea.removeAttribute('aria-labelledby');
			}
		}
	}

	/** Opens the More menu beside the More row. */
	private showMore(anchor: HTMLElement): void {
		showMoreMenu(anchor, moreMenuEntries(
			moreMenuGroups(this.rowChoices, this.viewGroups),
			id => this.viewGroupLabel(id),
			id => this.openContainer(id, true),
			() => this.showEditSidebar(anchor),
		));
	}

	/** Opens Edit Sidebar beside the More row, with a checkbox for each view group that can have a row. */
	private showEditSidebar(anchor: HTMLElement): void {
		const { core, pinned } = this.rows;
		const item = (containerId: string, shown: boolean): EditSidebarItem => {
			const { title, icon } = this.viewGroupLabel(containerId);
			return { containerId, title, icon, shown };
		};
		showEditSidebar(anchor, {
			coreItems: TOP_ROW_CONTAINER_IDS.map(id => item(id, core.includes(id))),
			otherItems: otherViewGroupIds(this.viewGroups).map(id => item(id, pinned.includes(id))),
			onToggle: (containerId, shown) => this.setRowShown(containerId, shown),
		});
	}

	/**
	 * Gives a view group a row, or takes its row away. Taking the row of the
	 * open view group closes that view, and the side bar itself stays open.
	 */
	private setRowShown(containerId: string, shown: boolean): void {
		const choices = withRowShown(this.rowChoices, containerId, shown);
		this._storageService.store(HIDDEN_CORE_ROWS_STORAGE_KEY, JSON.stringify(choices.hiddenCoreIds), StorageScope.PROFILE, StorageTarget.USER);
		this._storageService.store(PINNED_ROWS_STORAGE_KEY, JSON.stringify(choices.pinnedIds), StorageScope.PROFILE, StorageTarget.USER);
		if (!shown && containerId === this.activeContainerId) {
			this._part.positronShowViewsList?.(false);
		}
		this.update();
	}

	/**
	 * Opens a view group in the side bar. A row click on a group that is not
	 * open keeps focus on the row. A click on the selected row, or a pick from
	 * More, focuses the view. A view group that fails to open shows an error.
	 */
	private async openContainer(containerId: string, focus: boolean): Promise<void> {
		try {
			const opened = await this._part.openPaneComposite(containerId, focus);
			if (!opened) {
				this._logService.warn(`New UI: could not open the view group ${containerId}`);
			}
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	/** The rows of the Setup menu. Read each time the menu opens, so the menu follows the features that are on. */
	private get setupRows(): readonly SetupRowDefinition[] {
		return visibleSetupRows({
			dataConnectionsEnabled: this._dataConnectionsEnabled,
			aiEnabled: isAIEnabled(this._configurationService),
			remoteExplorerHasViews: this.remoteExplorerHasViews(),
		});
	}

	/** Whether the Remote Explorer view group exists and has views to show. */
	private remoteExplorerHasViews(): boolean {
		const container = this._viewDescriptorService.getViewContainerById(REMOTE_CONTAINER_ID);
		return !!container && this._viewDescriptorService.getViewContainerModel(container).activeViewDescriptors.length > 0;
	}

	/**
	 * Opens a Setup row's view group and focuses it, or runs the row's command.
	 * A failed command shows an error, and focus stays on the Setup button.
	 */
	private async openSetupRow(row: SetupRowDefinition): Promise<void> {
		if (row.containerId !== undefined) {
			await this.openContainer(row.containerId, true);
			return;
		}
		await this.runCommand(row.commandId);
	}

	/** Works out the header and footer heights from their row counts. */
	private updateHeights(notify: boolean): void {
		const { core, pinned, temporary } = this.rows;
		const rowCount = core.length + pinned.length + (temporary === undefined ? 0 : 1);
		const headerHeight = SIDEBAR_TOP_HEIGHT - VIEW_LIST_TOP_OVERLAP + viewListHeight(rowCount, pinned.length > 0);
		const footerHeight = FOOTER_ROW_HEIGHT;
		if (headerHeight === this._headerHeight && footerHeight === this._footerHeight) {
			return;
		}
		this._headerHeight = headerHeight;
		this._footerHeight = footerHeight;
		this.header.style.height = `${headerHeight}px`;
		this.footer.style.height = `${footerHeight}px`;
		if (notify) {
			this._onDidChangeHeight.fire();
		}
	}
}
