/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './workModesSidebar.css';
import { $, append, isAncestorOfActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../../base/browser/positronReactRenderer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPositronWorkModeService } from '../../../../services/positronWorkModes/common/workModes.js';
import { AI_ENABLED_KEY, isAIEnabled, isDataConnectionsEnabled, SetupRowDefinition, SetupRowId, visibleSetupRows } from '../../../../services/positronWorkModes/common/workModesSetup.js';
import { WORK_MODES_CONTENT_ID, WorkModeList, workModeListHeight, workModeTabId } from './workModeList.js';
import { FOOTER_ROW_HEIGHT, WorkModesFooterRow } from './workModesFooterRow.js';
import { setupListHeight, WorkModesSetupList } from './workModesSetupList.js';
import { PositronWorkModesSidebarListFocusContext } from './workModesSidebarKeyboard.js';

/** The class the side bar gets while work modes are on. The CSS hangs off it. */
export const WORK_MODES_SIDEBAR_CLASS = 'positron-work-modes';

/** Whether the user collapsed Setup. Saved per profile. */
export const SETUP_COLLAPSED_STORAGE_KEY = 'positron.workModes.setupCollapsed';

/** Below this content height, Setup collapses on its own to give the content room. */
export const MIN_CONTENT_HEIGHT = 100;

/** The height of the side bar's title row, in pixels. */
const TITLE_HEIGHT = 35;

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

	/** Whether the user collapsed Setup. */
	private _userCollapsed: boolean;

	/** Whether Setup collapsed on its own because the window is short. */
	private _autoCollapsed = false;

	/**
	 * Whether the user expanded Setup while the window was too short for it.
	 * Setup then stays expanded until the window is tall enough again.
	 */
	private _userExpandedWhileShort = false;

	/** The side bar's height at its last layout. */
	private _partHeight: number | undefined;

	private readonly _setupContainer: HTMLElement;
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
		@IStorageService private readonly _storageService: IStorageService,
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
		this._userCollapsed = this.readUserCollapsed();
		this._setupContainer = append(this.footer, $('.positron-work-modes-setup-container'));
		const setupContextKeyService = this._register(contextKeyService.createScoped(this._setupContainer));
		PositronWorkModesSidebarListFocusContext.bindTo(setupContextKeyService).set(true);
		this._setupRenderer = this._register(new PositronReactRenderer(this._setupContainer));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_ENABLED_KEY)) {
				this.updateSetup();
			}
		}));
		this._register(this._editorService.onDidActiveEditorChange(() => this.renderSetup()));
		// A profile switch changes this value in place.
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, SETUP_COLLAPSED_STORAGE_KEY, this._store)(() => {
			this._userCollapsed = this.readUserCollapsed();
			this.updateSetup();
		}));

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

	/**
	 * Called by the side bar before it lays out, with its full height. Setup
	 * collapses on its own when it would leave the content less than 100px,
	 * and expands again when there is room, unless the user collapsed it.
	 * The side bar lays out right after, so this does not ask for a relayout.
	 */
	layout(partHeight: number): void {
		this._partHeight = partHeight;
		this.updateAutoCollapse(false);
	}

	private get setupRows(): readonly SetupRowDefinition[] {
		return visibleSetupRows({
			dataConnectionsEnabled: this._dataConnectionsEnabled,
			aiEnabled: isAIEnabled(this._configurationService),
		});
	}

	private get setupCollapsed(): boolean {
		return this._userCollapsed || this._autoCollapsed;
	}

	private readUserCollapsed(): boolean {
		return this._storageService.getBoolean(SETUP_COLLAPSED_STORAGE_KEY, StorageScope.PROFILE, false);
	}

	/** Draws Setup again and works out the new heights, after a row or collapsed state changed. */
	private updateSetup(): void {
		this.updateAutoCollapse(true);
		this.renderSetup();
		this.updateHeights(true);
	}

	private updateAutoCollapse(notify: boolean): void {
		if (this._partHeight === undefined) {
			return;
		}
		const expandedFooter = setupListHeight(this.setupRows.length, false) + FOOTER_ROW_HEIGHT;
		const contentHeight = this._partHeight - TITLE_HEIGHT - this._headerHeight - expandedFooter;
		const tooShort = contentHeight < MIN_CONTENT_HEIGHT;
		if (!tooShort) {
			this._userExpandedWhileShort = false;
		}
		const autoCollapsed = tooShort && !this._userExpandedWhileShort;
		if (autoCollapsed === this._autoCollapsed) {
			return;
		}

		// The rows are about to go away. Keep focus in Setup, on its heading.
		const focusWasOnRow = autoCollapsed && !this._userCollapsed && this.isFocusOnSetupRow();
		this._autoCollapsed = autoCollapsed;
		this.renderSetup();
		this.updateHeights(notify);
		if (focusWasOnRow) {
			this.focusSetupHeading();
		}
	}

	private renderSetup(): void {
		const activeTypeId = this._editorService.activeEditor?.typeId;
		const rows = this.setupRows;
		const selectedRowId: SetupRowId | undefined = rows.find(row => row.pageTypeId !== undefined && row.pageTypeId === activeTypeId)?.id;
		this._setupRenderer.render(
			<WorkModesSetupList
				collapsed={this.setupCollapsed}
				rows={rows}
				selectedRowId={selectedRowId}
				onOpenRow={row => this.openSetupRow(row)}
				onToggleCollapsed={() => this.toggleSetupCollapsed()}
			/>
		);
	}

	private toggleSetupCollapsed(): void {
		const collapsed = !this.setupCollapsed;
		this._storageService.store(SETUP_COLLAPSED_STORAGE_KEY, collapsed, StorageScope.PROFILE, StorageTarget.USER);
		this._userCollapsed = collapsed;
		if (!collapsed && this._autoCollapsed) {
			this._autoCollapsed = false;
			this._userExpandedWhileShort = true;
		}
		this.renderSetup();
		this.updateHeights(true);
	}

	/** Runs a Setup row's command. A failure shows an error, and the row stays usable. */
	private async openSetupRow(row: SetupRowDefinition): Promise<void> {
		try {
			await this._commandService.executeCommand(row.commandId);
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	private isFocusOnSetupRow(): boolean {
		// React renders Setup, so there is no handle to its elements. Find them by class.
		// eslint-disable-next-line no-restricted-syntax
		const rows = this._setupContainer.getElementsByClassName('positron-work-modes-setup-rows')[0];
		return !!rows && isAncestorOfActiveElement(rows);
	}

	private focusSetupHeading(): void {
		// eslint-disable-next-line no-restricted-syntax
		const heading = this._setupContainer.getElementsByClassName('positron-work-modes-setup-heading')[0];
		if (isHTMLElement(heading)) {
			heading.focus();
		}
	}

	/** Works out the header and footer heights from their row counts. */
	private updateHeights(notify: boolean): void {
		const headerHeight = workModeListHeight(this._workModeService.modes.length);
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
