/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './workModesSidebar.css';
import { $, append } from '../../../../../base/browser/dom.js';
import { PositronReactRenderer } from '../../../../../base/browser/positronReactRenderer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IPositronWorkModeService } from '../../../../services/positronWorkModes/common/workModes.js';
import { WORK_MODES_CONTENT_ID, WorkModeList, workModeListHeight, workModeTabId } from './workModeList.js';
import { FOOTER_ROW_HEIGHT, WorkModesFooterRow } from './workModesFooterRow.js';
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

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	/** Fires when the header or footer height changes. The side bar lays out again. */
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	/**
	 * @param contentArea The side bar's content element. While work modes are
	 * on, it is the panel the mode list controls.
	 */
	constructor(
		contentArea: HTMLElement | undefined,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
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

		this.updateHeights();
	}

	get headerHeight(): number {
		return this._headerHeight;
	}

	get footerHeight(): number {
		return this._footerHeight;
	}

	/** Works out the header and footer heights from their row counts. */
	private updateHeights(): void {
		this.setHeights(workModeListHeight(this._workModeService.modes.length), FOOTER_ROW_HEIGHT);
	}

	/** Sets the header and footer heights, in pixels. */
	private setHeights(headerHeight: number, footerHeight: number): void {
		if (headerHeight === this._headerHeight && footerHeight === this._footerHeight) {
			return;
		}
		this._headerHeight = headerHeight;
		this._footerHeight = footerHeight;
		this.header.style.height = `${headerHeight}px`;
		this.footer.style.height = `${footerHeight}px`;
		this._onDidChangeHeight.fire();
	}
}
