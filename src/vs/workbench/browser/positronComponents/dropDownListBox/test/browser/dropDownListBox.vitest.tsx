/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { DropDownListBox } from '../../dropDownListBox.js';
import { DropDownListBoxItem } from '../../dropDownListBoxItem.js';

const entries = [
	new DropDownListBoxItem<string, string>({ identifier: 'a4', title: 'A4', value: 'a4' }),
	new DropDownListBoxItem<string, string>({ identifier: 'plotPane', title: 'Plot Pane', value: 'plotPane' }),
];

describe('DropDownListBox', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	it('shows only the selected title by default', () => {
		rtl.render(<DropDownListBox entries={entries} selectedIdentifier='a4' title='Size' onSelectionChanged={() => { }} />);

		expect(screen.getByRole('button', { name: 'A4' })).toBeInTheDocument();
		expect(screen.queryByText('Plot Pane')).not.toBeInTheDocument();
	});

	it('sized to its widest item, lays out every title but exposes only the selected one', () => {
		rtl.render(<DropDownListBox sizeToWidestItem entries={entries} selectedIdentifier='a4' title='Size' onSelectionChanged={() => { }} />);

		// The accessible name excludes the hidden titles that only reserve width.
		expect(screen.getByRole('button', { name: 'A4' })).toBeInTheDocument();
		expect(screen.getByText('Plot Pane')).toHaveAttribute('aria-hidden', 'true');
		expect(screen.getByText('A4')).not.toHaveAttribute('aria-hidden');
	});
});
