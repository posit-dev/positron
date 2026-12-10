/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow, isHTMLElement } from '../../../base/browser/dom.js';
import { DomScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../base/common/scrollable.js';

/** The height of the scrollbar under the tabs, the same as the editor tab row's default. */
const SCROLLBAR_SIZE = 3;

/**
 * Works out how far a tab row must be scrolled for a tab to be in view.
 * @param scrollLeft How far the row is scrolled now.
 * @param viewportWidth The width of the part of the row that is on screen.
 * @param tabLeft The tab's left edge, measured from the start of the row.
 * @param tabWidth The tab's width.
 * @returns The new scroll distance. It is `scrollLeft` when the tab is already in view.
 */
export function scrollLeftToRevealTab(scrollLeft: number, viewportWidth: number, tabLeft: number, tabWidth: number): number {
	if (tabLeft < scrollLeft) {
		return tabLeft;
	}
	if (tabLeft + tabWidth > scrollLeft + viewportWidth) {
		// A tab wider than the row shows its start.
		return Math.min(tabLeft, tabLeft + tabWidth - viewportWidth);
	}
	return scrollLeft;
}

/**
 * Makes a row of tabs scroll sideways when the tabs do not fit, with the scrollbar the
 * editor tab row uses.
 */
export class PositronTabRowScroller extends Disposable {
	private readonly scrollable: DomScrollableElement;

	/**
	 * @param tabRow The list element whose children are the tabs.
	 * @param resizeObserver The ResizeObserver class to use. Tests pass a fake.
	 */
	constructor(
		private readonly tabRow: HTMLElement,
		resizeObserver: typeof ResizeObserver = getWindow(tabRow).ResizeObserver,
	) {
		super();

		const parent = tabRow.parentElement;
		this.scrollable = this._register(new DomScrollableElement(tabRow, {
			horizontal: ScrollbarVisibility.Auto,
			horizontalScrollbarSize: SCROLLBAR_SIZE,
			vertical: ScrollbarVisibility.Hidden,
			scrollYToX: true,
			useShadows: false,
		}));
		const scrollNode = this.scrollable.getDomNode();
		scrollNode.classList.add('positron-tab-row-scroll');
		parent?.appendChild(scrollNode);
		this._register(toDisposable(() => scrollNode.remove()));

		// The row's width changes without a call into this class.
		const observer = new resizeObserver(() => this.scrollable.scanDomNode());
		observer.observe(scrollNode);
		this._register(toDisposable(() => observer.disconnect()));
	}

	/**
	 * Sets how wide the row can get before it scrolls.
	 * @param width The width in pixels.
	 */
	setMaxWidth(width: number): void {
		this.scrollable.getDomNode().style.maxWidth = `${width}px`;
		this.scrollable.scanDomNode();
	}


	/**
	 * Measures the row again and scrolls it so a tab is in view. Call this after a tab is
	 * added, removed or made active.
	 * @param index The tab's place in the row. A place with no tab only measures the row.
	 */
	reveal(index: number): void {
		this.scrollable.scanDomNode();
		const tab = this.tabRow.children.item(index);
		if (!isHTMLElement(tab)) {
			return;
		}
		const rowBox = this.tabRow.getBoundingClientRect();
		const tabBox = tab.getBoundingClientRect();
		const scrollLeft = this.scrollable.getScrollPosition().scrollLeft;
		this.scrollable.setScrollPosition({
			scrollLeft: scrollLeftToRevealTab(scrollLeft, rowBox.width, tabBox.left - rowBox.left + scrollLeft, tabBox.width),
		});
	}
}
