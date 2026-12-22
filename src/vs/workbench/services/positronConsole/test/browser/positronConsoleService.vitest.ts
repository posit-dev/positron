/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILanguageRuntimeService, LanguageRuntimeSessionMode, RuntimeCodeExecutionMode, RuntimeCodeFragmentStatus, RuntimeState } from '../../../languageRuntime/common/languageRuntimeService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IRuntimeSessionService, RuntimeStartMode, SessionStartReasonId } from '../../../runtimeSession/common/runtimeSessionService.js';
import { createTestLanguageRuntimeMetadata, startTestLanguageRuntimeSession } from '../../../runtimeSession/test/common/testRuntimeSessionService.js';
import { CodeAttributionSource, COMPLETENESS_VERIFIED_METADATA_KEY, USER_INITIATED_METADATA_KEY } from '../../common/positronConsoleCodeExecution.js';
import { IConsoleFindWidget, IConsoleFindWidgetFactory, IPositronConsoleInstance } from '../../browser/interfaces/positronConsoleService.js';
import { PositronConsoleService } from '../../browser/positronConsoleService.js';
import { RuntimeItemPendingInput } from '../../browser/classes/runtimeItemPendingInput.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IViewsService } from '../../../views/common/viewsService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreService } from '../../../runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import type { IInputBoundary } from '../../../../../editor/common/languages.js';

describe('PositronConsoleService', () => {

	const ctx = createTestContainer()
		.withWorkbenchServices()
		// Console instances create a find widget on construction; the widget itself is UI that
		// nothing here exercises.
		.stub(IConsoleFindWidgetFactory, {
			createFindWidget: () => stubInterface<IConsoleFindWidget>({
				onDidHide: Event.None,
				refreshSearch: () => { },
				dispose: () => { }
			})
		})
		.build();

	it('clears the active console instance when the active console is deleted', async () => {
		const consoleService = ctx.disposables.add(
			ctx.instantiationService.createInstance(PositronConsoleService));
		const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
		expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(session.sessionId);

		const active: (IPositronConsoleInstance | undefined)[] = [];
		ctx.disposables.add(consoleService.onDidChangeActivePositronConsoleInstance(
			instance => active.push(instance)));

		// There is no other console to fall back to, so nothing else reports an active console
		// change here: the foreground session becomes `undefined`, which the foreground session
		// handler ignores. Consumers that track the active console -- the extension host behind
		// `positron.window.activeConsoleEditor` among them -- would keep the deleted console.
		consoleService.deletePositronConsoleSession(session.sessionId);

		expect(active.map(instance => instance?.sessionId)).toEqual([undefined]);
		expect(consoleService.activePositronConsoleInstance).toBeUndefined();
	});

	it.each([
		{ name: 'code an extension sent', attribution: { source: CodeAttributionSource.Extension, metadata: { extensionId: 'posit.shiny' } }, expected: { id: SessionStartReasonId.CodeExecutedWithoutSession, requestingExtensionId: 'posit.shiny' } },
		{ name: 'code an extension sent for a file', attribution: { source: CodeAttributionSource.Script, metadata: { extensionId: 'positron.positron-r' } }, expected: { id: SessionStartReasonId.CodeExecutedWithoutSession, requestingExtensionId: 'positron.positron-r' } },
		{ name: 'code a kernel sent through an extension', attribution: { source: CodeAttributionSource.Extension, metadata: { extensionId: 'positron.positron-supervisor', callerSessionId: 'r-notebook-1' } }, expected: { id: SessionStartReasonId.CodeExecutedWithoutSession, requestingExtensionId: undefined } },
		{ name: 'code the user ran from an editor', attribution: { source: CodeAttributionSource.Script }, expected: { id: SessionStartReasonId.UserRanCodeWithoutSession, requestingExtensionId: undefined } },
		{ name: 'code the user ran from the History pane', attribution: { source: CodeAttributionSource.Interactive }, expected: { id: SessionStartReasonId.UserRanCodeWithoutSession, requestingExtensionId: undefined } },
		{ name: 'code from AI chat', attribution: { source: CodeAttributionSource.Assistant }, expected: { id: SessionStartReasonId.AiChatCodeExecutedWithoutSession, requestingExtensionId: undefined } },
		{ name: 'chat code the user ran with Run in Console', attribution: { source: CodeAttributionSource.Assistant, metadata: { [USER_INITIATED_METADATA_KEY]: true } }, expected: { id: SessionStartReasonId.UserRanCodeWithoutSession, requestingExtensionId: undefined } },
		{ name: 'code from an unknown caller', attribution: { source: CodeAttributionSource.Extension }, expected: { id: SessionStartReasonId.CodeExecutedWithoutSession, requestingExtensionId: undefined } },
	])('records why it started a console for $name', async ({ attribution, expected }) => {
		const consoleService = ctx.disposables.add(
			ctx.instantiationService.createInstance(PositronConsoleService));
		const runtime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
		const willStart = Event.toPromise(ctx.get(IRuntimeSessionService).onWillStartSession);

		const executing = consoleService.executeCode(runtime.languageId, undefined, '1 + 1', attribution, false);
		const { session } = await willStart;
		ctx.disposables.add(session);

		const { startReasonId: id, requestingExtensionId } = session.metadata;
		expect({ id, requestingExtensionId }).toEqual(expected);
		await executing.catch(() => { });
	});

	describe('activateConsoleForSession', () => {
		it('makes a connected session the foreground session', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const first = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);

			consoleService.activateConsoleForSession(first.sessionId);

			expect(ctx.get(IRuntimeSessionService).foregroundSession?.sessionId).toBe(first.sessionId);
		});

		it('makes the console active directly when its session never connected', () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const setActive = vi.spyOn(consoleService, 'setActivePositronConsoleSession');

			consoleService.activateConsoleForSession('provisional');

			expect(setActive).toHaveBeenCalledWith('provisional');
		});
	});

	describe('deleteConsole', () => {
		/**
		 * Starts a session, makes deleting it throw, and deletes its console.
		 * @param removedBeforeThrowing Whether the session is gone when the deletion throws.
		 * @returns What deleteConsole returned and the notifications it showed.
		 */
		async function deleteConsoleThatThrows(removedBeforeThrowing: boolean) {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			const runtimeSessionService = ctx.get(IRuntimeSessionService);
			let registered = true;
			const getSession = runtimeSessionService.getSession.bind(runtimeSessionService);
			vi.spyOn(runtimeSessionService, 'getSession')
				.mockImplementation(sessionId => sessionId === session.sessionId && !registered ? undefined : getSession(sessionId));
			vi.spyOn(runtimeSessionService, 'deleteSession').mockImplementation(async () => {
				registered = !removedBeforeThrowing;
				throw new Error('runtime did not exit');
			});
			const warn = vi.spyOn(ctx.get(INotificationService), 'warn');
			const error = vi.spyOn(ctx.get(INotificationService), 'error');

			const deleted = await consoleService.deleteConsole(session.sessionId);

			return {
				deleted,
				warn: warn.mock.calls.map(([message]) => message),
				error: error.mock.calls.map(([message]) => message),
			};
		}

		it('returns false when the user cancels deleting a busy session', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			vi.spyOn(ctx.get(IRuntimeSessionService), 'deleteSession').mockResolvedValue(false);

			expect(await consoleService.deleteConsole(session.sessionId)).toBe(false);
		});

		describe('of a suspended session', () => {
			async function startSuspended() {
				const consoleService = ctx.disposables.add(
					ctx.instantiationService.createInstance(PositronConsoleService));
				const { sessionId } = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
				const session = ctx.get(IRuntimeSessionService).getSession(sessionId)!;
				vi.spyOn(session, 'getRuntimeState').mockReturnValue(RuntimeState.Suspended);
				const deleteSession = vi.spyOn(ctx.get(IRuntimeSessionService), 'deleteSession').mockResolvedValue(true);
				const confirm = vi.spyOn(ctx.get(IDialogService), 'confirm');
				return { consoleService, session, sessionId, deleteSession, confirm };
			}

			it('keeps it when the user cancels, and asks again next time', async () => {
				const { consoleService, sessionId, deleteSession, confirm } = await startSuspended();
				confirm.mockResolvedValue({ confirmed: false, checkboxChecked: true });

				expect(await consoleService.deleteConsole(sessionId)).toBe(false);
				expect(await consoleService.deleteConsole(sessionId)).toBe(false);

				expect(confirm).toHaveBeenCalledTimes(2);
				expect(deleteSession).not.toHaveBeenCalled();
			});

			it('stops asking once the user confirms with Don\'t show again', async () => {
				const { consoleService, sessionId, deleteSession, confirm } = await startSuspended();
				confirm.mockResolvedValue({ confirmed: true, checkboxChecked: true });

				expect(await consoleService.deleteConsole(sessionId)).toBe(true);
				expect(await consoleService.deleteConsole(sessionId)).toBe(true);

				expect(confirm).toHaveBeenCalledTimes(1);
				expect(deleteSession).toHaveBeenCalledTimes(2);
			});

			it('names the session and the disk space that deleting it frees', async () => {
				const { consoleService, session, sessionId, confirm } = await startSuspended();
				vi.spyOn(ctx.get(IRuntimeSuspendStoreService), 'listSuspendedSessions')
					.mockResolvedValue([stubInterface<IRuntimeSuspendedSessionInfo>({ sessionId, diskBytes: 409 * 1024 * 1024 })]);

				await consoleService.deleteConsole(sessionId);

				const { message, detail } = confirm.mock.calls[0][0];
				expect({ message, detail }).toEqual({
					message: `Delete ${session.runtimeMetadata.languageName} session '${session.dynState.sessionName}'?`,
					detail: 'Its saved data will be permanently deleted, freeing 409MB of disk space. You can\'t undo this action.',
				});
			});

			it('does not ask when the caller already did', async () => {
				const { consoleService, sessionId, confirm } = await startSuspended();

				expect(await consoleService.deleteConsole(sessionId, { skipConfirmation: true })).toBe(true);

				expect(confirm).not.toHaveBeenCalled();
			});
		});

		it('removes a console whose session never connected', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const deletePositronConsoleSession = vi.spyOn(consoleService, 'deletePositronConsoleSession');

			const deleted = await consoleService.deleteConsole('provisional');

			expect({ deleted, removed: deletePositronConsoleSession.mock.calls }).toEqual({ deleted: true, removed: [['provisional']] });
		});

		it('warns that the runtime may still be running when deletion removed the session but threw', async () => {
			expect(await deleteConsoleThatThrows(true)).toEqual({
				deleted: true,
				warn: ['Session deleted, but its runtime may still be running: runtime did not exit'],
				error: [],
			});
		});

		it('reports a failed deletion when the session is still registered', async () => {
			expect(await deleteConsoleThatThrows(false)).toEqual({
				deleted: false,
				warn: [],
				error: ['Failed to delete session: runtime did not exit'],
			});
		});
	});

	describe('completeness-verified code', () => {
		// A boundary provider that never answers, like Ark's LSP while the requesting session is blocked.
		async function startWithHungBoundaryProvider() {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			ctx.disposables.add(ctx.get(ILanguageFeaturesService).inputBoundaryProvider.register(
				{ language: '*', scheme: 'inmemory' },
				{ provideInputBoundaries: () => new Promise<IInputBoundary[]>(() => { }) }
			));
			// Code only goes through the completeness check when the runtime is idle or ready.
			session.setRuntimeState(RuntimeState.Ready);
			const executeSpy = vi.spyOn(session, 'execute');
			return { consoleService, session, executeSpy };
		}

		function run(consoleService: PositronConsoleService, sessionId: string, languageId: string, verified: boolean) {
			const attribution = {
				source: CodeAttributionSource.Extension,
				metadata: verified ? { [COMPLETENESS_VERIFIED_METADATA_KEY]: true } : undefined,
			};
			return consoleService.executeCode(languageId, sessionId, '1 + 1', attribution, false, false,
				RuntimeCodeExecutionMode.Interactive, undefined, 'exec-1', undefined, undefined, true, false);
		}

		const pending = Symbol('pending');
		const settle = <T>(promise: Promise<T>) =>
			Promise.race([promise.then(() => 'resolved' as const), new Promise<typeof pending>(resolve => setTimeout(() => resolve(pending), 200))]);

		it('runs without waiting on a boundary provider that never answers', async () => {
			const { consoleService, session, executeSpy } = await startWithHungBoundaryProvider();

			const outcome = await settle(run(consoleService, session.sessionId, session.runtimeMetadata.languageId, true));

			expect({ outcome, executed: executeSpy.mock.calls.map(call => call[0]) }).toEqual({ outcome: 'resolved', executed: ['1 + 1'] });
		});

		it('waits on a boundary provider that never answers when the code is not marked verified', async () => {
			const { consoleService, session, executeSpy } = await startWithHungBoundaryProvider();

			const outcome = await settle(run(consoleService, session.sessionId, session.runtimeMetadata.languageId, false));

			expect({ outcome, executed: executeSpy.mock.calls.length }).toEqual({ outcome: pending, executed: 0 });

			// Cancel the stuck submission so its listeners do not outlive the test.
			consoleService.positronConsoleInstances.find(instance => instance.sessionId === session.sessionId)?.cancelCodeSubmission();
		});
	});

	describe('preserveActiveTab', () => {
		const attribution = { source: CodeAttributionSource.Extension };

		// Another container (e.g. the Assistant) is the active tab where the Console lives.
		async function startWithOtherContainerShowing() {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			vi.spyOn(ctx.get(IViewDescriptorService), 'getViewContainerByViewId')
				.mockReturnValue(stubInterface<ViewContainer>({ id: 'consoleContainer' }));
			vi.spyOn(ctx.get(IViewDescriptorService), 'getViewContainerLocation').mockReturnValue(ViewContainerLocation.Panel);
			vi.spyOn(ctx.get(IViewsService), 'getVisibleViewContainer')
				.mockReturnValue(stubInterface<ViewContainer>({ id: 'otherContainer' }));
			const openViewSpy = vi.spyOn(ctx.get(IViewsService), 'openView');
			return { consoleService, session, openViewSpy };
		}

		it('runs the code without switching tabs', async () => {
			const { consoleService, session, openViewSpy } = await startWithOtherContainerShowing();

			await consoleService.executeCode(session.runtimeMetadata.languageId, session.sessionId, '1 + 1',
				attribution, false, true, undefined, undefined, 'exec-1', undefined, undefined, true);

			expect(openViewSpy).not.toHaveBeenCalled();
			expect(consoleService.shouldPreserveActiveTab('exec-1')).toBe(true);
		});

		it('reveals the console when the caller also asks for focus', async () => {
			const { consoleService, session, openViewSpy } = await startWithOtherContainerShowing();

			await consoleService.executeCode(session.runtimeMetadata.languageId, session.sessionId, '1 + 1',
				attribution, true, true, undefined, undefined, 'exec-1', undefined, undefined, true);

			expect(openViewSpy).toHaveBeenCalled();
			expect(consoleService.shouldPreserveActiveTab('exec-1')).toBe(false);
		});

		it.each([
			{ preserveActiveTab: true, expected: 'foreground' as const },
			{ preserveActiveTab: false, expected: 'background' as const },
		])('leaves $expected in the foreground after running in a background console when preserveActiveTab is $preserveActiveTab', async ({ preserveActiveTab, expected }) => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const background = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			const foreground = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			const sessions = { foreground, background };

			await consoleService.executeCode(background.runtimeMetadata.languageId, background.sessionId, '1 + 1',
				attribution, false, true, undefined, undefined, 'exec-1', undefined, undefined, preserveActiveTab);

			expect(ctx.get(IRuntimeSessionService).foregroundSession?.sessionId).toBe(sessions[expected].sessionId);
			expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(sessions[expected].sessionId);
		});

		it('runs code in a notebook session that has no console, in the background', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const foreground = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			const notebook = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, {
				sessionMode: LanguageRuntimeSessionMode.Notebook,
				notebookUri: URI.file('/test/notebook.ipynb'),
			});
			notebook.setRuntimeState(RuntimeState.Idle);
			ctx.get(IRuntimeSessionService).foregroundSession = foreground;
			expect(consoleService.positronConsoleInstances.map(instance => instance.sessionId)).not.toContain(notebook.sessionId);

			await consoleService.executeCode(notebook.runtimeMetadata.languageId, notebook.sessionId, '1 + 1',
				attribution, false, true, undefined, undefined, 'exec-1', undefined, undefined, true);

			expect(consoleService.positronConsoleInstances.map(instance => instance.sessionId)).toContain(notebook.sessionId);
			expect(ctx.get(IRuntimeSessionService).foregroundSession?.sessionId).toBe(foreground.sessionId);
			expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(foreground.sessionId);
		});

		it('activates a notebook session\'s new console when no console is active', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const notebook = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, {
				sessionMode: LanguageRuntimeSessionMode.Notebook,
				notebookUri: URI.file('/test/notebook.ipynb'),
			});
			notebook.setRuntimeState(RuntimeState.Idle);
			expect(consoleService.activePositronConsoleInstance).toBeUndefined();

			await consoleService.executeCode(notebook.runtimeMetadata.languageId, notebook.sessionId, '1 + 1',
				attribution, false, true, undefined, undefined, 'exec-1', undefined, undefined, true);

			expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(notebook.sessionId);
			expect(ctx.get(IRuntimeSessionService).foregroundSession?.sessionId).toBe(notebook.sessionId);
		});

		it('does not attach a console to a notebook session that has exited', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const notebook = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, {
				sessionMode: LanguageRuntimeSessionMode.Notebook,
				notebookUri: URI.file('/test/notebook.ipynb'),
			});
			notebook.setRuntimeState(RuntimeState.Exited);

			await expect(consoleService.executeCode(notebook.runtimeMetadata.languageId, notebook.sessionId, '1 + 1',
				attribution, false, true, undefined, undefined, 'exec-1', undefined, undefined, true)).rejects.toThrow();
			expect(consoleService.positronConsoleInstances.map(instance => instance.sessionId)).not.toContain(notebook.sessionId);
		});
	});

	describe('activate: false', () => {
		const attribution = { source: CodeAttributionSource.Extension };

		// Two console sessions; the first is made the foreground and active console.
		async function startTwoSessions() {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const first = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			const second = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			ctx.get(IRuntimeSessionService).foregroundSession = first;
			expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(first.sessionId);
			const openViewSpy = vi.spyOn(ctx.get(IViewsService), 'openView');
			return { consoleService, first, second, openViewSpy };
		}

		it.each([false, true])('runs code in a background session without changing the active console or foreground session (focus: %s)', async (focus) => {
			const { consoleService, first, second, openViewSpy } = await startTwoSessions();
			const firstEnqueueSpy = vi.spyOn(consoleService.positronConsoleInstances.find(instance => instance.sessionId === first.sessionId)!, 'enqueueCode');
			const secondEnqueueSpy = vi.spyOn(consoleService.positronConsoleInstances.find(instance => instance.sessionId === second.sessionId)!, 'enqueueCode');

			await consoleService.executeCode('test', second.sessionId, '1 + 1',
				attribution, focus, true, undefined, undefined, 'exec-1', undefined, undefined, undefined, false);

			expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(first.sessionId);
			expect(ctx.get(IRuntimeSessionService).foregroundSession?.sessionId).toBe(first.sessionId);
			expect(openViewSpy).not.toHaveBeenCalled();
			expect(secondEnqueueSpy).toHaveBeenCalledTimes(1);
			expect(secondEnqueueSpy.mock.calls[0][0]).toBe('1 + 1');
			expect(firstEnqueueSpy).not.toHaveBeenCalled();
		});

		it('remembers a generated execution id with preserveActiveTab so its plots do not switch tabs', async () => {
			const { consoleService, second } = await startTwoSessions();
			const secondEnqueueSpy = vi.spyOn(consoleService.positronConsoleInstances.find(instance => instance.sessionId === second.sessionId)!, 'enqueueCode');

			await consoleService.executeCode('test', second.sessionId, '1 + 1',
				attribution, false, false, undefined, undefined, undefined, undefined, undefined, true, false);

			const executionId = secondEnqueueSpy.mock.calls[0][5];
			expect({
				hasExecutionId: typeof executionId === 'string' && executionId.length > 0,
				shouldPreserveActiveTab: executionId !== undefined && consoleService.shouldPreserveActiveTab(executionId),
			}).toEqual({ hasExecutionId: true, shouldPreserveActiveTab: true });
		});

		it.each([undefined, ''])('rejects activate: false without a session id (%j)', async (sessionId) => {
			const { consoleService, first } = await startTwoSessions();
			const firstInstance = consoleService.positronConsoleInstances.find(instance => instance.sessionId === first.sessionId)!;
			const enqueueSpy = vi.spyOn(firstInstance, 'enqueueCode');

			await expect(consoleService.executeCode('test', sessionId, 'x',
				attribution, false, true, undefined, undefined, 'exec-1', undefined, undefined, undefined, false)).rejects.toThrow();

			expect(enqueueSpy).not.toHaveBeenCalled();
		});
	});

	describe('no session id', () => {
		it('prefers the last active console for the language over the newest one', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const runtime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
			const older = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, { runtime });

			// A newer console for the same language that never becomes active, like a background job.
			// Wait (with margin for early timers) so that its creation timestamp is strictly newer.
			await new Promise(resolve => setTimeout(resolve, 15));
			const newerId = await ctx.get(IRuntimeSessionService).startNewRuntimeSession(
				runtime.runtimeId, 'job', LanguageRuntimeSessionMode.Console, undefined,
				{ id: SessionStartReasonId.CodeRequestedNewSession }, RuntimeStartMode.Starting, false,
				{ owner: 'user', requireNewSession: true, takeForegroundIfEmpty: false });

			ctx.disposables.add(ctx.get(IRuntimeSessionService).getSession(newerId)!);

			// Make a console of another language the active one.
			const otherRuntime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
			const otherLanguageRuntime = { ...otherRuntime, runtimeId: generateUuid(), languageId: 'other' };
			ctx.disposables.add(ctx.get(ILanguageRuntimeService).registerRuntime(otherLanguageRuntime));
			const other = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, { runtime: otherLanguageRuntime });
			expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(other.sessionId);

			const olderSpy = vi.spyOn(consoleService.positronConsoleInstances.find(instance => instance.sessionId === older.sessionId)!, 'enqueueCode').mockImplementation(async () => { });
			const newerSpy = vi.spyOn(consoleService.positronConsoleInstances.find(instance => instance.sessionId === newerId)!, 'enqueueCode').mockImplementation(async () => { });

			await consoleService.executeCode('test', undefined, '1 + 1', { source: CodeAttributionSource.Extension }, false);

			expect([olderSpy.mock.calls.length, newerSpy.mock.calls.length]).toEqual([1, 0]);
		});

		it('skips the last active console when it has exited and uses the newest running one', async () => {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const runtime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
			const older = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, { runtime });

			// A newer, running console for the same language that never becomes active.
			await new Promise(resolve => setTimeout(resolve, 15));
			const newerId = await ctx.get(IRuntimeSessionService).startNewRuntimeSession(
				runtime.runtimeId, 'job', LanguageRuntimeSessionMode.Console, undefined,
				{ id: SessionStartReasonId.CodeRequestedNewSession }, RuntimeStartMode.Starting, false,
				{ owner: 'user', requireNewSession: true, takeForegroundIfEmpty: false });
			ctx.disposables.add(ctx.get(IRuntimeSessionService).getSession(newerId)!);

			// Make a console of another language the active one.
			const otherRuntime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
			const otherLanguageRuntime = { ...otherRuntime, runtimeId: generateUuid(), languageId: 'other' };
			ctx.disposables.add(ctx.get(ILanguageRuntimeService).registerRuntime(otherLanguageRuntime));
			const other = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, { runtime: otherLanguageRuntime });
			expect(consoleService.activePositronConsoleInstance?.sessionId).toBe(other.sessionId);

			older.setRuntimeState(RuntimeState.Exited);

			const olderSpy = vi.spyOn(consoleService.positronConsoleInstances.find(instance => instance.sessionId === older.sessionId)!, 'enqueueCode').mockImplementation(async () => { });
			const newerSpy = vi.spyOn(consoleService.positronConsoleInstances.find(instance => instance.sessionId === newerId)!, 'enqueueCode').mockImplementation(async () => { });

			await consoleService.executeCode('test', undefined, '1 + 1', { source: CodeAttributionSource.Extension }, false);

			expect([olderSpy.mock.calls.length, newerSpy.mock.calls.length]).toEqual([0, 1]);
		});
	});

	describe('cancelPendingExecution', () => {
		const attribution = { source: CodeAttributionSource.Extension };

		async function startBusy() {
			const consoleService = ctx.disposables.add(
				ctx.instantiationService.createInstance(PositronConsoleService));
			const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables);
			session.setRuntimeState(RuntimeState.Busy);
			vi.spyOn(session, 'getRuntimeState').mockReturnValue(RuntimeState.Busy);
			const executeSpy = vi.spyOn(session, 'execute');
			const instance = consoleService.positronConsoleInstances.find(i => i.sessionId === session.sessionId)!;
			const run = (code: string, executionId: string) => consoleService.executeCode(
				session.runtimeMetadata.languageId, session.sessionId, code, attribution, false, false,
				undefined, undefined, executionId, undefined, undefined, false, false);
			return { session, instance, executeSpy, run };
		}

		const pendingCode = (instance: IPositronConsoleInstance) =>
			instance.runtimeItems.filter(item => item instanceof RuntimeItemPendingInput).map(item => item.code);

		it('removes only the cancelled code from the queue', async () => {
			const { session, instance, executeSpy, run } = await startBusy();
			vi.spyOn(session, 'isCodeFragmentComplete').mockResolvedValue(RuntimeCodeFragmentStatus.Complete);
			await run('a', 'exec-a');
			await run('b', 'exec-b');
			await run('c', 'exec-c');

			expect(instance.cancelPendingExecution('exec-b')).toBe(true);
			expect(instance.cancelPendingExecution('exec-b')).toBe(false);
			expect(pendingCode(instance)).toEqual(['a\nc']);

			session.setRuntimeState(RuntimeState.Idle);
			await vi.waitFor(() => expect(executeSpy.mock.calls.map(call => call[0])).toEqual(['a', 'c']));
		});

		it('skips code cancelled while it is checked for completeness', async () => {
			const { session, instance, executeSpy, run } = await startBusy();
			const check = new DeferredPromise<RuntimeCodeFragmentStatus>();
			vi.spyOn(session, 'isCodeFragmentComplete')
				.mockReturnValueOnce(check.p)
				.mockResolvedValue(RuntimeCodeFragmentStatus.Complete);
			await run('a', 'exec-a');
			await run('b', 'exec-b');

			session.setRuntimeState(RuntimeState.Idle);
			expect(instance.cancelPendingExecution('exec-a')).toBe(true);
			await check.complete(RuntimeCodeFragmentStatus.Complete);

			await vi.waitFor(() => expect(executeSpy).toHaveBeenCalledTimes(1));
			expect(executeSpy.mock.calls[0][0]).toBe('b');
		});

		it('detaches incomplete code waiting in the input without clearing it', async () => {
			const { session, instance, run } = await startBusy();
			vi.spyOn(session, 'isCodeFragmentComplete').mockResolvedValue(RuntimeCodeFragmentStatus.Incomplete);
			await run('f(', 'exec-a');
			const pending: (string | undefined)[] = [];
			ctx.disposables.add(instance.onDidSetPendingCode(code => pending.push(code)));
			session.setRuntimeState(RuntimeState.Idle);
			await vi.waitFor(() => expect(pending).toEqual(['f(']));

			expect([instance.cancelPendingExecution('exec-a'), instance.cancelPendingExecution('exec-a')]).toEqual([true, false]);
			expect(pending).toEqual(['f(']);
		});
	});
});
