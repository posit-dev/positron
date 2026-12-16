/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISidebar.css';
import { $, append, isHTMLElement } from '../../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../../base/browser/positronReactRenderer.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { isAIEnabled, isDataConnectionsEnabled, REMOTE_CONTAINER_ID, SetupRowDefinition, visibleSetupRows } from '../../../../services/positronNewUI/common/newUISetup.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { showCustomContextMenu } from '../../../positronComponents/customContextMenu/customContextMenu.js';
import { CustomContextMenuItem } from '../../../positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../../positronComponents/customContextMenu/customContextMenuSeparator.js';
import { FOOTER_ROW_HEIGHT, NewUIFooterRow } from './newUIFooterRow.js';
import { RowMenuItem, NewUISessionList } from './newUISessionList.js';
import { showSetupMenu } from './newUISetupMenu.js';
import { NewUISidebarTop, SIDEBAR_TOP_HEIGHT } from './newUISidebarTop.js';

/** The command the Command Palette button runs. */
const SHOW_COMMANDS_COMMAND_ID = 'workbench.action.showCommands';

/** The class the side bar gets while the New UI is on. The CSS hangs off it. */
export const NEW_UI_SIDEBAR_CLASS = 'positron-new-ui';

/**
 * The left column while the New UI is on. The header holds the Command
 * Palette row. The content area holds the folder list, with each folder's
 * sessions. The footer is one row: Setup, the app menu, Manage, and Accounts.
 *
 * Heights are fixed, never measured from the DOM. The side bar reads them on
 * every layout, and a DOM read there would make the browser lay out the
 * whole page again.
 */
export class NewUISidebarAreas extends Disposable {

	/** The element that goes in the side bar's header area. */
	readonly header: HTMLElement = $('.positron-new-ui-header');

	/** The element that goes in the side bar's footer area. */
	readonly footer: HTMLElement = $('.positron-new-ui-footer');

	readonly headerHeight = SIDEBAR_TOP_HEIGHT;

	readonly footerHeight = FOOTER_ROW_HEIGHT;

	private readonly _topRenderer: PositronReactRenderer;

	/** The folder list in the content area. */
	readonly sessionList: NewUISessionList;

	/** Read once: the Data Connections feature itself needs a reload to change. */
	private readonly _dataConnectionsEnabled: boolean;

	/**
	 * @param contentArea The side bar's content element. The folder list goes in it.
	 */
	constructor(
		contentArea: HTMLElement,
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IViewsService private readonly _viewsService: IViewsService,
	) {
		super();

		// The Command Palette row.
		const topContainer = append(this.header, $('.positron-new-ui-sidebar-top-container'));
		this._topRenderer = this._register(new PositronReactRenderer(topContainer));
		this._register(this._keybindingService.onDidUpdateKeybindings(() => this.renderTop()));
		this.renderTop();

		// The folder list.
		this.sessionList = this._register(instantiationService.createInstance(
			NewUISessionList,
			contentArea,
			(anchor: HTMLElement | { x: number; y: number }, items: readonly RowMenuItem[], onClose: () => void) => {
				showCustomContextMenu({
					anchorElement: isHTMLElement(anchor) ? anchor : contentArea,
					anchorPoint: isHTMLElement(anchor) ? undefined : { clientX: anchor.x, clientY: anchor.y },
					popupPosition: 'auto',
					popupAlignment: 'auto',
					entries: items.flatMap(item => [
						...(item.separatorBefore ? [new CustomContextMenuSeparator()] : []),
						new CustomContextMenuItem({ label: item.label, disabled: item.disabled, destructive: item.destructive, onSelected: () => item.run() }),
					]),
					onClose,
				});
			},
		));

		// The footer row: Setup, the app menu, Manage, and Accounts.
		this._dataConnectionsEnabled = isDataConnectionsEnabled(this._configurationService);
		const footerRow = this._register(instantiationService.createInstance(
			NewUIFooterRow,
			(anchor: HTMLElement, onClose: () => void) => showSetupMenu(anchor, this.setupRows, row => this.openSetupRow(row), onClose),
		));
		this.footer.appendChild(footerRow.element);
		this.header.style.height = `${this.headerHeight}px`;
		this.footer.style.height = `${this.footerHeight}px`;
	}

	/** Sizes the folder list to the side bar's content area. */
	layoutContent(height: number, width: number): void {
		this.sessionList.layout(height, width);
	}

	/** Moves keyboard focus into the folder list. */
	focus(): void {
		this.sessionList.focus();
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
	 * Opens a Setup row's view group and focuses it, wherever the New UI shows
	 * it, or runs the row's command. A failure shows an error, and focus stays
	 * on the Setup button.
	 */
	private async openSetupRow(row: SetupRowDefinition): Promise<void> {
		if (row.containerId === undefined) {
			await this.runCommand(row.commandId);
			return;
		}
		try {
			const opened = await this._viewsService.openViewContainer(row.containerId, true);
			if (!opened) {
				this._logService.warn(`New UI: could not open the view group ${row.containerId}`);
			}
		} catch (error) {
			this._notificationService.error(error);
		}
	}
}
