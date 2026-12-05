/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { useListArrowKeys } from '../../useListArrowKeys.js';

const ROWS = ['One', 'Two', 'Three'];

/** A list of three rows, with a key handler outside it that stands in for the workbench's keybindings. */
const TestList = ({ onOuterKeyDown }: { onOuterKeyDown: () => void }) => {
	const { rowRef, onKeyDown } = useListArrowKeys<HTMLButtonElement>(ROWS.length);
	return (
		<div role='group' onKeyDown={onOuterKeyDown}>
			<div aria-orientation='vertical' role='tablist' onKeyDown={onKeyDown}>
				{ROWS.map((name, index) => (
					<button key={name} ref={rowRef(index)} role='tab' tabIndex={index === 0 ? 0 : -1}>{name}</button>
				))}
				<input aria-label='Not a row' />
			</div>
		</div>
	);
};

describe('useListArrowKeys', () => {
	const rtl = setupRTLRenderer();

	function renderList() {
		const onOuterKeyDown = vi.fn();
		rtl.render(<TestList onOuterKeyDown={onOuterKeyDown} />);
		return { onOuterKeyDown };
	}

	it('keeps the arrow keys it handles from reaching the workbench', async () => {
		const user = userEvent.setup();
		const { onOuterKeyDown } = renderList();
		screen.getByRole('tab', { name: 'One' }).focus();

		await user.keyboard('{ArrowDown}{ArrowUp}{End}{Home}');

		expect(screen.getByRole('tab', { name: 'One' })).toHaveFocus();
		expect(onOuterKeyDown).not.toHaveBeenCalled();
	});

	it('leaves other keys, and arrow keys with a modifier, to the workbench', async () => {
		const user = userEvent.setup();
		const { onOuterKeyDown } = renderList();
		screen.getByRole('tab', { name: 'One' }).focus();

		await user.keyboard('a{Shift>}{ArrowDown}{/Shift}');

		expect(screen.getByRole('tab', { name: 'One' })).toHaveFocus();
		expect(onOuterKeyDown).toHaveBeenCalled();
	});

	it('does nothing when focus is not on a row', async () => {
		const user = userEvent.setup();
		const { onOuterKeyDown } = renderList();
		screen.getByRole('textbox', { name: 'Not a row' }).focus();

		await user.keyboard('{ArrowUp}');

		expect(screen.getByRole('textbox', { name: 'Not a row' })).toHaveFocus();
		expect(onOuterKeyDown).toHaveBeenCalled();
	});
});
