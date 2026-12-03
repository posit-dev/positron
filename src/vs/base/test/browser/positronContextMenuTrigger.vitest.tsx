/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../test/vitest/reactTestingLibrary.js';
import { ContextMenuTriggerOpen, IContextMenuTriggerOptions, useContextMenuTrigger } from '../../browser/positronContextMenuTrigger.js';

/**
 * Lets each describe block pick the platform.
 */
const platform = vi.hoisted(() => ({ isMacintosh: false }));
vi.mock('../../common/platform.js', async importOriginal => ({
	...await importOriginal<typeof import('../../common/platform.js')>(),
	get isMacintosh() {
		return platform.isMacintosh;
	},
}));

/**
 * An element with a context menu, and a text box inside it.
 */
function MenuTarget(props: {
	open: ContextMenuTriggerOpen<HTMLDivElement>;
	options?: IContextMenuTriggerOptions;
	onParentKeyDown?: (e: React.KeyboardEvent) => void;
}) {
	const contextMenuTrigger = useContextMenuTrigger(props.open, props.options);
	return (
		// eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the parent only records which key events reach it.
		<div onKeyDown={props.onParentKeyDown}>
			<div aria-label='Target' role='button' tabIndex={0} {...contextMenuTrigger}>
				<input aria-label='Child' />
			</div>
		</div>
	);
}

describe('useContextMenuTrigger', () => {
	const rtl = setupRTLRenderer();
	const open = vi.fn<ContextMenuTriggerOpen<HTMLDivElement>>();

	beforeEach(() => {
		open.mockReset();
	});

	/**
	 * Renders the target, focuses it, and places it at (10, 20) with a height of 30.
	 */
	function renderTarget(options?: IContextMenuTriggerOptions, onParentKeyDown?: (e: React.KeyboardEvent) => void) {
		rtl.render(<MenuTarget open={open} options={options} onParentKeyDown={onParentKeyDown} />);
		const target = screen.getByRole('button', { name: 'Target' });
		vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 100, 30));
		target.focus();
		return { user: userEvent.setup(), target };
	}

	/**
	 * Summarizes each call to open.
	 */
	const openCalls = () => open.mock.calls.map(([event]) => ({ fromKeyboard: event.fromKeyboard, anchor: event.anchor }));

	describe('on macOS', () => {
		beforeAll(() => {
			platform.isMacintosh = true;
		});

		it('opens below the element on Shift+F10 and the Menu key', async () => {
			const { user } = renderTarget();

			await user.keyboard('{Shift>}{F10}{/Shift}');
			await user.keyboard('{ContextMenu}');

			expect(openCalls()).toEqual([
				{ fromKeyboard: true, anchor: { x: 10, y: 50 } },
				{ fromKeyboard: true, anchor: { x: 10, y: 50 } },
			]);
		});

		it('opens at the pointer on right-click', async () => {
			const { user, target } = renderTarget();

			await user.pointer({ keys: '[MouseRight]', target, coords: { clientX: 30, clientY: 40 } });

			expect(openCalls()).toEqual([{ fromKeyboard: false, anchor: { x: 30, y: 40 } }]);
		});

		it('opens at the top of the element when keyboardAnchor is inside', async () => {
			const { user } = renderTarget({ keyboardAnchor: 'inside' });

			await user.keyboard('{ContextMenu}');

			expect(openCalls()).toEqual([{ fromKeyboard: true, anchor: { x: 10, y: 20 } }]);
		});

		it('ignores F10 without Shift', async () => {
			const { user } = renderTarget();

			await user.keyboard('{F10}');

			expect(open).not.toHaveBeenCalled();
		});
	});

	describe('on Windows and Linux', () => {
		beforeAll(() => {
			platform.isMacintosh = false;
		});

		it('opens once, below the element, from the contextmenu event that follows the key', async () => {
			const { user, target } = renderTarget();

			await user.keyboard('{Shift>}{F10}{/Shift}');
			const callsAfterKey = open.mock.calls.length;
			// The browser follows the key with a contextmenu event.
			await user.pointer({ keys: '[MouseRight]', target, coords: { clientX: 30, clientY: 40 } });

			expect({ callsAfterKey, calls: openCalls() }).toEqual({
				callsAfterKey: 0,
				calls: [{ fromKeyboard: true, anchor: { x: 10, y: 50 } }],
			});
		});

		it('opens at the pointer on right-click', async () => {
			const { user, target } = renderTarget();

			await user.pointer({ keys: '[MouseRight]', target, coords: { clientX: 30, clientY: 40 } });

			expect(openCalls()).toEqual([{ fromKeyboard: false, anchor: { x: 30, y: 40 } }]);
		});

		it('treats a right-click after another key as the mouse', async () => {
			const { user, target } = renderTarget();

			await user.keyboard('{Shift>}{F10}{/Shift}{a}');
			await user.pointer({ keys: '[MouseRight]', target, coords: { clientX: 30, clientY: 40 } });

			expect(openCalls()).toEqual([{ fromKeyboard: false, anchor: { x: 30, y: 40 } }]);
		});

		it('opens on the key itself when keyboardOnly is set', async () => {
			const { user, target } = renderTarget({ keyboardOnly: true });

			await user.keyboard('{Shift>}{F10}{/Shift}');
			// The contextmenu event that follows must not open the menu a second time.
			await user.pointer({ keys: '[MouseRight]', target });

			expect(openCalls()).toEqual([{ fromKeyboard: true, anchor: { x: 10, y: 50 } }]);
		});
	});

	describe('on any platform', () => {
		it('leaves events from descendants alone when onlyWhenTargetIsElement is set', async () => {
			const { user } = renderTarget({ onlyWhenTargetIsElement: true, keyboardOnly: true });
			const child = screen.getByRole('textbox', { name: 'Child' });

			child.focus();
			await user.keyboard('{Shift>}{F10}{/Shift}');
			await user.pointer({ keys: '[MouseRight]', target: child });

			expect(open).not.toHaveBeenCalled();
		});

		it('stops the event when the menu opens and leaves it alone when open returns false', async () => {
			const defaultPrevented: boolean[] = [];
			const { user } = renderTarget({ keyboardOnly: true }, e => defaultPrevented.push(e.defaultPrevented));

			open.mockReturnValueOnce(undefined);
			await user.keyboard('{ContextMenu}');
			open.mockReturnValueOnce(false);
			await user.keyboard('{ContextMenu}');

			// The first event was stopped, so the parent saw only the second.
			expect(defaultPrevented).toEqual([false]);
		});
	});
});
