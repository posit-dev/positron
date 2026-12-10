/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISidebar.css';
import { $, append } from '../../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../../base/browser/positronReactRenderer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { AI_ENABLED_KEY, isAIEnabled, isDataConnectionsEnabled, SETUP_COLLAPSED_STORAGE_KEY, SetupRowDefinition, visibleSetupRows } from '../../../../services/positronNewUI/common/newUISetup.js';
import { REMOTE_CONTAINER_ID, viewRowContainerIds, temporaryRowContainerId } from '../../../../services/positronNewUI/common/newUIViewRows.js';
import { IPaneCompositePart } from '../../paneCompositePart.js';
import { FOOTER_ROW_HEIGHT, NewUIFooterRow } from './newUIFooterRow.js';
import { showMoreMenu } from './newUIMoreButton.js';
import { NewUISetupList, setupListHeight } from './newUISetupList.js';
import { NewUISidebarTop, SIDEBAR_TOP_HEIGHT } from './newUISidebarTop.js';
import { NEW_UI_CONTENT_ID, NewUIViewList, NewUIViewRow, viewListHeight, viewRowElementId } from './newUIViewList.js';

/** The command the Command Palette button runs. */
const SHOW_COMMANDS_COMMAND_ID = 'workbench.action.showCommands';

/** How much the folder name and the button pull the view list up, in pixels. Keep in sync with newUISidebarTop.css. */
const VIEW_LIST_TOP_OVERLAP = 4;

/** The class the side bar gets while the New UI is on. The CSS hangs off it. */
export const NEW_UI_SIDEBAR_CLASS = 'positron-new-ui';

/** What the areas need from the side bar part. */
export type NewUISidebarPart = Pick<IPaneCompositePart, 'onDidPaneCompositeOpen' | 'onDidPaneCompositeClose' | 'getActivePaneComposite' | 'openPaneComposite'>;

/**
 * The header and footer of the left column while the New UI is on. The
 * header holds the folder name, the Command Palette button, the view rows,
 * and More. The footer holds Setup above the app
 * menu, Manage, and Accounts row.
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
	private readonly _setupRenderer: PositronReactRenderer;

	/** Read once: the Data Connections feature itself needs a reload to change. */
	private readonly _dataConnectionsEnabled: boolean;

	/** Listens to the Remote Explorer view group's views, while the group exists. */
	private readonly _remoteViewsListener = this._register(new MutableDisposable());

	/** The row that is the Tab stop: the selected row, or Files when none is selected. */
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
		@IContextMenuService private readonly _contextMenuService: IContextMenuService,
		@IEditorService private readonly _editorService: IEditorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@ILabelService private readonly _labelService: ILabelService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) {
		super();

		// The folder name and the Command Palette button.
		const topContainer = append(this.header, $('.positron-new-ui-sidebar-top-container'));
		this._topRenderer = this._register(new PositronReactRenderer(topContainer));
		this._register(Event.any<unknown>(
			this._workspaceContextService.onDidChangeWorkbenchState,
			this._workspaceContextService.onDidChangeWorkspaceFolders,
			this._workspaceContextService.onDidChangeWorkspaceName,
		)(() => this.renderTop()));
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

		// Setup, above the app menu, Manage, and Accounts row.
		this._dataConnectionsEnabled = isDataConnectionsEnabled(this._configurationService);
		const setupContainer = append(this.footer, $('.positron-new-ui-setup-container'));
		this._setupRenderer = this._register(new PositronReactRenderer(setupContainer));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_ENABLED_KEY)) {
				this.updateSetup();
			}
		}));
		this._register(this._editorService.onDidActiveEditorChange(() => this.renderSetup()));
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, SETUP_COLLAPSED_STORAGE_KEY, this._store)(() => this.updateSetup()));
		this._register(this._viewDescriptorService.onDidChangeViewContainers(() => {
			this.listenToRemoteViews();
			this.updateSetup();
		}));
		this.listenToRemoteViews();

		// The app menu, Manage, and Accounts row, at the bottom of the footer.
		const footerRow = this._register(instantiationService.createInstance(NewUIFooterRow));
		this.footer.appendChild(footerRow.element);

		if (this._contentArea) {
			this._contentArea.id = NEW_UI_CONTENT_ID;
			this._contentArea.setAttribute('role', 'tabpanel');
		}

		this.renderTop();
		this.renderViewList();
		this.renderSetup();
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
		const workspace = this._workspaceContextService.getWorkspace();
		const folderName = this._workspaceContextService.getWorkbenchState() === WorkbenchState.EMPTY
			? undefined
			: this._labelService.getWorkspaceLabel(workspace);
		this._topRenderer.render(
			<NewUISidebarTop
				folderName={folderName}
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

	private renderViewList(): void {
		const activeContainerId = this.activeContainerId;
		const temporaryId = temporaryRowContainerId(activeContainerId);
		const rows: NewUIViewRow[] = viewRowContainerIds(activeContainerId).map(containerId => {
			const container = this._viewDescriptorService.getViewContainerById(containerId);
			const model = container ? this._viewDescriptorService.getViewContainerModel(container) : undefined;
			return {
				containerId,
				title: model?.title ?? containerId,
				icon: model?.icon,
				temporary: containerId === temporaryId,
				shortcut: this._keybindingService.lookupKeybinding(container?.openCommandActionDescriptor?.id ?? containerId)?.getLabel() ?? undefined,
			};
		});

		this._viewListRenderer.render(
			<NewUIViewList
				activeContainerId={activeContainerId}
				rows={rows}
				onOpenMore={anchor => showMoreMenu(anchor, this._contextMenuService, this._viewDescriptorService, id => this.openContainer(id, true))}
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

	/**
	 * Opens a view group in the side bar. A row click on a group that is not
	 * open keeps focus on the row. A click on the selected row, or a pick from
	 * More, focuses the view.
	 */
	private async openContainer(containerId: string, focus: boolean): Promise<void> {
		const opened = await this._part.openPaneComposite(containerId, focus);
		if (!opened) {
			this._logService.warn(`New UI: could not open the view group ${containerId}`);
		}
	}

	private get setupCollapsed(): boolean {
		return this._storageService.getBoolean(SETUP_COLLAPSED_STORAGE_KEY, StorageScope.PROFILE, false);
	}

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

	/** Follows the Remote Explorer group's views, so its Setup row shows only while it has some. */
	private listenToRemoteViews(): void {
		const container = this._viewDescriptorService.getViewContainerById(REMOTE_CONTAINER_ID);
		this._remoteViewsListener.value = container
			? this._viewDescriptorService.getViewContainerModel(container).onDidChangeActiveViewDescriptors(() => this.updateSetup())
			: undefined;
	}

	/** Draws Setup again and works out the new heights, after a row or the fold changed. */
	private updateSetup(): void {
		this.renderSetup();
		this.updateHeights(true);
	}

	private renderSetup(): void {
		const activeTypeId = this._editorService.activeEditor?.typeId;
		const rows = this.setupRows;
		const selectedRowId = rows.find(row => row.pageTypeId !== undefined && row.pageTypeId === activeTypeId)?.id;
		this._setupRenderer.render(
			<NewUISetupList
				collapsed={this.setupCollapsed}
				rows={rows}
				selectedRowId={selectedRowId}
				onOpenRow={row => this.openSetupRow(row)}
				onToggleCollapsed={() => this._storageService.store(SETUP_COLLAPSED_STORAGE_KEY, !this.setupCollapsed, StorageScope.PROFILE, StorageTarget.USER)}
			/>
		);
	}

	/**
	 * Opens a Setup row's view group and focuses it, or runs the row's command.
	 * A failed command shows an error, and focus stays on the row.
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
		const headerHeight = SIDEBAR_TOP_HEIGHT - VIEW_LIST_TOP_OVERLAP + viewListHeight(viewRowContainerIds(this.activeContainerId).length);
		const footerHeight = setupListHeight(this.setupRows.length, this.setupCollapsed) + FOOTER_ROW_HEIGHT;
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
