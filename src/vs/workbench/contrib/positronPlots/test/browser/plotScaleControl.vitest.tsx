/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { PositronActionBarContextProvider } from '../../../../../platform/positronActionBar/browser/positronActionBarContext.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { PlotScaleControl, plotScaleOverflowEntries } from '../../browser/components/plotScaleControl.js';
import { PlotScaleStepper } from '../../browser/modalDialogs/plotScaleStepper.js';

describe('PlotScaleControl', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	function renderControl(scale: number, disabled = false) {
		const onChange = vi.fn();
		rtl.render(
			<PositronActionBarContextProvider>
				<PlotScaleControl disabled={disabled} scale={scale} onChange={onChange} />
			</PositronActionBarContextProvider>
		);
		return { onChange, user: userEvent.setup() };
	}

	const decrease = () => screen.getByRole('button', { name: 'Decrease Scale' });
	const increase = () => screen.getByRole('button', { name: 'Increase Scale' });

	it('shows the scale and steps it up and down', async () => {
		const { onChange, user } = renderControl(1.25);
		expect(screen.getByRole('group', { name: /^Scale / })).toHaveAccessibleName('Scale 1.25x');

		await user.click(increase());
		await user.click(decrease());

		expect(onChange.mock.calls).toEqual([[1.5], [1]]);
	});

	it.each([
		['smallest', 0.25, 'Decrease Scale'],
		['largest', 4, 'Increase Scale'],
	])('cannot step past the %s scale', (_name, scale, button) => {
		renderControl(scale);
		expect(screen.getByRole('button', { name: button })).toHaveAttribute('aria-disabled', 'true');
		// Not natively disabled, which would drop the keyboard focus in a browser.
		expect(screen.getByRole('button', { name: button })).toBeEnabled();
	});

	it('shows 1x and cannot step while scale does not apply', async () => {
		const { onChange, user } = renderControl(1.5, true);

		await user.click(increase());
		await user.click(decrease());

		expect(onChange).not.toHaveBeenCalled();
		expect(screen.getByRole('group', { name: /^Scale / })).toHaveAccessibleName('Scale 1x');
	});

	it('describes why scale is off to keyboard and screen reader users, who get no tooltip', () => {
		renderControl(1.5, true);
		expect(screen.getByRole('group', { name: /^Scale / })).toHaveAccessibleDescription(/Choose another size from the sizing menu/);
	});

	it('has no description while scale applies', () => {
		renderControl(1.5);
		expect(screen.getByRole('group', { name: /^Scale / })).not.toHaveAccessibleDescription();
	});
});

describe('PlotScaleStepper', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	it('describes why scale is off, and nothing while it is only busy', () => {
		const { rerender } = rtl.render(<PlotScaleStepper disabled disabledReason='Not for PDF' scale={1} onChange={vi.fn()} />);
		expect(screen.getByRole('group', { name: /^Scale / })).toHaveAccessibleDescription('Not for PDF');

		rerender(<PlotScaleStepper disabled scale={1} onChange={vi.fn()} />);
		expect(screen.getByRole('group', { name: /^Scale / })).not.toHaveAccessibleDescription();
	});
});

describe('plotScaleOverflowEntries', () => {
	const entries = (scale: number, disabled = false) => plotScaleOverflowEntries(scale, disabled, vi.fn())
		.map(({ options }) => ({ label: options.label, disabled: options.disabled }));

	it('offers Increase, Decrease, and Reset, off where they would do nothing', () => {
		expect({ atOne: entries(1), atMax: entries(4) }).toEqual({
			atOne: [
				{ label: 'Increase Scale', disabled: false },
				{ label: 'Decrease Scale', disabled: false },
				{ label: 'Reset Scale', disabled: true },
			],
			atMax: [
				{ label: 'Increase Scale', disabled: true },
				{ label: 'Decrease Scale', disabled: false },
				{ label: 'Reset Scale', disabled: false },
			],
		});
	});

	it('says why scale is off at the intrinsic size, and turns off every entry', () => {
		expect(entries(2, true)).toEqual([
			{ label: expect.stringContaining('Scale doesn\'t apply at the intrinsic size'), disabled: true },
			{ label: 'Increase Scale', disabled: true },
			{ label: 'Decrease Scale', disabled: true },
			{ label: 'Reset Scale', disabled: true },
		]);
	});

	it('steps and resets the scale', () => {
		const onChange = vi.fn();
		for (const entry of plotScaleOverflowEntries(2, false, onChange)) {
			entry.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
		}

		expect(onChange.mock.calls).toEqual([[2.25], [1.75], [1]]);
	});
});
