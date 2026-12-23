/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotification, INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IConfirmation, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IProgress, IProgressOptions, IProgressService, IProgressStep } from '../../../../../platform/progress/common/progress.js';
import { IRuntimeSuspendProgress, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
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
				sessionId: 'r-1',
				getRuntimeState: () => RuntimeState.Idle,
				dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'R 4.5' }),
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

describe('Suspend actions, with a suspend location that can\'t be used', () => {
	const error = Object.assign(new Error('The supervisor can\'t save sessions: cannot use /x.'), { name: 'SuspendLocationUnusable' });
	const notify = vi.fn();
	const openSettings = vi.fn(async () => undefined);
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, {
			foregroundSession: stubInterface<ILanguageRuntimeSession>({
				sessionId: 'r-1',
				getRuntimeState: () => RuntimeState.Idle,
				dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'R 4.5' }),
				checkSuspend: vi.fn(async () => { throw error; }),
			}),
		})
		.stub(IPreferencesService, { openSettings })
		.stub(INotificationService, { notify })
		.build();

	it('offers only to open the location setting', async () => {
		await ctx.instantiationService.invokeFunction(accessor =>
			CommandsRegistry.getCommand('workbench.action.language.runtime.suspendActiveSession')!.handler(accessor));

		const notification: INotification = notify.mock.calls[0][0];
		expect(notification.message).toBe(error.message);
		expect(notification.actions!.primary!.map(action => action.label)).toEqual(['Open Settings']);
		await notification.actions!.primary![0].run();
		expect(openSettings).toHaveBeenCalledWith({ query: '@id:kernelSupervisor.suspend.location' });
	});
});

describe('Suspend actions, without space for the session', () => {
	const notify = vi.fn();
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, {
			foregroundSession: stubInterface<ILanguageRuntimeSession>({
				sessionId: 'r-1',
				getRuntimeState: () => RuntimeState.Idle,
				dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'R 4.5' }),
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
				sessionId: 'r-1',
				getRuntimeState: () => RuntimeState.Idle,
				dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'R 4.5' }),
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

describe('Suspend actions, with objects that cannot be saved', () => {
	const blocked = Object.assign(new Error('Contains an external pointer, which cannot be saved (crime)'), { name: 'SuspendUnserializable' });
	const checkSuspend = vi.fn<NonNullable<ILanguageRuntimeSession['checkSuspend']>>();
	const suspendSession = vi.fn<IRuntimeSessionService['suspendSession']>();
	const confirm = vi.fn(async (_confirmation: IConfirmation) => ({ confirmed: true }));
	const notify = vi.fn();
	const session = stubInterface<ILanguageRuntimeSession>({
		sessionId: 'r-1',
		getRuntimeState: () => RuntimeState.Idle,
		dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'R 4.5' }),
		checkSuspend,
	});
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, { getSession: () => session, suspendSession })
		.stub(IDialogService, { confirm })
		.stub(INotificationService, { notify })
		.build();
	const run = () => ctx.instantiationService.invokeFunction(accessor =>
		CommandsRegistry.getCommand('workbench.action.language.runtime.suspendSession')!.handler(accessor, 'r-1'));

	it('asks when the save finds them, then suspends without them', async () => {
		checkSuspend.mockResolvedValue({ blockers: [] });
		suspendSession.mockRejectedValueOnce(blocked).mockResolvedValueOnce();

		expect(await run()).toEqual({ suspended: true, sessionId: 'r-1' });
		expect(confirm.mock.calls.map(([c]) => c.detail)).toEqual([
			'Some objects can\'t be saved and will be lost:\nContains an external pointer, which cannot be saved (crime)']);
		expect(suspendSession.mock.calls).toEqual([['r-1', false, true], ['r-1', true]]);
	});

	it('leaves the session running when the user declines', async () => {
		checkSuspend.mockResolvedValue({ blockers: [] });
		suspendSession.mockRejectedValueOnce(blocked);
		confirm.mockResolvedValueOnce({ confirmed: false });

		expect(await run()).toMatchObject({ suspended: false });
		expect(suspendSession).toHaveBeenCalledOnce();
		expect(notify).not.toHaveBeenCalled();
	});

	it.each([
		{ kind: 'child_processes', block: true },
		{ kind: 'unserializable', block: false },
	])('after accepting $kind, blocks on objects: $block', async ({ kind, block }) => {
		checkSuspend.mockResolvedValue({ blockers: [{ kind, message: 'm' }] });
		suspendSession.mockResolvedValueOnce();

		await run();
		expect(suspendSession.mock.calls).toEqual([['r-1', true, block]]);
	});
});

describe('Suspending sessions for a supervisor restart', () => {
	const progress = new Map<string, Emitter<IRuntimeSuspendProgress>>();
	const session = (sessionId: string, estimate: number, objects: number) => {
		progress.set(sessionId, new Emitter<IRuntimeSuspendProgress>());
		return stubInterface<ILanguageRuntimeSession>({
			sessionId,
			getRuntimeState: () => RuntimeState.Idle,
			dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: sessionId }),
			checkSuspend: async () => ({ blockers: [], estimate_bytes: estimate, object_count: objects }),
			onDidChangeSuspendProgress: progress.get(sessionId)!.event,
		});
	};
	const sessions = [session('R', 1000, 3), session('Python', 2000, 5)];
	const suspendSession = vi.fn(async (sessionId: string) => progress.get(sessionId)!.fire({ objects_done: 4 }));
	const confirm = vi.fn(async (_confirmation: IConfirmation) => ({ confirmed: false }));
	const report = vi.fn();
	const withProgress = vi.fn((_options: IProgressOptions, task: (p: IProgress<IProgressStep>) => Promise<unknown>) => task({ report }));
	const freeDiskBytes = { value: 100000 };
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, { activeSessions: sessions, suspendSession })
		.stub(IRuntimeSuspendStoreService, {
			getStoreInfo: async () => ({ usedBytes: 0, maxBytes: 0, freeDiskBytes: freeDiskBytes.value, diskSource: '/dev/sda1', diskQuota: false }),
		})
		.stub(IDialogService, { confirm })
		.stub(IProgressService, { withProgress: withProgress as IProgressService['withProgress'] })
		.build();
	const run = () => ctx.instantiationService.invokeFunction(accessor =>
		CommandsRegistry.getCommand('workbench.action.language.runtime.suspendForSupervisorRestart')!.handler(accessor));

	it('suspends every session, with progress over all their objects', async () => {
		freeDiskBytes.value = 100000;

		expect(await run()).toEqual(['R', 'Python']);
		expect(suspendSession.mock.calls).toEqual([['R', true], ['Python', true]]);
		expect(withProgress.mock.calls[0][0].total).toBe(8);
		expect(report.mock.calls.map(([step]) => step)).toEqual([
			{ increment: 4, message: '4 of 8 objects processed' },
			{ increment: 4, message: '8 of 8 objects processed' },
		]);
	});

	it('asks before letting the sessions exit when they do not fit', async () => {
		freeDiskBytes.value = 2000;

		expect(await run()).toBeUndefined();
		expect(confirm.mock.calls[0][0].detail).toBe(
			'Their data is estimated at 2.9KB. Saving it needs about 3.1KB, but there is only 1.9KB free on /dev/sda1.\n\nIf you proceed, they will exit and their data will be lost.');
		confirm.mockResolvedValueOnce({ confirmed: true });
		expect(await run()).toEqual([]);
		expect(suspendSession).not.toHaveBeenCalled();
	});
});
