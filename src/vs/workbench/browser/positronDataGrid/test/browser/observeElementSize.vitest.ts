/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { observeElementSize, SizeObserverEnvironment, SizeObserverWindow } from '../../utilities/observeElementSize.js';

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
	const fakeWindow: SizeObserverWindow = {
		ResizeObserver: FakeResizeObserver,
		setInterval: (handler, timeout) => mainWindow.setInterval(handler, timeout),
		clearInterval: id => mainWindow.clearInterval(id),
	};
	return { window: fakeWindow, observed, callbacks };
}

/**
 * Creates an element whose size the test sets.
 */
function createElement(width: number, height: number) {
	const element = document.createElement('div');
	let size = { width, height };
	Object.defineProperty(element, 'offsetWidth', { get: () => size.width });
	Object.defineProperty(element, 'offsetHeight', { get: () => size.height });
	return { element, setSize: (newWidth: number, newHeight: number) => { size = { width: newWidth, height: newHeight }; } };
}

describe('observeElementSize', () => {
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
		const environment: SizeObserverEnvironment = {
			isElectron: true,
			mainWindow: main.window,
			getWindow: () => elementWindow === 'main' ? main.window : secondary.window,
		};
		return { environment, main, secondary };
	}

	it('uses the main window\'s ResizeObserver in the main window', () => {
		const { environment, main } = createEnvironment('main');
		const { element } = createElement(500, 400);
		const onDidChangeSize = vi.fn();
		const disposable = observeElementSize(element, onDidChangeSize, true, environment);

		const entry: Partial<ResizeObserverEntry> = { contentRect: DOMRectReadOnly.fromRect({ width: 700, height: 300 }) };
		main.callbacks[0]([entry as ResizeObserverEntry], new main.window.ResizeObserver(() => { }));
		expect({ observed: main.observed, calls: onDidChangeSize.mock.calls }).toEqual({ observed: [element], calls: [[700, 300]] });
		disposable.dispose();
	});

	it('checks the size every 250 milliseconds in a secondary window, and stops when disposed', () => {
		const { environment, main, secondary } = createEnvironment('secondary');
		const { element, setSize } = createElement(500, 400);
		const onDidChangeSize = vi.fn();
		const disposable = observeElementSize(element, onDidChangeSize, true, environment);

		vi.advanceTimersByTime(250);
		setSize(800, 400);
		vi.advanceTimersByTime(250);
		vi.advanceTimersByTime(250);
		setSize(800, 200);
		vi.advanceTimersByTime(250);
		disposable.dispose();
		setSize(300, 200);
		vi.advanceTimersByTime(250);
		expect({
			calls: onDidChangeSize.mock.calls,
			observed: [...main.observed, ...secondary.observed],
		}).toEqual({ calls: [[800, 400], [800, 200]], observed: [] });
	});

	it('uses the main window\'s ResizeObserver in a secondary window when not asked to poll', () => {
		const { environment, main } = createEnvironment('secondary');
		const { element, setSize } = createElement(500, 400);
		const onDidChangeSize = vi.fn();
		const disposable = observeElementSize(element, onDidChangeSize, false, environment);

		setSize(800, 400);
		vi.advanceTimersByTime(1000);
		expect({ observed: main.observed, calls: onDidChangeSize.mock.calls }).toEqual({ observed: [element], calls: [] });
		disposable.dispose();
	});
});
