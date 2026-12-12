/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { setupRTLRenderer } from '../../../../../../../test/vitest/reactTestingLibrary.js';
import { EditSidebarItem, EditSidebarList } from '../../newUIEditSidebar.js';

const CORE: EditSidebarItem[] = [
	{ containerId: 'files', title: 'Files', icon: Codicon.files, shown: true },
	{ containerId: 'search', title: 'Search', icon: Codicon.search, shown: false },
];

const OTHERS: EditSidebarItem[] = [
	{ containerId: 'publisher', title: 'Posit Publisher', icon: undefined, shown: false },
];

describe('New UI Edit Sidebar list', () => {
	const rtl = setupRTLRenderer();

	it('shows a checkbox per view group, checked for the ones with a row, and focuses the first', () => {
		rtl.render(<EditSidebarList coreItems={CORE} otherItems={OTHERS} onToggle={() => { }} />);

		expect({
			list: screen.getByRole('group', { name: 'Show in Sidebar' }).tagName,
			core: screen.getAllByRole('checkbox').map(box => [box.closest('label')?.textContent, (box as HTMLInputElement).checked]),
			underExtensions: screen.getByRole('group', { name: 'Extensions' }).textContent,
			focused: document.activeElement === screen.getByRole('checkbox', { name: 'Files' }),
		}).toEqual({
			list: 'DIV',
			core: [['Files', true], ['Search', false], ['Posit Publisher', false]],
			underExtensions: 'ExtensionsPosit Publisher',
			focused: true,
		});
	});

	it('applies a change at once and keeps focus on the checkbox', async () => {
		const user = userEvent.setup();
		const toggled: [string, boolean][] = [];
		rtl.render(<EditSidebarList coreItems={CORE} otherItems={OTHERS} onToggle={(id, shown) => toggled.push([id, shown])} />);
		const files = screen.getByRole('checkbox', { name: 'Files' });
		const publisher = screen.getByRole('checkbox', { name: 'Posit Publisher' });

		await user.click(publisher);
		files.focus();
		await user.keyboard(' ');

		expect({ toggled, publisher: (publisher as HTMLInputElement).checked, files: (files as HTMLInputElement).checked, focusOnFiles: document.activeElement === files }).toEqual({
			toggled: [['publisher', true], ['files', false]],
			publisher: true,
			files: false,
			focusOnFiles: true,
		});
	});

	it('leaves out the Extensions group when there are no other view groups', () => {
		rtl.render(<EditSidebarList coreItems={CORE} otherItems={[]} onToggle={() => { }} />);

		expect(screen.queryByRole('group', { name: 'Extensions' })).not.toBeInTheDocument();
	});
});
