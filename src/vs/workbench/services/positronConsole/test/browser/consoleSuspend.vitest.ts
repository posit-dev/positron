/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { TestViewsService } from '../../../../test/browser/workbenchTestServices.js';
import { IViewsService } from '../../../views/common/viewsService.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode, LanguageStartupBehavior, RuntimeState } from '../../../languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionService } from '../../../runtimeSession/common/runtimeSessionService.js';
import { IRuntimeStartupService, SerializedSessionMetadata } from '../../../runtimeStartup/common/runtimeStartupService.js';
import { createTestLanguageRuntimeMetadata, startTestLanguageRuntimeSession } from '../../../runtimeSession/test/common/testRuntimeSessionService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreService } from '../../../runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { RuntimeItemStandard } from '../../browser/classes/runtimeItemStandard.js';
import { RuntimeItemSuspend } from '../../browser/classes/runtimeItemSuspend.js';
import { PositronConsoleService, scrollbackSizeSettingId } from '../../browser/positronConsoleService.js';
import { IConsoleFindWidget, IConsoleFindWidgetFactory, IPositronConsoleInstance, PositronConsoleState } from '../../browser/interfaces/positronConsoleService.js';

describe('Positron - console suspend and resume', () => {
	let suspendRecords: Partial<IRuntimeSuspendedSessionInfo>[] = [];
	let restoredSessions: SerializedSessionMetadata[] = [];
	const ctx = createLightTestContainer()
		.withRuntimeServices()
		.stub(IRuntimeStartupService, {
			getRestoredSessions: async () => restoredSessions,
			onSessionRestoreFailure: Event.None,
		})
		.stub(IRuntimeSuspendStoreService, {
			listSuspendedSessions: async () => suspendRecords.map(record => ({ skipped: [], ...record })) as IRuntimeSuspendedSessionInfo[],
		})
		// The console service tracks the console view's visibility.
		.stub(IViewsService, new TestViewsService())
		.stub(IConsoleFindWidgetFactory, {
			createFindWidget: () => stubInterface<IConsoleFindWidget>({
				onDidHide: Event.None,
				refreshSearch: () => { },
				dispose: () => { },
			}),
		})
		.build();

	let consoleService: PositronConsoleService;
	let runtime: ILanguageRuntimeMetadata;

	beforeEach(() => {
		suspendRecords = [];
		restoredSessions = [];
		const configService = ctx.instantiationService.get(IConfigurationService) as TestConfigurationService;
		configService.setUserConfiguration('interpreters.startupBehavior', LanguageStartupBehavior.Auto);
		// Without a scrollback budget the console trims every item but the newest.
		configService.setUserConfiguration(scrollbackSizeSettingId, 1000);

		const workspaceTrust = ctx.instantiationService.get(IWorkspaceTrustManagementService) as TestWorkspaceTrustManagementService;
		workspaceTrust.setWorkspaceTrust(true);

		consoleService = ctx.disposables.add(
			ctx.instantiationService.createInstance(PositronConsoleService));

		runtime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);

		const runtimeSessionService = ctx.instantiationService.get(IRuntimeSessionService);
		ctx.disposables.add({
			dispose() {
				runtimeSessionService.activeSessions.forEach(s => s.dispose());
			}
		});
	});

	/**
	 * Starts a console session and returns it alongside its console instance.
	 */
	async function startConsoleSession() {
		const session = await startTestLanguageRuntimeSession(
			ctx.instantiationService,
			ctx.disposables,
			{
				runtime,
				sessionName: runtime.runtimeName,
				sessionMode: LanguageRuntimeSessionMode.Console,
			});
		session.setRuntimeState(RuntimeState.Ready);
		const consoleInstance = consoleService.positronConsoleInstances.find(
			instance => instance.sessionId === session.sessionId)!;
		return { session, consoleInstance };
	}

	/** Lists the console's suspend items, with the labels of their actions and whether they are in progress. */
	function suspendItems(consoleInstance: IPositronConsoleInstance) {
		return consoleInstance.runtimeItems
			.filter(item => item instanceof RuntimeItemSuspend)
			.map(item => ({ actions: item.actions.map(action => action.label), inProgress: item.inProgress }));
	}

	function consoleText(consoleInstance: IPositronConsoleInstance): string {
		return consoleInstance.runtimeItems
			.filter(item => item instanceof RuntimeItemStandard)
			.flatMap(item => item.outputLines)
			.flatMap(line => line.outputRuns.map(run => run.text))
			.join('\n');
	}

	it('shows Cancel while suspending and Resume and Delete once suspended', async () => {
		const { session, consoleInstance } = await startConsoleSession();

		session.setRuntimeState(RuntimeState.Suspending);
		const whileSuspending = { items: suspendItems(consoleInstance), state: consoleInstance.state };
		session.setRuntimeState(RuntimeState.Suspended);

		expect({ whileSuspending, suspended: suspendItems(consoleInstance), state: consoleInstance.state }).toEqual({
			whileSuspending: { items: [{ actions: ['Cancel'], inProgress: true }], state: PositronConsoleState.Suspending },
			suspended: [{ actions: ['Resume', 'Delete'], inProgress: false }],
			state: PositronConsoleState.Suspended,
		});
	});

	it('shows when it was suspended and the number and size of the saved objects', async () => {
		const { session, consoleInstance } = await startConsoleSession();
		const suspendedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
		suspendRecords = [{ sessionId: session.sessionId, suspendedAt, objectCount: 5, diskBytes: 409 * 1024 * 1024 }];

		await ctx.instantiationService.get(IRuntimeSessionService).suspendSession(session.sessionId, false);

		await vi.waitFor(() => expect(consoleText(consoleInstance))
			.toContain(`${runtime.runtimeName} was suspended 5 minutes ago. Its data is saved on disk (5 objects, 409MB).`));
	});

	it.each([
		{ names: ['conn', 'f'], reasons: ['Connections cannot be saved', ''], expected: 'Not saved: conn (Connections cannot be saved), f.' },
		{ names: ['a', 'b', 'c'], reasons: ['x', 'y', 'x'], expected: 'Not saved: a, c (x), b (y).' },
		{ names: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], reasons: [], expected: 'Not saved: a, b, c, d, e, and 2 more.' },
	])('names the objects that were not saved: $names', async ({ names, reasons, expected }) => {
		const { session, consoleInstance } = await startConsoleSession();
		suspendRecords = [{ sessionId: session.sessionId, skipped: names.map((name, i) => ({ name, type: '', reason: reasons[i] ?? '' })) }];

		await ctx.instantiationService.get(IRuntimeSessionService).suspendSession(session.sessionId, false);

		await vi.waitFor(() => expect(consoleText(consoleInstance))
			.toContain(`Its data is saved on disk. ${expected}`));
	});

	it('updates when it was suspended once a minute, until the item is removed', async () => {
		const { session, consoleInstance } = await startConsoleSession();
		// Let the test session finish starting, which it does on a timer.
		await timeout(0);
		vi.useFakeTimers();
		try {
			suspendRecords = [{ sessionId: session.sessionId, suspendedAt: new Date().toISOString() }];
			const shown = () => consoleInstance.runtimeItems
				.filter(item => item instanceof RuntimeItemSuspend)
				.map(item => ({ id: item.id, text: item.outputLines[0].outputRuns[0].text }));

			session.setRuntimeState(RuntimeState.Suspending);
			session.setRuntimeState(RuntimeState.Suspended);
			await vi.advanceTimersByTimeAsync(0);
			const atOnce = shown();
			await vi.advanceTimersByTimeAsync(59 * 1000);
			const beforeOneMinute = shown();
			await vi.advanceTimersByTimeAsync(1000);
			const afterOneMinute = shown();
			await vi.advanceTimersByTimeAsync(60 * 1000);
			const afterTwoMinutes = shown();
			session.setRuntimeState(RuntimeState.Idle);
			await vi.advanceTimersByTimeAsync(60 * 1000);

			const { id } = atOnce[0];
			const message = (when: string) => [{ id, text: `${runtime.runtimeName} was suspended ${when}. Its data is saved on disk.` }];
			expect({ atOnce, beforeOneMinute, afterOneMinute, afterTwoMinutes, afterRemoval: shown() }).toEqual({
				atOnce: message('just now'),
				beforeOneMinute: message('just now'),
				afterOneMinute: message('1 minute ago'),
				afterTwoMinutes: message('2 minutes ago'),
				afterRemoval: [],
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it('removes the suspend item when a suspend is cancelled', async () => {
		const { session, consoleInstance } = await startConsoleSession();

		session.setRuntimeState(RuntimeState.Suspending);
		session.setRuntimeState(RuntimeState.Idle);

		expect({ items: suspendItems(consoleInstance), state: consoleInstance.state })
			.toEqual({ items: [], state: PositronConsoleState.Ready });
	});

	it('replaces the suspend item with the restart items when a suspended session restarts', async () => {
		const { session, consoleInstance } = await startConsoleSession();
		session.setRuntimeState(RuntimeState.Suspending);
		session.setRuntimeState(RuntimeState.Suspended);

		await ctx.instantiationService.get(IRuntimeSessionService).restartSession(session.sessionId, 'test');

		expect({ suspend: suspendItems(consoleInstance), state: consoleInstance.state }).toEqual({ suspend: [], state: PositronConsoleState.Ready });
		expect(consoleText(consoleInstance)).toContain(`${runtime.runtimeName} restarted.`);
	});

	it('names an object that takes more than half a second to restore', async () => {
		const { session, consoleInstance } = await startConsoleSession();
		vi.useFakeTimers();
		const progress = { state: 'loading', total_bytes: 3, loaded_bytes: 0, total_objects: 2, loaded_objects: 0, failed_objects: 0 } as const;

		session.setRestoreProgress({ ...progress, current: { name: 'df', bytes: 2 } });
		const atOnce = consoleInstance.restoringObject;
		vi.advanceTimersByTime(500);
		vi.useRealTimers();
		const later = consoleInstance.restoringObject;
		session.setRestoreProgress({ ...progress, loaded_bytes: 2, loaded_objects: 1 });

		expect({ atOnce, later, done: consoleInstance.restoringObject })
			.toEqual({ atOnce: undefined, later: { name: 'df', bytes: 2 }, done: undefined });
	});

	it('shows the session resuming and then resumed', async () => {
		const { session, consoleInstance } = await startConsoleSession();
		await ctx.instantiationService.get(IRuntimeSessionService).suspendSession(session.sessionId, false);

		await ctx.instantiationService.get(IRuntimeSessionService).resumeSession(session.sessionId);
		await vi.waitFor(() => expect(consoleInstance.state).toBe(PositronConsoleState.Ready));

		expect({ suspend: suspendItems(consoleInstance), resumed: consoleText(consoleInstance).includes(`${runtime.runtimeName} resumed.`) })
			.toEqual({ suspend: [], resumed: true });
	});

	it('names the objects that were not saved once resumed', async () => {
		const { session, consoleInstance } = await startConsoleSession();
		const sessionService = ctx.instantiationService.get(IRuntimeSessionService);
		suspendRecords = [{ sessionId: session.sessionId, skipped: [{ name: 'f', type: '', reason: 'x' }] }];
		await sessionService.suspendSession(session.sessionId, false);
		await vi.waitFor(() => expect(consoleText(consoleInstance)).toContain('Not saved: f (x).'));

		await sessionService.resumeSession(session.sessionId);

		await vi.waitFor(() => expect(consoleText(consoleInstance))
			.toContain(`${runtime.runtimeName} resumed. Not saved: f (x).`));
	});

	it('shows the bytes loaded while resuming, and resumed once loading ends', async () => {
		const { session, consoleInstance } = await startConsoleSession();
		const sessionService = ctx.instantiationService.get(IRuntimeSessionService);
		await sessionService.suspendSession(session.sessionId, false);
		const progress = { state: 'loading', total_bytes: 409 * 1024 * 1024, loaded_bytes: 0, total_objects: 5, loaded_objects: 0, failed_objects: 0 } as const;
		session.setRestoreProgress(progress);

		await sessionService.resumeSession(session.sessionId);
		await vi.waitFor(() => expect(consoleInstance.state).toBe(PositronConsoleState.Ready));
		session.setRestoreProgress({ ...progress, loaded_bytes: 200 * 1024 * 1024, loaded_objects: 2 });
		const whileLoading = consoleText(consoleInstance);
		session.setRestoreProgress({ ...progress, state: 'complete', loaded_bytes: progress.total_bytes, loaded_objects: 5 });

		expect({
			whileLoading: whileLoading.includes(`${runtime.runtimeName} resuming (200/409MB)`),
			resumed: consoleText(consoleInstance).includes(`${runtime.runtimeName} resumed.`),
		}).toEqual({ whileLoading: true, resumed: true });
	});

	it('shows restored consoles as reconnecting only when their sessions are live', async () => {
		const restored = (sessionId: string, sessionState: RuntimeState, suspendedOnClose?: boolean): SerializedSessionMetadata => ({
			sessionName: sessionId,
			metadata: { sessionId, sessionMode: LanguageRuntimeSessionMode.Console, notebookUri: undefined, createdTimestamp: 0, startReason: 'test', owner: 'user' },
			sessionState,
			runtimeMetadata: runtime,
			workingDirectory: '',
			hasConsole: true,
			lastUsed: 0,
			localWindowId: 'window',
			suspendedOnClose,
		});
		restoredSessions = [restored('live', RuntimeState.Idle), restored('suspended', RuntimeState.Suspended), restored('closed', RuntimeState.Idle, true)];

		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronConsoleService));
		await vi.waitFor(() => expect(service.positronConsoleInstances).toHaveLength(3));

		expect(service.positronConsoleInstances.map(instance => ({
			state: instance.state,
			text: consoleText(instance),
			suspend: suspendItems(instance),
		}))).toEqual([
			{ state: PositronConsoleState.Starting, text: 'live reconnecting.', suspend: [] },
			{ state: PositronConsoleState.Suspended, text: 'suspended is suspended. Its data is saved on disk.', suspend: [{ actions: [], inProgress: false }] },
			{ state: PositronConsoleState.Suspended, text: 'closed is suspended. Its data is saved on disk.', suspend: [{ actions: [], inProgress: false }] },
		]);
	});
});
