/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { PositronModalReactRenderer } from '../../../../../../base/browser/positronModalReactRenderer.js';
import { PositronReactServices } from '../../../../../../base/browser/positronReactServices.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { DropDownListBox } from '../../../dropDownListBox/dropDownListBox.js';
import { DropDownListBoxItem } from '../../../dropDownListBox/dropDownListBoxItem.js';
import { Checkbox } from '../../components/checkbox.js';
import { OKCancelActionBar } from '../../components/okCancelActionBar.js';
import { PositronModalDialog } from '../../positronModalDialog.js';

// Renders through the real modal renderer, because the bug this covers came from its window-level
// capture listener acting on Enter before the focused control saw it.
describe('PositronModalDialog Enter', () => {
	const ctx = createTestContainer().withReactServices().build();
	setupRTLRenderer(() => ctx.reactServices);

	const onAccept = vi.fn();
	const onCancel = vi.fn();

	beforeEach(() => {
		// PositronModalReactRenderer reads the services singleton in its constructor to find the
		// container to render into, so the container's services have to be reachable from there.
		PositronReactServices.services = ctx.reactServices;
	});

	afterEach(() => {
		act(() => PositronModalReactRenderer.disposeAll());
	});

	/** Shows the dialog, focuses one of its controls, and presses Enter. */
	async function pressEnterOn(role: string, name: string) {
		const user = userEvent.setup();
		const renderer = new PositronModalReactRenderer();
		renderer.render(
			<PositronModalDialog height={200} renderer={renderer} title='Test' width={400} onCancel={onCancel}>
				<input aria-label='Name' type='text' />
				<DropDownListBox
					entries={['PNG', 'SVG'].map(title => new DropDownListBoxItem({ identifier: title, title, value: title }))}
					title='Format'
					onSelectionChanged={() => { }}
				/>
				<Checkbox label='Overwrite' onChanged={() => { }} />
				<OKCancelActionBar onAccept={onAccept} onCancel={onCancel} />
			</PositronModalDialog>
		);
		const control = await screen.findByRole(role, { name });
		act(() => control.focus());
		await user.keyboard('{Enter}');
	}

	it('opens a focused drop-down and does not accept the dialog', async () => {
		await pressEnterOn('button', 'Format');

		expect(await screen.findByRole('button', { name: 'SVG' })).toBeInTheDocument();
		expect(onAccept).not.toHaveBeenCalled();
	});

	it('toggles a focused checkbox and does not accept the dialog', async () => {
		await pressEnterOn('checkbox', 'Overwrite');

		expect(screen.getByRole('checkbox', { name: 'Overwrite' })).toBeChecked();
		expect(onAccept).not.toHaveBeenCalled();
	});

	it('cancels from a focused Cancel button', async () => {
		await pressEnterOn('button', 'Cancel');

		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(onAccept).not.toHaveBeenCalled();
	});

	it.each([
		{ role: 'button', name: 'OK' },
		{ role: 'textbox', name: 'Name' },
	])('accepts the dialog once from the $name $role', async ({ role, name }) => {
		await pressEnterOn(role, name);

		expect(onAccept).toHaveBeenCalledTimes(1);
	});
});
