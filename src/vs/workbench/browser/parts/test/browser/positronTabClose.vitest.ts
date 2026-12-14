/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { addPositronTabCloseButton, positronTabAfterClose, setPositronTabIcon } from '../../positronTabClose.js';

describe('positronTabAfterClose', () => {
	it('picks the tab that followed, or the one before when the closed tab was last', () => {
		const tabs = ['a', 'b', 'c'];
		expect({
			first: positronTabAfterClose(tabs, 'a'),
			middle: positronTabAfterClose(tabs, 'b'),
			last: positronTabAfterClose(tabs, 'c'),
			only: positronTabAfterClose(['a'], 'a'),
			notShown: positronTabAfterClose(tabs, 'x'),
		}).toEqual({ first: 'b', middle: 'c', last: 'b', only: undefined, notShown: undefined });
	});
});

describe('addPositronTabCloseButton', () => {
	const disposables = new DisposableStore();
	let tab: HTMLElement;
	let closes: boolean[];
	let tabEvents: string[];

	beforeEach(() => {
		tab = document.createElement('li');
		tab.tabIndex = 0;
		document.body.appendChild(tab);
		closes = [];
		tabEvents = [];
		for (const type of ['mousedown', 'click', 'dblclick', 'keydown']) {
			tab.addEventListener(type, () => tabEvents.push(type));
		}
		const hoverService = stubInterface<IHoverService>({ setupDelayedHover: () => Disposable.None });
		disposables.add(addPositronTabCloseButton(tab, () => 'Plots', fromKeyboard => closes.push(fromKeyboard), hoverService));
	});

	afterEach(() => {
		disposables.clear();
		tab.remove();
	});

	/** The close button, found by its role and its name, "Close" plus the tab's name. */
	function button(): HTMLElement {
		return screen.getByRole('button', { name: 'Close Plots' });
	}

	it('closes on a click, and the tab never sees the mouse events', () => {
		for (const type of ['mousedown', 'click', 'dblclick']) {
			button().dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
		}

		expect({ closes, tabEvents }).toEqual({ closes: [false], tabEvents: [] });
	});

	it('closes on Enter and on Space, and the tab never sees the key', () => {
		button().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
		button().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: true, cancelable: true }));

		expect({ closes, tabEvents }).toEqual({ closes: [true, true], tabEvents: [] });
	});

	it('lets other keys through to the tab row, such as the arrow keys', () => {
		button().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true }));

		expect({ closes, tabEvents }).toEqual({ closes: [], tabEvents: ['keydown'] });
	});

	it('joins the Tab order only while focus is on its tab', () => {
		const before = button().tabIndex;
		tab.focus();
		const whileFocused = button().tabIndex;
		button().focus();
		const onButton = button().tabIndex;
		button().blur();
		const after = button().tabIndex;

		expect({ before, whileFocused, onButton, after }).toEqual({ before: -1, whileFocused: 0, onButton: 0, after: -1 });
	});

	it('goes away with its tab item', () => {
		disposables.clear();
		expect(screen.queryByRole('button', { name: 'Close Plots' })).not.toBeInTheDocument();
	});
});

describe('setPositronTabIcon', () => {
	it('shows one icon before the name, replaces it, and removes it', () => {
		const tab = document.createElement('li');
		tab.appendChild(document.createElement('a')).className = 'action-label';
		const icons = () => Array.from(tab.children).map(child => `${child.className}${child.getAttribute('aria-hidden') ? ' (hidden from screen readers)' : ''}`);

		setPositronTabIcon(tab, Codicon.graph);
		const themeIcon = icons();
		setPositronTabIcon(tab, URI.parse('file:///icon.svg'));
		const imageIcon = icons();
		setPositronTabIcon(tab, undefined);

		expect({ themeIcon, imageIcon, none: icons() }).toEqual({
			themeIcon: ['positron-tab-icon codicon codicon-graph (hidden from screen readers)', 'action-label'],
			imageIcon: ['positron-tab-icon uri-icon (hidden from screen readers)', 'action-label'],
			none: ['action-label'],
		});
	});
});
