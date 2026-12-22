/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { RuntimeItemSuspend } from '../../../../services/positronConsole/browser/classes/runtimeItemSuspend.js';
import { RuntimeSuspend } from '../../browser/components/runtimeSuspend.js';

describe('RuntimeSuspend', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	it('keeps focus on the button while its command runs, and works again afterward', async () => {
		const command = new DeferredPromise<void>();
		const executeCommand = vi.spyOn(ctx.reactServices.commandService, 'executeCommand').mockReturnValue(command.p);
		rtl.render(<RuntimeSuspend runtimeItemSuspend={new RuntimeItemSuspend('id', 'Suspended.', 'session', [{ label: 'Delete', commandId: 'delete' }])} />);
		const user = userEvent.setup();
		const button = screen.getByRole('button', { name: 'Delete' });

		await user.click(button);
		await user.click(button);

		expect(executeCommand.mock.calls).toEqual([['delete', 'session']]);
		expect(button).toHaveAttribute('aria-disabled', 'true');
		expect(button).toHaveFocus();

		await command.complete();
		await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
	});
});
