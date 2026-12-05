/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { isElectron } from '../../../../base/common/platform.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

/**
 * How often, in milliseconds, the size is checked in a secondary Electron window.
 */
const POLL_INTERVAL = 250;

/**
 * The window a size observer runs in.
 */
export interface SizeObserverWindow {
	readonly ResizeObserver: typeof ResizeObserver;
	setInterval(handler: () => void, timeout: number): number;
	clearInterval(id: number): void;
}

/**
 * Where a size observer runs. Tests pass their own.
 */
export interface SizeObserverEnvironment {
	/** Whether this is an Electron app, which has secondary windows. */
	readonly isElectron: boolean;
	/** The main window. */
	readonly mainWindow: SizeObserverWindow;
	/** Gets the window an element is in. */
	getWindow(element: HTMLElement): SizeObserverWindow;
}

/**
 * The environment the app runs in.
 */
const defaultEnvironment: SizeObserverEnvironment = {
	isElectron,
	mainWindow,
	getWindow: element => DOM.getWindow(element),
};

/**
 * Calls back with an element's size each time it changes.
 *
 * ResizeObserver does not fire for elements in secondary Electron windows (see
 * https://github.com/posit-dev/positron/issues/8695). When pollInSecondaryWindow is true, the
 * size is checked every 250 milliseconds there instead. When it is false, the main window's
 * ResizeObserver is used everywhere.
 * @param element The element to observe.
 * @param onDidChangeSize The callback, called with the new width and height.
 * @param pollInSecondaryWindow Whether to check the size every 250 milliseconds in a secondary
 * Electron window.
 * @param environment Where the observer runs. Tests pass their own.
 * @returns A disposable that stops observing.
 */
export function observeElementSize(
	element: HTMLElement,
	onDidChangeSize: (width: number, height: number) => void,
	pollInSecondaryWindow: boolean,
	environment: SizeObserverEnvironment = defaultEnvironment
): IDisposable {
	// In a browser or in the main window, or when not asked to poll, use the main window's
	// ResizeObserver.
	const window = environment.getWindow(element);
	if (!pollInSecondaryWindow || !environment.isElectron || window === environment.mainWindow) {
		const resizeObserver = new environment.mainWindow.ResizeObserver(entries => {
			onDidChangeSize(entries[0].contentRect.width, entries[0].contentRect.height);
		});
		resizeObserver.observe(element);
		return toDisposable(() => resizeObserver.disconnect());
	}

	// In a secondary Electron window, check the size every 250 milliseconds.
	let lastWidth = element.offsetWidth;
	let lastHeight = element.offsetHeight;
	const interval = window.setInterval(() => {
		if (lastWidth !== element.offsetWidth || lastHeight !== element.offsetHeight) {
			lastWidth = element.offsetWidth;
			lastHeight = element.offsetHeight;
			onDidChangeSize(lastWidth, lastHeight);
		}
	}, POLL_INTERVAL);
	return toDisposable(() => window.clearInterval(interval));
}
