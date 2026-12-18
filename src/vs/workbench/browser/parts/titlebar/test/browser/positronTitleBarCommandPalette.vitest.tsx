/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { TitleBarCommandPalette } from '../../positronTitleBarCommandPalette.js';

describe('Title bar Command Palette button', () => {
	const rtl = setupRTLRenderer();

	it('the Command Palette button opens the palette', async () => {
		const user = userEvent.setup();
		const onOpenCommandPalette = vi.fn();
		rtl.render(<TitleBarCommandPalette shortcut='Shift+Cmd+P' onOpenCommandPalette={onOpenCommandPalette} />);

		const button = screen.getByRole('button', { name: 'Command Palette' });
		await user.click(button);
		button.focus();
		await user.keyboard('{Enter}');

		expect(onOpenCommandPalette).toHaveBeenCalledTimes(2);
	});

	it('the shortcut text follows the keybinding', () => {
		const view = rtl.render(<TitleBarCommandPalette shortcut='Shift+Cmd+P' onOpenCommandPalette={() => { }} />);
		const withShortcut = screen.getByRole('button').title;
		const shortcutText = screen.getByText('Shift+Cmd+P').getAttribute('aria-hidden');
		view.rerender(<TitleBarCommandPalette shortcut={undefined} onOpenCommandPalette={() => { }} />);

		expect({ withShortcut, shortcutText, without: screen.getByRole('button').title, textGone: screen.queryByText('Shift+Cmd+P') }).toEqual({
			withShortcut: 'Command Palette (Shift+Cmd+P)',
			shortcutText: 'true',
			without: 'Command Palette',
			textGone: null,
		});
	});
});
