/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, within } from '@testing-library/react';
import { Event } from '../../../../../../base/common/event.js';
import { PositronModalReactRenderer } from '../../../../../../base/browser/positronModalReactRenderer.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../../test/vitest/stubInterface.js';
import { setNewUIEnabled } from '../../../../../services/positronNewUI/common/newUIStartup.js';
import { CustomContextMenuEntry, CustomContextMenuModalPopup } from '../../customContextMenu.js';
import { CustomContextMenuItem } from '../../customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../customContextMenuSeparator.js';

describe('CustomContextMenu', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	const renderer = stubInterface<PositronModalReactRenderer>({
		onKeyDown: Event.None,
		onMouseDown: Event.None,
		onResize: Event.None,
		setBoundsProvider: vi.fn(),
		dispose: vi.fn(),
	});

	afterEach(() => setNewUIEnabled(false));

	function renderMenu(entries: CustomContextMenuEntry[]) {
		return rtl.render(
			<CustomContextMenuModalPopup
				anchorElement={document.createElement('div')}
				entries={entries}
				minWidth='auto'
				popupAlignment='auto'
				popupPosition='auto'
				renderer={renderer}
				width='auto'
			/>
		);
	}

	// The data explorer's column menu sets checked: false on actions to line up their labels.
	const columnMenu = () => [
		new CustomContextMenuItem({ checked: false, label: 'Sort Ascending', onSelected: () => { } }),
		new CustomContextMenuSeparator('Pinning'),
		new CustomContextMenuItem({ checked: false, label: 'Pin Column', onSelected: () => { } }),
	];

	it('keeps menu items as buttons with no groups while the New UI is off', () => {
		renderMenu(columnMenu());

		expect(screen.getByRole('button', { name: 'Sort Ascending' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Pin Column' })).toBeInTheDocument();
		expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0);
		expect(screen.queryByRole('group')).not.toBeInTheDocument();
	});

	it('gives items menu roles and names each titled group while the New UI is on', () => {
		setNewUIEnabled(true);
		renderMenu([
			new CustomContextMenuSeparator('Data'),
			new CustomContextMenuItem({ checked: true, label: 'Variables', onSelected: () => { } }),
			new CustomContextMenuItem({ checked: false, label: 'Connections', onSelected: () => { } }),
			new CustomContextMenuSeparator(),
			new CustomContextMenuItem({ label: 'Reset Layout', onSelected: () => { } }),
		]);

		const group = screen.getByRole('group', { name: 'Data' });
		expect(within(group).getByRole('menuitemcheckbox', { name: 'Variables' })).toBeChecked();
		expect(within(group).getByRole('menuitemcheckbox', { name: 'Connections' })).not.toBeChecked();
		expect(screen.getByRole('menuitem', { name: 'Reset Layout' })).toBeInTheDocument();
	});
});
