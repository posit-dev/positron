/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { INotification, INotificationHandle, INotificationService, NotificationMessage, NotificationPriority } from '../../../../../platform/notification/common/notification.js';
import { TestRuntimeStartupService } from '../../../../services/runtimeStartup/test/common/testRuntimeStartupService.js';
import { ILanguageRuntimeExit, ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionMode, RuntimeStartupPhase, LanguageRuntimeStartupBehavior, LanguageRuntimeSessionLocation, RuntimeExitReason, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, INotebookLanguageRuntimeSession, IRuntimeSessionService, IStartNewRuntimeSessionOptions, IUpdateNotebookSessionUriOptions, RuntimeStartMode, IRuntimeSessionStartReason, SessionStartReasonId } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { ActiveRuntimeSession } from '../../../../services/runtimeSession/common/activeRuntimeSession.js';
import { IQuartoDocumentModel } from '../../common/quartoTypes.js';
import { IQuartoDocumentModelService } from '../../browser/quartoDocumentModelService.js';
import { IQuartoOutputCacheService } from '../../common/quartoExecutionTypes.js';
import { QuartoKernelManager, QuartoKernelState } from '../../browser/quartoKernelManager.js';
import { IEditorIdentifier, IEditorCloseEvent } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { IUntitledTextEditorService, IUntitledTextEditorModelSaveEvent } from '../../../../services/untitled/common/untitledTextEditorService.js';

function makeRuntime(id: string, languageId: string, name: string): ILanguageRuntimeMetadata {
	return {
		base64EncodedIconSvg: '',
		extensionId: new ExtensionIdentifier('test.extension'),
		extraRuntimeData: {},
		languageId,
		runtimeId: id,
		runtimeName: name,
		languageName: languageId,
		languageVersion: '1.0.0',
		runtimePath: `/path/to/${id}`,
		runtimeShortName: name,
		runtimeSource: 'test',
		runtimeVersion: '1.0.0',
		sessionLocation: LanguageRuntimeSessionLocation.Machine,
		startupBehavior: LanguageRuntimeStartupBehavior.Explicit,
	};
}

const pythonRuntime1 = makeRuntime('python-3.11', 'python', 'Python 3.11');
const pythonRuntime2 = makeRuntime('python-3.12', 'python', 'Python 3.12');
const rRuntime1 = makeRuntime('r-4.4', 'r', 'R 4.4');

const docUri = URI.file('/test/doc.qmd');

describe('QuartoKernelManager', () => {
	const disposables = ensureNoLeakedDisposables();

	let kernelManager: QuartoKernelManager;
	let runtimeStartupService: TestRuntimeStartupService;
	let storageService: InMemoryStorageService;

	// Track calls to startNewRuntimeSession
	let startedRuntimeIds: string[];
	let startReasons: IRuntimeSessionStartReason[];
	let startOptions: (IStartNewRuntimeSessionOptions | undefined)[];
	let shutdownUris: URI[];
	let nextSessionId: number;
	let lastStartedNotebookUri: URI | undefined;
	let untitledSaveEmitter: Emitter<IUntitledTextEditorModelSaveEvent>;
	let uriUpdates: { oldUri: string; newUri: string; quartoNotebookUri: string | undefined }[];
	let sessionState: RuntimeState;
	let editorDocUri: URI;
	let activeSessions: ActiveRuntimeSession[];
	let editorlessUris: URI[];
	let notebookSessions: Map<string, INotebookLanguageRuntimeSession>;
	let closeEditorEmitter: Emitter<IEditorCloseEvent>;
	let startRuntimeEmitter: Emitter<ILanguageRuntimeSession>;
	let sessionStateEmitter: Emitter<RuntimeState>;
	let announceStart: boolean;
	let announcedSessions: Map<string, ILanguageRuntimeSession>;
	let restartResult: boolean;
	let startFailure: Error | string | undefined;
	let startupPhase: RuntimeStartupPhase;
	let startupPhaseEmitter: Emitter<RuntimeStartupPhase>;
	let notifications: INotification[];
	let closedNotifications: INotification[];
	let notificationHandles: INotificationHandle[];
	let updatedMessages: NotificationMessage[];
	let onShutdownFailure: (() => void) | undefined;
	let warnings: string[];
	let shutdownFailure: Error | undefined;
	let deletedSessionIds: string[];
	let deletedBeforeStart: string[][];

	// Mutable state for mocks that tests can override
	let primaryLanguage: string;
	let registeredRuntimes: ILanguageRuntimeMetadata[];

	const allRuntimes = [pythonRuntime1, pythonRuntime2, rRuntime1];

	function findRuntimeById(id: string): ILanguageRuntimeMetadata {
		return allRuntimes.find(r => r.runtimeId === id) ?? pythonRuntime1;
	}

	beforeEach(() => {
		runtimeStartupService = new TestRuntimeStartupService();
		runtimeStartupService.setPreferredRuntime('python', pythonRuntime1);
		runtimeStartupService.setPreferredRuntime('r', rRuntime1);

		storageService = disposables.add(new InMemoryStorageService());

		startedRuntimeIds = [];
		startReasons = [];
		startOptions = [];
		shutdownUris = [];
		nextSessionId = 0;
		lastStartedNotebookUri = undefined;
		untitledSaveEmitter = disposables.add(new Emitter());
		uriUpdates = [];
		sessionState = RuntimeState.Idle;
		editorDocUri = docUri;
		activeSessions = [];
		editorlessUris = [];
		notebookSessions = new Map();
		closeEditorEmitter = disposables.add(new Emitter());
		startRuntimeEmitter = disposables.add(new Emitter());
		sessionStateEmitter = disposables.add(new Emitter());
		announceStart = false;
		announcedSessions = new Map();
		restartResult = true;
		startFailure = undefined;
		startupPhase = RuntimeStartupPhase.Complete;
		startupPhaseEmitter = disposables.add(new Emitter());
		notifications = [];
		closedNotifications = [];
		notificationHandles = [];
		updatedMessages = [];
		onShutdownFailure = undefined;
		warnings = [];
		shutdownFailure = undefined;
		deletedSessionIds = [];
		deletedBeforeStart = [];
		primaryLanguage = 'python';
		registeredRuntimes = [pythonRuntime1, pythonRuntime2, rRuntime1];

		// Return a minimal session that passes the _waitForSessionReady check
		// by being already idle, and supports shutdown/state queries.
		function makeSession() {
			return stubInterface<ILanguageRuntimeSession>({
				sessionId: `session-${nextSessionId - 1}`,
				runtimeMetadata: startedRuntimeIds.length > 0
					? findRuntimeById(startedRuntimeIds[startedRuntimeIds.length - 1])
					: pythonRuntime1,
				metadata: stubInterface<ILanguageRuntimeSession['metadata']>({ notebookUri: lastStartedNotebookUri, sessionMode: LanguageRuntimeSessionMode.Notebook, quartoNotebookUri: startOptions[startOptions.length - 1]?.quartoNotebookUri }),
				getRuntimeState() { return sessionState; },
				onDidChangeRuntimeState: sessionStateEmitter.event,
				onDidCompleteStartup: Event.None,
				onDidEncounterStartupFailure: Event.None,
				onDidEndSession: Event.None,
				async shutdown(_reason: RuntimeExitReason) { /* no-op */ },
			});
		}

		const mockRuntimeSessionService = stubInterface<IRuntimeSessionService>({
			async startNewRuntimeSession(runtimeId: string, _name: string, _mode: LanguageRuntimeSessionMode, notebookUri: URI | undefined, startReason: IRuntimeSessionStartReason, _startMode?: RuntimeStartMode, _activate?: boolean, options?: IStartNewRuntimeSessionOptions) {
				deletedBeforeStart.push([...deletedSessionIds]);
				startedRuntimeIds.push(runtimeId);
				lastStartedNotebookUri = notebookUri;
				startReasons.push(startReason);
				startOptions.push(options);
				if (startFailure !== undefined) {
					throw startFailure;
				}
				const sessionId = `session-${nextSessionId++}`;
				// The real service registers and announces a session before
				// it returns the session's ID.
				if (announceStart && notebookUri) {
					const session = makeSession();
					announcedSessions.set(sessionId, session);
					notebookSessions.set(notebookUri.toString(), session as INotebookLanguageRuntimeSession);
					startRuntimeEmitter.fire(session);
				}
				return sessionId;
			},
			getSession(id: string) {
				return announcedSessions.get(id) ?? makeSession();
			},
			async updateNotebookSessionUri(oldUri: URI, newUri: URI, options?: IUpdateNotebookSessionUriOptions) {
				uriUpdates.push({ oldUri: oldUri.toString(), newUri: newUri.toString(), quartoNotebookUri: options?.quartoNotebookUri?.toString() });
				return 'session-0';
			},
			getNotebookSessionForNotebookUri(uri: URI) { return notebookSessions.get(uri.toString()); },
			getActiveSessions() { return activeSessions; },
			async shutdownNotebookSession(uri: URI) {
				shutdownUris.push(uri);
				if (shutdownFailure) {
					onShutdownFailure?.();
					throw shutdownFailure;
				}
			},
			async deleteSession(sessionId: string) {
				// Deleting a session takes a moment; a kernel must not start
				// before it finishes.
				await timeout(0);
				deletedSessionIds.push(sessionId);
				return true;
			},
			async restartSession() { return restartResult; },
			onDidStartRuntime: startRuntimeEmitter.event,
		});

		const mockLanguageRuntimeService = stubInterface<ILanguageRuntimeService>({
			get registeredRuntimes() {
				return registeredRuntimes;
			},
			get startupPhase() {
				return startupPhase;
			},
			onDidChangeRuntimeStartupPhase: startupPhaseEmitter.event,
		});

		const mockDocModelService = stubInterface<IQuartoDocumentModelService>({
			getModel(_textModel) {
				return stubInterface<IQuartoDocumentModel>({ primaryLanguage, cells: [] });
			},
		});

		const mockEditorService = stubInterface<IEditorService>({
			findEditors(uri) {
				if (editorlessUris.some(editorless => editorless.toString() === uri.toString())) {
					return [];
				}
				return [stubInterface<IEditorIdentifier>({
					editor: stubInterface<EditorInput>({
						resolve: async () => ({
							textEditorModel: { uri: editorDocUri, getLanguageId: () => 'quarto' },
							dispose() { },
						}),
					}),
				})];
			},
			// Backs the synchronous language lookup used by
			// getPreferredRuntimeForDocument: a single visible editor whose
			// model resolves to the tracked document URI.
			get visibleTextEditorControls() {
				return [{
					getModel() { return { uri: editorDocUri }; },
				}] as unknown as IEditorService['visibleTextEditorControls'];
			},
			onDidCloseEditor: closeEditorEmitter.event,
		});

		const mockCacheService = stubInterface<IQuartoOutputCacheService>({});

		kernelManager = disposables.add(new QuartoKernelManager(
			mockRuntimeSessionService,
			runtimeStartupService,
			mockLanguageRuntimeService,
			mockDocModelService,
			mockEditorService,
			new NullLogService(),
			stubInterface<INotificationService>({
				warn: vi.fn((message: string) => { warnings.push(message); }),
				info: vi.fn(),
				notify: vi.fn((notification: INotification) => {
					notifications.push(notification);
					const onDidClose = disposables.add(new Emitter<void>());
					const handle = stubInterface<INotificationHandle>({
						onDidClose: onDidClose.event,
						updateMessage(message: NotificationMessage) {
							updatedMessages.push(message);
						},
						close() {
							closedNotifications.push(notification);
							onDidClose.fire();
						},
					});
					notificationHandles.push(handle);
					return handle;
				}),
			}),
			new TestConfigurationService(),
			storageService,
			mockCacheService,
			stubInterface<IUntitledTextEditorService>({ onDidSave: untitledSaveEmitter.event }),
		));
	});

	it('ensureKernelForDocument uses preferred runtime by default', async () => {
		await kernelManager.ensureKernelForDocument(docUri);
		expect(startedRuntimeIds).toEqual(['python-3.11']);
	});

	it('ensureKernelForDocument records the inline output start reason', async () => {
		await kernelManager.ensureKernelForDocument(docUri);
		expect(startReasons).toEqual([{ id: SessionStartReasonId.QuartoInlineOutput }]);
	});

	it('tells a new session the URI of its document\'s hidden notebook', async () => {
		await kernelManager.ensureKernelForDocument(docUri);

		expect(startOptions.map(options => options?.quartoNotebookUri?.toString()))
			.toEqual(['quarto-cells:/test/doc.qmd.ipynb']);
	});

	it('changeKernelForDocument shuts down old session and starts new runtime', async () => {
		await kernelManager.ensureKernelForDocument(docUri);
		startedRuntimeIds.length = 0;

		await kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);

		expect(shutdownUris.length).toBe(1);
		expect(shutdownUris[0].toString()).toBe(docUri.toString());
		expect(startedRuntimeIds).toEqual(['python-3.12']);
	});

	it('persisted binding is used on next ensureKernelForDocument', async () => {
		// Change to runtime2, which persists the choice
		await kernelManager.ensureKernelForDocument(docUri);
		await kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
		startedRuntimeIds.length = 0;
		shutdownUris.length = 0;

		// Simulate document close + reopen: shut down then ensure again
		await kernelManager.shutdownKernelForDocument(docUri);
		await kernelManager.ensureKernelForDocument(docUri);

		// Should start runtime2, not the preferred runtime1
		expect(startedRuntimeIds).toEqual(['python-3.12']);
	});

	it('persisted binding survives new manager instance (storage round-trip)', async () => {
		await kernelManager.ensureKernelForDocument(docUri);
		await kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);

		// Create a fresh manager using the same storage
		startedRuntimeIds.length = 0;

		const mockRuntimeSessionService2 = stubInterface<IRuntimeSessionService>({
			async startNewRuntimeSession(runtimeId: string) {
				startedRuntimeIds.push(runtimeId);
				return `session-${nextSessionId++}`;
			},
			getSession() {
				return stubInterface<ILanguageRuntimeSession>({
					sessionId: `session-${nextSessionId - 1}`,
					runtimeMetadata: pythonRuntime2,
					getRuntimeState() { return RuntimeState.Idle; },
					onDidChangeRuntimeState: Event.None,
					onDidCompleteStartup: Event.None,
					onDidEncounterStartupFailure: Event.None,
					onDidEndSession: Event.None,
					async shutdown() { },
				});
			},
			getNotebookSessionForNotebookUri() { return undefined; },
			getActiveSessions() { return []; },
			async shutdownNotebookSession() { },
			onDidStartRuntime: Event.None,
		});

		const km2 = disposables.add(new QuartoKernelManager(
			mockRuntimeSessionService2,
			runtimeStartupService,
			stubInterface<ILanguageRuntimeService>({
				get registeredRuntimes() { return [pythonRuntime1, pythonRuntime2]; },
				startupPhase: RuntimeStartupPhase.Complete,
			}),
			stubInterface<IQuartoDocumentModelService>({ getModel() { return stubInterface<IQuartoDocumentModel>({ primaryLanguage: 'python', cells: [] }); } }),
			stubInterface<IEditorService>({
				findEditors() {
					return [stubInterface<IEditorIdentifier>({
						editor: stubInterface<EditorInput>({
							resolve: async () => ({
								textEditorModel: { uri: docUri, getLanguageId: () => 'quarto' },
								dispose() { },
							}),
						}),
					})];
				},
				onDidCloseEditor: Event.None as Event<IEditorCloseEvent>,
			}),
			new NullLogService(),
			stubInterface<INotificationService>({ warn: vi.fn(), info: vi.fn(), notify: vi.fn() }),
			new TestConfigurationService(),
			storageService, // same storage
			stubInterface<IQuartoOutputCacheService>({}),
			stubInterface<IUntitledTextEditorService>({ onDidSave: Event.None }),
		));

		await km2.ensureKernelForDocument(docUri);
		expect(startedRuntimeIds).toEqual(['python-3.12']);
	});

	it('persisted binding is cleared when document language changes', async () => {
		// Start with Python and persist a binding to python-3.12
		await kernelManager.ensureKernelForDocument(docUri);
		await kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
		startedRuntimeIds.length = 0;
		shutdownUris.length = 0;

		// Simulate: document is closed, YAML changed to R, reopened
		await kernelManager.shutdownKernelForDocument(docUri);
		primaryLanguage = 'r';
		await kernelManager.ensureKernelForDocument(docUri);

		// Should start the R runtime, not the stale Python binding
		expect(startedRuntimeIds).toEqual(['r-4.4']);
	});

	it('getPreferredRuntimeForDocument returns the preferred runtime when nothing has started', () => {
		// No session, no persisted binding: the interpreter that would start is
		// the preferred runtime for the document's language.
		expect(kernelManager.getPreferredRuntimeForDocument(docUri)).toBe(pythonRuntime1);
	});

	it('getPreferredRuntimeForDocument reports the running runtime once a kernel is started', async () => {
		await kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
		// A kernel is running, so the badge should name that runtime rather than
		// the default preferred one.
		expect(kernelManager.getPreferredRuntimeForDocument(docUri)).toBe(pythonRuntime2);
	});

	it('getPreferredRuntimeForDocument returns undefined when the language cannot be determined', () => {
		// A URI with no matching visible editor yields no language, so there is
		// no interpreter to name.
		expect(kernelManager.getPreferredRuntimeForDocument(URI.file('/test/other.qmd'))).toBeUndefined();
	});

	it('changeKernelForDocument does nothing when the running kernel already uses the runtime', async () => {
		const running = await kernelManager.ensureKernelForDocument(docUri);
		startedRuntimeIds.length = 0;

		const session = await kernelManager.changeKernelForDocument(docUri, pythonRuntime1.runtimeId);

		expect({ same: session === running, started: startedRuntimeIds, shutdowns: shutdownUris.length })
			.toEqual({ same: true, started: [], shutdowns: 0 });
	});

	it('changeKernelForDocument fires state change events', async () => {
		await kernelManager.ensureKernelForDocument(docUri);

		const states: QuartoKernelState[] = [];
		disposables.add(kernelManager.onDidChangeKernelState(e => {
			if (e.documentUri.toString() === docUri.toString()) {
				states.push(e.newState);
			}
		}));

		await kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);

		// Should see shutdown states then startup states
		expect(states).toContain(QuartoKernelState.None);
		expect(states).toContain(QuartoKernelState.Starting);
		expect(states).toContain(QuartoKernelState.Ready);
	});

	describe('Save As from an untitled document', () => {
		const untitledUri = URI.from({ scheme: 'untitled', path: 'Untitled-1' });
		const savedUri = URI.file('/test/saved.qmd');

		beforeEach(() => {
			editorDocUri = untitledUri;
		});

		it('moves the kernel to the saved document and points the session at its hidden notebook', async () => {
			await kernelManager.ensureKernelForDocument(untitledUri);
			const states: string[] = [];
			disposables.add(kernelManager.onDidChangeKernelState(e => states.push(`${e.documentUri.toString()}:${e.newState}`)));

			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });

			expect({
				untitledState: kernelManager.getKernelState(untitledUri),
				savedState: kernelManager.getKernelState(savedUri),
				uriUpdates,
				states,
			}).toEqual({
				untitledState: QuartoKernelState.None,
				savedState: QuartoKernelState.Ready,
				uriUpdates: [{ oldUri: untitledUri.toString(), newUri: savedUri.toString(), quartoNotebookUri: 'quarto-cells:/test/saved.qmd.ipynb' }],
				states: [`${untitledUri.toString()}:${QuartoKernelState.None}`, `${savedUri.toString()}:${QuartoKernelState.Ready}`],
			});
		});

		it('carries the persisted runtime choice to the saved document', async () => {
			await kernelManager.changeKernelForDocument(untitledUri, pythonRuntime2.runtimeId);

			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });

			const persisted = JSON.parse(storageService.get('positronQuarto.kernelBindings', StorageScope.WORKSPACE, '{}'));
			expect(persisted).toEqual({ [savedUri.toString()]: pythonRuntime2.runtimeId });
		});

		it('does not follow a save under a non-Quarto name', async () => {
			await kernelManager.ensureKernelForDocument(untitledUri);

			untitledSaveEmitter.fire({ source: untitledUri, target: URI.file('/test/saved.R') });

			expect({ uriUpdates, untitledState: kernelManager.getKernelState(untitledUri) })
				.toEqual({ uriUpdates: [], untitledState: QuartoKernelState.Ready });
		});

		it('does not take over a saved document that already has a kernel', async () => {
			editorDocUri = savedUri;
			await kernelManager.ensureKernelForDocument(savedUri);
			editorDocUri = untitledUri;
			await kernelManager.ensureKernelForDocument(untitledUri);

			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });

			expect({ uriUpdates, untitledState: kernelManager.getKernelState(untitledUri), savedState: kernelManager.getKernelState(savedUri) })
				.toEqual({ uriUpdates: [], untitledState: QuartoKernelState.Ready, savedState: QuartoKernelState.Ready });
		});

		it('shuts the kernel down when the untitled tab is closed with Save and the saved file is not opened', async () => {
			await kernelManager.ensureKernelForDocument(untitledUri);
			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });
			editorlessUris = [untitledUri, savedUri];

			closeEditorEmitter.fire(stubInterface<IEditorCloseEvent>({ editor: stubInterface<EditorInput>({ resource: untitledUri }) }));
			await timeout(150);

			expect({ shutdownUris: shutdownUris.map(uri => uri.toString()), savedState: kernelManager.getKernelState(savedUri) })
				.toEqual({ shutdownUris: [savedUri.toString()], savedState: QuartoKernelState.None });
		});

		it('keeps the kernel when the saved file replaces the untitled tab', async () => {
			await kernelManager.ensureKernelForDocument(untitledUri);
			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });
			editorlessUris = [untitledUri];

			closeEditorEmitter.fire(stubInterface<IEditorCloseEvent>({ editor: stubInterface<EditorInput>({ resource: untitledUri }) }));
			await timeout(150);

			expect({ shutdownUris, savedState: kernelManager.getKernelState(savedUri) })
				.toEqual({ shutdownUris: [], savedState: QuartoKernelState.Ready });
		});

		it('reports no state for the untitled document once its kernel has moved', async () => {
			announceStart = true;
			await kernelManager.ensureKernelForDocument(untitledUri);
			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });
			const states: string[] = [];
			disposables.add(kernelManager.onDidChangeKernelState(e => states.push(`${e.documentUri.toString()}:${e.newState}`)));

			sessionStateEmitter.fire(RuntimeState.Busy);

			expect(states).toEqual([`${savedUri.toString()}:${QuartoKernelState.Busy}`]);
		});

		it('does nothing for a document with no kernel', () => {
			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });

			expect(uriUpdates).toEqual([]);
		});

		it('leaves a kernel that is still starting where it is', async () => {
			sessionState = RuntimeState.Starting;
			const ensured = kernelManager.ensureKernelForDocument(untitledUri);
			ensured.catch(() => { });
			await vi.waitFor(() => expect(kernelManager.getKernelState(untitledUri)).toBe(QuartoKernelState.Starting));

			untitledSaveEmitter.fire({ source: untitledUri, target: savedUri });

			expect({ uriUpdates, savedState: kernelManager.getKernelState(savedUri) })
				.toEqual({ uriUpdates: [], savedState: QuartoKernelState.None });
		});
	});

	it('recovers an untitled session whose document was renumbered after a reload', async () => {
		const oldUri = URI.from({ scheme: 'untitled', path: 'Untitled-1' });
		const newUri = URI.from({ scheme: 'untitled', path: 'Untitled-2' });
		editorDocUri = newUri;
		editorlessUris = [oldUri];
		activeSessions = [stubInterface<ActiveRuntimeSession>({
			session: stubInterface<ILanguageRuntimeSession>({
				sessionId: 'restored',
				metadata: stubInterface<ILanguageRuntimeSession['metadata']>({ notebookUri: oldUri, sessionMode: LanguageRuntimeSessionMode.Notebook, quartoNotebookUri: URI.from({ scheme: 'quarto-cells', path: 'Untitled-1.qmd.ipynb' }) }),
				runtimeMetadata: pythonRuntime1,
				getRuntimeState: () => RuntimeState.Idle,
				onDidChangeRuntimeState: Event.None,
				onDidEndSession: Event.None,
				async shutdown(_reason: RuntimeExitReason) { /* no-op */ },
			}),
		})];

		const session = await kernelManager.ensureKernelForDocument(newUri);

		expect({ sessionId: session?.sessionId, startedRuntimeIds, uriUpdates }).toEqual({
			sessionId: 'restored',
			startedRuntimeIds: [],
			uriUpdates: [{ oldUri: oldUri.toString(), newUri: newUri.toString(), quartoNotebookUri: 'quarto-cells:Untitled-2.qmd.ipynb' }],
		});
	});

	it('stops listening to an exited session when it starts a new kernel for the document', async () => {
		const oldSessionEnd = disposables.add(new Emitter<ILanguageRuntimeExit>());
		let oldSessionState = RuntimeState.Idle;
		announcedSessions.set('session-0', stubInterface<ILanguageRuntimeSession>({
			sessionId: 'session-0',
			runtimeMetadata: pythonRuntime1,
			metadata: stubInterface<ILanguageRuntimeSession['metadata']>({ notebookUri: docUri, sessionMode: LanguageRuntimeSessionMode.Notebook }),
			getRuntimeState: () => oldSessionState,
			onDidChangeRuntimeState: Event.None,
			onDidCompleteStartup: Event.None,
			onDidEncounterStartupFailure: Event.None,
			onDidEndSession: oldSessionEnd.event,
			async shutdown(_reason: RuntimeExitReason) { /* no-op */ },
		}));
		await kernelManager.ensureKernelForDocument(docUri);
		oldSessionState = RuntimeState.Exited;

		const second = await kernelManager.ensureKernelForDocument(docUri);
		// A late end event from the old session must not clear the new kernel.
		oldSessionEnd.fire(stubInterface<ILanguageRuntimeExit>({}));

		expect({ secondId: second?.sessionId, trackedId: kernelManager.getSessionForDocument(docUri)?.sessionId })
			.toEqual({ secondId: 'session-1', trackedId: 'session-1' });
	});

	describe('documents whose session ended', () => {
		it('does not report an ended session for a document that never started one', () => {
			expect(kernelManager.hasEndedSession(docUri)).toBe(false);
		});

		it('reports an ended session after the kernel is shut down', async () => {
			await kernelManager.ensureKernelForDocument(docUri);
			await kernelManager.shutdownKernelForDocument(docUri);

			expect(kernelManager.hasEndedSession(docUri)).toBe(true);
		});

		it('reports an ended session after the session ends on its own', async () => {
			const sessionEnd = disposables.add(new Emitter<ILanguageRuntimeExit>());
			announcedSessions.set('session-0', stubInterface<ILanguageRuntimeSession>({
				sessionId: 'session-0',
				runtimeMetadata: pythonRuntime1,
				metadata: stubInterface<ILanguageRuntimeSession['metadata']>({ notebookUri: docUri, sessionMode: LanguageRuntimeSessionMode.Notebook }),
				getRuntimeState: () => RuntimeState.Idle,
				onDidChangeRuntimeState: Event.None,
				onDidCompleteStartup: Event.None,
				onDidEncounterStartupFailure: Event.None,
				onDidEndSession: sessionEnd.event,
				async shutdown(_reason: RuntimeExitReason) { /* no-op */ },
			}));
			await kernelManager.ensureKernelForDocument(docUri);

			sessionEnd.fire(stubInterface<ILanguageRuntimeExit>({}));

			expect(kernelManager.hasEndedSession(docUri)).toBe(true);
		});

		it('stops reporting an ended session once a new kernel starts', async () => {
			await kernelManager.ensureKernelForDocument(docUri);
			await kernelManager.shutdownKernelForDocument(docUri);
			await kernelManager.ensureKernelForDocument(docUri);

			expect(kernelManager.hasEndedSession(docUri)).toBe(false);
		});

		it('stops reporting an ended session once the document is closed', async () => {
			await kernelManager.ensureKernelForDocument(docUri);
			editorlessUris = [docUri];

			closeEditorEmitter.fire(stubInterface<IEditorCloseEvent>({ editor: stubInterface<EditorInput>({ resource: docUri }) }));
			await timeout(150);

			expect({ shutdownUris: shutdownUris.map(uri => uri.toString()), ended: kernelManager.hasEndedSession(docUri) })
				.toEqual({ shutdownUris: [docUri.toString()], ended: false });
		});
	});

	describe('restarting a kernel that the session service does not restart', () => {
		it('returns the session that owns the document when its kernel restart is skipped', async () => {
			await kernelManager.ensureKernelForDocument(docUri);
			const startsBefore = startedRuntimeIds.length;
			sessionState = RuntimeState.Exited;
			notebookSessions.set(docUri.toString(), stubInterface<INotebookLanguageRuntimeSession>({
				sessionId: 'running',
				metadata: stubInterface<INotebookLanguageRuntimeSession['metadata']>({ notebookUri: docUri, sessionMode: LanguageRuntimeSessionMode.Notebook, quartoNotebookUri: URI.from({ scheme: 'quarto-cells', path: `${docUri.path}.ipynb` }) }),
				runtimeMetadata: pythonRuntime1,
				getRuntimeState: () => RuntimeState.Idle,
				onDidChangeRuntimeState: Event.None,
				onDidEndSession: Event.None,
				async shutdown(_reason: RuntimeExitReason) { /* no-op */ },
			}));
			restartResult = false;

			const returned = await kernelManager.restartKernelForDocument(docUri);

			expect({ returnedSessionId: returned?.sessionId, newStarts: startedRuntimeIds.length - startsBefore })
				.toEqual({ returnedSessionId: 'running', newStarts: 0 });
		});

		it('returns the busy session when the user declines to interrupt it for a restart', async () => {
			const tracked = await kernelManager.ensureKernelForDocument(docUri);
			const startsBefore = startedRuntimeIds.length;
			sessionState = RuntimeState.Busy;
			restartResult = false;

			const returned = await kernelManager.restartKernelForDocument(docUri);

			expect({ returnedSessionId: returned?.sessionId, newStarts: startedRuntimeIds.length - startsBefore })
				.toEqual({ returnedSessionId: tracked?.sessionId, newStarts: 0 });
		});
	});

	describe('closing a document whose session is suspended', () => {
		const untitledUri = URI.from({ scheme: 'untitled', path: 'Untitled-1' });

		async function suspendAndClose(uri: URI, saveAs?: URI) {
			announceStart = true;
			editorDocUri = uri;
			await kernelManager.ensureKernelForDocument(uri);
			sessionState = RuntimeState.Suspended;
			sessionStateEmitter.fire(sessionState);
			if (saveAs) {
				untitledSaveEmitter.fire({ source: uri, target: saveAs });
			}
			editorlessUris = [uri];
			closeEditorEmitter.fire(stubInterface<IEditorCloseEvent>({ editor: stubInterface<EditorInput>({ resource: uri }) }));
			await timeout(150);
		}

		it('keeps the session and shows it when the document opens again', async () => {
			const states: string[] = [];
			disposables.add(kernelManager.onDidChangeKernelState(e => states.push(e.newState)));

			await suspendAndClose(docUri);

			expect({ shutdownUris, closed: states.at(-1), ended: kernelManager.hasEndedSession(docUri), reopened: kernelManager.getKernelState(docUri) })
				.toEqual({ shutdownUris: [], closed: QuartoKernelState.None, ended: false, reopened: QuartoKernelState.Suspended });
		});

		it('shuts down the session of an untitled document', async () => {
			await suspendAndClose(untitledUri);

			expect(shutdownUris.map(uri => uri.toString())).toEqual([untitledUri.toString()]);
		});

		it('moves the session of an untitled document to the file it is saved as', async () => {
			await suspendAndClose(untitledUri, docUri);

			expect({ shutdownUris, saved: kernelManager.getKernelState(docUri) })
				.toEqual({ shutdownUris: [], saved: QuartoKernelState.Suspended });
		});
	});

	it('leaves a plain notebook\'s session alone when the notebook closes', async () => {
		const notebookUri = URI.file('/test/notebook.ipynb');
		notebookSessions.set(notebookUri.toString(), stubInterface<INotebookLanguageRuntimeSession>({
			sessionId: 'notebook',
			metadata: stubInterface<INotebookLanguageRuntimeSession['metadata']>({ notebookUri, sessionMode: LanguageRuntimeSessionMode.Notebook, quartoNotebookUri: undefined }),
			runtimeMetadata: pythonRuntime1,
			getRuntimeState: () => RuntimeState.Suspended,
			onDidChangeRuntimeState: Event.None,
			onDidEndSession: Event.None,
		}));
		const session = kernelManager.getSessionForDocument(notebookUri);
		const state = kernelManager.getKernelState(notebookUri);
		editorlessUris = [notebookUri];

		closeEditorEmitter.fire(stubInterface<IEditorCloseEvent>({ editor: stubInterface<EditorInput>({ resource: notebookUri }) }));
		await timeout(150);

		expect({ session, state, shutdownUris }).toEqual({ session: undefined, state: QuartoKernelState.None, shutdownUris: [] });
	});

	describe('untitled sessions that belong to another document', () => {
		const firstUri = URI.from({ scheme: 'untitled', path: 'Untitled-1' });
		const secondUri = URI.from({ scheme: 'untitled', path: 'Untitled-2' });

		function restoredSession(notebookUri: URI): INotebookLanguageRuntimeSession {
			return stubInterface<INotebookLanguageRuntimeSession>({
				sessionId: 'restored',
				metadata: stubInterface<INotebookLanguageRuntimeSession['metadata']>({ notebookUri, sessionMode: LanguageRuntimeSessionMode.Notebook, quartoNotebookUri: URI.from({ scheme: 'quarto-cells', path: `${notebookUri.path}.qmd.ipynb` }) }),
				runtimeMetadata: pythonRuntime1,
				getRuntimeState: () => RuntimeState.Idle,
				onDidChangeRuntimeState: Event.None,
				onDidEndSession: Event.None,
				async shutdown(_reason: RuntimeExitReason) { /* no-op */ },
			});
		}

		it('does not take a second untitled document\'s kernel from the first', async () => {
			editorDocUri = firstUri;
			const first = await kernelManager.ensureKernelForDocument(firstUri);
			activeSessions = [stubInterface<ActiveRuntimeSession>({ session: first! })];
			editorDocUri = secondUri;

			await kernelManager.ensureKernelForDocument(secondUri);

			expect({ startedRuntimeIds, uriUpdates }).toEqual({ startedRuntimeIds: ['python-3.11', 'python-3.11'], uriUpdates: [] });
		});

		it('does not recover an untitled session of another language', async () => {
			editorDocUri = secondUri;
			editorlessUris = [firstUri];
			primaryLanguage = 'r';
			activeSessions = [stubInterface<ActiveRuntimeSession>({ session: restoredSession(firstUri) })];

			await kernelManager.ensureKernelForDocument(secondUri);

			expect({ startedRuntimeIds, uriUpdates }).toEqual({ startedRuntimeIds: ['r-4.4'], uriUpdates: [] });
		});

		it('does not adopt a started untitled session that no editor shows', async () => {
			editorlessUris = [firstUri];
			const session = restoredSession(firstUri);
			notebookSessions.set(firstUri.toString(), session);
			const states: string[] = [];
			disposables.add(kernelManager.onDidChangeKernelState(e => states.push(`${e.documentUri.toString()}:${e.newState}`)));

			startRuntimeEmitter.fire(session);
			await timeout(0);

			expect(states).toEqual([]);
		});
	});

	describe('when the kernel fails to start', () => {
		const supervisorMessage = 'JEP 66 handshake failed for session r-notebook-1: Timeout waiting for handshake';

		it('tries to start the kernel only once', async () => {
			startFailure = new Error(supervisorMessage);

			await kernelManager.ensureKernelForDocument(docUri);

			expect({ starts: startedRuntimeIds.length, state: kernelManager.getKernelState(docUri) })
				.toEqual({ starts: 1, state: QuartoKernelState.Error });
		});

		it.each([
			{ kind: 'an Error', failure: new Error(supervisorMessage) },
			// The main thread rejects a failed start with the bare message string.
			{ kind: 'a string', failure: supervisorMessage },
		])('shows the start error when the start rejects with $kind', async ({ failure }) => {
			startFailure = failure;

			await kernelManager.ensureKernelForDocument(docUri);

			expect(notifications.map(n => n.message))
				.toEqual([`Failed to start kernel for 'doc.qmd': ${supervisorMessage}`]);
		});

		it('offers a Retry action that starts the kernel again', async () => {
			startFailure = new Error(supervisorMessage);

			await kernelManager.ensureKernelForDocument(docUri);

			const retryAction = notifications[0]?.actions?.primary?.[0];
			expect(retryAction?.id).toBe('quartoKernel.retry');

			if (retryAction) {
				await retryAction.run();
			}

			expect(startedRuntimeIds.length).toBe(2);
		});
	});

	describe('when the old kernel does not shut down in time during a kernel change', () => {
		const waitingMessage = 'Waiting for Python 3.11 to shut down before starting Python 3.12.';
		const changing = () => kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
		let oldSessionEnd: Emitter<ILanguageRuntimeExit>;
		let oldSessionState: RuntimeState;
		let forceQuit: () => Promise<void>;
		let forceQuitCalls: number;

		beforeEach(async () => {
			oldSessionEnd = disposables.add(new Emitter<ILanguageRuntimeExit>());
			oldSessionState = RuntimeState.Exiting;
			forceQuitCalls = 0;
			forceQuit = async () => { oldSessionEnd.fire(stubInterface<ILanguageRuntimeExit>({})); };
			announcedSessions.set('session-0', stubInterface<ILanguageRuntimeSession>({
				sessionId: 'session-0',
				runtimeMetadata: pythonRuntime1,
				metadata: stubInterface<ILanguageRuntimeSession['metadata']>({ notebookUri: docUri, sessionMode: LanguageRuntimeSessionMode.Notebook }),
				getRuntimeState: () => oldSessionState,
				onDidChangeRuntimeState: Event.None,
				onDidCompleteStartup: Event.None,
				onDidEncounterStartupFailure: Event.None,
				onDidEndSession: oldSessionEnd.event,
				async shutdown(_reason: RuntimeExitReason) { /* no-op */ },
				forceQuit() {
					forceQuitCalls++;
					return forceQuit();
				},
			}));
			oldSessionState = RuntimeState.Idle;
			await kernelManager.ensureKernelForDocument(docUri);
			oldSessionState = RuntimeState.Exiting;
			startedRuntimeIds.length = 0;
			shutdownFailure = new Error('Timed out waiting for runtime to finish exiting.');
		});

		function endOldSession() {
			oldSessionState = RuntimeState.Exited;
			oldSessionEnd.fire(stubInterface<ILanguageRuntimeExit>({}));
		}

		/** Runs a cell during the wait, which shows the wait notification. */
		async function runCell(token?: CancellationTokenSource) {
			const ensured = kernelManager.ensureKernelForDocument(docUri, token?.token);
			await timeout(0);
			return ensured;
		}

		async function runForceQuit() {
			const action = notifications.at(-1)?.actions?.primary?.[0];
			expect(action?.id).toBe('quartoKernel.forceQuit');
			await action?.run();
		}

		it('waits for the old kernel to end, then starts the new one', async () => {
			const changed = kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
			await timeout(0);
			const whileWaiting = {
				started: [...startedRuntimeIds],
				state: kernelManager.getKernelState(docUri),
				tracked: kernelManager.getSessionForDocument(docUri)?.sessionId,
				// The session service prompts to force quit a session that
				// does not exit; a second prompt here would duplicate it.
				notifications: notifications.length,
				warnings: [...warnings],
			};

			endOldSession();
			const session = await changed;

			expect({
				whileWaiting,
				started: startedRuntimeIds,
				deleted: deletedBeforeStart.at(-1),
				closed: closedNotifications.length,
				session: session?.sessionId,
			}).toEqual({
				whileWaiting: {
					started: [],
					state: QuartoKernelState.ShuttingDown,
					tracked: 'session-0',
					notifications: 0,
					warnings: [],
				},
				started: [pythonRuntime2.runtimeId],
				deleted: ['session-0'],
				closed: 0,
				session: 'session-1',
			});
		});

		it('starts at once when the old kernel ended as the shutdown timed out', async () => {
			// The end event fires just before the service reports the timeout.
			onShutdownFailure = endOldSession;
			await kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);

			expect({ started: startedRuntimeIds, notifications: notifications.length, warnings })
				.toEqual({ started: [pythonRuntime2.runtimeId], notifications: 0, warnings: [] });
		});

		it('waits for the end event even when the old kernel already reports Exited', async () => {
			// `Exited` can come before the end event, and the session keeps
			// the document's notebook URI until the end event.
			oldSessionState = RuntimeState.Exited;
			const changed = kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
			await timeout(0);
			const startedBeforeEnd = [...startedRuntimeIds];

			oldSessionEnd.fire(stubInterface<ILanguageRuntimeExit>({}));
			await changed;

			expect({ startedBeforeEnd, started: startedRuntimeIds })
				.toEqual({ startedBeforeEnd: [], started: [pythonRuntime2.runtimeId] });
		});

		it('force-quits the old kernel, then starts the new one', async () => {
			const changed = changing();
			await timeout(0);
			const ensured = runCell();

			await runForceQuit();
			await ensured;
			await changed;

			expect({ forceQuitCalls, started: startedRuntimeIds })
				.toEqual({ forceQuitCalls: 1, started: [pythonRuntime2.runtimeId] });
		});

		it('does not start the new kernel when the old one cannot be force-quit', async () => {
			forceQuit = async () => { throw new Error('process not found'); };
			const changed = changing();
			await timeout(0);
			const ensured = runCell();

			await runForceQuit();
			const [session, ensuredSession] = await Promise.all([changed, ensured]);

			expect({ session, ensuredSession, started: startedRuntimeIds, warnings }).toEqual({
				session: undefined,
				ensuredSession: undefined,
				started: [],
				warnings: ['Failed to shut down Python 3.11 while switching to Python 3.12: process not found'],
			});
		});

		it('a second kernel change during the wait replaces the first', async () => {
			const first = kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
			await timeout(0);
			const second = kernelManager.changeKernelForDocument(docUri, rRuntime1.runtimeId);
			await timeout(0);

			endOldSession();
			const [firstSession, secondSession] = await Promise.all([first, second]);

			expect({
				first: firstSession,
				second: secondSession?.sessionId,
				started: startedRuntimeIds,
				notifications: notifications.map(n => n.message),
			}).toEqual({
				first: undefined,
				second: 'session-1',
				started: [rRuntime1.runtimeId],
				notifications: ['Waiting for Python 3.11 to shut down before starting R 4.4.'],
			});
		});

		it('picking the old kernel\'s runtime during the wait starts a new kernel of it', async () => {
			const first = changing();
			await timeout(0);
			const second = kernelManager.changeKernelForDocument(docUri, pythonRuntime1.runtimeId);
			await timeout(0);

			endOldSession();
			await Promise.all([first, second]);

			expect(startedRuntimeIds).toEqual([pythonRuntime1.runtimeId]);
		});

		it('does not start a kernel for a document closed during the wait', async () => {
			const changed = kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
			await timeout(0);

			editorlessUris = [docUri];
			closeEditorEmitter.fire(stubInterface<IEditorCloseEvent>({ editor: stubInterface<EditorInput>({ resource: docUri }) }));
			await timeout(150);
			endOldSession();
			const session = await changed;

			expect({ session, started: startedRuntimeIds, deleted: deletedSessionIds, warnings })
				.toEqual({ session: undefined, started: [], deleted: ['session-0'], warnings: [] });
		});

		it('shows the wait when a cell runs, even in Do Not Disturb mode', async () => {
			const changed = changing();
			await timeout(0);
			const ensured = runCell();
			const shown = notifications.map(n => ({ message: n.message, priority: n.priority, progress: n.progress }));

			endOldSession();
			const [changedSession, ensuredSession] = await Promise.all([changed, ensured]);

			expect({
				shown,
				closed: closedNotifications.length,
				changed: changedSession?.sessionId,
				ensured: ensuredSession?.sessionId,
				started: startedRuntimeIds,
			}).toEqual({
				shown: [{ message: waitingMessage, priority: NotificationPriority.URGENT, progress: { infinite: true } }],
				closed: 1,
				changed: 'session-1',
				ensured: 'session-1',
				started: [pythonRuntime2.runtimeId],
			});
		});

		it('shows the wait again when a cell runs after the user hid the notification', async () => {
			// Opening the notification center hides a notification with
			// progress without closing it.
			const changed = changing();
			await timeout(0);
			const first = runCell();
			const second = runCell();

			const shown = {
				notifications: notifications.map(n => n.message),
				closed: closedNotifications.map(n => n.message),
			};
			endOldSession();
			await Promise.all([changed, first, second]);

			expect(shown).toEqual({ notifications: [waitingMessage, waitingMessage], closed: [waitingMessage] });
		});

		it('warns and starts the new kernel when the shutdown fails for another reason', async () => {
			// The session is not exiting, so it may never end.
			oldSessionState = RuntimeState.Idle;
			shutdownFailure = new Error('connection lost');

			const session = await changing();

			expect({ session: session?.sessionId, started: startedRuntimeIds, notifications: notifications.length, warnings }).toEqual({
				session: 'session-1',
				started: [pythonRuntime2.runtimeId],
				notifications: 0,
				warnings: ['Failed to shut down Python 3.11 while switching to Python 3.12: connection lost'],
			});
		});

		it('stops waiting when a cell that waits is cancelled', async () => {
			const changed = changing();
			await timeout(0);
			const cts = disposables.add(new CancellationTokenSource());
			const ensured = runCell(cts);

			cts.cancel();
			const session = await ensured;
			endOldSession();
			await changed;

			expect(session).toBeUndefined();
		});

		it('does not start the kernel again for a cell that waited for a change that failed to start', async () => {
			const changed = changing();
			await timeout(0);
			const ensured = runCell();

			startFailure = new Error('handshake failed');
			endOldSession();
			const [changedSession, ensuredSession] = await Promise.all([changed, ensured]);

			expect({
				changedSession,
				ensuredSession,
				started: startedRuntimeIds,
				errors: notifications.filter(n => n.message !== waitingMessage).map(n => n.message),
			}).toEqual({
				changedSession: undefined,
				ensuredSession: undefined,
				started: [pythonRuntime2.runtimeId],
				errors: ['Failed to start kernel for \'doc.qmd\': handshake failed'],
			});
		});

		it('stops naming a kernel to start when the kernel is shut down during the wait', async () => {
			const changed = changing();
			await timeout(0);
			const ensured = runCell();

			const shutdown = kernelManager.tryShutdownKernelForDocument(docUri);
			const updated = [...updatedMessages];
			endOldSession();
			await Promise.all([changed, ensured, shutdown]);

			expect(updated).toEqual(['Waiting for Python 3.11 to shut down.']);
		});

		it('reports a failed shutdown when the old kernel cannot be force-quit', async () => {
			forceQuit = async () => { throw new Error('process not found'); };
			const changed = changing();
			await timeout(0);
			const ensured = runCell();

			const shutdown = kernelManager.tryShutdownKernelForDocument(docUri);
			const shutdownResult = shutdown.then(() => 'resolved', () => 'rejected');
			await runForceQuit();
			await Promise.all([changed, ensured]);

			expect({ shutdown: await shutdownResult, warnings }).toEqual({
				shutdown: 'rejected',
				warnings: ['Failed to shut down Python 3.11: process not found'],
			});
		});
	});

	describe('during runtime startup', () => {
		beforeEach(() => {
			startupPhase = RuntimeStartupPhase.Discovering;
		});

		function completeStartup() {
			startupPhase = RuntimeStartupPhase.Complete;
			startupPhaseEmitter.fire(RuntimeStartupPhase.Complete);
		}

		it('waits for runtime startup to complete before starting a kernel', async () => {
			const ensured = kernelManager.ensureKernelForDocument(docUri);
			await timeout(0);
			const startsBeforeComplete = startedRuntimeIds.length;

			completeStartup();
			await ensured;

			expect({ startsBeforeComplete, startsAfterComplete: startedRuntimeIds.length })
				.toEqual({ startsBeforeComplete: 0, startsAfterComplete: 1 });
		});

		it('waits for runtime startup to complete before changing the kernel', async () => {
			const changed = kernelManager.changeKernelForDocument(docUri, pythonRuntime2.runtimeId);
			await timeout(0);
			const startsBeforeComplete = startedRuntimeIds.length;

			completeStartup();
			await changed;

			expect({ startsBeforeComplete, started: startedRuntimeIds })
				.toEqual({ startsBeforeComplete: 0, started: [pythonRuntime2.runtimeId] });
		});

		describe('in an untrusted workspace', () => {
			// The session service refuses notebook sessions until the
			// workspace is trusted.
			const untrustedError = 'Cannot start a notebook session in an untrusted workspace.';

			it('shows the trust error at once when a cell runs', async () => {
				startupPhase = RuntimeStartupPhase.AwaitingTrust;
				startFailure = new Error(untrustedError);

				await kernelManager.ensureKernelForDocument(docUri);

				expect(notifications.map(n => n.message))
					.toEqual([`Failed to start kernel for 'doc.qmd': ${untrustedError}`]);
			});

			it('stops waiting for startup when startup reaches the trust prompt', async () => {
				startupPhase = RuntimeStartupPhase.Initializing;
				startFailure = new Error(untrustedError);
				const ensured = kernelManager.ensureKernelForDocument(docUri);
				await timeout(0);

				startupPhase = RuntimeStartupPhase.AwaitingTrust;
				startupPhaseEmitter.fire(RuntimeStartupPhase.AwaitingTrust);
				await ensured;

				expect(notifications.map(n => n.message))
					.toEqual([`Failed to start kernel for 'doc.qmd': ${untrustedError}`]);
			});
		});

		it('starts one kernel for two cell runs made during runtime startup', async () => {
			const first = kernelManager.ensureKernelForDocument(docUri);
			const second = kernelManager.ensureKernelForDocument(docUri);
			await timeout(0);

			completeStartup();
			const [firstSession, secondSession] = await Promise.all([first, second]);

			expect({ starts: startedRuntimeIds.length, same: firstSession === secondSession })
				.toEqual({ starts: 1, same: true });
		});

		it('starts a kernel for a cell run that joined a cancelled one', async () => {
			const cts = disposables.add(new CancellationTokenSource());
			const first = kernelManager.ensureKernelForDocument(docUri, cts.token);
			const second = kernelManager.ensureKernelForDocument(docUri);
			await timeout(0);

			cts.cancel();
			completeStartup();
			const [firstSession, secondSession] = await Promise.all([first, second]);

			expect({ first: firstSession, second: secondSession?.sessionId, starts: startedRuntimeIds.length })
				.toEqual({ first: undefined, second: 'session-0', starts: 1 });
		});

		it('does not wait for runtimes to be rediscovered after startup completed', async () => {
			completeStartup();
			await kernelManager.ensureKernelForDocument(docUri);
			await kernelManager.shutdownKernelForDocument(docUri);
			startedRuntimeIds.length = 0;

			// Discover All Interpreters moves the phase back to Discovering.
			startupPhase = RuntimeStartupPhase.Discovering;
			const ensured = kernelManager.ensureKernelForDocument(docUri);
			await timeout(0);
			const startsDuringDiscovery = startedRuntimeIds.length;
			completeStartup();
			await ensured;

			expect(startsDuringDiscovery).toBe(1);
		});

		it('starts nothing when cancelled while waiting for runtime startup', async () => {
			const cts = disposables.add(new CancellationTokenSource());
			const ensured = kernelManager.ensureKernelForDocument(docUri, cts.token);
			await timeout(0);

			cts.cancel();
			const session = await ensured;
			completeStartup();
			await timeout(0);

			expect({ session, starts: startedRuntimeIds.length }).toEqual({ session: undefined, starts: 0 });
		});
	});
});
