/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpener } from '../../../../../platform/opener/common/opener.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { formatLanguageRuntimeMetadata, formatLanguageRuntimeSession, ILanguageRuntimeInfo, ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionLocation, LanguageRuntimeSessionMode, LanguageStartupBehavior, RuntimeExitReason, RuntimeState } from '../../../languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata, IRuntimeSessionService, IRuntimeSessionWillStartEvent, reviveRuntimeSessionMetadata, RuntimeClientType, RuntimeStartMode, IRuntimeSessionStartReason, SessionStartReasonId, IStartNewRuntimeSessionOptions } from '../../common/runtimeSessionService.js';
import { FORCE_QUIT_GRACE_MS, RuntimeSessionService, SHUTDOWN_GRACE_MS } from '../../common/runtimeSession.js';
import { RuntimeSessionDisplayInfo } from '../../common/runtimeSessionDisplayInfo.js';
import { TestLanguageRuntimeSession, waitForRuntimeState } from './testLanguageRuntimeSession.js';
import { createTestLanguageRuntimeMetadata, startTestLanguageRuntimeSession } from './testRuntimeSessionService.js';
import { createInterpreterVariant, INTERPRETER_DEFINITIONS_KEY, INTERPRETER_DISCOVERY_KEY } from '../../../languageRuntime/common/interpreterDefinitions.js';
import { TestDirectoryFileService, TestRuntimeSessionManager } from '../../../../test/common/positronWorkbenchTestServices.js';
import { TestExtensionService, TestLifecycleService, TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { ILifecycleService } from '../../../lifecycle/common/lifecycle.js';
import { IConfigurationResolverService } from '../../../configurationResolver/common/configurationResolver.js';
import { NotebookSetting } from '../../../../contrib/notebook/common/notebookCommon.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreProvider, IRuntimeSuspendStoreService } from '../../../runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { AI_ENABLED_KEY, AGENT_SESSIONS_ENABLED_KEY } from '../../../../contrib/positronAssistant/common/positronAIConfigurationKeys.js';

type IStartSessionTask = (runtime: ILanguageRuntimeMetadata) => Promise<TestLanguageRuntimeSession>;

describe('Positron - RuntimeSessionService', () => {
	const startReason = 'Test requested to start a runtime session';
	// Not the test helper's default ID, so a hardcoded ID in the service fails the tests.
	const startSource: IRuntimeSessionStartReason = { id: SessionStartReasonId.NewConsoleCommand };
	/** How a session started for `startSource` describes why it started. */
	const startSourceDescription = 'A command requested a new console for this interpreter';
	/** How log lines and errors describe `startSource`. */
	const startSourceLogDescription = `${startSourceDescription} [startReasonId: ${SessionStartReasonId.NewConsoleCommand}]`;
	const notebookUri = URI.file('/path/to/notebook');
	// The default working directory is the parent's fsPath, which carries backslashes on Windows.
	const notebookParent = URI.joinPath(notebookUri, '..').fsPath;

	const ctx = createLightTestContainer()
		.withRuntimeServices()
		.build();

	let languageRuntimeService: ILanguageRuntimeService;
	let runtimeSessionService: IRuntimeSessionService;
	let configService: TestConfigurationService;
	let workspaceTrustManagementService: TestWorkspaceTrustManagementService;
	let configurationResolverService: IConfigurationResolverService;
	let manager: TestRuntimeSessionManager;
	let runtime: ILanguageRuntimeMetadata;
	let anotherRuntime: ILanguageRuntimeMetadata;
	let unrelatedRuntime: ILanguageRuntimeMetadata;
	let sessionName: string;
	let unregisteredRuntime: ILanguageRuntimeMetadata;

	beforeEach(() => {
		languageRuntimeService = ctx.instantiationService.get(ILanguageRuntimeService);
		runtimeSessionService = ctx.instantiationService.get(IRuntimeSessionService);
		configService = ctx.instantiationService.get(IConfigurationService) as TestConfigurationService;
		workspaceTrustManagementService = ctx.instantiationService.get(IWorkspaceTrustManagementService) as TestWorkspaceTrustManagementService;
		configurationResolverService = ctx.instantiationService.get(IConfigurationResolverService);
		manager = TestRuntimeSessionManager.instance;

		// Dispose all sessions when test ends.
		// TODO: Should this happen in RuntimeSessionService.dispose() instead?
		ctx.disposables.add({
			dispose() {
				runtimeSessionService.activeSessions.forEach(session => session.dispose());
			}
		});

		runtime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
		anotherRuntime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
		unrelatedRuntime = createTestLanguageRuntimeMetadata(ctx.instantiationService, ctx.disposables);
		sessionName = runtime.runtimeName;
		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		unregisteredRuntime = {
			runtimeId: 'unregistered-runtime-id',
			runtimeName: 'Unregistered Runtime',
			languageName: 'Test',
			extensionId: new ExtensionIdentifier('test.unregistered'),
		} as unknown as ILanguageRuntimeMetadata;

		// Enable automatic startup.
		configService.setUserConfiguration('interpreters.startupBehavior', LanguageStartupBehavior.Auto);

		// Trust the workspace.
		workspaceTrustManagementService.setWorkspaceTrust(true);
	});

	function startSession(
		runtime: ILanguageRuntimeMetadata,
		sessionMode: LanguageRuntimeSessionMode,
		notebookUri?: URI,
	) {
		return startTestLanguageRuntimeSession(
			ctx.instantiationService,
			ctx.disposables,
			{
				runtime,
				sessionName,
				startReasonId: startSource.id,
				sessionMode,
				notebookUri,
			},
		);
	}

	function startConsole(runtime: ILanguageRuntimeMetadata) {
		return startSession(runtime, LanguageRuntimeSessionMode.Console);
	}

	function startNotebook(runtime: ILanguageRuntimeMetadata, notebookUri_ = notebookUri) {
		return startSession(runtime, LanguageRuntimeSessionMode.Notebook, notebookUri_);
	}

	function assertActiveSessions(expected: ILanguageRuntimeSession[]) {
		const actualSessionIds = runtimeSessionService.activeSessions.map(session => session.sessionId);
		const expectedSessionIds = expected.map(session => session.sessionId);
		expect(actualSessionIds, 'Unexpected active sessions').toEqual(expectedSessionIds);
	}

	function assertConsoleSessionForLanguage(languageId: string, expected: ILanguageRuntimeSession | undefined) {
		const actual = runtimeSessionService.getConsoleSessionForLanguage(languageId);
		const message = expected ?
			`Unexpected last used console session for language '${languageId}'` :
			`Expected no last used console session for language '${languageId}'`;
		expect(actual?.sessionId, message).toBe(expected?.sessionId);
	}

	function assertConsoleSessionForRuntime(
		runtimeId: string,
		expected: ILanguageRuntimeSession | undefined,
	) {
		const actual = runtimeSessionService.getConsoleSessionForRuntime(runtimeId);
		const message = expected ?
			`Unexpected last used console session for runtime '${runtimeId}'` :
			`Expected no last used console session for runtime '${runtimeId}'`;
		expect(actual?.sessionId, message).toBe(expected?.sessionId);
	}

	function assertHasStartingOrRunningConsole(expected: boolean) {
		const actual = runtimeSessionService.hasStartingOrRunningConsole(runtime.languageId);
		const message = expected ?
			'Expected a starting or running console session but there was none' :
			'Expected no starting or running console session but there was one';
		expect(actual, message).toBe(expected);
	}

	function assertNotebookSessionForNotebookUri(
		notebookUri: URI,
		expected: ILanguageRuntimeSession | undefined,
	) {
		const actual = runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
		const message = expected ?
			`Unexpected notebook session for notebook URI '${notebookUri.toString()}'` :
			`Expected no notebook session for notebook URI '${notebookUri.toString()}'`;
		expect(actual?.sessionId, message).toBe(expected?.sessionId);
	}

	function assertSessionWillStart(
		runtime: ILanguageRuntimeMetadata,
		sessionMode: LanguageRuntimeSessionMode,
		action: string,
	) {
		assertActiveSessions([]);
		assertConsoleSessionForLanguage(runtime.languageId, undefined);
		assertConsoleSessionForRuntime(runtime.runtimeId, undefined);
		// TODO: Post multisession, restoring a console does not mark it as starting. Should it?
		assertHasStartingOrRunningConsole(
			sessionMode === LanguageRuntimeSessionMode.Console && action !== 'restore'
		);
		assertNotebookSessionForNotebookUri(notebookUri, undefined);
	}

	/**
	 * Assert that a given session is the current active session.
	 *
	 * For a notebook session, checks that the session is the active notebook session for a given notebook URI.
	 * For a console session, checks that the session is the last used console session for a given runtime and language.
	 */
	function assertCurrentSession(
		runtime: ILanguageRuntimeMetadata,
		notebookUri: URI,
		session: ILanguageRuntimeSession,
	) {
		if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Console) {
			assertConsoleSessionForLanguage(runtime.languageId, session);
			assertConsoleSessionForRuntime(runtime.runtimeId, session);
			assertHasStartingOrRunningConsole(true);
			assertNotebookSessionForNotebookUri(notebookUri, undefined);
		} else if (session.metadata.sessionMode === LanguageRuntimeSessionMode.Notebook) {
			assertConsoleSessionForLanguage(runtime.languageId, undefined);
			assertConsoleSessionForRuntime(runtime.runtimeId, undefined);
			assertHasStartingOrRunningConsole(false);
			assertNotebookSessionForNotebookUri(notebookUri, session);
		}
	}

	async function restoreSession(
		sessionMetadata: IRuntimeSessionMetadata, runtime: ILanguageRuntimeMetadata, activate = true,
	) {
		await runtimeSessionService.restoreRuntimeSession(runtime, sessionMetadata, sessionName, true, activate);

		// Ensure that the session gets disposed after the test.
		const session = runtimeSessionService.getSession(sessionMetadata.sessionId);
		expect(session instanceof TestLanguageRuntimeSession).toBe(true);
		ctx.disposables.add(session as TestLanguageRuntimeSession);

		return session as TestLanguageRuntimeSession;
	}

	function restoreConsole(runtime: ILanguageRuntimeMetadata) {
		const sessionMetadata: IRuntimeSessionMetadata = {
			sessionId: 'test-console-session-id',
			sessionMode: LanguageRuntimeSessionMode.Console,
			createdTimestamp: Date.now(),
			notebookUri: undefined,
			startReason,
			startReasonId: startSource.id,
			owner: 'user',
		};
		return restoreSession(sessionMetadata, runtime);
	}

	function restoreNotebook(runtime: ILanguageRuntimeMetadata) {
		const sessionMetadata: IRuntimeSessionMetadata = {
			sessionId: 'test-notebook-session-id',
			sessionMode: LanguageRuntimeSessionMode.Notebook,
			createdTimestamp: Date.now(),
			notebookUri,
			startReason,
			startReasonId: startSource.id,
			owner: 'user',
		};
		return restoreSession(sessionMetadata, runtime);
	}

	async function autoStartSession(runtime: ILanguageRuntimeMetadata) {
		const sessionId = await runtimeSessionService.autoStartRuntime(runtime, startSource, true);
		expect(sessionId).toBeTruthy();
		const session = runtimeSessionService.getSession(sessionId);
		expect(session instanceof TestLanguageRuntimeSession).toBe(true);
		ctx.disposables.add(session as TestLanguageRuntimeSession);
		return session as TestLanguageRuntimeSession;
	}

	async function selectRuntime(runtime: ILanguageRuntimeMetadata, notebookUri?: URI) {
		await runtimeSessionService.selectRuntime(runtime.runtimeId, startSource, notebookUri);
		let session: ILanguageRuntimeSession | undefined;
		if (notebookUri) {
			session = runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
		} else {
			session = runtimeSessionService.getConsoleSessionForRuntime(runtime.runtimeId);
		}
		expect(session instanceof TestLanguageRuntimeSession, 'No session found after selecting runtime').toBe(true);
		ctx.disposables.add(session as TestLanguageRuntimeSession);
		return session as TestLanguageRuntimeSession;
	}

	const data: { action: string; startConsole: IStartSessionTask; startNotebook?: IStartSessionTask }[] = [
		{ action: 'start', startConsole: startConsole, startNotebook: startNotebook },
		{ action: 'restore', startConsole: restoreConsole, startNotebook: restoreNotebook },
		{ action: 'auto start', startConsole: autoStartSession },
		{ action: 'select', startConsole: selectRuntime },
	];
	for (const { action, startConsole, startNotebook } of data) {

		for (const mode of [LanguageRuntimeSessionMode.Console, LanguageRuntimeSessionMode.Notebook]) {
			const start = mode === LanguageRuntimeSessionMode.Console ? startConsole : startNotebook;
			if (!start) {
				continue;
			}

			it(`${action} ${mode} returns the expected session`, async () => {
				const session = await start(runtime);

				expect(session.getRuntimeState()).toBe(RuntimeState.Starting);
				expect(session.dynState.sessionName).toBe(sessionName);
				expect(session.metadata.sessionMode).toBe(mode);
				// A restored session keeps the description it was saved with.
				expect(session.metadata.startReason).toBe(action === 'restore' ? startReason : startSourceDescription);
				expect(session.metadata.startReasonId).toBe(startSource.id);
				expect(session.runtimeMetadata).toBe(runtime);

				if (mode === LanguageRuntimeSessionMode.Console) {
					expect(session.metadata.notebookUri).toBe(undefined);
				} else {
					expect(session.metadata.notebookUri).toBe(notebookUri);
				}
			});

			it(`${action} ${mode} sets the expected service state`, async () => {
				// Check the initial state.
				assertActiveSessions([]);
				assertConsoleSessionForLanguage(runtime.languageId, undefined);
				assertConsoleSessionForRuntime(runtime.runtimeId, undefined);
				assertHasStartingOrRunningConsole(false);
				assertNotebookSessionForNotebookUri(notebookUri, undefined);

				const promise = start(runtime);

				// Check the state before awaiting the promise.
				assertSessionWillStart(runtime, mode, action);

				const session = await promise;

				// Check the state after awaiting the promise.
				assertActiveSessions([session]);
				assertCurrentSession(runtime, notebookUri, session);
				expect(session.getRuntimeState()).toBe(RuntimeState.Starting);
			});

			it(`${action} ${mode} fires onWillStartSession`, async () => {
				let error: Error | undefined;
				const onWillStartSessionSpy = vi.fn(({ session }: IRuntimeSessionWillStartEvent) => {
					try {
						expect(session.getRuntimeState()).toBe(RuntimeState.Uninitialized);

						// Check the service state when the event is fired.
						assertSessionWillStart(runtime, mode, action);
					} catch (e) {
						error = e as Error;
					}
				});
				ctx.disposables.add(runtimeSessionService.onWillStartSession(onWillStartSessionSpy));
				const session = await start(runtime);

				expect(onWillStartSessionSpy).toHaveBeenCalledOnce();

				const event = onWillStartSessionSpy.mock.calls[0][0];
				if (action === 'restore') {
					expect(event.startMode).toBe(RuntimeStartMode.Reconnecting);
				} else {
					expect(event.startMode).toBe(RuntimeStartMode.Starting);
				}
				expect(event.session.sessionId).toBe(session.sessionId);
				expect(event.activate).toBe(true);

				if (error) { throw error; }
			});

			it(`${action} ${mode} fires onDidStartRuntime`, async () => {
				let error: Error | undefined;
				const onDidStartRuntimeSpy = vi.fn((session: ILanguageRuntimeSession) => {
					try {
						// Check the service state when the event is fired.
						assertActiveSessions([session]);
						if (mode === LanguageRuntimeSessionMode.Console) {
							// TODO: Post multisession, the last used session for the language is set after
							//       the onDidStartRuntime event is fired. If we fix that, we could replace
							//       this if block with assertCurrentSession.
							assertConsoleSessionForLanguage(runtime.languageId, undefined);
							assertConsoleSessionForRuntime(runtime.runtimeId, session);
							assertHasStartingOrRunningConsole(true);
							assertNotebookSessionForNotebookUri(notebookUri, undefined);
						} else {
							assertConsoleSessionForLanguage(runtime.languageId, undefined);
							assertConsoleSessionForRuntime(runtime.runtimeId, undefined);
							assertHasStartingOrRunningConsole(false);
							assertNotebookSessionForNotebookUri(notebookUri, session);
						}
						expect(session.getRuntimeState()).toBe(RuntimeState.Starting);
					} catch (e) {
						error = e as Error;
					}
				});
				ctx.disposables.add(runtimeSessionService.onDidStartRuntime(onDidStartRuntimeSpy));

				const session = await start(runtime);

				expect(onDidStartRuntimeSpy).toHaveBeenCalledOnce();

				const actualSession = onDidStartRuntimeSpy.mock.calls[0][0];
				expect(actualSession.sessionId).toBe(session.sessionId);

				if (error) { throw error; }
			});

			it(`${action} ${mode} fires events in order`, async () => {
				const willStartSession = vi.fn();
				ctx.disposables.add(runtimeSessionService.onWillStartSession(willStartSession));

				const didStartRuntime = vi.fn();
				ctx.disposables.add(runtimeSessionService.onDidStartRuntime(didStartRuntime));

				await start(runtime);

				expect(willStartSession.mock.invocationCallOrder[0]).toBeLessThan(didStartRuntime.mock.invocationCallOrder[0]);
			});

			if (mode === LanguageRuntimeSessionMode.Console) {
				it(`${action} ${mode} sets foregroundSession`, async () => {
					const onDidChangeForegroundSessionSpy = vi.fn();
					ctx.disposables.add(runtimeSessionService.onDidChangeForegroundSession(onDidChangeForegroundSessionSpy));

					const session = await start(runtime);

					expect(runtimeSessionService.foregroundSession?.sessionId).toBe(session.sessionId);

					await waitForRuntimeState(session, RuntimeState.Ready);

					expect(onDidChangeForegroundSessionSpy).toHaveBeenCalled();
				});
			}

			if (action === 'start' || action === 'select') {
				it(`${action} ${mode} throws for unknown runtime`, async () => {
					const runtimeId = 'unknown-runtime-id';
					await expect(
						start({ runtimeId } as unknown as ILanguageRuntimeMetadata), // eslint-disable-line local/code-no-dangerous-type-assertions
					).rejects.toThrow(`No language runtime with id '${runtimeId}' was found.`);
				});
			}

			const createOrRestoreMethod = action === 'restore' ? 'restoreSession' : 'createSession';
			it(`${action} ${mode} encounters ${createOrRestoreMethod}() error`, async () => {
				const error = new Error('Failed to create session');
				const stub = vi.spyOn(manager, createOrRestoreMethod as 'createSession' | 'restoreSession').mockRejectedValue(error);

				await expect(start(runtime)).rejects.toThrow(error.message);

				// If we start now, without createOrRestoreMethod rejecting, it should work.
				stub.mockRestore();
				const session = await start(runtime);

				expect(session.getRuntimeState()).toBe(RuntimeState.Starting);
			});

			it(`${action} ${mode} encounters session.start() error`, async ({ skip }) => {
				// TODO: This test currently fails because selecting the runtime exits early
				//       if a session already exists for the runtime, even if the session is exited
				//       or uninitialized. Is that the expected behavior?
				if (action === 'select' && mode === LanguageRuntimeSessionMode.Console) {
					skip();
				}

				// Listen to the onWillStartSession event and stub session.start() to throw an error.
				const failingStarts: { mockRestore(): void }[] = [];
				const willStartSession = vi.fn((e: IRuntimeSessionWillStartEvent) => {
					failingStarts.push(vi.spyOn(e.session, 'start').mockRejectedValue(new Error('Session failed to start')));
				});
				const willStartSessionDisposable = runtimeSessionService.onWillStartSession(willStartSession);

				const didFailStartRuntime = vi.fn();
				ctx.disposables.add(runtimeSessionService.onDidFailStartRuntime(didFailStartRuntime));

				const didStartRuntime = vi.fn();
				ctx.disposables.add(runtimeSessionService.onDidStartRuntime(didStartRuntime));

				// Start the session. It should error.
				await expect(start(runtime)).rejects.toThrow('Session failed to start');

				// The session should still be created.
				expect(runtimeSessionService.activeSessions.length).toBe(1);
				const session1 = runtimeSessionService.activeSessions[0];
				ctx.disposables.add(session1);

				expect(session1.getRuntimeState()).toBe(RuntimeState.Uninitialized);

				// The session should not be returned by any service methods
				// but is still considered an active session.
				assertActiveSessions([session1]);
				assertConsoleSessionForLanguage(runtime.languageId, undefined);
				if (mode === LanguageRuntimeSessionMode.Console) {
					// TODO: getConsoleSessionForRuntime currently includes uninitialized sessions. Should it?
					assertConsoleSessionForRuntime(runtime.runtimeId, session1);
				} else if (mode === LanguageRuntimeSessionMode.Notebook) {
					assertConsoleSessionForRuntime(runtime.runtimeId, undefined);
				}
				assertHasStartingOrRunningConsole(false);
				assertNotebookSessionForNotebookUri(notebookUri, undefined);

				expect(didFailStartRuntime).toHaveBeenCalledExactlyOnceWith(session1);
				expect(willStartSession.mock.invocationCallOrder[0]).toBeLessThan(didFailStartRuntime.mock.invocationCallOrder[0]);
				expect(didStartRuntime).not.toHaveBeenCalled();

				// If we start now, without session.start() rejecting, it should work.
				// A restore reuses the session object, so remove its stub too.
				willStartSessionDisposable.dispose();
				failingStarts.forEach(spy => spy.mockRestore());
				const session2 = await start(runtime);

				if (action === 'select' || action === 'restore') {
					// Selecting/restoring the same session multiple times overwrites the session in activeSessions.
					// TODO: Should this be the case for selecting?
					assertActiveSessions([session1]);
				} else {
					assertActiveSessions([session1, session2]);
				}

				assertCurrentSession(runtime, notebookUri, session2);
				expect(session2.getRuntimeState()).toBe(RuntimeState.Starting);
			});

			it(`${action} ${mode} concurrently encounters session.start() error`, async ({ skip }) => {
				// TODO: Post multisession, concurrently restoring console sessions has undefined behavior.
				if ((action === 'restore' && mode === LanguageRuntimeSessionMode.Console)) {
					skip();
				}
				// Listen to the onWillStartSession event and stub session.start() to throw an error.
				const failingStarts: { mockRestore(): void }[] = [];
				const willStartSession = vi.fn((e: IRuntimeSessionWillStartEvent) => {
					failingStarts.push(vi.spyOn(e.session, 'start').mockRejectedValue(new Error('Session failed to start')));
				});
				ctx.disposables.add(runtimeSessionService.onWillStartSession(willStartSession));

				// Start twice concurrently. Both should error.
				await Promise.all([
					expect(start(runtime)).rejects.toThrow(),
					expect(start(runtime)).rejects.toThrow(),
				]);
			});

			if (mode === LanguageRuntimeSessionMode.Notebook) {
				it(`${action} ${mode} throws if another runtime is starting for the language`, async () => {
					const error = new Error(`Session for language runtime ${formatLanguageRuntimeMetadata(anotherRuntime)} cannot ` +
						`be started because language runtime ${formatLanguageRuntimeMetadata(runtime)} ` +
						`is already starting for the notebook ${notebookUri.toString()}.`
						+ (action !== 'restore' ? ` Request source: ${startSourceLogDescription}` : ''));

					await expect(
						Promise.all([
							start(runtime),
							start(anotherRuntime),
						]),
					).rejects.toThrow(error.message);
				});

				it(`${action} ${mode} throws if another runtime is running for the language`, async () => {
					const error = new Error(`A notebook for ${formatLanguageRuntimeMetadata(anotherRuntime)} cannot ` +
						`be started because a notebook for ${formatLanguageRuntimeMetadata(runtime)} ` +
						`is already running for the URI ${notebookUri.toString()}.` +
						(action !== 'restore' ? ` Request source: ${startSourceLogDescription}` : ''));

					await start(runtime);
					await expect(
						start(anotherRuntime),
					).rejects.toThrow(error.message);
				});
			}

			it(`${action} ${mode} successively`, async () => {
				const session1 = await start(runtime);
				const session2 = await start(runtime);
				const session3 = await start(runtime);

				if (mode === LanguageRuntimeSessionMode.Notebook
					// Restoring/selecting a console any number of times should return the same session.
					|| (mode === LanguageRuntimeSessionMode.Console
						&& (action === 'restore' || action === 'select'))) {
					expect(session1.sessionId).toBe(session2.sessionId);
					expect(session2.sessionId).toBe(session3.sessionId);

					assertActiveSessions([session1]);
					assertCurrentSession(runtime, notebookUri, session1);
					expect(session1.getRuntimeState()).toBe(RuntimeState.Starting);
				} else if (mode === LanguageRuntimeSessionMode.Console) {
					expect(session1.sessionId).not.toBe(session2.sessionId);
					expect(session2.sessionId).not.toBe(session3.sessionId);

					assertActiveSessions([session1, session2, session3]);
					assertCurrentSession(runtime, notebookUri, session3);
					expect(session1.getRuntimeState()).toBe(RuntimeState.Starting);
					expect(session2.getRuntimeState()).toBe(RuntimeState.Starting);
					expect(session3.getRuntimeState()).toBe(RuntimeState.Starting);
				}
			});

			it(`${action} ${mode} concurrently`, async ({ skip }) => {
				// TODO: Post multisession, concurrently restoring console sessions has undefined behavior.
				if ((action === 'restore' && mode === LanguageRuntimeSessionMode.Console)) {
					skip();
				}
				const [session1, session2, session3] = await Promise.all([start(runtime), start(runtime), start(runtime)]);

				expect(session1.sessionId).toBe(session2.sessionId);
				expect(session2.sessionId).toBe(session3.sessionId);

				assertActiveSessions([session1]);
				assertCurrentSession(runtime, notebookUri, session1);
				expect(session1.getRuntimeState()).toBe(RuntimeState.Starting);
			});

			if (mode === LanguageRuntimeSessionMode.Console) {
				it(`${action} console concurrently with no session manager for runtime (#5615)`, async () => {
					vi.spyOn(manager, 'managesRuntime').mockResolvedValue(false);

					// Start twice concurrently.
					const promise1 = start(runtime);
					const promise2 = start(runtime);

					// Both promises should reject.
					// This was not previously the case since the second call returns a deferred
					// promise that does not necessarily resolve/reject with the first call.
					await expect(promise1).rejects.toThrow();
					await expect(promise2).rejects.toThrow();
				});
			}
		}

		if (startNotebook) {
			it(`${action} console and notebook from the same runtime concurrently`, async () => {
				// Consoles and notebooks shouldn't interfere with each other, even for the same runtime.
				const [consoleSession, notebookSession] = await Promise.all([
					startConsole(runtime),
					startNotebook(runtime),
				]);

				expect(consoleSession.getRuntimeState()).toBe(RuntimeState.Starting);
				expect(notebookSession.getRuntimeState()).toBe(RuntimeState.Starting);

				assertActiveSessions([consoleSession, notebookSession]);
				assertConsoleSessionForLanguage(runtime.languageId, consoleSession);
				assertConsoleSessionForRuntime(runtime.runtimeId, consoleSession);
				assertHasStartingOrRunningConsole(true);
				assertNotebookSessionForNotebookUri(notebookUri, notebookSession);
			});
		}
	}

	it(`start notebook without notebook uri`, async () => {
		await expect(
			startSession(runtime, LanguageRuntimeSessionMode.Notebook, undefined),
		).rejects.toThrow('A notebook URI must be provided when starting a notebook session.');
	});

	it('restore console registers runtime if unregistered', async () => {
		// The runtime should not yet be registered.
		expect(languageRuntimeService.getRegisteredRuntime(unregisteredRuntime.runtimeId)).toBe(undefined);

		await restoreConsole(unregisteredRuntime);

		// The runtime should now be registered. registerRuntime enriches the
		// metadata into a new object, so compare structurally rather than by
		// reference.
		expect(languageRuntimeService.getRegisteredRuntime(unregisteredRuntime.runtimeId)).toEqual(unregisteredRuntime);
	});

	it('auto start validates runtime if unregistered', async () => {
		// The runtime should not yet be registered.
		expect(languageRuntimeService.getRegisteredRuntime(unregisteredRuntime.runtimeId)).toBe(undefined);

		// Update the validator to add extra runtime data.
		const validatedMetadata: Partial<ILanguageRuntimeMetadata> = {
			extraRuntimeData: { someNewKey: 'someNewValue' }
		};
		manager.setValidateMetadata(async (metadata: ILanguageRuntimeMetadata) => {
			return { ...metadata, ...validatedMetadata };
		});

		await autoStartSession(unregisteredRuntime);

		// The validated metadata should now be registered.
		expect(
			languageRuntimeService.getRegisteredRuntime(unregisteredRuntime.runtimeId),
		).toEqual({ ...unregisteredRuntime, ...validatedMetadata });
	});

	it('auto start throws if runtime validation errors', async () => {
		// The runtime should not yet be registered.
		expect(languageRuntimeService.getRegisteredRuntime(unregisteredRuntime.runtimeId)).toBe(undefined);

		// Update the validator to throw.
		const error = new Error('Failed to validate runtime metadata');
		manager.setValidateMetadata(async (_metadata: ILanguageRuntimeMetadata) => {
			throw error;
		});

		await expect(autoStartSession(unregisteredRuntime)).rejects.toThrow(error.message);

		// The runtime should remain unregistered.
		expect(languageRuntimeService.getRegisteredRuntime(unregisteredRuntime.runtimeId)).toBe(undefined);

		// A later attempt must not wait on the failed attempt's start promise.
		manager.setValidateMetadata(async (metadata: ILanguageRuntimeMetadata) => metadata);
		await autoStartSession(unregisteredRuntime);
	});

	describe('interpreter variants', () => {
		const label = 'Variant';

		afterEach(() => {
			manager.setValidateMetadata(async (metadata: ILanguageRuntimeMetadata) => metadata);
		});

		it('auto start rebuilds a stored variant from the validated base runtime', async () => {
			const definition = { language: runtime.languageId, path: runtime.runtimePath, label };
			configService.setUserConfiguration(INTERPRETER_DEFINITIONS_KEY, [definition]);
			const variant = createInterpreterVariant(runtime, definition);
			// Extensions validate a variant as the runtime it derives from.
			manager.setValidateMetadata(async () => runtime);

			const session = await autoStartSession(variant);

			expect([session.runtimeMetadata.runtimeId, session.runtimeMetadata.interpreterDefinition]).toEqual([variant.runtimeId, label]);
		});

		it('auto start fails when the stored variant is no longer defined', async () => {
			configService.setUserConfiguration(INTERPRETER_DEFINITIONS_KEY, []);
			const variant = createInterpreterVariant(runtime, { language: runtime.languageId, path: runtime.runtimePath, label });
			manager.setValidateMetadata(async () => runtime);

			await expect(autoStartSession(variant)).rejects.toThrow('no longer defined');
		});

		describe('when discovery is limited to definitions', () => {
			beforeEach(() => {
				configService.setUserConfiguration(INTERPRETER_DISCOVERY_KEY, 'definitionsOnly');
			});

			afterEach(() => {
				configService.setUserConfiguration(INTERPRETER_DISCOVERY_KEY, 'auto');
			});

			it('auto start refuses a runtime that is not in the definitions', async () => {
				manager.setValidateMetadata(async () => runtime);

				await expect(autoStartSession(unregisteredRuntime)).rejects.toThrow('definitionsOnly');
			});

			it('auto start allows a variant from the definitions', async () => {
				const definition = { language: runtime.languageId, path: runtime.runtimePath, label };
				configService.setUserConfiguration(INTERPRETER_DEFINITIONS_KEY, [definition]);
				const variant = createInterpreterVariant(runtime, definition);
				manager.setValidateMetadata(async () => runtime);

				const session = await autoStartSession(variant);

				expect(session.runtimeMetadata.runtimeId).toBe(variant.runtimeId);
			});
		});
	});

	it('auto start console does nothing if automatic startup is disabled', async () => {
		configService.setUserConfiguration('interpreters.startupBehavior', LanguageStartupBehavior.Disabled);

		const sessionId = await runtimeSessionService.autoStartRuntime(runtime, startSource, true);

		expect(sessionId).toBe('');

		assertActiveSessions([]);
		assertHasStartingOrRunningConsole(false);
		assertConsoleSessionForLanguage(runtime.languageId, undefined);
		assertConsoleSessionForRuntime(runtime.runtimeId, undefined);
		assertNotebookSessionForNotebookUri(notebookUri, undefined);
	});

	for (const action of ['auto start', 'start']) {
		it(`${action} console in an untrusted workspace defers until trust is granted`, async () => {
			workspaceTrustManagementService.setWorkspaceTrust(false);

			let sessionId: string;
			if (action === 'auto start') {
				sessionId = await runtimeSessionService.autoStartRuntime(runtime, startSource, true);
			} else {
				sessionId = await runtimeSessionService.startNewRuntimeSession(
					runtime.runtimeId, sessionName, LanguageRuntimeSessionMode.Console, undefined, startSource, RuntimeStartMode.Starting, true);
			}

			expect(sessionId).toBe('');

			assertActiveSessions([]);
			assertConsoleSessionForLanguage(runtime.languageId, undefined);
			assertConsoleSessionForRuntime(runtime.runtimeId, undefined);
			assertHasStartingOrRunningConsole(false);
			assertNotebookSessionForNotebookUri(notebookUri, undefined);

			workspaceTrustManagementService.setWorkspaceTrust(true);

			// The session should eventually start.
			const session = await Event.toPromise(runtimeSessionService.onDidStartRuntime);
			ctx.disposables.add(session);

			assertActiveSessions([session]);
			assertCurrentSession(runtime, notebookUri, session);
			expect(session.getRuntimeState()).toBe(RuntimeState.Starting);
		});
	}

	it('start notebook in an untrusted workspace throws', async () => {
		workspaceTrustManagementService.setWorkspaceTrust(false);

		await expect(startNotebook(runtime)).rejects.toThrow('Cannot start a notebook session in an untrusted workspace.');
	});

	for (const state of [RuntimeState.Exited, RuntimeState.Uninitialized]) {
		// TODO: This test fails because the console session for the runtime is undefined.
		//       This is because selecting the runtime exits early if a session already
		//       exists for the runtime, even if the session is exited or uninitialized.
		//       Is that the expected behavior?
		it.skip(`select console in '${state}' state`, async () => {
			// Start a console and override its state for this test.
			const session = await startConsole(runtime);
			if (session.getRuntimeState() !== state) {
				session.setRuntimeState(state);
			}

			// Select the same runtime for the console.
			await runtimeSessionService.selectRuntime(runtime.runtimeId, startSource);

			assertActiveSessions([session]);
			assertConsoleSessionForLanguage(runtime.languageId, session);
			assertConsoleSessionForRuntime(runtime.runtimeId, session);
			assertHasStartingOrRunningConsole(true);
			assertNotebookSessionForNotebookUri(notebookUri, undefined);
			expect(session.getRuntimeState()).toBe(RuntimeState.Starting);
		});
	}

	it('select console while another runtime is running for the language', async () => {
		const session1 = await startConsole(anotherRuntime);
		await waitForRuntimeState(session1, RuntimeState.Ready);
		const session2 = await selectRuntime(runtime);

		expect(session1.sessionId).not.toBe(session2.sessionId);

		assertActiveSessions([session1, session2]);
		assertConsoleSessionForLanguage(runtime.languageId, session2);
		assertConsoleSessionForRuntime(runtime.runtimeId, session2);
		assertConsoleSessionForRuntime(anotherRuntime.runtimeId, session1);
		assertHasStartingOrRunningConsole(true);
		expect(session1.getRuntimeState()).toBe(RuntimeState.Ready);
		expect(session2.getRuntimeState()).toBe(RuntimeState.Starting);
	});

	it('select console while another runtime is starting for the language', async () => {
		const [session1, session2] = await Promise.all([
			startConsole(anotherRuntime),
			selectRuntime(runtime),
		]);
		expect(session1.sessionId).not.toBe(session2.sessionId);

		assertActiveSessions([session1, session2]);
		assertConsoleSessionForLanguage(runtime.languageId, session2);
		assertConsoleSessionForRuntime(runtime.runtimeId, session2);
		assertConsoleSessionForRuntime(anotherRuntime.runtimeId, session1);
		assertHasStartingOrRunningConsole(true);
		expect(session1.getRuntimeState()).toBe(RuntimeState.Starting);
		expect(session2.getRuntimeState()).toBe(RuntimeState.Starting);
	});

	it('select console to the same runtime sets the foreground session', async () => {
		const session1 = await startConsole(runtime);

		runtimeSessionService.foregroundSession = undefined;

		const session2 = await selectRuntime(runtime);

		expect(session1).toBe(session2);
		expect(runtimeSessionService.foregroundSession).toBe(session1);
	});

	function restartSession(sessionId: string) {
		return runtimeSessionService.restartSession(sessionId, startReason, false);
	}

	for (const { mode, start } of [
		{ mode: LanguageRuntimeSessionMode.Console, start: startConsole },
		{ mode: LanguageRuntimeSessionMode.Notebook, start: startNotebook },
	]) {
		it(`restart ${mode} throws if session not found`, async () => {
			const sessionId = 'unknown-session-id';
			expect(
				restartSession(sessionId),
			).rejects.toThrow(`No session with ID '${sessionId}' was found.`);
		});

		for (const state of [RuntimeState.Busy, RuntimeState.Idle, RuntimeState.Ready, RuntimeState.Exited]) {
			it(`restart ${mode} in '${state}' state`, async () => {
				// Start the session and wait for it to be ready.
				const session = await start(runtime);
				await waitForRuntimeState(session, RuntimeState.Ready);

				// Set the state to the desired state.
				if (session.getRuntimeState() !== state) {
					session.setRuntimeState(state);
				}

				const willStartSession = vi.fn();
				ctx.disposables.add(runtimeSessionService.onWillStartSession(willStartSession));

				await restartSession(session.sessionId);

				assertActiveSessions([session]);
				assertCurrentSession(runtime, notebookUri, session);
				expect(session.getRuntimeState()).toBe(RuntimeState.Ready);

				expect(willStartSession).toHaveBeenCalledOnce();
				expect(willStartSession).toHaveBeenCalledWith(expect.objectContaining({
					session,
					startMode: RuntimeStartMode.Restarting,
					hasConsole: mode === LanguageRuntimeSessionMode.Console,
					activate: false
				}));
			});

			it(`restart ${mode} in '${state}' state encounters session.restart() error`, async () => {
				// Start the session and wait for it to be ready.
				const session = await start(runtime);
				await waitForRuntimeState(session, RuntimeState.Ready);

				// Set the state to the desired state.
				if (session.getRuntimeState() !== state) {
					session.setRuntimeState(state);
				}

				// Stub session.restart() to reject.
				let restartStub: ReturnType<typeof vi.spyOn>;
				if (state === RuntimeState.Exited) {
					// When in an exited state, we actually call session.start() instead of session.restart().
					restartStub = vi.spyOn(session, 'start').mockRejectedValue(new Error('Session failed to restart'));
				} else {
					restartStub = vi.spyOn(session, 'restart').mockRejectedValue(new Error('Session failed to restart'));
				}

				// Restart the session. It should error.
				await expect(restartSession(session.sessionId)).rejects.toThrow();

				// The session's state should not have changed.
				expect(session.getRuntimeState()).toBe(state);

				// If we restart now, without session.restart() rejecting, it should work.
				restartStub.mockRestore();
				await restartSession(session.sessionId);

				assertActiveSessions([session]);
				assertCurrentSession(runtime, notebookUri, session);
				expect(session.getRuntimeState()).toBe(RuntimeState.Ready);
			});

		}

		// Exit handlers such as R's `.Last` can delay shutdown, so restart uses
		// the same grace period as deletion.
		describe(`restart ${mode} whose runtime is slow to exit`, () => {
			afterEach(() => {
				vi.useRealTimers();
			});

			async function startSlowRestart(shutdownBehavior: 'noExit' | 'noReply' = 'noExit') {
				const session = await start(runtime);
				await waitForRuntimeState(session, RuntimeState.Ready);
				session.shutdownBehavior = shutdownBehavior;
				const warn = vi.spyOn(ctx.instantiationService.get(INotificationService), 'warn');

				vi.useFakeTimers();
				const outcome = restartSession(session.sessionId).then(
					() => 'restarted',
					(error: Error) => error.message,
				);
				return { session, warn, outcome };
			}

			it('does not force a runtime that exits within the grace period', async () => {
				const { session, warn, outcome } = await startSlowRestart();

				await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS - 1);
				session.setRuntimeState(RuntimeState.Exited);
				await vi.advanceTimersByTimeAsync(1);

				expect({
					outcome: await outcome,
					forceQuitCount: session.forceQuitCount,
					warnings: warn.mock.calls.length,
					state: session.getRuntimeState(),
				}).toEqual({ outcome: 'restarted', forceQuitCount: 0, warnings: 0, state: RuntimeState.Ready });
			});

			it('forces the runtime to quit and notifies when it outlasts the grace period', async () => {
				const { session, warn, outcome } = await startSlowRestart();

				// The test runtime chains zero-delay timers after a forced quit, so an
				// extra 100 ms is needed to drain them.
				await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS + 100);

				expect({
					outcome: await outcome,
					forceQuitCount: session.forceQuitCount,
					warnings: warn.mock.calls.map(([message]) => message),
					state: session.getRuntimeState(),
				}).toEqual({
					outcome: 'restarted',
					forceQuitCount: 1,
					warnings: [`${session.dynState.sessionName} did not exit after a restart request and was forced to quit.`],
					state: RuntimeState.Ready,
				});
			});

			it('fails when even a forced quit does not end the runtime', async () => {
				const { session, outcome } = await startSlowRestart();
				session.exitsOnForceQuit = false;

				await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS + FORCE_QUIT_GRACE_MS);

				expect({
					outcome: await outcome,
					forceQuitCount: session.forceQuitCount,
				}).toEqual({
					outcome: `Timed out waiting for runtime ${formatLanguageRuntimeSession(session)} ` +
						`to finish exiting, even after forcing it to quit.`,
					forceQuitCount: 1,
				});
			});

			it('fails once the deadlines pass even if the restart request never returns', async () => {
				const { session, outcome } = await startSlowRestart('noReply');
				session.exitsOnForceQuit = false;

				await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS + FORCE_QUIT_GRACE_MS);

				expect({
					outcome: await outcome,
					forceQuitCount: session.forceQuitCount,
				}).toEqual({
					outcome: `Timed out waiting for runtime ${formatLanguageRuntimeSession(session)} ` +
						`to finish exiting, even after forcing it to quit.`,
					forceQuitCount: 1,
				});
			});

			it('fails when the replacement does not become ready', async () => {
				const { session, outcome } = await startSlowRestart();
				const runtimeInfo = session.runtimeInfo!;
				vi.spyOn(session, 'start').mockImplementation(async () => {
					session.setRuntimeState(RuntimeState.Starting);
					return runtimeInfo;
				});

				session.setRuntimeState(RuntimeState.Exited);
				await vi.advanceTimersByTimeAsync(10_000);

				expect({
					outcome: await outcome,
					forceQuitCount: session.forceQuitCount,
				}).toEqual({
					outcome: `Timed out waiting for runtime ${formatLanguageRuntimeSession(session)} to be 'ready'.`,
					forceQuitCount: 0,
				});
			});
		});

		it(`restart ${mode} in 'uninitialized' state`, async () => {
			// Get a session to the uninitialized state.
			const state = RuntimeState.Uninitialized;

			// Set up console configuration for consistent test behavior
			configService.setUserConfiguration('console.showNotebookConsoles', false);

			const willStartSession = vi.fn((e: IRuntimeSessionWillStartEvent) => {
				vi.spyOn(e.session, 'start').mockRejectedValue(new Error('Session failed to start'));
			});
			const willStartSessionDisposable = runtimeSessionService.onWillStartSession(willStartSession);

			await expect(start(runtime)).rejects.toThrow('Session failed to start');

			expect(runtimeSessionService.activeSessions.length).toBe(1);
			const session = runtimeSessionService.activeSessions[0];
			ctx.disposables.add(session);

			expect(session.getRuntimeState()).toBe(state);

			// Set the state to the desired state.
			willStartSessionDisposable.dispose();

			const willStartSession2 = vi.fn();
			ctx.disposables.add(
				runtimeSessionService.onWillStartSession(willStartSession2)
			);

			await restartSession(session.sessionId);

			// The existing session should remain exited.
			expect(session.getRuntimeState()).toBe(state);

			// A new session should be starting.
			let newSession: ILanguageRuntimeSession | undefined;
			if (mode === LanguageRuntimeSessionMode.Console) {
				newSession = runtimeSessionService.getConsoleSessionForRuntime(runtime.runtimeId);
			} else {
				newSession = runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
			}
			expect(newSession).toBeTruthy();
			ctx.disposables.add(newSession!);

			expect(willStartSession2).toHaveBeenCalledOnce();
			const event = willStartSession2.mock.calls[0][0];
			expect(event.session).toBe(newSession);
			// Since we restarted from an uninitialized state, the start mode is 'starting'.
			expect(event.startMode).toBe(RuntimeStartMode.Starting);
			expect(event.hasConsole).toBe(mode === LanguageRuntimeSessionMode.Console);
			expect(event.activate).toBe(true);

			expect(newSession!.dynState.sessionName).toBe(session.dynState.sessionName);
			expect(newSession!.metadata.sessionMode).toBe(session.metadata.sessionMode);
			expect(newSession!.metadata.notebookUri).toBe(session.metadata.notebookUri);
			expect(newSession!.runtimeMetadata).toBe(session.runtimeMetadata);
			expect(newSession!.metadata.startReasonId).toBe(SessionStartReasonId.RestartUninitializedSession);
			expect(newSession!.metadata.startReason).toBe('A restart was requested before this interpreter had started');

			assertActiveSessions([session, newSession!]);
			assertCurrentSession(runtime, notebookUri, newSession!);
			expect(newSession!.getRuntimeState()).toBe(RuntimeState.Starting);
		});

		it(`restart ${mode} in 'uninitialized' state records the extension that requested the restart`, async () => {
			const willStartSessionDisposable = runtimeSessionService.onWillStartSession(e => {
				vi.spyOn(e.session, 'start').mockRejectedValue(new Error('Session failed to start'));
			});
			await expect(start(runtime)).rejects.toThrow('Session failed to start');
			const session = runtimeSessionService.activeSessions[0];
			ctx.disposables.add(session);
			willStartSessionDisposable.dispose();

			const willStart = Event.toPromise(runtimeSessionService.onWillStartSession);
			await runtimeSessionService.restartSession(session.sessionId, startReason, false, 'posit.shiny');
			const { session: newSession } = await willStart;
			ctx.disposables.add(newSession);

			expect(newSession.metadata.requestingExtensionId).toBe('posit.shiny');
		});

		it(`restart ${mode} in 'starting' state`, async () => {
			const session = await start(runtime);
			expect(session.getRuntimeState()).toBe(RuntimeState.Starting);

			await restartSession(session.sessionId);

			assertActiveSessions([session]);
			assertCurrentSession(runtime, notebookUri, session);
			expect(session.getRuntimeState()).toBe(RuntimeState.Ready);
		});

		it(`restart ${mode} in 'restarting' state`, async () => {
			const session = await start(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			session.restart();
			expect(session.getRuntimeState()).toBe(RuntimeState.Restarting);

			const target = vi.spyOn(session, 'restart');

			await restartSession(session.sessionId);

			assertActiveSessions([session]);
			assertCurrentSession(runtime, notebookUri, session);
			expect(session.getRuntimeState()).toBe(RuntimeState.Ready);

			expect(target).not.toHaveBeenCalled();
		});

		it(`restart ${mode} concurrently`, async () => {
			const session = await start(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			const target = vi.spyOn(session, 'restart');

			await Promise.all([
				restartSession(session.sessionId),
				restartSession(session.sessionId),
				restartSession(session.sessionId),
			]);

			assertActiveSessions([session]);
			assertCurrentSession(runtime, notebookUri, session);
			expect(session.getRuntimeState()).toBe(RuntimeState.Ready);

			expect(target).toHaveBeenCalledOnce();
		});

		it(`restart ${mode} successively`, async () => {
			const session = await start(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			const target = vi.spyOn(session, 'restart');

			await restartSession(session.sessionId);
			await restartSession(session.sessionId);
			await restartSession(session.sessionId);

			assertActiveSessions([session]);
			assertCurrentSession(runtime, notebookUri, session);
			expect(session.getRuntimeState()).toBe(RuntimeState.Ready);

			expect(target).toHaveBeenCalledTimes(3);
		});

		it(`restart ${mode} while 'ready', then start successively`, async () => {
			const session = await start(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			await restartSession(session.sessionId);
			const newSession = await start(runtime);

			if (mode === LanguageRuntimeSessionMode.Notebook) {
				// The existing session for the notebook should be reused.
				expect(session.sessionId).toBe(newSession.sessionId);
				assertActiveSessions([session]);
				assertCurrentSession(runtime, notebookUri, session);
				expect(session.getRuntimeState()).toBe(RuntimeState.Ready);
			} else if (mode === LanguageRuntimeSessionMode.Console) {
				// A new console session should be created.
				expect(session.sessionId).not.toBe(newSession.sessionId);
				assertActiveSessions([session, newSession]);
				assertCurrentSession(runtime, notebookUri, newSession);
				expect(session.getRuntimeState()).toBe(RuntimeState.Ready);
				expect(newSession.getRuntimeState()).toBe(RuntimeState.Starting);
			}
		});

		it(`restart ${mode} while 'ready', then start concurrently`, async () => {
			const session = await start(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			const [, newSession] = await Promise.all([restartSession(session.sessionId), start(runtime)]);

			if (mode === LanguageRuntimeSessionMode.Notebook) {
				// The start joins the restart, so the existing session is reused.
				expect(session.sessionId).toBe(newSession.sessionId);
				assertActiveSessions([newSession]);
				assertCurrentSession(runtime, notebookUri, newSession);
				expect(newSession.getRuntimeState()).toBe(RuntimeState.Ready);
			} else if (mode === LanguageRuntimeSessionMode.Console) {
				// A console restart is not joined, so a new console starts.
				expect(session.sessionId).not.toBe(newSession.sessionId);
				assertActiveSessions([session, newSession]);
				expect(session.getRuntimeState()).toBe(RuntimeState.Ready);
			}
		});
	}

	async function shutdownNotebook() {
		await runtimeSessionService.shutdownNotebookSession(
			notebookUri, RuntimeExitReason.Shutdown, 'Test requested to shutdown a notebook',
		);
	}

	it('shutdown notebook', async () => {
		const session = await startNotebook(runtime);
		await waitForRuntimeState(session, RuntimeState.Ready);

		await shutdownNotebook();

		assertActiveSessions([]);
		assertNotebookSessionForNotebookUri(notebookUri, undefined);
		expect(session.getRuntimeState()).toBe(RuntimeState.Exited);
	});

	it('select notebook while shutting down notebook', async () => {
		const session = await startNotebook(runtime);
		await waitForRuntimeState(session, RuntimeState.Ready);

		const [, newSession] = await Promise.all([
			shutdownNotebook(),
			selectRuntime(runtime, notebookUri),
		]);

		assertActiveSessions([newSession]);
		assertNotebookSessionForNotebookUri(notebookUri, newSession);
		expect(session.getRuntimeState()).toBe(RuntimeState.Exited);
		expect(newSession.getRuntimeState()).toBe(RuntimeState.Starting);
	});

	it('shutdown notebook while selecting notebook', async () => {
		const [session,] = await Promise.all([
			selectRuntime(runtime, notebookUri),
			shutdownNotebook(),
		]);

		assertActiveSessions([]);
		assertNotebookSessionForNotebookUri(notebookUri, undefined);
		expect(session.getRuntimeState()).toBe(RuntimeState.Exited);
	});

	it(`only one UI comm is created`, async () => {
		// Create the session
		const session = await startConsole(runtime);

		// Wait for a tick to yield the thread (since comm creation is async)
		await timeout(0);

		// At this point, it should have exactly one UI comm
		const uiCommsBefore = await session.listClients(RuntimeClientType.Ui);
		expect(uiCommsBefore.length).toBe(1);

		// Put the session back into the Ready state. This typically triggers
		// the creation of the UI comm as a side effect, but since the UI comm
		// is already open, we shouldn't create another one.
		session.setRuntimeState(RuntimeState.Ready);

		// Wait for a tick to yield the thread (since comm creation is async)
		await timeout(0);

		// We should still have exactly one UI comm
		const uiCommsAfter = await session.listClients(RuntimeClientType.Ui);
		expect(uiCommsAfter.length).toBe(1);
	});

	it(`can set the working directory`, async () => {
		// Create the session
		const session = await startConsole(runtime);
		await timeout(0);

		const dir = '/foo/bar/baz';
		session.setWorkingDirectory(dir);

		expect(session.getWorkingDirectory()).toBe(dir);
	});

	it(`working directory sticks after a restart`, async () => {
		// Create the session
		const session = await startConsole(runtime);
		await timeout(0);

		const dir = '/baz/bar/foo';
		session.setWorkingDirectory(dir);

		// Clear the working directory. This clears the state w/o firing an event.
		session.clearWorkingDirectory();

		// This should restore the working directory to the last state Positron
		// saw.
		await runtimeSessionService.restartSession(session.sessionId, startReason);
		await timeout(0);

		expect(session.getWorkingDirectory()).toBe(dir);
	});

	it('updateNotebookSessionUri updates URI mapping correctly', async () => {
		// Create an untitled notebook URI (simulating new untitled notebook)
		const untitledUri = URI.parse('untitled:notebook.ipynb');

		// Create a new URI (simulating saving the notebook to a file)
		const savedUri = URI.file('/path/to/saved/notebook.ipynb');

		// Start a notebook session with the untitled URI
		const session = await startSession(runtime, LanguageRuntimeSessionMode.Notebook, untitledUri);
		await timeout(0);

		// Ensure the session is retrievable with the untitled URI
		const sessionBeforeUpdate = runtimeSessionService.getNotebookSessionForNotebookUri(untitledUri);
		expect(sessionBeforeUpdate, 'Session should be accessible via untitled URI before update').toBe(session);

		// Update the session's URI
		const returnedSessionId = await runtimeSessionService.updateNotebookSessionUri(untitledUri, savedUri);

		// Verify returned sessionId matches the session's ID
		expect(returnedSessionId, 'Function should return the correct session ID').toBe(session.sessionId);

		// Verify the session is no longer accessible via the old URI
		const oldUriSession = runtimeSessionService.getNotebookSessionForNotebookUri(untitledUri);
		expect(oldUriSession, 'Session should no longer be accessible via old URI').toBe(undefined);

		// Verify the session is accessible via the new URI
		const newUriSession = runtimeSessionService.getNotebookSessionForNotebookUri(savedUri);
		expect(newUriSession, 'Session should be accessible via new URI').toBe(session);

		// Verify the working directory has not changed
		// This is the expected behavior because not all users want the working directory for the notebook session
		// to change automatically. There is a different process for updating the working directory
		expect(session.getWorkingDirectory(), 'Working directory should NOT update to new URI parent folder').toBe('');
	});

	it('updateNotebookSessionUri tells the session its new notebook URIs', async () => {
		const untitledUri = URI.parse('untitled:Untitled-1');
		const savedUri = URI.file('/path/to/saved/doc.qmd');
		const quartoNotebookUri = URI.from({ scheme: 'quarto-cells', path: '/path/to/saved/doc.qmd.ipynb' });
		const session = await startSession(runtime, LanguageRuntimeSessionMode.Notebook, untitledUri);
		await timeout(0);

		await runtimeSessionService.updateNotebookSessionUri(untitledUri, savedUri, { quartoNotebookUri });

		expect(session.notebookUriUpdates).toEqual([
			{ notebookUri: savedUri.toString(), quartoNotebookUri: quartoNotebookUri.toString() },
		]);
	});

	it('updateNotebookSessionUri tells the session its new URI when no Quarto URI is given', async () => {
		const untitledUri = URI.parse('untitled:Untitled-1.ipynb');
		const savedUri = URI.file('/path/to/saved/notebook.ipynb');
		const session = await startSession(runtime, LanguageRuntimeSessionMode.Notebook, untitledUri);
		await timeout(0);

		await runtimeSessionService.updateNotebookSessionUri(untitledUri, savedUri);

		expect(session.notebookUriUpdates).toEqual([
			{ notebookUri: savedUri.toString(), quartoNotebookUri: undefined },
		]);
	});

	it('updateNotebookSessionUri describes the start reason again with the new file name', async () => {
		const untitledUri = URI.parse('untitled:Untitled-1.ipynb');
		const savedUri = URI.file('/path/to/analysis.ipynb');
		const session = await startTestLanguageRuntimeSession(ctx.instantiationService, ctx.disposables, {
			runtime,
			sessionName,
			sessionMode: LanguageRuntimeSessionMode.Notebook,
			notebookUri: untitledUri,
			startReasonId: SessionStartReasonId.NotebookEditorOpened,
		});
		const before = session.metadata.startReason;

		await runtimeSessionService.updateNotebookSessionUri(untitledUri, savedUri);

		expect([before, session.metadata.startReason]).toEqual([
			'Untitled-1.ipynb was opened',
			'analysis.ipynb was opened',
		]);
	});

	it('updateNotebookSessionUri returns undefined when session not found', async () => {
		// Create URIs that don't have associated sessions
		const nonExistentUri = URI.file('/path/to/nonexistent/notebook.ipynb');
		const newUri = URI.file('/path/to/new/notebook.ipynb');

		// Attempt to update a non-existent session
		const returnedSessionId = await runtimeSessionService.updateNotebookSessionUri(nonExistentUri, newUri);

		// Verify no session ID is returned
		expect(returnedSessionId, 'Function should return undefined when no session exists for the old URI').toBe(undefined);
	});

	it('updateSessionName updates session name correctly', async () => {
		// Create a new session
		const session = await startConsole(runtime);
		const otherSession = await startConsole(runtime);

		await waitForRuntimeState(session, RuntimeState.Ready);
		await waitForRuntimeState(otherSession, RuntimeState.Ready);

		expect(session.dynState.sessionName, 'Initial session name should match').toBe(runtime.runtimeName);
		expect(otherSession.dynState.sessionName, 'Initial session name should match').toBe(runtime.runtimeName);

		// Set a new name for the session
		const newName = 'updated-session-name';
		runtimeSessionService.updateSessionName(session.sessionId, newName);

		// Verify the session's name has been updated
		expect(session.dynState.sessionName, 'Session name should be updated correctly').toBe(newName);
		expect(otherSession.dynState.sessionName, 'Other session name should remain unchanged').toBe(runtime.runtimeName);
	});

	describe('Working Directory Configuration', () => {
		it('working directory is applied to notebook sessions when configured', async () => {
			const workingDir = '/custom/working/directory';
			configService.setUserConfiguration(NotebookSetting.workingDirectory, workingDir);

			const session = await startNotebook(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should be set for notebook sessions').toBe(workingDir);
		});

		it('working directory is default for console sessions even when notebook working directory is configured', async () => {
			const workingDir = '/custom/working/directory';
			configService.setUserConfiguration(NotebookSetting.workingDirectory, workingDir);

			const session = await startConsole(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should be undefined for console sessions').toBe(undefined);
		});

		it('working directory is default when configuration is empty string', async () => {
			configService.setUserConfiguration(NotebookSetting.workingDirectory, '');

			const session = await startNotebook(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should be default for empty string').toBe(notebookParent);
		});

		it('working directory is default when configuration is whitespace only', async () => {
			configService.setUserConfiguration(NotebookSetting.workingDirectory, '   ');

			const session = await startNotebook(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should be default for whitespace only').toBe(notebookParent);
		});

		it('working directory supports variable resolution for notebook sessions', async () => {
			const workingDir = '/workspace/folder';
			configService.setUserConfiguration(NotebookSetting.workingDirectory, workingDir);

			// Spy on resolveAsync to track calls during resolution.
			const resolveAsyncSpy = vi.spyOn(configurationResolverService, 'resolveAsync').mockResolvedValue('/resolved/workspace/folder');

			const session = await startNotebook(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should be resolved').toBe('/resolved/workspace/folder');
			expect(resolveAsyncSpy).toHaveBeenCalledOnce();
		});

		it('working directory falls back to default when resolution fails for notebook sessions', async () => {
			const workingDir = '/workspace/folder';
			configService.setUserConfiguration(NotebookSetting.workingDirectory, workingDir);

			// Spy on resolveAsync to fail during resolution.
			const resolveAsyncSpy = vi.spyOn(configurationResolverService, 'resolveAsync').mockRejectedValue(new Error('Resolution failed'));

			const session = await startNotebook(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should fall back to default').toBe(notebookParent);
			expect(resolveAsyncSpy).toHaveBeenCalledOnce();
		});

		it('working directory falls back to default when it doesnt exist', async () => {
			const workingDir = '/non/existent/directory';
			configService.setUserConfiguration(NotebookSetting.workingDirectory, workingDir);

			const session = await startNotebook(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should fall back to default for non-existent directory').toBe(notebookParent);
		});

		it('working directory is resource-scoped for notebook sessions', async () => {
			const workingDir = '/notebook/specific/directory';
			await configService.setUserConfiguration(NotebookSetting.workingDirectory, workingDir, notebookUri);

			const session = await startNotebook(runtime);

			expect(session.metadata.workingDirectory, 'Working directory should be resource-scoped').toBe(workingDir);
		});

		it('working directory differs between console and notebook sessions', async () => {
			const consoleWorkingDir = '/console/directory';
			const notebookWorkingDir = '/notebook/directory';

			await configService.setUserConfiguration(NotebookSetting.workingDirectory, consoleWorkingDir);
			await configService.setUserConfiguration(NotebookSetting.workingDirectory, notebookWorkingDir, notebookUri);

			const consoleSession = await startConsole(runtime);
			const notebookSession = await startNotebook(runtime);

			expect(consoleSession.metadata.workingDirectory, 'Console session should not use working directory configuration').toBe(undefined);
			expect(notebookSession.metadata.workingDirectory, 'Notebook session should use resource-scoped configuration').toBe(notebookWorkingDir);
		});
	});

	describe('getLastActiveConsoleSession', () => {
		it('returns undefined when no console session has been foreground', () => {
			expect(
				runtimeSessionService.getLastActiveConsoleSession(),
				'Expected no last active console session initially'
			).toBe(undefined);
		});

		it('tracks the last console session set as foreground', async () => {
			const session = await startConsole(runtime);
			runtimeSessionService.foregroundSession = session;

			expect(
				runtimeSessionService.getLastActiveConsoleSession()?.sessionId,
				'Expected last active console session to match'
			).toBe(session.sessionId);
		});

		it('tracks the most recent console session across languages', async () => {
			const sessionA = await startConsole(runtime);
			runtimeSessionService.foregroundSession = sessionA;

			const sessionB = await startConsole(anotherRuntime);
			runtimeSessionService.foregroundSession = sessionB;

			expect(
				runtimeSessionService.getLastActiveConsoleSession()?.sessionId,
				'Expected last active console session to be the most recently set'
			).toBe(sessionB.sessionId);
		});

		it('does not track notebook sessions', async () => {
			const notebookSession = await startNotebook(runtime);
			runtimeSessionService.foregroundSession = notebookSession;

			expect(
				runtimeSessionService.getLastActiveConsoleSession(),
				'Expected notebook session not to be tracked as last active console'
			).toBe(undefined);
		});

		it('does not bring a session that is shutting down to the foreground', async () => {
			const sessionA = await startConsole(runtime);
			const sessionB = await startConsole(anotherRuntime);
			runtimeSessionService.foregroundSession = sessionA;

			sessionB.setRuntimeState(RuntimeState.Exiting);
			runtimeSessionService.foregroundSession = sessionB;

			expect(runtimeSessionService.foregroundSession).toBe(sessionA);
			sessionB.setRuntimeState(RuntimeState.Exited);
		});

		it('is cleared when the console session is deleted', async () => {
			const session = await startConsole(runtime);
			runtimeSessionService.foregroundSession = session;

			// Exit and delete the session
			const exitedPromise = waitForRuntimeState(session, RuntimeState.Exited);
			session.setRuntimeState(RuntimeState.Exited);
			await exitedPromise;
			await runtimeSessionService.deleteSession(session.sessionId);

			expect(
				runtimeSessionService.getLastActiveConsoleSession(),
				'Expected last active console session to be cleared after deletion'
			).toBe(undefined);
		});
	});

	describe('foregroundSessionDisplayInfo', () => {
		it('syncs with foreground session when set', async () => {
			const session = await startConsole(runtime);
			runtimeSessionService.foregroundSession = session;

			const displayInfo = runtimeSessionService.foregroundSessionDisplayInfo;
			expect(displayInfo, 'Expected display info to be set when foreground session is set').toBeTruthy();
			expect(displayInfo!.sessionName).toBe(session.dynState.sessionName);
		});

		it('is cleared when foreground session is cleared', async () => {
			const session = await startConsole(runtime);
			runtimeSessionService.foregroundSession = session;
			expect(runtimeSessionService.foregroundSessionDisplayInfo).toBeTruthy();

			runtimeSessionService.foregroundSession = undefined;
			expect(
				runtimeSessionService.foregroundSessionDisplayInfo,
				'Expected display info to be cleared when foreground session is cleared'
			).toBe(undefined);
		});

		it('can be set independently of the foreground session', async () => {
			const session = await startNotebook(runtime);
			// Exit the session, then show a snapshot of it with no foreground session
			const exitedPromise = waitForRuntimeState(session, RuntimeState.Exited);
			session.setRuntimeState(RuntimeState.Exited);
			await exitedPromise;

			runtimeSessionService.foregroundSession = undefined;
			runtimeSessionService.foregroundSessionDisplayInfo = new RuntimeSessionDisplayInfo(session);

			// Display info should be set even though no foreground session
			expect(runtimeSessionService.foregroundSession).toBe(undefined);
			expect(runtimeSessionService.foregroundSessionDisplayInfo).toBeTruthy();
			expect(
				runtimeSessionService.foregroundSessionDisplayInfo!.sessionName,
			).toBe(session.dynState.sessionName);
		});
	});

	describe('session display state', () => {
		test('display state mirrors raw state when not restarting', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			session.setRuntimeState(RuntimeState.Idle);

			expect(runtimeSessionService.getDisplayRuntimeState(session.sessionId))
				.toBe(RuntimeState.Idle);
		});

		test('fires onDidChangeDisplayRuntimeState on raw state change', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			const states: RuntimeState[] = [];
			ctx.disposables.add(runtimeSessionService.onDidChangeDisplayRuntimeState(e => {
				if (e.sessionId === session.sessionId) { states.push(e.state); }
			}));

			session.setRuntimeState(RuntimeState.Busy);
			session.setRuntimeState(RuntimeState.Idle);

			expect(states).toContain(RuntimeState.Busy);
			expect(states).toContain(RuntimeState.Idle);
		});

		test('display state is Restarting while a restart is in flight and idle is transient', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			session.setRuntimeState(RuntimeState.Idle);

			const restart = runtimeSessionService.restartSession(session.sessionId, 'test');

			expect(runtimeSessionService.getDisplayRuntimeState(session.sessionId))
				.toBe(RuntimeState.Restarting);

			session.setRuntimeState(RuntimeState.Idle);
			expect(runtimeSessionService.getDisplayRuntimeState(session.sessionId))
				.toBe(RuntimeState.Restarting);

			await restart;
			expect(runtimeSessionService.getDisplayRuntimeState(session.sessionId))
				.toBe(RuntimeState.Ready);
		});

		test('getDisplayRuntimeState returns undefined for an unknown session', () => {
			expect(runtimeSessionService.getDisplayRuntimeState('no-such-session')).toBeUndefined();
		});

		test('does not fire a duplicate display-state event for an unchanged state', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			session.setRuntimeState(RuntimeState.Idle);

			const states: RuntimeState[] = [];
			ctx.disposables.add(runtimeSessionService.onDidChangeDisplayRuntimeState(e => {
				if (e.sessionId === session.sessionId) { states.push(e.state); }
			}));

			session.setRuntimeState(RuntimeState.Idle);
			session.setRuntimeState(RuntimeState.Idle);

			expect(states).not.toContain(RuntimeState.Idle);
		});

		test('foreground display info reflects Restarting during a foreground restart', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			runtimeSessionService.foregroundSession = session;
			session.setRuntimeState(RuntimeState.Idle);

			const restart = runtimeSessionService.restartSession(session.sessionId, 'test');
			expect(runtimeSessionService.foregroundSessionDisplayInfo?.sessionState)
				.toBe(RuntimeState.Restarting);

			await restart;
		});

		test('fails a pending restart when its session is deleted', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			const gate = new DeferredPromise<void>();
			vi.spyOn(session, 'restart').mockImplementation(() => gate.p);
			const restartOutcome = runtimeSessionService.restartSession(session.sessionId, startReason, false)
				.then(() => 'restarted', () => 'failed');
			await timeout(0);

			await runtimeSessionService.deleteSession(session.sessionId);

			expect({
				display: runtimeSessionService.getDisplayRuntimeState(session.sessionId),
				restartOutcome: await restartOutcome,
			}).toEqual({ display: undefined, restartOutcome: 'failed' });
			gate.complete();
		});

		test('clears display state after the session is deleted', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			expect(runtimeSessionService.getDisplayRuntimeState(session.sessionId)).toBeDefined();

			await runtimeSessionService.deleteSession(session.sessionId);
			expect(runtimeSessionService.getDisplayRuntimeState(session.sessionId)).toBeUndefined();
		});
	});

	describe('reconnecting sessions after an extension host restart', () => {
		// Drive a session to an extension-host disconnect: mark it exited, then
		// fire onDidEndSession with the ExtensionHost reason. The queuing runs on
		// the next tick, so callers await timeout(0) before asserting. A queued
		// (disconnected) session refuses deletion with a distinctive error, which
		// is how we observe whether it was remembered for reconnection.
		async function disconnectViaExtensionHost(session: TestLanguageRuntimeSession) {
			session.setRuntimeState(RuntimeState.Exited);
			session.endSession({ reason: RuntimeExitReason.ExtensionHost });
			await timeout(0);
		}

		it('remembers a Machine session so it can be reconnected', async () => {
			const machineRuntime = createTestLanguageRuntimeMetadata(
				ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Machine);
			const session = await startConsole(machineRuntime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			await disconnectViaExtensionHost(session);

			await expect(runtimeSessionService.deleteSession(session.sessionId))
				.rejects.toThrow(/disconnected/);
		});

		it('remembers a Workspace session so it can be reconnected', async () => {
			const workspaceRuntime = createTestLanguageRuntimeMetadata(
				ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Workspace);
			const session = await startConsole(workspaceRuntime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			await disconnectViaExtensionHost(session);

			await expect(runtimeSessionService.deleteSession(session.sessionId))
				.rejects.toThrow(/disconnected/);
		});

		it('does not remember a Browser session, which cannot be reconnected', async () => {
			const browserRuntime = createTestLanguageRuntimeMetadata(
				ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Browser);
			const session = await startConsole(browserRuntime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			await disconnectViaExtensionHost(session);

			// Not queued for reconnection, so deletion proceeds normally.
			expect(await runtimeSessionService.deleteSession(session.sessionId)).toBe(true);
		});

		it('does not remember a session when the window is shutting down', async () => {
			const machineRuntime = createTestLanguageRuntimeMetadata(
				ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Machine);
			const session = await startConsole(machineRuntime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			// Quitting tears down the extension host too, producing the same
			// exit reason, but there is no reconnect to wait for.
			const lifecycleService = ctx.get(ILifecycleService) as TestLifecycleService;
			lifecycleService.willShutdown = true;
			await disconnectViaExtensionHost(session);

			// Not queued for reconnection, so deletion proceeds normally.
			expect(await runtimeSessionService.deleteSession(session.sessionId)).toBe(true);
		});

		// Reconnecting keeps the session object and swaps only its connection
		// to the extension host, so everything holding the object keeps
		// working. `activate` is false to match the reconnect in the
		// extension-activation handler.
		async function disconnectAndReconnect() {
			const workspaceRuntime = createTestLanguageRuntimeMetadata(
				ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Workspace);
			const session = await startConsole(workspaceRuntime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			runtimeSessionService.foregroundSession = session;

			await disconnectViaExtensionHost(session);
			const reconnected = await restoreSession(
				session.metadata, session.runtimeMetadata, /* activate */ false);

			return { runtime: workspaceRuntime, session, reconnected };
		}

		it('keeps the session object across a reconnect', async () => {
			const { session, reconnected } = await disconnectAndReconnect();

			expect(reconnected).toBe(session);
		});

		it('passes the existing session to the manager when reconnecting', async () => {
			const workspaceRuntime = createTestLanguageRuntimeMetadata(
				ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Workspace);
			const session = await startConsole(workspaceRuntime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			await disconnectViaExtensionHost(session);
			const restore = vi.spyOn(manager, 'restoreSession');

			await restoreSession(session.metadata, session.runtimeMetadata, /* activate */ false);

			expect(restore).toHaveBeenCalledWith(
				session.runtimeMetadata, session.metadata, expect.anything(), session);
		});

		it('fires onWillStartSession with the same session object when reconnecting', async () => {
			const workspaceRuntime = createTestLanguageRuntimeMetadata(
				ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Workspace);
			const session = await startConsole(workspaceRuntime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			await disconnectViaExtensionHost(session);
			const started: { session: unknown; startMode: RuntimeStartMode }[] = [];
			ctx.disposables.add(runtimeSessionService.onWillStartSession(e =>
				started.push({ session: e.session, startMode: e.startMode })));

			await restoreSession(session.metadata, session.runtimeMetadata, /* activate */ false);

			expect(started).toEqual([{ session, startMode: RuntimeStartMode.Reconnecting }]);
		});

		it('reports state changes of the reconnected session once', async () => {
			const { session } = await disconnectAndReconnect();
			const states: RuntimeState[] = [];
			ctx.disposables.add(runtimeSessionService.onDidChangeRuntimeState(e => {
				if (e.session_id === session.sessionId) {
					states.push(e.new_state);
				}
			}));

			session.setRuntimeState(RuntimeState.Busy);

			expect(states).toEqual([RuntimeState.Busy]);
		});

		function openHelpResource() {
			return (runtimeSessionService as unknown as IOpener)
				.open(URI.parse('x-r-help:utils::sessionInfo'));
		}

		it('opens a resource with the reconnected session', async () => {
			const { session } = await disconnectAndReconnect();
			const open = vi.spyOn(session, 'openResource').mockResolvedValue(true);

			expect(await openHelpResource(), 'Expected the resource to be opened').toBe(true);
			expect(open).toHaveBeenCalled();
		});

		it('returns the reconnected session from getConsoleSessionForLanguage', async () => {
			const { runtime: workspaceRuntime, session } = await disconnectAndReconnect();

			expect(runtimeSessionService.getConsoleSessionForLanguage(workspaceRuntime.languageId))
				.toBe(session);
		});

		describe('when the extension comes back', () => {
			/**
			 * Creates a separate service that listens to an extension status
			 * emitter, starts a console in it, and disconnects it.
			 */
			async function disconnectedSession() {
				const onDidChangeExtensionsStatus = ctx.disposables.add(new Emitter<ExtensionIdentifier[]>());
				const extensionService = new TestExtensionService();
				Object.assign(extensionService, { onDidChangeExtensionsStatus: onDidChangeExtensionsStatus.event });
				ctx.instantiationService.stub(IExtensionService, extensionService);
				const service = ctx.disposables.add(ctx.instantiationService.createInstance(RuntimeSessionService));
				ctx.disposables.add(service.registerSessionManager(manager));
				const workspaceRuntime = createTestLanguageRuntimeMetadata(
					ctx.instantiationService, ctx.disposables, LanguageRuntimeSessionLocation.Workspace);
				const sessionId = await service.startNewRuntimeSession(workspaceRuntime.runtimeId, sessionName,
					LanguageRuntimeSessionMode.Console, undefined, startSource, RuntimeStartMode.Starting, true);
				const session = service.getSession(sessionId) as TestLanguageRuntimeSession;
				ctx.disposables.add(session);
				await waitForRuntimeState(session, RuntimeState.Ready);
				await disconnectViaExtensionHost(session);
				const extensionCameBack = () => onDidChangeExtensionsStatus.fire([workspaceRuntime.extensionId]);
				return { service, session, extensionCameBack };
			}

			it('reports a session as disconnected until the extension comes back', async () => {
				const { service, session, extensionCameBack } = await disconnectedSession();
				vi.spyOn(manager, 'validateSession').mockResolvedValue(false);
				const before = service.isSessionDisconnected(session.sessionId);

				extensionCameBack();

				expect({ before, after: service.isSessionDisconnected(session.sessionId) })
					.toEqual({ before: true, after: false });
			});

			it('reconnects a session whose kernel is still alive', async () => {
				const { service, session, extensionCameBack } = await disconnectedSession();

				extensionCameBack();

				await vi.waitFor(() => expect(service.isSessionDisconnected(session.sessionId)).toBe(false));
				await vi.waitFor(() => expect(service.getActiveSession(session.sessionId)?.startMode)
					.toBe(RuntimeStartMode.Reconnecting));
				expect(service.getSession(session.sessionId)).toBe(session);
			});

			it('does not reconnect a session whose kernel is gone, and does not delete it', async () => {
				const { service, session, extensionCameBack } = await disconnectedSession();
				const validateSession = vi.spyOn(manager, 'validateSession').mockResolvedValue(false);
				const restoreSession = vi.spyOn(manager, 'restoreSession');
				const deleted: string[] = [];
				ctx.disposables.add(service.onDidDeleteRuntimeSession(id => deleted.push(id)));

				extensionCameBack();

				await vi.waitFor(() => expect(validateSession).toHaveBeenCalled());
				await Promise.resolve();
				expect({
					validated: validateSession.mock.calls.map(([, sessionId]) => sessionId),
					restored: restoreSession.mock.calls.length,
					deleted,
					kept: service.getSession(session.sessionId) === session,
				}).toEqual({
					validated: [session.sessionId],
					restored: 0,
					deleted: [],
					kept: true,
				});
			});
		});

		it('returns the reconnected session from getLastActiveConsoleSession', async () => {
			const { session } = await disconnectAndReconnect();

			expect(runtimeSessionService.getLastActiveConsoleSession()).toBe(session);
		});
	});

	it('reconnects a session whose language is disabled', async () => {
		configService.setUserConfiguration('interpreters.startupBehavior', LanguageStartupBehavior.Disabled);
		const disabledRuntime = { ...runtime, runtimeId: 'unregistered-disabled-runtime' };

		const session = await restoreConsole(disabledRuntime);

		expect({
			restored: session.runtimeMetadata.runtimeId,
			registered: languageRuntimeService.getRegisteredRuntime(disabledRuntime.runtimeId),
		}).toEqual({
			restored: disabledRuntime.runtimeId,
			registered: undefined,
		});
	});

	describe('userSelected provenance', () => {
		it('is true when the caller marks the start as user selected', async () => {
			const sessionId = await runtimeSessionService.startNewRuntimeSession(
				runtime.runtimeId,
				sessionName,
				LanguageRuntimeSessionMode.Console,
				undefined,
				startSource,
				RuntimeStartMode.Starting,
				true,
				{ userSelected: true },
			);
			const session = runtimeSessionService.getSession(sessionId) as TestLanguageRuntimeSession;
			ctx.disposables.add(session);

			expect(session.metadata.userSelected).toBe(true);
		});

		it('is undefined for plain starts, auto starts, and restores', async () => {
			const started = await startConsole(runtime);
			const autoStarted = await autoStartSession(anotherRuntime);
			const restored = await restoreConsole(unrelatedRuntime);

			expect([
				started.metadata.userSelected,
				autoStarted.metadata.userSelected,
				restored.metadata.userSelected,
			]).toEqual([undefined, undefined, undefined]);
		});

		it('is preserved when a restored session carries it', async () => {
			const sessionMetadata: IRuntimeSessionMetadata = {
				sessionId: 'test-user-selected-restore-id',
				sessionMode: LanguageRuntimeSessionMode.Console,
				createdTimestamp: Date.now(),
				notebookUri: undefined,
				startReason,
				userSelected: true,
				owner: 'user',
			};
			const session = await restoreSession(sessionMetadata, runtime);

			expect(session.metadata.userSelected).toBe(true);
		});
	});

	describe('quartoNotebookUri', () => {
		const quartoSourceUri = URI.file('/path/to/doc.qmd');
		const quartoCellsUri = URI.from({ scheme: 'quarto-cells', path: '/path/to/doc.qmd.ipynb' });

		function startQuartoSession() {
			return runtimeSessionService.startNewRuntimeSession(
				runtime.runtimeId,
				sessionName,
				LanguageRuntimeSessionMode.Notebook,
				quartoSourceUri,
				startSource,
				RuntimeStartMode.Starting,
				false,
				{ quartoNotebookUri: quartoCellsUri },
			);
		}

		it('is copied from the start options, and absent for other sessions', async () => {
			const quarto = runtimeSessionService.getSession(await startQuartoSession()) as TestLanguageRuntimeSession;
			ctx.disposables.add(quarto);
			const notebook = await startNotebook(anotherRuntime);
			const console = await startConsole(unrelatedRuntime);

			expect([
				quarto.metadata.quartoNotebookUri?.toString(),
				notebook.metadata.quartoNotebookUri,
				console.metadata.quartoNotebookUri,
			]).toEqual([quartoCellsUri.toString(), undefined, undefined]);
		});

		it('follows the document when an untitled session is adopted by its saved file', async () => {
			const untitledUri = URI.from({ scheme: 'untitled', path: 'Untitled-1' });
			const savedUri = URI.file('/path/to/saved.qmd');
			const savedCellsUri = URI.from({ scheme: 'quarto-cells', path: '/path/to/saved.qmd.ipynb' });
			const sessionId = await runtimeSessionService.startNewRuntimeSession(
				runtime.runtimeId, sessionName, LanguageRuntimeSessionMode.Notebook, untitledUri,
				startSource, RuntimeStartMode.Starting, false,
				{ quartoNotebookUri: URI.from({ scheme: 'quarto-cells', path: 'Untitled-1.qmd.ipynb' }) },
			);
			const session = runtimeSessionService.getSession(sessionId) as TestLanguageRuntimeSession;
			ctx.disposables.add(session);
			await timeout(0);

			await runtimeSessionService.updateNotebookSessionUri(untitledUri, savedUri, { quartoNotebookUri: savedCellsUri });

			expect(session.metadata.quartoNotebookUri?.toString()).toBe(savedCellsUri.toString());
		});

		it('keeps the Quarto notebook URI when an uninitialized session is started again', async () => {
			configService.setUserConfiguration('console.showNotebookConsoles', false);
			const failFirstStart = runtimeSessionService.onWillStartSession(e => {
				vi.spyOn(e.session, 'start').mockRejectedValue(new Error('Session failed to start'));
			});
			await expect(startQuartoSession()).rejects.toThrow('Session failed to start');
			failFirstStart.dispose();
			const uninitialized = runtimeSessionService.activeSessions[0];
			ctx.disposables.add(uninitialized);

			await restartSession(uninitialized.sessionId);

			const restarted = runtimeSessionService.getNotebookSessionForNotebookUri(quartoSourceUri)!;
			ctx.disposables.add(restarted);
			expect({
				isNewSession: restarted !== uninitialized,
				quartoNotebookUri: restarted.metadata.quartoNotebookUri?.toString(),
			}).toEqual({ isNewSession: true, quartoNotebookUri: quartoCellsUri.toString() });
		});
	});

	describe('agent owner', () => {
		async function startConsoleOwnedByAgent() {
			const userSession = await startConsole(runtime);
			await waitForRuntimeState(userSession, RuntimeState.Ready);

			// Start the way the Positron API does: in the background, with an owner.
			const sessionId = await runtimeSessionService.startNewRuntimeSession(
				anotherRuntime.runtimeId,
				anotherRuntime.runtimeName,
				LanguageRuntimeSessionMode.Console,
				undefined,
				startSource,
				RuntimeStartMode.Starting,
				false,
				{ owner: 'agent' },
			);
			const session = runtimeSessionService.getSession(sessionId) as TestLanguageRuntimeSession;
			ctx.disposables.add(session);
			await waitForRuntimeState(session, RuntimeState.Ready);

			return {
				owner: session.metadata.owner,
				foregroundSessionId: runtimeSessionService.foregroundSession?.sessionId,
				userSessionId: userSession.sessionId,
				sessionId,
			};
		}

		// The owner is recorded whatever the settings say; only how sessions
		// are presented is gated on them.
		it('is kept without taking the foreground while the ai.agentSessions.enabled setting is off', async () => {
			configService.setUserConfiguration(AI_ENABLED_KEY, true);
			configService.setUserConfiguration(AGENT_SESSIONS_ENABLED_KEY, false);

			const result = await startConsoleOwnedByAgent();

			expect({ owner: result.owner, foregroundSessionId: result.foregroundSessionId })
				.toEqual({ owner: 'agent', foregroundSessionId: result.userSessionId });
		});
	});

	describe('starting a console while another is starting', () => {
		const startBackgroundConsole = (options?: IStartNewRuntimeSessionOptions) =>
			runtimeSessionService.startNewRuntimeSession(
				runtime.runtimeId,
				sessionName,
				LanguageRuntimeSessionMode.Console,
				undefined,
				startSource,
				RuntimeStartMode.Starting,
				false,
				options,
			);

		it('coalesces the requests by default', async () => {
			const first = startBackgroundConsole();
			const second = startBackgroundConsole();

			const [firstId, secondId] = await Promise.all([first, second]);

			expect(secondId).toBe(firstId);
		});

		it('starts a separate session once the first start settles when requireNewSession is set', async () => {
			const startedSessionIds: string[] = [];
			let activeSessionIdsWhenSecondWillStart: string[] | undefined;
			ctx.disposables.add(runtimeSessionService.onWillStartSession(e => {
				startedSessionIds.push(e.session.sessionId);
				if (startedSessionIds.length === 2) {
					activeSessionIdsWhenSecondWillStart = runtimeSessionService.activeSessions.map(s => s.sessionId);
				}
			}));

			const first = startBackgroundConsole();
			const second = startBackgroundConsole({ requireNewSession: true });
			const [firstId, secondId] = await Promise.all([first, second]);

			expect({
				distinct: firstId !== secondId,
				startOrder: startedSessionIds,
				activeSessionIdsWhenSecondWillStart,
			}).toEqual({
				distinct: true,
				startOrder: [firstId, secondId],
				activeSessionIdsWhenSecondWillStart: [firstId],
			});
		});

		it('gives each of several requireNewSession requests its own session', async () => {
			const first = startBackgroundConsole();
			const second = startBackgroundConsole({ requireNewSession: true });
			const third = startBackgroundConsole({ requireNewSession: true });

			const ids = await Promise.all([first, second, third]);

			expect(new Set(ids).size).toBe(3);
		});

		it('starts a fresh session when the first start fails and requireNewSession is set', async () => {
			vi.spyOn(manager, 'createSession').mockImplementationOnce(async (runtimeMetadata, sessionMetadata) => {
				const failing = new TestLanguageRuntimeSession(sessionMetadata, runtimeMetadata);
				failing.start = () => Promise.reject(new Error('start failed'));
				return failing;
			});

			const first = startBackgroundConsole();
			const firstOutcome = first.then(() => 'started', () => 'failed');
			const second = startBackgroundConsole({ requireNewSession: true });

			const secondId = await second;
			ctx.disposables.add(runtimeSessionService.getSession(secondId)!);

			expect({
				firstOutcome: await firstOutcome,
				secondStarted: runtimeSessionService.getSession(secondId) !== undefined,
			}).toEqual({ firstOutcome: 'failed', secondStarted: true });
		});

		it('does not join a requireNewSession start in flight', async () => {
			const first = startBackgroundConsole({ requireNewSession: true });
			const second = startBackgroundConsole();

			const [firstId, secondId] = await Promise.all([first, second]);

			expect(secondId).not.toBe(firstId);
		});

		it('does not join a requireNewSession start in flight when auto-starting', async () => {
			const first = startBackgroundConsole({ requireNewSession: true });
			const second = runtimeSessionService.autoStartRuntime(runtime, startSource, false);

			const [firstId, secondId] = await Promise.all([first, second]);

			expect(secondId).not.toBe(firstId);
		});

		it('rejects a requireNewSession start in an untrusted workspace without deferring it', async () => {
			const startedSessionIds: string[] = [];
			ctx.disposables.add(runtimeSessionService.onWillStartSession(e => {
				startedSessionIds.push(e.session.sessionId);
			}));
			workspaceTrustManagementService.setWorkspaceTrust(false);

			const outcome = await startBackgroundConsole({ requireNewSession: true }).then(
				() => 'started', (err: Error) => err.message);
			workspaceTrustManagementService.setWorkspaceTrust(true);
			await timeout(0);

			expect({ outcome, startedSessionIds }).toEqual({
				outcome: `Could not start a new ${runtime.languageName} session because the workspace is not trusted.`,
				startedSessionIds: [],
			});
		});

		/**
		 * Makes the next session that the manager creates or restores wait on
		 * the returned gate before it starts.
		 */
		function gateNextSession(method: 'createSession' | 'restoreSession') {
			const gate = new DeferredPromise<void>();
			const gatedSession = async (runtimeMetadata: ILanguageRuntimeMetadata, sessionMetadata: IRuntimeSessionMetadata) => {
				const session = new TestLanguageRuntimeSession(sessionMetadata, runtimeMetadata);
				const start = session.start.bind(session);
				session.start = async () => {
					await gate.p;
					return start();
				};
				return session;
			};
			if (method === 'createSession') {
				vi.spyOn(manager, 'createSession').mockImplementationOnce(gatedSession);
			} else {
				vi.spyOn(manager, 'restoreSession').mockImplementationOnce(gatedSession);
			}
			return gate;
		}

		const restoredConsoleMetadata = (): IRuntimeSessionMetadata => ({
			sessionId: 'restored-console-session-id',
			sessionMode: LanguageRuntimeSessionMode.Console,
			createdTimestamp: Date.now(),
			notebookUri: undefined,
			startReason,
			startReasonId: startSource.id,
			owner: 'user',
		});

		const restoreConsoleInBackground = () =>
			runtimeSessionService.restoreRuntimeSession(runtime, restoredConsoleMetadata(), sessionName, true, false)
				.then(() => true, () => false);

		const resetValidator = () =>
			manager.setValidateMetadata(async (metadata: ILanguageRuntimeMetadata) => metadata);

		it('keeps a start registered when a console restore of its runtime finishes', async () => {
			const gate = gateNextSession('createSession');
			const first = startBackgroundConsole();
			await timeout(0);

			const restored = await restoreConsoleInBackground();
			const second = startBackgroundConsole();
			gate.complete();
			const [firstId, secondId] = await Promise.all([first, second]);

			expect({ restored, secondJoinedFirst: secondId === firstId })
				.toEqual({ restored: true, secondJoinedFirst: true });
		});

		it('lets a requireNewSession start wait for a gated start after a restore of its runtime finishes', async () => {
			const createSession = vi.spyOn(manager, 'createSession');
			const gate = gateNextSession('createSession');
			const first = startBackgroundConsole();
			await timeout(0);

			const restored = await restoreConsoleInBackground();
			const second = startBackgroundConsole({ requireNewSession: true });
			await timeout(0);
			const before = createSession.mock.calls.length;
			gate.complete();
			await Promise.all([first, second]);

			expect({ restored, before, after: createSession.mock.calls.length })
				.toEqual({ restored: true, before: 1, after: 2 });
		});

		it('keeps a start registered when a console restore of its runtime finishes during it', async () => {
			const createSession = vi.spyOn(manager, 'createSession');
			const restoreGate = gateNextSession('restoreSession');
			const restore = restoreConsoleInBackground();
			await timeout(0);

			// A console restore registers nothing, so this start passes validation.
			const startGate = gateNextSession('createSession');
			const second = startBackgroundConsole();
			await timeout(0);
			restoreGate.complete();
			const restored = await restore;

			// A request that does not join reaches `createSession` only after
			// some awaits, so wait before counting.
			const third = startBackgroundConsole();
			await timeout(0);
			const createSessionCalls = createSession.mock.calls.length;
			startGate.complete();
			const [secondId, thirdId] = await Promise.all([second, third]);

			expect({ restored, createSessionCalls, thirdJoinedSecond: thirdId === secondId })
				.toEqual({ restored: true, createSessionCalls: 1, thirdJoinedSecond: true });
		});

		it('leaves no entry under the old runtime ID when validation changes it', async () => {
			const validatedRuntimeId = 'validated-runtime-id';
			manager.setValidateMetadata(async (metadata: ILanguageRuntimeMetadata) =>
			({ ...metadata, runtimeId: validatedRuntimeId }));
			try {
				const started = async (id: Promise<string>) => {
					const timer = timeout(1000);
					try {
						return await Promise.race([
							id.then(sessionId => sessionId ? 'started' : 'not started', () => 'failed'),
							timer.then(() => 'timed out', () => 'cancelled'),
						]);
					} finally {
						timer.cancel();
					}
				};

				const first = await started(runtimeSessionService.autoStartRuntime(unregisteredRuntime, startSource, false));
				const newRuntimeId = await started(runtimeSessionService.startNewRuntimeSession(
					validatedRuntimeId, sessionName, LanguageRuntimeSessionMode.Console, undefined,
					startSource, RuntimeStartMode.Starting, false));
				const oldRuntimeIdAgain = await started(runtimeSessionService.autoStartRuntime(unregisteredRuntime, startSource, false));

				expect({ first, newRuntimeId, oldRuntimeIdAgain })
					.toEqual({ first: 'started', newRuntimeId: 'started', oldRuntimeIdAgain: 'started' });
			} finally {
				resetValidator();
			}
		});

		it('joins the start in flight when validation changes the runtime ID to one that is starting', async () => {
			const createSession = vi.spyOn(manager, 'createSession');
			const gate = gateNextSession('createSession');
			manager.setValidateMetadata(async () => runtime);
			try {
				const gated = startBackgroundConsole();
				const autoStart = runtimeSessionService.autoStartRuntime(unregisteredRuntime, startSource, false);
				await timeout(0);
				const later = startBackgroundConsole();
				gate.complete();
				const [gatedId, autoStartId, laterId] = await Promise.all([gated, autoStart, later]);

				expect({
					autoStartJoined: autoStartId === gatedId,
					laterStartJoined: laterId === gatedId,
					createSessionCalls: createSession.mock.calls.length,
				}).toEqual({ autoStartJoined: true, laterStartJoined: true, createSessionCalls: 1 });
			} finally {
				resetValidator();
			}
		});

		it('waits for a private start in flight when validation changes the runtime ID to it', async () => {
			const createSession = vi.spyOn(manager, 'createSession');
			const gate = gateNextSession('createSession');
			manager.setValidateMetadata(async () => runtime);
			try {
				const gated = startBackgroundConsole({ requireNewSession: true });
				const autoStart = runtimeSessionService.autoStartRuntime(unregisteredRuntime, startSource, false);
				await timeout(0);
				const createSessionCallsDuringWait = createSession.mock.calls.length;
				gate.complete();
				const [gatedId, autoStartId] = await Promise.all([gated, autoStart]);

				expect({
					createSessionCallsDuringWait,
					autoStartIsOwnSession: !!autoStartId && autoStartId !== gatedId,
					createSessionCallsAfter: createSession.mock.calls.length,
				}).toEqual({ createSessionCallsDuringWait: 1, autoStartIsOwnSession: true, createSessionCallsAfter: 2 });
			} finally {
				resetValidator();
			}
		});

		/** Makes `session.restart()` wait on the returned gate before it restarts. */
		function gateRestart(session: TestLanguageRuntimeSession) {
			const gate = new DeferredPromise<void>();
			const restartNow = session.restart.bind(session);
			vi.spyOn(session, 'restart').mockImplementation(async workingDirectory => {
				await gate.p;
				return restartNow(workingDirectory);
			});
			return gate;
		}

		/**
		 * Makes `session.restart()` exit the kernel, then wait on the returned
		 * gate before it starts the kernel again.
		 */
		function gateRestartWhileExited(session: TestLanguageRuntimeSession) {
			const gate = new DeferredPromise<void>();
			vi.spyOn(session, 'restart').mockImplementation(async () => {
				const exited = waitForRuntimeState(session, RuntimeState.Exited);
				await session.shutdown(RuntimeExitReason.Restart);
				await exited;
				await gate.p;
				await session.start();
			});
			return gate;
		}

		it('restarts a running console without waiting for another console of its runtime to start', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			const restart = vi.spyOn(running, 'restart');
			const gate = gateNextSession('createSession');
			const other = startBackgroundConsole();
			let otherSettled = false;
			other.finally(() => otherSettled = true).catch(() => { });
			await timeout(0);

			const restarting = runtimeSessionService.restartSession(running.sessionId, startReason, false);
			const timer = timeout(1000);
			try {
				const winner = await Promise.race([
					restarting.then(() => 'restart'),
					timer.then(() => 'timeout', () => 'cancelled'),
				]);

				expect({ restartWon: winner === 'restart', restartCalls: restart.mock.calls.length, otherStillStarting: !otherSettled })
					.toEqual({ restartWon: true, restartCalls: 1, otherStillStarting: true });
			} finally {
				timer.cancel();
				gate.complete();
				await Promise.all([other, restarting]);
			}
		});

		it('starts a new console instead of joining a console restart', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			const gate = gateRestart(running);
			const restarting = runtimeSessionService.restartSession(running.sessionId, startReason, false);
			await timeout(0);

			const newConsole = startBackgroundConsole();
			gate.complete();
			const [newId] = await Promise.all([newConsole, restarting]);

			expect({ joinedRestart: newId === running.sessionId }).toEqual({ joinedRestart: false });
		});

		it('counts a restarting console as running while its kernel is exited', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			const gate = gateRestartWhileExited(running);
			const exited = waitForRuntimeState(running, RuntimeState.Exited);
			const restarting = runtimeSessionService.restartSession(running.sessionId, startReason, false);
			await exited;

			expect({
				forLanguage: runtimeSessionService.hasStartingOrRunningConsole(runtime.languageId),
				forAnyLanguage: runtimeSessionService.hasStartingOrRunningConsole(),
			}).toEqual({ forLanguage: true, forAnyLanguage: true });

			gate.complete();
			await restarting;
		});

		it('does not count a restarting notebook session as a console', async () => {
			const notebook = await startNotebook(runtime);
			await waitForRuntimeState(notebook, RuntimeState.Ready);
			const gate = gateRestartWhileExited(notebook);
			const exited = waitForRuntimeState(notebook, RuntimeState.Exited);
			const restarting = runtimeSessionService.restartSession(notebook.sessionId, startReason, false);
			await exited;

			expect({
				forLanguage: runtimeSessionService.hasStartingOrRunningConsole(runtime.languageId),
				forAnyLanguage: runtimeSessionService.hasStartingOrRunningConsole(),
			}).toEqual({ forLanguage: false, forAnyLanguage: false });

			gate.complete();
			await restarting;
		});

		it('fails a console restart when its session is restored during it', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			gateRestart(running);
			const outcome = (restart: Promise<boolean>) => restart.then(() => 'restarted', () => 'failed');
			const firstOutcome = outcome(runtimeSessionService.restartSession(running.sessionId, startReason, false));
			await timeout(0);

			// The restore keeps the session object, so let later restarts through.
			vi.mocked(running.restart).mockRestore();
			const restored = await restoreSession(running.metadata, runtime, false);
			await waitForRuntimeState(restored, RuntimeState.Ready);
			const timer = timeout(1000);
			try {
				const first = await Promise.race([firstOutcome, timer.then(() => 'timed out', () => 'cancelled')]);
				const displayIsRestarting =
					runtimeSessionService.getDisplayRuntimeState(running.sessionId) === RuntimeState.Restarting;
				const later = await Promise.race([
					outcome(runtimeSessionService.restartSession(running.sessionId, startReason, false)),
					timer.then(() => 'timed out', () => 'cancelled'),
				]);

				expect({ first, displayIsRestarting, later })
					.toEqual({ first: 'failed', displayIsRestarting: false, later: 'restarted' });
			} finally {
				timer.cancel();
			}
		});

		it('waits for a console restart when selecting its runtime', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			const gate = gateRestartWhileExited(running);
			const exited = waitForRuntimeState(running, RuntimeState.Exited);
			const restarting = runtimeSessionService.restartSession(running.sessionId, startReason, false);
			await exited;

			let selected = false;
			const selecting = runtimeSessionService.selectRuntime(runtime.runtimeId, startSource)
				.then(() => { selected = true; });
			await timeout(0);
			const selectedDuringRestart = selected;
			gate.complete();
			await Promise.all([restarting, selecting]);

			expect({ selectedDuringRestart, selectedAfterRestart: selected })
				.toEqual({ selectedDuringRestart: false, selectedAfterRestart: true });
		});

		it('fails selecting a runtime whose console restart fails', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			const gate = new DeferredPromise<void>();
			vi.spyOn(running, 'restart').mockImplementation(async () => {
				await gate.p;
				throw new Error('restart failed');
			});
			const restarting = runtimeSessionService.restartSession(running.sessionId, startReason, false)
				.catch(() => { });
			await timeout(0);

			const selecting = runtimeSessionService.selectRuntime(runtime.runtimeId, startSource)
				.then(() => 'selected', () => 'failed');
			gate.complete();
			await restarting;

			expect(await selecting).toBe('failed');
		});

		it('runs a later restart after a failed restart', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			const restart = vi.spyOn(running, 'restart').mockRejectedValueOnce(new Error('restart failed'));

			const firstOutcome = await runtimeSessionService.restartSession(running.sessionId, startReason, false)
				.then(() => 'restarted', () => 'failed');
			await runtimeSessionService.restartSession(running.sessionId, startReason, false);

			expect({ firstOutcome, restartCalls: restart.mock.calls.length })
				.toEqual({ firstOutcome: 'failed', restartCalls: 2 });
		});

		describe('restarting an exited notebook session', () => {
			const startBackgroundNotebook = (notebookRuntime: ILanguageRuntimeMetadata) =>
				runtimeSessionService.startNewRuntimeSession(
					notebookRuntime.runtimeId,
					sessionName,
					LanguageRuntimeSessionMode.Notebook,
					notebookUri,
					startSource,
					RuntimeStartMode.Starting,
					false,
				);

			/**
			 * Starts a notebook session and makes it exit, so that it leaves
			 * the notebook but stays active. The returned spy counts the
			 * session's starts after the exit.
			 */
			async function startExitedNotebook() {
				const session = await startNotebook(runtime);
				await waitForRuntimeState(session, RuntimeState.Ready);
				const exited = waitForRuntimeState(session, RuntimeState.Exited);
				await session.shutdown(RuntimeExitReason.Shutdown);
				await exited;
				return { session, start: vi.spyOn(session, 'start') };
			}

			it('shows Restarting while a notebook restart waits for a start of its notebook', async () => {
				const { session: exited, start } = await startExitedNotebook();
				const gate = gateNextSession('createSession');
				const second = startBackgroundNotebook(runtime);
				await timeout(0);

				const restarting = runtimeSessionService.restartSession(exited.sessionId, startReason, false);
				await timeout(0);
				const displayDuringWait = runtimeSessionService.getDisplayRuntimeState(exited.sessionId);
				gate.complete();
				const [secondId, restarted] = await Promise.all([second, restarting]);

				expect({
					displayDuringWait,
					restarted,
					startCalls: start.mock.calls.length,
					notebookSessionIsSecond: runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri)?.sessionId === secondId,
				}).toEqual({
					displayDuringWait: RuntimeState.Restarting,
					restarted: false,
					startCalls: 0,
					notebookSessionIsSecond: true,
				});
			});

			it('restarts an exited notebook session when no other session took over its notebook', async () => {
				const { session: exited, start } = await startExitedNotebook();

				const restarted = await runtimeSessionService.restartSession(exited.sessionId, startReason, false);

				expect({ restarted, startCalls: start.mock.calls.length }).toEqual({ restarted: true, startCalls: 1 });
			});

			it('waits for a kernel switch of its notebook before restarting an exited notebook session', async () => {
				const { session: exited, start } = await startExitedNotebook();
				const gate = gateNextSession('createSession');
				const second = startBackgroundNotebook(anotherRuntime);
				await timeout(0);

				const restarting = runtimeSessionService.restartSession(exited.sessionId, startReason, false);
				await timeout(0);
				const startCallsDuringWait = start.mock.calls.length;
				// A start of a third runtime is rejected with the name of the
				// runtime that owns the notebook's starting entry.
				const thirdStartError = await startBackgroundNotebook(unrelatedRuntime)
					.then(() => '', (err: Error) => err.message);
				gate.complete();
				const [, restarted] = await Promise.all([second, restarting]);

				expect({
					startCallsDuringWait,
					uriEntryOwnedBySwitch: thirdStartError.includes(
						`because language runtime ${formatLanguageRuntimeMetadata(anotherRuntime)} is already starting`),
					restarted,
					startCallsAfter: start.mock.calls.length,
				}).toEqual({ startCallsDuringWait: 0, uriEntryOwnedBySwitch: true, restarted: false, startCallsAfter: 0 });
			});
		});

		it('restarts a console once when it is asked to restart twice before its state changes', async () => {
			const running = await startConsole(runtime);
			await waitForRuntimeState(running, RuntimeState.Ready);
			// Delay the state change so that both requests reach the restart
			// itself instead of waiting for the Restarting state.
			const restartNow = running.restart.bind(running);
			const restart = vi.spyOn(running, 'restart').mockImplementation(async workingDirectory => {
				await timeout(0);
				return restartNow(workingDirectory);
			});

			await Promise.all([
				runtimeSessionService.restartSession(running.sessionId, startReason, false),
				runtimeSessionService.restartSession(running.sessionId, startReason, false),
			]);

			expect(restart).toHaveBeenCalledOnce();
		});
	});

	describe('takeForegroundIfEmpty', () => {
		const startBackgroundConsole = async (options?: IStartNewRuntimeSessionOptions) => {
			const sessionId = await runtimeSessionService.startNewRuntimeSession(
				runtime.runtimeId,
				sessionName,
				LanguageRuntimeSessionMode.Console,
				undefined,
				startSource,
				RuntimeStartMode.Starting,
				false,
				options,
			);
			ctx.disposables.add(runtimeSessionService.getSession(sessionId)!);
			return sessionId;
		};

		it('becomes the foreground session when none exists, by default', async () => {
			const sessionId = await startBackgroundConsole();

			expect(runtimeSessionService.foregroundSession?.sessionId).toBe(sessionId);
		});

		it('leaves the foreground session unset when false and not activated', async () => {
			await startBackgroundConsole({ takeForegroundIfEmpty: false });

			expect(runtimeSessionService.foregroundSession).toBeUndefined();
		});
	});

	// A failed shutdown must not leave an unusable console registered for
	// other components to act on (https://github.com/posit-dev/positron/issues/15781).
	describe('suspending and resuming a session', () => {
		async function suspendedConsole() {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			await runtimeSessionService.suspendSession(session.sessionId, false);
			return session;
		}

		it('keeps a suspended session active and attached to its runtime', async () => {
			const session = await suspendedConsole();

			expect(session.getRuntimeState()).toBe(RuntimeState.Suspended);
			assertActiveSessions([session]);
			assertConsoleSessionForRuntime(runtime.runtimeId, session);
		});

		it('fires onWillStartSession in resuming mode when the session resumes', async () => {
			const session = await suspendedConsole();
			const onWillStart = vi.fn();
			ctx.disposables.add(runtimeSessionService.onWillStartSession(onWillStart));

			await runtimeSessionService.resumeSession(session.sessionId);
			await waitForRuntimeState(session, RuntimeState.Ready);

			expect(onWillStart.mock.calls.map(([e]) => [e.session.sessionId, e.startMode, e.hasConsole]))
				.toEqual([[session.sessionId, RuntimeStartMode.Resuming, true]]);
		});

		it('restarts a suspended session fresh, as a restart', async () => {
			const session = await suspendedConsole();
			const onWillStart = vi.fn();
			ctx.disposables.add(runtimeSessionService.onWillStartSession(onWillStart));

			expect(await runtimeSessionService.restartSession(session.sessionId, 'test')).toBe(true);

			expect(session.getRuntimeState()).toBe(RuntimeState.Ready);
			expect(onWillStart.mock.calls.map(([e]) => [e.session.sessionId, e.startMode]))
				.toEqual([[session.sessionId, RuntimeStartMode.Restarting]]);
		});

		it('resumes a suspended console of the language in place of auto-starting a new one', async () => {
			const session = await suspendedConsole();

			const sessionId = await runtimeSessionService.autoStartRuntime(runtime, startSource, true);
			await waitForRuntimeState(session, RuntimeState.Ready);

			expect(sessionId).toBe(session.sessionId);
			assertActiveSessions([session]);
		});

		it('refuses to resume a session that is not suspended', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);

			await expect(runtimeSessionService.resumeSession(session.sessionId)).rejects.toThrow();
		});

		it('shuts down a suspended session when it is deleted', async () => {
			const session = await suspendedConsole();

			await runtimeSessionService.deleteSession(session.sessionId);

			expect(session.getRuntimeState()).toBe(RuntimeState.Exited);
			assertActiveSessions([]);
		});
	});

	describe('suspended notebook sessions in the suspend store', () => {
		/** A session restored from the store, which stays suspended until it resumes. */
		class RestoredSuspendedSession extends TestLanguageRuntimeSession {
			private _restored = false;
			override async start(): Promise<ILanguageRuntimeInfo> {
				if (this._restored) {
					return super.start();
				}
				this._restored = true;
				this.setRuntimeState(RuntimeState.Suspended);
				return { banner: '', implementation_version: '', language_version: '' };
			}
		}

		let records: IRuntimeSuspendedSessionInfo[];
		let deleted: string[];
		let updated: [string, IRuntimeSessionMetadata][];

		function stored(sessionId: string, runtime_: ILanguageRuntimeMetadata, suspendedAt: string,
			overrides: Partial<IRuntimeSuspendedSessionInfo> = {}, notebookUri_ = notebookUri): IRuntimeSuspendedSessionInfo {
			return {
				sessionId, sessionName: sessionId, languageId: 'test', state: 'suspended', reason: 'user',
				inCurrentWorkspace: true, skipped: [], suspendedAt, runtimeMetadata: runtime_,
				sessionMetadata: {
					sessionId, sessionMode: LanguageRuntimeSessionMode.Notebook, notebookUri: notebookUri_,
					createdTimestamp: 0, startReason: '', owner: 'user',
				},
				...overrides,
			};
		}

		beforeEach(() => {
			deleted = [];
			updated = [];
			records = [];
			ctx.disposables.add(ctx.instantiationService.get(IRuntimeSuspendStoreService).registerProvider(
				stubInterface<IRuntimeSuspendStoreProvider>({
					onDidChangeStore: Event.None,
					listSuspendedSessions: async () => records,
					deleteSuspendedSession: async sessionId => {
						deleted.push(sessionId);
						records = records.filter(record => record.sessionId !== sessionId);
					},
					updateSessionMetadata: async (sessionId, metadata) => {
						updated.push([sessionId, metadata]);
					},
				})));
			vi.spyOn(manager, 'restoreSession').mockImplementation(async (runtime_, metadata) =>
				new RestoredSuspendedSession(metadata, runtime_));
		});

		it('resumes the newest stored session of the runtime in place of a new one, deleting the others', async () => {
			const otherNotebook = URI.file('/path/to/other');
			records = [
				stored('older', runtime, '2026-12-01T00:00:00Z'),
				stored('newer', runtime, '2026-12-02T00:00:00Z'),
				stored('other-runtime', anotherRuntime, '2026-12-03T00:00:00Z'),
				stored('other-notebook', runtime, '2026-12-01T00:00:00Z', {}, otherNotebook),
				stored('other-workspace', runtime, '2026-12-01T00:00:00Z', { inCurrentWorkspace: false }),
				stored('in-use', runtime, '2026-12-04T00:00:00Z', { state: 'resuming' }),
			];
			const createSession = vi.spyOn(manager, 'createSession');

			const session = await startNotebook(runtime);

			expect({
				sessionId: session.sessionId,
				resumed: session.getRuntimeState() !== RuntimeState.Suspended,
				notebookSession: runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri)?.sessionId,
				deleted: deleted.sort(),
				created: createSession.mock.calls.length,
			}).toEqual({
				sessionId: 'newer',
				resumed: true,
				notebookSession: 'newer',
				deleted: ['older', 'other-runtime'],
				created: 0,
			});
		});

		it('starts a new session when the store has none of the runtime, deleting those of other runtimes', async () => {
			records = [stored('other-runtime', anotherRuntime, '2026-12-03T00:00:00Z')];

			const session = await startNotebook(runtime);

			expect({ newSession: session.sessionId !== 'other-runtime', deleted }).toEqual({ newSession: true, deleted: ['other-runtime'] });
		});

		it('resumes a notebook session of any runtime from the store when asked to', async () => {
			records = [stored('stored', anotherRuntime, '2026-12-03T00:00:00Z')];

			const sessionId = await runtimeSessionService.resumeNotebookSession(notebookUri);

			const session = runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
			expect({ sessionId, notebookSession: session?.sessionId, resumed: session?.getRuntimeState() !== RuntimeState.Suspended })
				.toEqual({ sessionId: 'stored', notebookSession: 'stored', resumed: true });
		});

		it('resumes a suspended console with another interpreter in place of its session object', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			await runtimeSessionService.suspendSession(session.sessionId, false);
			const onWillStart = vi.fn();
			ctx.disposables.add(runtimeSessionService.onWillStartSession(onWillStart));

			await runtimeSessionService.resumeSession(session.sessionId, anotherRuntime);

			const resumed = runtimeSessionService.getSession(session.sessionId)!;
			ctx.disposables.add(resumed);
			expect({
				replaced: resumed !== session,
				runtimeId: resumed.runtimeMetadata.runtimeId,
				resumed: resumed.getRuntimeState() !== RuntimeState.Suspended,
				consoleSession: runtimeSessionService.getConsoleSessionForRuntime(anotherRuntime.runtimeId)?.sessionId,
				oldRuntimeConsole: runtimeSessionService.getConsoleSessionForRuntime(runtime.runtimeId),
				started: onWillStart.mock.calls.map(([e]) => [e.session === resumed, e.startMode, e.hasConsole]),
			}).toEqual({
				replaced: true,
				runtimeId: anotherRuntime.runtimeId,
				resumed: true,
				consoleSession: session.sessionId,
				oldRuntimeConsole: undefined,
				started: [[true, RuntimeStartMode.Reconnecting, true], [true, RuntimeStartMode.Resuming, true]],
			});
		});

		it('resumes a suspended notebook session with another interpreter', async () => {
			const session = await startNotebook(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			await runtimeSessionService.suspendSession(session.sessionId, false);

			const sessionId = await runtimeSessionService.resumeNotebookSession(notebookUri, undefined, anotherRuntime);

			const resumed = runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
			expect({
				sessionId,
				notebookSession: resumed?.sessionId,
				runtimeId: resumed?.runtimeMetadata.runtimeId,
				resumed: resumed?.getRuntimeState() !== RuntimeState.Suspended,
			}).toEqual({ sessionId: session.sessionId, notebookSession: session.sessionId, runtimeId: anotherRuntime.runtimeId, resumed: true });
		});

		it('restores a session without registering its runtime when its interpreter is no longer installed', async () => {
			const gone = { ...runtime, runtimeId: 'gone', runtimePath: '/gone/R' };
			const installed = { ...runtime, runtimeId: 'installed', runtimePath: '/installed/R' };
			vi.spyOn(runtimeSessionService, 'isInterpreterMissing').mockImplementation(async r => r === gone);
			const consoleMetadata = (sessionId: string): IRuntimeSessionMetadata => ({
				sessionId, sessionMode: LanguageRuntimeSessionMode.Console, notebookUri: undefined,
				createdTimestamp: 0, startReason: '', owner: 'user',
			});

			await runtimeSessionService.restoreRuntimeSession(gone, consoleMetadata('gone-session'), 'gone', true, false);
			await runtimeSessionService.restoreRuntimeSession(installed, consoleMetadata('installed-session'), 'installed', true, false);
			ctx.disposables.add(runtimeSessionService.getSession('gone-session')!);
			ctx.disposables.add(runtimeSessionService.getSession('installed-session')!);

			const languageRuntimeService = ctx.instantiationService.get(ILanguageRuntimeService);
			expect({
				restored: runtimeSessionService.getSession('gone-session')?.getRuntimeState(),
				goneRegistered: !!languageRuntimeService.getRegisteredRuntime('gone'),
				installedRegistered: !!languageRuntimeService.getRegisteredRuntime('installed'),
			}).toEqual({ restored: RuntimeState.Suspended, goneRegistered: false, installedRegistered: true });
		});

		it('keeps a suspended session as it was when it cannot be restored with another interpreter', async () => {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			await runtimeSessionService.suspendSession(session.sessionId, false);
			vi.spyOn(manager, 'restoreSession').mockRejectedValue(new Error('no'));

			await expect(runtimeSessionService.resumeSession(session.sessionId, anotherRuntime)).rejects.toThrow('no');

			expect({
				session: runtimeSessionService.getSession(session.sessionId) === session,
				state: session.getRuntimeState(),
				consoleSession: runtimeSessionService.getConsoleSessionForRuntime(runtime.runtimeId) === session,
			}).toEqual({ session: true, state: RuntimeState.Suspended, consoleSession: true });
		});

		it.each(['console', 'notebook'])('returns a suspended %s session to its interpreter when it cannot resume with another', async kind => {
			const session = await (kind === 'console' ? startConsole(runtime) : startNotebook(runtime));
			await waitForRuntimeState(session, RuntimeState.Ready);
			const name = session.dynState.sessionName;
			await runtimeSessionService.suspendSession(session.sessionId, false);
			vi.spyOn(manager, 'restoreSession').mockImplementation(async (runtime_, metadata, sessionName_) => {
				const restored = new RestoredSuspendedSession(metadata, runtime_);
				restored.dynState.sessionName = sessionName_;
				if (runtime_ === anotherRuntime) {
					vi.spyOn(restored, 'resume').mockRejectedValue(new Error('no'));
				}
				return restored;
			});

			await expect(runtimeSessionService.resumeSession(session.sessionId, anotherRuntime)).rejects.toThrow('no');

			const current = runtimeSessionService.getSession(session.sessionId)!;
			ctx.disposables.add(current);
			const mapped = (runtime_: ILanguageRuntimeMetadata) => kind === 'console' ?
				runtimeSessionService.getConsoleSessionForRuntime(runtime_.runtimeId) :
				runtimeSessionService.getNotebookSessionForNotebookUri(notebookUri);
			expect({
				runtimeId: current.runtimeMetadata.runtimeId,
				name: current.dynState.sessionName,
				state: current.getRuntimeState(),
				mapped: mapped(runtime) === current,
			}).toEqual({ runtimeId: runtime.runtimeId, name, state: RuntimeState.Suspended, mapped: true });
		});

		it('resumes the suspended session of a notebook it starts', async () => {
			const session = await startNotebook(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			await runtimeSessionService.suspendSession(session.sessionId, false);

			const sessionId = await runtimeSessionService.startNewRuntimeSession(runtime.runtimeId, sessionName,
				LanguageRuntimeSessionMode.Notebook, notebookUri, startSource, RuntimeStartMode.Starting, false);

			expect({ sessionId, resumed: session.getRuntimeState() !== RuntimeState.Suspended })
				.toEqual({ sessionId: session.sessionId, resumed: true });
		});

		it('deletes the other stored sessions of a notebook when its session suspends', async () => {
			const session = await startNotebook(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			records = [
				stored(session.sessionId, runtime, '2026-12-03T00:00:00Z'),
				stored('older', runtime, '2026-12-01T00:00:00Z'),
				stored('other-workspace', runtime, '2026-12-01T00:00:00Z', { inCurrentWorkspace: false }),
			];

			await runtimeSessionService.suspendSession(session.sessionId, false);

			await vi.waitFor(() => expect(deleted).toEqual(['older']));
		});

		it('moves the sessions of notebooks under a moved folder, in this window and in the store', async () => {
			const folder = URI.file('/path/to');
			const movedFolder = URI.file('/moved');
			const quartoDoc = URI.file('/path/to/report.qmd');
			const session = await startNotebook(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			const closed = stored('closed', runtime, '', {}, quartoDoc);
			records = [
				{ ...closed, sessionMetadata: { ...closed.sessionMetadata!, quartoNotebookUri: URI.from({ scheme: 'quarto-cells', path: '/path/to/report.qmd.ipynb' }) } },
				stored('elsewhere', runtime, '', {}, URI.file('/other/notebook')),
			];

			(ctx.instantiationService.get(IFileService) as TestDirectoryFileService).fireMove(folder, movedFolder);

			await vi.waitFor(() => expect(updated.length).toBe(2));
			expect({
				inWindow: runtimeSessionService.getNotebookSessionForNotebookUri(URI.file('/moved/notebook'))?.sessionId,
				updated: updated.map(([id, metadata]) => [id, metadata.notebookUri?.path, metadata.quartoNotebookUri?.path]).sort(),
			}).toEqual({
				inWindow: session.sessionId,
				updated: [
					['closed', '/moved/report.qmd', '/moved/report.qmd.ipynb'],
					[session.sessionId, '/moved/notebook', undefined],
				].sort(),
			});
		});

		it('prunes the stored sessions whose notebooks are gone', async () => {
			const fileService = ctx.instantiationService.get(IFileService);
			const missing = URI.file('/path/to/missing');
			const unreachable = URI.from({ scheme: 'vscode-remote', path: '/path/to/remote' });
			vi.spyOn(fileService, 'hasProvider').mockImplementation(uri => uri.scheme !== 'vscode-remote');
			vi.spyOn(fileService, 'stat').mockImplementation(async uri => {
				if (uri.path === missing.path) {
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				}
				return stubInterface({});
			});
			records = [
				stored('present', runtime, '', {}, notebookUri),
				stored('missing', runtime, '', { inCurrentWorkspace: false }, missing),
				stored('untitled', runtime, '', {}, URI.from({ scheme: 'untitled', path: 'Untitled-1' })),
				stored('unreachable', runtime, '', {}, unreachable),
			];

			await runtimeSessionService.pruneSuspendedSessions();

			expect(deleted.sort()).toEqual(['missing', 'untitled']);
		});
	});

	describe('deleting a session whose runtime does not exit', () => {
		function spyOnWarnings() {
			return vi.spyOn(ctx.instantiationService.get(INotificationService), 'warn');
		}
		let warn: ReturnType<typeof spyOnWarnings>;

		beforeEach(() => {
			warn = spyOnWarnings();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		async function startReadyConsole() {
			const session = await startConsole(runtime);
			await waitForRuntimeState(session, RuntimeState.Ready);
			return session;
		}


		async function deleteRunningOutGracePeriods(session: TestLanguageRuntimeSession) {
			vi.useFakeTimers();
			const deleted = runtimeSessionService.deleteSession(session.sessionId);
			// Handle a rejection before advancing fake timers to avoid an
			// unhandled rejection from `deleteSession()`.
			const outcome = deleted.then(
				() => 'deleted',
				(error: Error) => error.message,
			);
			await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS + FORCE_QUIT_GRACE_MS);
			return outcome;
		}

		it('does not force a runtime that exits after the shutdown request', async () => {
			const session = await startReadyConsole();

			const outcome = await deleteRunningOutGracePeriods(session);

			expect({
				outcome,
				forceQuitCount: session.forceQuitCount,
				warnings: warn.mock.calls.length,
				registered: runtimeSessionService.getSession(session.sessionId) !== undefined,
			}).toEqual({ outcome: 'deleted', forceQuitCount: 0, warnings: 0, registered: false });
		});

		it('forces the runtime to quit when it does not exit after the shutdown request', async () => {
			const session = await startReadyConsole();
			session.shutdownBehavior = 'noExit';

			const outcome = await deleteRunningOutGracePeriods(session);

			expect({
				outcome,
				forceQuitCount: session.forceQuitCount,
				warnings: warn.mock.calls.map(([message]) => message),
				registered: runtimeSessionService.getSession(session.sessionId) !== undefined,
			}).toEqual({
				outcome: 'deleted',
				forceQuitCount: 1,
				warnings: [`${session.dynState.sessionName} did not exit after a shutdown request and was forced to quit.`],
				registered: false,
			});
		});

		it('forces the runtime to quit when the shutdown request never completes', async () => {
			const session = await startReadyConsole();
			session.shutdownBehavior = 'noReply';

			const outcome = await deleteRunningOutGracePeriods(session);

			expect({
				outcome,
				forceQuitCount: session.forceQuitCount,
				warnings: warn.mock.calls.length,
				registered: runtimeSessionService.getSession(session.sessionId) !== undefined,
			}).toEqual({ outcome: 'deleted', forceQuitCount: 1, warnings: 1, registered: false });
		});

		it('waits for the end event of a runtime that exits as the grace period expires', async () => {
			const session = await startReadyConsole();
			session.shutdownBehavior = 'noExit';

			vi.useFakeTimers();
			let settled = false;
			const outcome = runtimeSessionService.deleteSession(session.sessionId).then(
				() => 'deleted',
				(error: Error) => error.message,
			).finally(() => settled = true);

			// `Exited` arrives before the shutdown timeout, but deletion must
			// wait for `onDidEndSession()` after the timeout.
			await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS - 1);
			session.setRuntimeState(RuntimeState.Exited);
			await vi.advanceTimersByTimeAsync(2);
			const settledBeforeEnd = settled;

			session.endSession();
			await vi.advanceTimersByTimeAsync(0);

			expect({
				settledBeforeEnd,
				outcome: await outcome,
				forceQuitCount: session.forceQuitCount,
				warnings: warn.mock.calls.length,
			}).toEqual({ settledBeforeEnd: false, outcome: 'deleted', forceQuitCount: 0, warnings: 0 });
		});

		it('deletes the session and rethrows when even a forced quit does not end it', async () => {
			const session = await startReadyConsole();
			session.shutdownBehavior = 'noExit';
			session.exitsOnForceQuit = false;

			const outcome = await deleteRunningOutGracePeriods(session);

			expect({
				outcome,
				forceQuitCount: session.forceQuitCount,
				registered: runtimeSessionService.getSession(session.sessionId) !== undefined,
			}).toEqual({
				outcome: `Timed out waiting for runtime ${formatLanguageRuntimeSession(session)} ` +
					`to finish exiting, even after forcing it to quit.`,
				forceQuitCount: 1,
				registered: false,
			});
		});
	});

	// Only `deleteSession()` force-quits. Other shutdowns time out so
	// `waitForShutdown()` can offer the user that choice.
	it('does not force a notebook runtime that does not exit after the shutdown request', async () => {
		const session = await startNotebook(runtime);
		await waitForRuntimeState(session, RuntimeState.Ready);
		session.shutdownBehavior = 'noExit';

		vi.useFakeTimers();
		try {
			const outcome = shutdownNotebook().then(
				() => 'shut down',
				(error: Error) => error.message,
			);
			await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS + FORCE_QUIT_GRACE_MS);

			expect({
				outcome: await outcome,
				forceQuitCount: session.forceQuitCount,
			}).toEqual({
				outcome: `Timed out waiting for runtime ${formatLanguageRuntimeSession(session)} to finish exiting.`,
				forceQuitCount: 0,
			});

			// End the simulated session so `waitForShutdown()` stops watching it.
			session.setRuntimeState(RuntimeState.Exited);
			await vi.advanceTimersByTimeAsync(0);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('reviveRuntimeSessionMetadata', () => {
	it('turns serialized notebook URIs back into URIs and leaves missing ones missing', () => {
		const serialized = JSON.parse(JSON.stringify({
			sessionId: 's1',
			sessionMode: LanguageRuntimeSessionMode.Notebook,
			notebookUri: URI.file('/home/u/a.qmd'),
			quartoNotebookUri: URI.file('/home/u/a.qmd').with({ scheme: 'quarto-cells', path: '/home/u/a.qmd.ipynb' }),
			createdTimestamp: 0,
			startReason: 'test',
		})) as IRuntimeSessionMetadata;
		const legacy = JSON.parse(JSON.stringify({ ...serialized, quartoNotebookUri: undefined })) as IRuntimeSessionMetadata;

		const revived = reviveRuntimeSessionMetadata(serialized);
		const revivedLegacy = reviveRuntimeSessionMetadata(legacy);

		expect({
			notebookUri: revived.notebookUri instanceof URI && revived.notebookUri.toString(),
			quartoNotebookUri: revived.quartoNotebookUri instanceof URI && revived.quartoNotebookUri.toString(),
			legacyQuartoNotebookUri: revivedLegacy.quartoNotebookUri,
		}).toEqual({
			notebookUri: 'file:///home/u/a.qmd',
			quartoNotebookUri: 'quarto-cells:/home/u/a.qmd.ipynb',
			legacyQuartoNotebookUri: undefined,
		});
	});
});
