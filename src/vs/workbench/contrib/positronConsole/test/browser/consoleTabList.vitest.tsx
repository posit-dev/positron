/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { ConsoleTabList } from '../../browser/components/consoleTabList.js';

// The tabs need many services and are not under test here.
vi.mock('../../browser/components/consoleTab.js', () => ({ ConsoleTab: () => null }));
vi.mock('../../browser/positronConsoleContext.js', () => ({
	usePositronConsoleContext: () => ({ positronConsoleInstances: new Map() }),
}));

describe('ConsoleTabList', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	it('draws the themed Positron scrollbar on the session list', () => {
		rtl.render(<ConsoleTabList height={160} width={200} />);
		expect(screen.getByRole('tablist')).toHaveClass('positron-scrollbar');
	});
});
