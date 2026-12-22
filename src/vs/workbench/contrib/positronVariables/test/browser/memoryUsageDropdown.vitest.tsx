/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IMemoryUsageSnapshot } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionService, MANAGE_SUSPENDED_SESSIONS_COMMAND_ID, SUSPEND_ENABLED_SETTING } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { MemoryUsageDropdown } from '../../browser/components/memoryUsageDropdown.js';

describe('MemoryUsageDropdown', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IRuntimeSessionService, stubInterface<IRuntimeSessionService>({
			activeSessions: [stubInterface<ILanguageRuntimeSession>({
				getRuntimeState: () => RuntimeState.Suspended,
				dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'R 4.4' }),
			})],
		}))
		.build();
	setupRTLRenderer(() => ctx.reactServices);

	const snapshot: IMemoryUsageSnapshot = {
		timestamp: 0,
		totalSystemMemory: 1000,
		freeSystemMemory: 500,
		kernelSessions: [],
		kernelTotalBytes: 0,
		positronOverheadBytes: 100,
		extensionHostOverheadBytes: 100,
		otherProcessesBytes: 300,
	};

	function show(suspendEnabled: boolean) {
		PositronReactServices.services = ctx.reactServices;
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SUSPEND_ENABLED_SETTING, suspendEnabled);
		const renderer = ctx.disposables.add(new PositronModalReactRenderer());
		renderer.render(<MemoryUsageDropdown anchorElement={document.body} renderer={renderer} snapshot={snapshot} onDidUpdateMemoryUsage={Event.None} />);
	}

	it('lists suspended sessions and links to the session manager', async () => {
		const executeCommand = vi.spyOn(ctx.get(ICommandService), 'executeCommand').mockResolvedValue(undefined);
		show(true);

		const row = (await screen.findByText('R 4.4')).closest('[role="row"]') as HTMLElement;
		expect(row).toHaveTextContent('R 4.4Suspended');
		await userEvent.click(screen.getByRole('button', { name: 'Manage Sessions...' }));

		expect(executeCommand).toHaveBeenCalledWith(MANAGE_SUSPENDED_SESSIONS_COMMAND_ID);
	});

	it('hides the link when suspend is off', async () => {
		show(false);

		expect(await screen.findByText('R 4.4')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Manage Sessions...' })).not.toBeInTheDocument();
	});
});
