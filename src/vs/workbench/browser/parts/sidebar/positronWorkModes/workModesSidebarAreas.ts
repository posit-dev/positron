/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './workModesSidebar.css';
import { $ } from '../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';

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

	get headerHeight(): number {
		return this._headerHeight;
	}

	get footerHeight(): number {
		return this._footerHeight;
	}

	/** Sets the header and footer heights, in pixels. */
	protected setHeights(headerHeight: number, footerHeight: number): void {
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
