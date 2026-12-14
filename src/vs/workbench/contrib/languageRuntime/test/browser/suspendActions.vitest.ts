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
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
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

describe('Suspend actions, without space for the session', () => {
	const notify = vi.fn();
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, {
			foregroundSession: stubInterface<ILanguageRuntimeSession>({
				getRuntimeState: () => RuntimeState.Idle,
				dynState: { sessionName: 'R 4.5' } as ILanguageRuntimeSession['dynState'],
				checkSuspend: vi.fn(async () => ({
					blockers: [{ kind: 'disk_full', message: 'The session needs about 2000 bytes' }],
					estimate_bytes: 2048,
					object_count: 3,
				})),
			}),
		})
		.stub(IRuntimeSuspendStoreService, {
			getStoreInfo: async () => ({ usedBytes: 0, maxBytes: 0, freeDiskBytes: 1000, diskSource: '/dev/sda1', diskQuota: true }),
		})
		.stub(INotificationService, { notify })
		.build();

	it('names the size of its data, the space needed, and the space left', async () => {
		await ctx.instantiationService.invokeFunction(accessor =>
			CommandsRegistry.getCommand('workbench.action.language.runtime.suspendActiveSession')!.handler(accessor));

		expect(notify.mock.calls[0][0].message).toBe(
			'R 4.5 can\'t be suspended:\nIts data is estimated at 2KB, from the size of its 3 objects. Saving it needs about 2.1KB, but there is only 1000B left in your disk quota on /dev/sda1.');
	});
});

describe('Suspend actions, without space in the suspend cache', () => {
	const notify = vi.fn();
	const openSettings = vi.fn(async () => undefined);
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, {
			foregroundSession: stubInterface<ILanguageRuntimeSession>({
				getRuntimeState: () => RuntimeState.Idle,
				dynState: { sessionName: 'R 4.5' } as ILanguageRuntimeSession['dynState'],
				checkSuspend: vi.fn(async () => ({
					blockers: [{ kind: 'cache_full', message: 'The session needs about 8000 bytes' }],
					estimate_bytes: 8000,
				})),
			}),
		})
		.stub(IRuntimeSuspendStoreService, {
			getStoreInfo: async () => ({ usedBytes: 0, maxBytes: 5000, freeDiskBytes: 100000, diskSource: '/dev/sda1', diskQuota: false }),
		})
		.stub(IPreferencesService, { openSettings })
		.stub(INotificationService, { notify })
		.build();

	it('names the cache as the limit and offers to configure its size', async () => {
		await ctx.instantiationService.invokeFunction(accessor =>
			CommandsRegistry.getCommand('workbench.action.language.runtime.suspendActiveSession')!.handler(accessor));

		const notification: INotification = notify.mock.calls[0][0];
		expect(notification.message).toBe(
			'R 4.5 can\'t be suspended:\nIts data is estimated at 7.8KB. Saving it needs about 7.8KB, but there is only 4.9KB left in the suspend cache (4.9KB limit).');
		await notification.actions!.primary![0].run();
		expect(openSettings).toHaveBeenCalledWith({ query: '@id:kernelSupervisor.suspend.maxSizeMB' });
	});
});
