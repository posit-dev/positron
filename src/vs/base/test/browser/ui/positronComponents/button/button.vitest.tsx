/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { Button } from '../../../../../browser/ui/positronComponents/button/button.js';
import { IHoverManager } from '../../../../../../platform/hover/browser/hoverManager.js';

describe('Button tooltip', () => {
	const rtl = setupRTLRenderer();
	const hoverManager = { showHover: vi.fn(), hideHover: vi.fn() } satisfies IHoverManager;

	it('hides its tooltip when it unmounts while the pointer is inside', async () => {
		const { unmount } = rtl.render(<Button ariaLabel='Run' hoverManager={hoverManager} tooltip='Run it' />);
		const button = screen.getByRole('button', { name: 'Run' });
		await userEvent.setup().hover(button);
		unmount();
		expect(hoverManager.hideHover).toHaveBeenLastCalledWith(button);
	});

	it('hides its tooltip in the mouse leave event, before React re-renders', async () => {
		// The tooltip must be gone before the next input event, so a fast click does not land on it.
		let hiddenWhenLeaveHandled = false;
		rtl.render(
			<Button
				ariaLabel='Run'
				hoverManager={hoverManager}
				tooltip='Run it'
				onMouseLeave={() => { hiddenWhenLeaveHandled = hoverManager.hideHover.mock.calls.length > 0; }}
			/>
		);
		const button = screen.getByRole('button', { name: 'Run' });
		const user = userEvent.setup();
		await user.hover(button);
		await user.unhover(button);
		expect(hiddenWhenLeaveHandled).toBe(true);
		expect(hoverManager.hideHover).toHaveBeenCalledWith(button);
	});

	it('hides the old tooltip when it is replaced by a new button under the pointer', async () => {
		const { rerender } = rtl.render(<Button key='a' ariaLabel='Run' hoverManager={hoverManager} tooltip='Run it' />);
		const oldButton = screen.getByRole('button', { name: 'Run' });
		await userEvent.setup().hover(oldButton);
		rerender(<Button key='b' ariaLabel='Run' hoverManager={hoverManager} tooltip='Run it' />);
		expect(hoverManager.hideHover).toHaveBeenCalledWith(oldButton);
	});

	it('does not hide a sibling\'s tooltip when the pointer moves to it', async () => {
		rtl.render(<>
			<Button ariaLabel='A' hoverManager={hoverManager} tooltip='Tip A' />
			<Button ariaLabel='B' hoverManager={hoverManager} tooltip='Tip B' />
		</>);
		const buttonB = screen.getByRole('button', { name: 'B' });
		const user = userEvent.setup();
		await user.hover(screen.getByRole('button', { name: 'A' }));
		await user.hover(buttonB);
		// No unscoped hide, and no hide aimed at B.
		expect(hoverManager.hideHover).not.toHaveBeenCalledWith();
		expect(hoverManager.hideHover).not.toHaveBeenCalledWith(buttonB);
		expect(hoverManager.showHover).toHaveBeenLastCalledWith(buttonB, 'Tip B');
	});

	it('does not show its tooltip again after a press until the pointer re-enters', async () => {
		// ActionBarCommandButton passes a new tooltip function on every render.
		const { rerender } = rtl.render(<Button ariaLabel='Run' hoverManager={hoverManager} tooltip={() => 'Run it'} />);
		const button = screen.getByRole('button', { name: 'Run' });
		const user = userEvent.setup();
		await user.hover(button);
		await user.click(button);
		hoverManager.showHover.mockClear();
		rerender(<Button ariaLabel='Run' hoverManager={hoverManager} tooltip={() => 'Run it'} />);
		expect(hoverManager.showHover).not.toHaveBeenCalled();

		await user.unhover(button);
		await user.hover(button);
		expect(hoverManager.showHover).toHaveBeenCalledWith(button, expect.any(Function));
	});

	it('updates its tooltip while the pointer stays inside', async () => {
		const { rerender } = rtl.render(<Button ariaLabel='Run' hoverManager={hoverManager} tooltip='Old' />);
		const button = screen.getByRole('button', { name: 'Run' });
		await userEvent.setup().hover(button);
		rerender(<Button ariaLabel='Run' hoverManager={hoverManager} tooltip='New' />);
		expect(hoverManager.showHover).toHaveBeenLastCalledWith(button, 'New');
	});
});
