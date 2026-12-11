/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotification, INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import '../../browser/suspendActions.js';

describe('Suspend actions', () => {
	const error = Object.assign(new Error('Suspend is turned on, but the supervisor was started without it.'), { name: 'SuspendDisabled' });
	const notify = vi.fn();
	const executeCommand = vi.fn(async () => undefined);
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, {
			foregroundSession: stubInterface<ILanguageRuntimeSession>({
				getRuntimeState: () => RuntimeState.Idle,
				dynState: { sessionName: 'R 4.5' } as ILanguageRuntimeSession['dynState'],
				checkSuspend: vi.fn(async () => { throw error; }),
			}),
		})
		.stub(INotificationService, { notify })
		.stub(ICommandService, { executeCommand })
		.build();

	it('offers to restart a supervisor started without suspend', async () => {
		await ctx.instantiationService.invokeFunction(accessor =>
			CommandsRegistry.getCommand('workbench.action.language.runtime.suspendActiveSession')!.handler(accessor));

		const notification: INotification = notify.mock.calls[0][0];
		expect(notification.message).toBe(error.message);
		await notification.actions!.primary![0].run();
		expect(executeCommand).toHaveBeenCalledWith('positron.supervisor.restartSupervisor');
	});
});
