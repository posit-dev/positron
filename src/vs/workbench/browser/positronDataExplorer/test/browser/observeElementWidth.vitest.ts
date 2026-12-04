/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { observeElementWidth, WidthObserverEnvironment, WidthObserverWindow } from '../../components/dataExplorerPanel/utility/observeElementWidth.js';

/**
 * A fake window. Its ResizeObserver records what it observes, and its timers run on Vitest's fake
 * timers.
 */
function createFakeWindow() {
	const observed: Element[] = [];
	const callbacks: ResizeObserverCallback[] = [];
	class FakeResizeObserver implements ResizeObserver {
		constructor(callback: ResizeObserverCallback) {
			callbacks.push(callback);
		}
		observe(target: Element) {
			observed.push(target);
		}
		unobserve() { }
		disconnect() { }
	}
	const fakeWindow: WidthObserverWindow = {
		ResizeObserver: FakeResizeObserver,
		setInterval: (handler, timeout) => mainWindow.setInterval(handler, timeout),
		clearInterval: id => mainWindow.clearInterval(id),
	};
	return { window: fakeWindow, observed, callbacks };
}

/**
 * Creates an element whose width the test sets.
 */
function createElement(width: number) {
	const element = document.createElement('div');
	let currentWidth = width;
	Object.defineProperty(element, 'offsetWidth', { get: () => currentWidth });
	return { element, setWidth: (newWidth: number) => { currentWidth = newWidth; } };
}

describe('observeElementWidth', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	/**
	 * Creates an Electron environment with a main window and a secondary window.
	 */
	function createEnvironment(elementWindow: 'main' | 'secondary') {
		const main = createFakeWindow();
		const secondary = createFakeWindow();
		const environment: WidthObserverEnvironment = {
			isElectron: true,
			mainWindow: main.window,
			getWindow: () => elementWindow === 'main' ? main.window : secondary.window,
		};
		return { environment, main, secondary };
	}

	it('uses the main window\'s ResizeObserver in the main window', () => {
		const { environment, main } = createEnvironment('main');
		const { element } = createElement(500);
		const onDidChangeWidth = vi.fn();
		const disposable = observeElementWidth(element, onDidChangeWidth, true, environment);

		const entry: Partial<ResizeObserverEntry> = { contentRect: DOMRectReadOnly.fromRect({ width: 700 }) };
		main.callbacks[0]([entry as ResizeObserverEntry], new main.window.ResizeObserver(() => { }));
		expect({ observed: main.observed, calls: onDidChangeWidth.mock.calls }).toEqual({ observed: [element], calls: [[700]] });
		disposable.dispose();
	});

	it('checks the width every 250 milliseconds in a secondary window, and stops when disposed', () => {
		const { environment, main, secondary } = createEnvironment('secondary');
		const { element, setWidth } = createElement(500);
		const onDidChangeWidth = vi.fn();
		const disposable = observeElementWidth(element, onDidChangeWidth, true, environment);

		vi.advanceTimersByTime(250);
		setWidth(800);
		vi.advanceTimersByTime(250);
		vi.advanceTimersByTime(250);
		disposable.dispose();
		setWidth(300);
		vi.advanceTimersByTime(250);
		expect({
			calls: onDidChangeWidth.mock.calls,
			observed: [...main.observed, ...secondary.observed],
		}).toEqual({ calls: [[800]], observed: [] });
	});

	it('uses the main window\'s ResizeObserver in a secondary window when not asked to poll', () => {
		const { environment, main } = createEnvironment('secondary');
		const { element, setWidth } = createElement(500);
		const onDidChangeWidth = vi.fn();
		const disposable = observeElementWidth(element, onDidChangeWidth, false, environment);

		setWidth(800);
		vi.advanceTimersByTime(1000);
		expect({ observed: main.observed, calls: onDidChangeWidth.mock.calls }).toEqual({ observed: [element], calls: [] });
		disposable.dispose();
	});
});
