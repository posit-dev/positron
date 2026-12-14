/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/positronTabClose.css';
import { $, addDisposableListener, EventHelper, EventType, isAncestor } from '../../../base/browser/dom.js';
import { asCSSUrl } from '../../../base/browser/cssValue.js';
import { StandardKeyboardEvent } from '../../../base/browser/keyboardEvent.js';
import { Gesture, EventType as TouchEventType } from '../../../base/browser/touch.js';
import { Codicon } from '../../../base/common/codicons.js';
import { KeyCode } from '../../../base/common/keyCodes.js';
import { DisposableStore, IDisposable } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { IHoverService } from '../../../platform/hover/browser/hover.js';

/**
 * Picks the tab that takes over when a tab closes: the tab that followed it, or
 * the one before it when the closed tab was last in the row.
 * @param shownTabIds The ids of the tabs shown in the row, in order, including the closed one.
 * @param closedTabId The id of the tab that closes.
 * @returns The id of the tab that takes over, or undefined when no other tab is shown.
 */
export function positronTabAfterClose(shownTabIds: readonly string[], closedTabId: string): string | undefined {
	const index = shownTabIds.indexOf(closedTabId);
	if (index === -1) {
		return undefined;
	}
	return shownTabIds[index + 1] ?? shownTabIds[index - 1];
}

/**
 * Shows the view group's icon on a tab in a tab row, before the tab's name, as on an editor tab.
 * Call it again when the icon changes. A screen reader skips the icon, because the tab already
 * has its name.
 * @param tab The tab's element.
 * @param icon The view group's icon. With none, the tab shows no icon.
 */
export function setPositronTabIcon(tab: HTMLElement, icon: URI | ThemeIcon | undefined): void {
	for (const child of Array.from(tab.children)) {
		if (child.classList.contains('positron-tab-icon')) {
			child.remove();
		}
	}
	if (!icon) {
		return;
	}
	const element = $('span.positron-tab-icon');
	element.setAttribute('aria-hidden', 'true');
	if (ThemeIcon.isThemeIcon(icon)) {
		element.classList.add(...ThemeIcon.asClassNameArray(icon));
	} else {
		element.classList.add('uri-icon');
		element.style.maskImage = asCSSUrl(icon);
		element.style.webkitMaskImage = asCSSUrl(icon);
	}
	tab.prepend(element);
}

/**
 * Adds a close button to a tab in a tab row. The button works like the close button on an editor
 * tab: from the focused tab, Tab moves to the button, and Enter or Space closes.
 *
 * The button keeps its own mouse and key events from reaching the tab, which would open the tab's
 * view group instead.
 * @param tab The tab's element.
 * @param getTabName Gets the tab's name, for the button's label.
 * @param close Closes the tab. `fromKeyboard` is true when a key press on the button closed it.
 * @param hoverService The hover service, for the button's tooltip.
 * @returns A disposable that removes the button.
 */
export function addPositronTabCloseButton(
	tab: HTMLElement,
	getTabName: () => string,
	close: (fromKeyboard: boolean) => void,
	hoverService: IHoverService,
): IDisposable {
	const disposables = new DisposableStore();

	const button = $('a.positron-tab-close');
	button.classList.add(...ThemeIcon.asClassNameArray(Codicon.closeSmall));
	button.setAttribute('role', 'button');
	button.tabIndex = -1;
	const updateLabel = () => button.setAttribute('aria-label', localize('positron.newUI.closeTab', "Close {0}", getTabName()));
	updateLabel();
	tab.appendChild(button);
	tab.classList.add('positron-closable-tab');
	disposables.add({
		dispose: () => {
			button.remove();
			tab.classList.remove('positron-closable-tab');
		}
	});
	disposables.add(hoverService.setupDelayedHover(button, () => ({ content: button.getAttribute('aria-label') ?? '' })));

	// The button joins the Tab order only while focus is on its tab, so the tab row stays one Tab
	// stop when focus arrives from outside.
	disposables.add(addDisposableListener(tab, EventType.FOCUS_IN, () => {
		updateLabel();
		button.tabIndex = 0;
	}));
	disposables.add(addDisposableListener(tab, EventType.FOCUS_OUT, e => {
		if (!isAncestor(e.relatedTarget as Node | null, tab)) {
			button.tabIndex = -1;
		}
	}));

	// Mouse and touch.
	for (const type of [EventType.MOUSE_DOWN, EventType.MOUSE_UP, EventType.DBLCLICK]) {
		disposables.add(addDisposableListener(button, type, e => EventHelper.stop(e, true)));
	}
	disposables.add(addDisposableListener(button, EventType.CLICK, e => {
		EventHelper.stop(e, true);
		close(false);
	}));
	disposables.add(Gesture.addTarget(button));
	disposables.add(addDisposableListener(button, TouchEventType.Tap, e => {
		EventHelper.stop(e, true);
		close(false);
	}));

	// Keyboard.
	disposables.add(addDisposableListener(button, EventType.KEY_DOWN, e => {
		const event = new StandardKeyboardEvent(e);
		if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
			EventHelper.stop(e, true);
			close(true);
		}
	}));
	disposables.add(addDisposableListener(button, EventType.KEY_UP, e => {
		const event = new StandardKeyboardEvent(e);
		if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
			EventHelper.stop(e, true);
		}
	}));

	return disposables;
}
