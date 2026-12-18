/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { IPartVisibilityChangeEvent, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { WalkthroughPanel } from '../../browser/positronWalkthroughPanel.js';

describe('WalkthroughPanel', () => {
	const disposables = ensureNoLeakedDisposables();
	let panelVisible: boolean;
	let editorHeight: number;
	let lastPanelView: string;
	let panelPosition: Position;
	let panelMinimized: boolean;
	let openFails: boolean;
	let calls: string[];
	let panel: WalkthroughPanel;
	let onDidChangePartVisibility: Emitter<IPartVisibilityChangeEvent>;

	function setPanel(visible: boolean) {
		panelVisible = visible;
		onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible });
	}

	beforeEach(() => {
		panelVisible = true;
		editorHeight = 400;
		lastPanelView = 'console';
		panelPosition = Position.BOTTOM;
		panelMinimized = false;
		openFails = false;
		calls = [];
		onDidChangePartVisibility = disposables.add(new Emitter<IPartVisibilityChangeEvent>());
		panel = disposables.add(new WalkthroughPanel({
			onDidChangePartVisibility: onDidChangePartVisibility.event,
			isVisible: (part: Parts) => part === Parts.PANEL_PART ? panelVisible : true,
			getSize: () => ({ width: 400, height: editorHeight }),
			getPanelPosition: () => panelPosition,
			isPanelMinimized: () => panelMinimized,
			setPartHidden: (hidden: boolean) => {
				calls.push(hidden ? 'hide' : 'show with focus');
				setPanel(!hidden);
			},
		}, {
			getLastActivePaneCompositeId: () => lastPanelView,
			openPaneComposite: async (id, _location, focus) => {
				calls.push(`open ${id}, focus ${focus}`);
				if (openFails) {
					throw new Error('open failed');
				}
				setPanel(true);
				return undefined;
			},
		}));
	});

	const open = (stacked: boolean, targetWindow: Window = mainWindow) => panel.update(true, stacked, targetWindow);
	const close = () => panel.update(false, false, mainWindow);

	it('hides the panel for the stacked layout and shows it again when the walkthrough closes', () => {
		expect(open(true)).toBe(true);
		expect(open(true)).toBe(false);
		close();
		expect(calls).toEqual(['hide', 'open console, focus false']);
	});

	it('shows the panel through the layout when no panel view is known', () => {
		lastPanelView = '';
		open(true);
		close();
		expect(calls).toEqual(['hide', 'show with focus']);
	});

	it('leaves the panel alone in the wide layout', () => {
		expect(open(false)).toBe(false);
		close();
		expect(calls).toEqual([]);
	});

	it('follows the layout while the walkthrough stays open', () => {
		open(true);
		open(false);
		open(true);
		close();
		expect(calls).toEqual(['hide', 'open console, focus false', 'hide', 'open console, focus false']);
	});

	it('leaves the panel alone after it comes back by other means, until the walkthrough closes', () => {
		open(true);
		setPanel(true);
		open(true);
		open(false);
		open(true);
		close();
		expect(calls).toEqual(['hide']);

		open(true);
		expect(calls).toEqual(['hide', 'hide']);
	});

	it('does not show a panel that the user hid after it came back', () => {
		open(true);
		setPanel(true);
		setPanel(false);
		close();
		expect(calls).toEqual(['hide']);
	});

	it('does not show a panel that was hidden before the walkthrough opened', () => {
		setPanel(false);
		open(true);
		close();
		expect(calls).toEqual([]);
	});

	it('waits until the editor part has a size', () => {
		editorHeight = 0;
		expect(open(true)).toBe(false);
		editorHeight = 400;
		expect(open(true)).toBe(true);
		expect(calls).toEqual(['hide']);
	});

	it('leaves a side panel and a minimized panel alone', () => {
		panelPosition = Position.RIGHT;
		open(true);
		panelPosition = Position.BOTTOM;
		panelMinimized = true;
		open(true);
		close();
		expect(calls).toEqual([]);
	});

	it('shows the panel through the layout when the panel view fails to open', async () => {
		openFails = true;
		open(true);
		close();
		await Promise.resolve();
		expect(calls).toEqual(['hide', 'open console, focus false', 'show with focus']);
	});

	it('shows the panel again before the window closes, and only when it hid the panel', () => {
		panel.showBeforeShutdown();
		open(true);
		panel.showBeforeShutdown();
		expect(calls).toEqual(['hide', 'show with focus']);
	});

	it('leaves the panel alone for a walkthrough in another window', () => {
		open(true, {} as Window);
		close();
		expect(calls).toEqual([]);
	});
});
