/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './workModesSidebar.css';
import { $, append } from '../../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../../base/browser/positronReactRenderer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPositronWorkModeService } from '../../../../services/positronWorkModes/common/workModes.js';
import { AI_ENABLED_KEY, isAIEnabled, isDataConnectionsEnabled, SetupRowDefinition, SetupRowId, visibleSetupRows } from '../../../../services/positronWorkModes/common/workModesSetup.js';
import { WORK_MODES_CONTENT_ID, WorkModeList, workModeListHeight, workModeTabId } from './workModeList.js';
import { FOOTER_ROW_HEIGHT, WorkModesFooterRow } from './workModesFooterRow.js';
import { setupListHeight, WorkModesSetupList } from './workModesSetupList.js';
import { PositronWorkModesSidebarListFocusContext } from './workModesSidebarKeyboard.js';

/** The class the side bar gets while work modes are on. The CSS hangs off it. */
export const WORK_MODES_SIDEBAR_CLASS = 'positron-work-modes';

/**
 * The header and footer of the left column while work modes are on. The
 * header holds the mode list. The footer holds Setup above the Manage and
 * Accounts row.
 *
 * Heights come from row counts and fixed row heights, never from measuring
 * the DOM. The side bar reads them on every layout, and a DOM read there
 * would make the browser lay out the whole page again.
 */
export class WorkModesSidebarAreas extends Disposable {

	/** The element that goes in the side bar's header area. */
	readonly header: HTMLElement = $('.positron-work-modes-header');

	/** The element that goes in the side bar's footer area. */
	readonly footer: HTMLElement = $('.positron-work-modes-footer');

	private _headerHeight = 0;
	private _footerHeight = 0;

	/** Read once: the Data Connections feature itself needs a reload to change. */
	private readonly _dataConnectionsEnabled: boolean;

	private readonly _setupRenderer: PositronReactRenderer;

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	/** Fires when the header or footer height changes. The side bar lays out again. */
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	/**
	 * @param contentArea The side bar's content element. While work modes are
	 * on, it is the panel the mode list controls.
	 */
	constructor(
		contentArea: HTMLElement | undefined,
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IEditorService private readonly _editorService: IEditorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IPositronWorkModeService private readonly _workModeService: IPositronWorkModeService,
	) {
		super();

		// The mode list.
		const modeListContainer = append(this.header, $('.positron-work-mode-list-container'));
		const modeListContextKeyService = this._register(contextKeyService.createScoped(modeListContainer));
		PositronWorkModesSidebarListFocusContext.bindTo(modeListContextKeyService).set(true);
		this._register(new PositronReactRenderer(modeListContainer)).render(
			<WorkModeList workModeService={this._workModeService} />
		);

		// Setup, above the Manage and Accounts row.
		this._dataConnectionsEnabled = isDataConnectionsEnabled(this._configurationService);
		const setupContainer = append(this.footer, $('.positron-work-modes-setup-container'));
		const setupContextKeyService = this._register(contextKeyService.createScoped(setupContainer));
		PositronWorkModesSidebarListFocusContext.bindTo(setupContextKeyService).set(true);
		this._setupRenderer = this._register(new PositronReactRenderer(setupContainer));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_ENABLED_KEY)) {
				this.updateSetup();
			}
		}));
		this._register(this._editorService.onDidActiveEditorChange(() => this.renderSetup()));

		// The Manage and Accounts row, at the bottom of the footer.
		const footerRow = this._register(instantiationService.createInstance(WorkModesFooterRow));
		this.footer.appendChild(footerRow.element);

		// The content is the panel of the current mode's tab.
		if (contentArea) {
			contentArea.id = WORK_MODES_CONTENT_ID;
			contentArea.setAttribute('role', 'tabpanel');
			const labelContent = () => contentArea.setAttribute('aria-labelledby', workModeTabId(this._workModeService.current));
			labelContent();
			this._register(this._workModeService.onDidChangeMode(labelContent));
		}

		this.renderSetup();
		this.updateHeights(true);
	}

	get headerHeight(): number {
		return this._headerHeight;
	}

	get footerHeight(): number {
		return this._footerHeight;
	}

	private get setupRows(): readonly SetupRowDefinition[] {
		return visibleSetupRows({
			dataConnectionsEnabled: this._dataConnectionsEnabled,
			aiEnabled: isAIEnabled(this._configurationService),
		});
	}

	/** Draws Setup again and works out the new heights, after a row hid or showed. */
	private updateSetup(): void {
		this.renderSetup();
		this.updateHeights(true);
	}

	private renderSetup(): void {
		const activeTypeId = this._editorService.activeEditor?.typeId;
		const rows = this.setupRows;
		const selectedRowId: SetupRowId | undefined = rows.find(row => row.pageTypeId !== undefined && row.pageTypeId === activeTypeId)?.id;
		this._setupRenderer.render(
			<WorkModesSetupList
				rows={rows}
				selectedRowId={selectedRowId}
				onOpenRow={row => this.openSetupRow(row)}
			/>
		);
	}

	/** Runs a Setup row's command. A failure shows an error, and the row stays usable. */
	private async openSetupRow(row: SetupRowDefinition): Promise<void> {
		try {
			await this._commandService.executeCommand(row.commandId);
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	/** Works out the header and footer heights from their row counts. */
	private updateHeights(notify: boolean): void {
		const headerHeight = workModeListHeight(this._workModeService.modes.length);
		const footerHeight = setupListHeight(this.setupRows.length) + FOOTER_ROW_HEIGHT;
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
