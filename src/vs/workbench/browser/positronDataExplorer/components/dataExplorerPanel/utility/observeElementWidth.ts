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
 * The window a width observer runs in.
 */
export interface WidthObserverWindow {
	readonly ResizeObserver: typeof ResizeObserver;
	setInterval(handler: () => void, timeout: number): number;
	clearInterval(id: number): void;
}

/**
 * Where a width observer runs. Tests pass their own.
 */
export interface WidthObserverEnvironment {
	/** Whether this is an Electron app, which has secondary windows. */
	readonly isElectron: boolean;
	/** The main window. */
	readonly mainWindow: WidthObserverWindow;
	/** Gets the window an element is in. */
	getWindow(element: HTMLElement): WidthObserverWindow;
}

/**
 * The environment the app runs in.
 */
const defaultEnvironment: WidthObserverEnvironment = {
	isElectron,
	mainWindow,
	getWindow: element => DOM.getWindow(element),
};

/**
 * Calls back with an element's width each time it changes.
 *
 * ResizeObserver does not fire for elements in secondary Electron windows (see
 * https://github.com/posit-dev/positron/issues/8695). When pollInSecondaryWindow is true, the
 * width is checked every 250 milliseconds there instead, as the data grid waffle does. When it is
 * false, the main window's ResizeObserver is used everywhere.
 * @param element The element to observe.
 * @param onDidChangeWidth The callback, called with the new width.
 * @param pollInSecondaryWindow Whether to check the width every 250 milliseconds in a secondary
 * Electron window.
 * @param environment Where the observer runs. Tests pass their own.
 * @returns A disposable that stops observing.
 */
export function observeElementWidth(
	element: HTMLElement,
	onDidChangeWidth: (width: number) => void,
	pollInSecondaryWindow: boolean,
	environment: WidthObserverEnvironment = defaultEnvironment
): IDisposable {
	// In a browser or in the main window, or when not asked to poll, use the main window's
	// ResizeObserver.
	const window = environment.getWindow(element);
	if (!pollInSecondaryWindow || !environment.isElectron || window === environment.mainWindow) {
		const resizeObserver = new environment.mainWindow.ResizeObserver(entries => {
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
