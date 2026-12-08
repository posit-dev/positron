/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './newUISidebar.css';
import { $ } from '../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { FOOTER_ROW_HEIGHT, NewUIFooterRow } from './newUIFooterRow.js';

/** The class the side bar gets while the New UI is on. The CSS hangs off it. */
export const NEW_UI_SIDEBAR_CLASS = 'positron-new-ui';

/**
 * The header and footer of the left column while the New UI is on. The
 * footer holds the app menu, Manage, and Accounts row.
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

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	/** Fires when the header or footer height changes. The side bar lays out again. */
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		// The app menu, Manage, and Accounts row, at the bottom of the footer.
		const footerRow = this._register(instantiationService.createInstance(NewUIFooterRow));
		this.footer.appendChild(footerRow.element);

		this.updateHeights(false);
	}

	get headerHeight(): number {
		return this._headerHeight;
	}

	get footerHeight(): number {
		return this._footerHeight;
	}

	/** Works out the header and footer heights from their row counts. */
	private updateHeights(notify: boolean): void {
		const headerHeight = 0;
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
