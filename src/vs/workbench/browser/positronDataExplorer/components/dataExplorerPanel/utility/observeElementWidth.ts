/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { isElectron } from '../../../../../../base/common/platform.js';
import { IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';

/**
 * How often, in milliseconds, the width is checked in a secondary Electron window.
 */
const POLL_INTERVAL = 250;

/**
 * Calls back with an element's width each time it changes.
 *
 * ResizeObserver does not fire for elements in secondary Electron windows (see
 * https://github.com/posit-dev/positron/issues/8695). There, the width is checked every 250
 * milliseconds instead, as the data grid waffle does.
 * @param element The element to observe.
 * @param onDidChangeWidth The callback, called with the new width.
 * @returns A disposable that stops observing.
 */
export function observeElementWidth(
	element: HTMLElement,
	onDidChangeWidth: (width: number) => void
): IDisposable {
	// In a browser, or in the main window, use a ResizeObserver.
	const window = DOM.getWindow(element);
	if (!isElectron || window === mainWindow) {
		const resizeObserver = new ResizeObserver(entries => {
			onDidChangeWidth(entries[0].contentRect.width);
		});
		resizeObserver.observe(element);
		return toDisposable(() => resizeObserver.disconnect());
	}

	// In a secondary Electron window, check the width every 250 milliseconds.
	let lastWidth = element.offsetWidth;
	const interval = window.setInterval(() => {
		if (lastWidth !== element.offsetWidth) {
			lastWidth = element.offsetWidth;
			onDidChangeWidth(lastWidth);
		}
	}, POLL_INTERVAL);
	return toDisposable(() => window.clearInterval(interval));
}
