/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { ActionBarButton } from '../../browser/components/actionBarButton.js';
import { setupRTLRenderer } from '../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../test/vitest/positronTestContainer.js';

describe('ActionBarButton', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	// A browser sends no mouse leave event when the element under the pointer is replaced, so the
	// button would act as if the pointer were still inside and show its tooltip again later. The
	// test DOM does no hit testing, so check that the element is kept instead.
	it.each([
		{ name: 'button', dropdownIndicator: undefined },
		{ name: 'split button', dropdownIndicator: 'enabled-split' as const },
	])('keeps the element under the pointer when a $name re-renders', ({ dropdownIndicator }) => {
		const button = (tooltip: string) =>
			<ActionBarButton dataTestId='face' dropdownIndicator={dropdownIndicator} label='Split' tooltip={tooltip} />;
		const { rerender } = rtl.render(button('Split Right'));
		const face = screen.getByTestId('face');

		rerender(button('Split Down'));

		expect(screen.getByTestId('face')).toBe(face);
	});
});
