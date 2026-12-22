/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { INotebookService } from '../../../../contrib/notebook/common/notebookService.js';
import { IPositronHelpService } from '../../../../contrib/positronHelp/browser/positronHelpService.js';
import { IQuartoExecutionManager } from '../../../../contrib/positronQuarto/common/quartoExecutionTypes.js';
import { IRuntimeNotebookKernelService } from '../../../../contrib/runtimeNotebookKernel/common/interfaces/runtimeNotebookKernelService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionMode, RuntimeCodeExecutionMode, RuntimeErrorBehavior, RuntimeExitReason, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IPositronConnectionsService } from '../../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { CodeAttributionSource, COMPLETENESS_VERIFIED_METADATA_KEY, ILanguageRuntimeCodeExecutedEvent } from '../../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { IPositronDataExplorerService } from '../../../../services/positronDataExplorer/browser/interfaces/positronDataExplorerService.js';
import { IExecutionHistoryService } from '../../../../services/positronHistory/common/executionHistoryService.js';
import { IPositronIPyWidgetsService } from '../../../../services/positronIPyWidgets/common/positronIPyWidgetsService.js';
import { IPositronPlotsService } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPositronVariablesService } from '../../../../services/positronVariables/common/interfaces/positronVariablesService.js';
import { IPositronWebviewPreloadService } from '../../../../services/positronWebviewPreloads/browser/positronWebviewPreloadService.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata, IRuntimeSessionService, SessionStartReasonId } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeStartupService } from '../../../../services/runtimeStartup/common/runtimeStartupService.js';
import { IRuntimeSuspendStoreProvider, IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { IExtHostContext } from '../../../../services/extensions/common/extHostCustomers.js';
import { ExtHostLanguageRuntimeShape, RuntimeSessionCapabilities } from '../../../common/positron/extHost.positron.protocol.js';
import { buildRuntimeOpenEventResource, ExtHostLanguageRuntimeSessionAdapter, MainThreadLanguageRuntime, openRuntimeResourceWithSystem } from '../../../browser/positron/mainThreadLanguageRuntime.js';

/**
 * `pathService.fileURI()` is stubbed so these tests run on any host OS;
 * each scenario passes the URI it would have produced on the target OS.
 */

async function callHelper(opts: {
	inputPath: string;
	fileURIResult: URI;
	defaultUriScheme: string;
	remoteAuthority: string | undefined;
}): Promise<URI> {
	const pathService = stubInterface<IPathService>({
		fileURI: vi.fn().mockResolvedValue(opts.fileURIResult),
		defaultUriScheme: opts.defaultUriScheme,
	});
	const environmentService = stubInterface<IWorkbenchEnvironmentService>({
		remoteAuthority: opts.remoteAuthority,
	});
	return buildRuntimeOpenEventResource(opts.inputPath, pathService, environmentService);
}

describe('buildRuntimeOpenEventResource', () => {
	it('#13431 - Windows UNC path, desktop', async () => {
		const uri = await callHelper({
			inputPath: '\\\\NASEN1010\\share\\folder\\file.R',
			fileURIResult: URI.from({ scheme: 'file', authority: 'NASEN1010', path: '/share/folder/file.R' }),
			defaultUriScheme: 'file',
			remoteAuthority: undefined,
		});
		expect(uri.toString()).toBe('file://nasen1010/share/folder/file.R');
	});

	it('#8374 - Windows drive letter, desktop', async () => {
		const uri = await callHelper({
			inputPath: 'C:\\Users\\jenny\\foo.R',
			fileURIResult: URI.from({ scheme: 'file', authority: '', path: '/C:/Users/jenny/foo.R' }),
			defaultUriScheme: 'file',
			remoteAuthority: undefined,
		});
		expect(uri.toString()).toBe('file:///c%3A/Users/jenny/foo.R');
	});

	it('POSIX path, desktop', async () => {
		const uri = await callHelper({
			inputPath: '/Users/jenny/foo.R',
			fileURIResult: URI.from({ scheme: 'file', authority: '', path: '/Users/jenny/foo.R' }),
			defaultUriScheme: 'file',
			remoteAuthority: undefined,
		});
		expect(uri.toString()).toBe('file:///Users/jenny/foo.R');
	});

	it('#10378 - POSIX path, web build: vscode-remote scheme + remote authority populated', async () => {
		const uri = await callHelper({
			inputPath: '/home/jenny/foo.R',
			fileURIResult: URI.from({ scheme: 'file', authority: '', path: '/home/jenny/foo.R' }),
			defaultUriScheme: 'vscode-remote',
			remoteAuthority: 'localhost:8080',
		});
		expect(uri.toString()).toBe('vscode-remote://localhost:8080/home/jenny/foo.R');
	});
});

describe('openRuntimeResourceWithSystem', () => {
	function createServices(opts: { fileURIResult: URI; defaultUriScheme: string; remoteAuthority: string | undefined; proxyUrl?: string }) {
		const open = vi.fn().mockResolvedValue(true);
		const executeCommand = vi.fn().mockResolvedValue(opts.proxyUrl);
		return {
			open,
			executeCommand,
			commandService: stubInterface<ICommandService>({ executeCommand }),
			openerService: stubInterface<IOpenerService>({ open }),
			pathService: stubInterface<IPathService>({
				fileURI: vi.fn().mockResolvedValue(opts.fileURIResult),
				defaultUriScheme: opts.defaultUriScheme,
			}),
			environmentService: stubInterface<IWorkbenchEnvironmentService>({ remoteAuthority: opts.remoteAuthority }),
		};
	}

	it('desktop: opens the file URI externally so the OS default application handles it', async () => {
		const s = createServices({
			fileURIResult: URI.from({ scheme: 'file', authority: '', path: '/Users/jenny/report.html' }),
			defaultUriScheme: 'file',
			remoteAuthority: undefined,
		});

		await openRuntimeResourceWithSystem('/Users/jenny/report.html', s.commandService, s.openerService, s.pathService, s.environmentService, false);

		expect(s.executeCommand).not.toHaveBeenCalled();
		expect(s.open).toHaveBeenCalledWith(URI.parse('file:///Users/jenny/report.html'), { openExternal: true });
	});

	it('#10893 - web: serves the file through the HTML proxy and opens that URL externally', async () => {
		const s = createServices({
			fileURIResult: URI.from({ scheme: 'file', authority: '', path: '/home/jenny/report.html' }),
			defaultUriScheme: 'vscode-remote',
			remoteAuthority: 'localhost:8080',
			proxyUrl: 'http://localhost:43210/ab12cd34/report.html',
		});

		await openRuntimeResourceWithSystem('/home/jenny/report.html', s.commandService, s.openerService, s.pathService, s.environmentService, true);

		expect(s.executeCommand).toHaveBeenCalledWith('positronProxy.startHtmlProxyServer', '/home/jenny/report.html');
		expect(s.open).toHaveBeenCalledWith(URI.parse('http://localhost:43210/ab12cd34/report.html'), { openExternal: true });
	});

	it('web: rejects when the proxy server could not be started', async () => {
		const s = createServices({
			fileURIResult: URI.from({ scheme: 'file', authority: '', path: '/home/jenny/missing.html' }),
			defaultUriScheme: 'vscode-remote',
			remoteAuthority: 'localhost:8080',
			proxyUrl: undefined,
		});

		await expect(openRuntimeResourceWithSystem('/home/jenny/missing.html', s.commandService, s.openerService, s.pathService, s.environmentService, true))
			.rejects.toThrow('Failed to start HTML proxy server');
		expect(s.open).not.toHaveBeenCalled();
	});
});

describe('ExtHostLanguageRuntimeSessionAdapter - missing-package capabilities', () => {
	const disposables = ensureNoLeakedDisposables();

	function createAdapter(partial: Partial<RuntimeSessionCapabilities>) {
		const capabilities: RuntimeSessionCapabilities = {
			listMissingPackages: false, getMissingPackageProbe: false, suspend: false, ...partial
		};
		const $getMissingPackageProbe = vi.fn().mockResolvedValue('import requests');
		const $restartSession = vi.fn().mockResolvedValue(undefined);
		const proxy = stubInterface<ExtHostLanguageRuntimeShape>({
			$getMissingPackageProbe,
			$restartSession,
			// Read by the adapter's dispose() via ensureNoLeakedDisposables.
			$disposeLanguageRuntime: vi.fn(),
		});
		const adapter = disposables.add(new ExtHostLanguageRuntimeSessionAdapter(
			{
				handle: 0,
				dynState: { inputPrompt: '>', continuationPrompt: '+', sessionName: 'test' },
				capabilities,
			},
			stubInterface<ILanguageRuntimeMetadata>({}),
			stubInterface<IRuntimeSessionMetadata>({ notebookUri: undefined }),
			stubInterface<IRuntimeSessionService>({
				onDidChangeForegroundSession: Event.None,
				onDidReceiveRuntimeEvent: Event.None,
			}),
			stubInterface<INotificationService>({}),
			new NullLogService(),
			stubInterface<ICommandService>({}),
			stubInterface<INotebookService>({}),
			stubInterface<IEditorService>({}),
			stubInterface<IPathService>({}),
			stubInterface<IWorkbenchEnvironmentService>({}),
			proxy,
			stubInterface<IOpenerService>({}),
		));
		return { adapter, $getMissingPackageProbe, $restartSession };
	}

	it('leaves the optional methods undefined when the extension session lacks them', () => {
		const { adapter } = createAdapter({ listMissingPackages: false, getMissingPackageProbe: false });

		expect(adapter.listMissingPackages).toBeUndefined();
		expect(adapter.getMissingPackageProbe).toBeUndefined();
	});

	it('defines the optional methods when the extension session implements them', () => {
		const { adapter } = createAdapter({ listMissingPackages: true, getMissingPackageProbe: true });

		expect(adapter.listMissingPackages).toBeDefined();
		expect(adapter.getMissingPackageProbe).toBeDefined();
	});

	it('defines the suspend methods only when the extension session supports suspend', () => {
		const without = createAdapter({}).adapter;
		const withSuspend = createAdapter({ suspend: true }).adapter;

		expect([without.suspend, without.resume, without.restore]).toEqual([undefined, undefined, undefined]);
		expect([withSuspend.suspend, withSuspend.resume, withSuspend.restore].every(m => typeof m === 'function')).toBe(true);
	});

	it('restarts a suspended session and ends its restore', async () => {
		const { adapter, $restartSession } = createAdapter({ suspend: true });
		adapter.emitState(1, RuntimeState.Suspended);
		await vi.waitFor(() => expect(adapter.getRuntimeState()).toBe(RuntimeState.Suspended));
		adapter.emitRestoreProgress({ state: 'paused', total_bytes: 2, loaded_bytes: 1, total_objects: 2, loaded_objects: 1, failed_objects: 0 });
		const progress = vi.fn();
		disposables.add(adapter.onDidChangeRestoreProgress!(progress));

		await adapter.restart();

		expect([$restartSession.mock.calls.length, adapter.restoreProgress, progress.mock.calls]).toEqual([1, undefined, [[undefined]]]);
	});

	it('projects the console error to name/message/traceback before crossing the RPC boundary', async () => {
		const { adapter, $getMissingPackageProbe } = createAdapter({ listMissingPackages: true, getMissingPackageProbe: true });

		// A frontend IConsoleError carries extra fields (sessionId, languageId)
		// that must not reach extensions; keep it as a variable so the extra
		// fields pass the structural check.
		const error = {
			name: 'ModuleNotFoundError',
			message: `No module named 'requests'`,
			traceback: [],
			sessionId: 's1',
			languageId: 'python',
		};

		await adapter.getMissingPackageProbe!(error, CancellationToken.None);

		expect($getMissingPackageProbe).toHaveBeenCalledWith(
			0,
			{ name: 'ModuleNotFoundError', message: `No module named 'requests'`, traceback: [] },
			CancellationToken.None,
		);
	});
});

describe('ExtHostLanguageRuntimeSessionAdapter - reconnecting to a new extension host', () => {
	const disposables = ensureNoLeakedDisposables();

	function createProxy() {
		return stubInterface<ExtHostLanguageRuntimeShape>({
			$openResource: vi.fn().mockResolvedValue(true),
			$getPackages: vi.fn().mockResolvedValue([]),
			$getPackageMetadata: vi.fn().mockResolvedValue({ dplyr: { outdated: true, latestVersion: '2.0.0' } }),
			$disposeLanguageRuntime: vi.fn(),
		});
	}

	const initialState = (handle: number) => ({
		handle,
		dynState: { inputPrompt: '>', continuationPrompt: '+', sessionName: 'test' },
		capabilities: { listMissingPackages: false, getMissingPackageProbe: false, suspend: false },
	});

	function createAdapter(proxy: ExtHostLanguageRuntimeShape) {
		return disposables.add(new ExtHostLanguageRuntimeSessionAdapter(
			initialState(0),
			stubInterface<ILanguageRuntimeMetadata>({}),
			stubInterface<IRuntimeSessionMetadata>({ sessionId: 'python-1', notebookUri: undefined }),
			stubInterface<IRuntimeSessionService>({
				onDidChangeForegroundSession: Event.None,
				onDidReceiveRuntimeEvent: Event.None,
			}),
			stubInterface<INotificationService>({}),
			new NullLogService(),
			stubInterface<ICommandService>({}),
			stubInterface<INotebookService>({}),
			stubInterface<IEditorService>({}),
			stubInterface<IPathService>({}),
			stubInterface<IWorkbenchEnvironmentService>({}),
			proxy,
			stubInterface<IOpenerService>({}),
		));
	}

	it('delivers events from the new connection, whose clock starts over', () => {
		const adapter = createAdapter(createProxy());
		adapter.emitState(1, RuntimeState.Ready);
		adapter.emitState(2, RuntimeState.Idle);
		const states: RuntimeState[] = [];
		disposables.add(adapter.onDidChangeRuntimeState(state => states.push(state)));

		adapter.disconnect();
		adapter.reconnect(createProxy(), initialState(5));
		adapter.emitState(1, RuntimeState.Starting);
		adapter.emitState(2, RuntimeState.Ready);

		expect(states).toEqual([RuntimeState.Starting, RuntimeState.Ready]);
	});

	it('sends calls to the new connection', async () => {
		const oldProxy = createProxy();
		const newProxy = createProxy();
		const adapter = createAdapter(oldProxy);
		const packageManager = adapter.getPackageManager();

		adapter.disconnect();
		adapter.reconnect(newProxy, initialState(5));
		await adapter.openResource('x-r-help:utils::sessionInfo');
		await packageManager.getPackages(CancellationToken.None);

		expect(oldProxy.$openResource).not.toHaveBeenCalled();
		expect(newProxy.$openResource).toHaveBeenCalledWith(5, 'x-r-help:utils::sessionInfo');
		expect(newProxy.$getPackages).toHaveBeenCalledWith(5, CancellationToken.None);
	});

	it('sends the options of a package metadata fetch to the extension host', async () => {
		const proxy = createProxy();
		const packageManager = createAdapter(proxy).getPackageManager();

		const metadata = await packageManager.getPackageMetadata!(['dplyr'], CancellationToken.None, { forceRefresh: true });

		expect(proxy.$getPackageMetadata).toHaveBeenCalledWith(0, ['dplyr'], { forceRefresh: true }, CancellationToken.None);
		expect(metadata).toEqual(new Map([['dplyr', { outdated: true, latestVersion: '2.0.0' }]]));
	});

	it('rejects calls while it has no extension host', async () => {
		const adapter = createAdapter(createProxy());

		adapter.disconnect();

		await expect(adapter.openResource('x-r-help:utils::sessionInfo'))
			.rejects.toThrow('Session python-1 is not connected to an extension host.');
	});
});

/**
 * Creates a MainThreadLanguageRuntime with stub services.
 */
function createMainThreadLanguageRuntime(
	disposables: Pick<DisposableStore, 'add'>,
	runtimeSessionService: IRuntimeSessionService = stubInterface<IRuntimeSessionService>({ registerSessionManager: () => Disposable.None }),
	consoleExecuteCode?: IPositronConsoleService['executeCode'],
	options: {
		getPreferredRuntime?: IRuntimeStartupService['getPreferredRuntime'];
		onDidChangeLanguageIds?: IRuntimeStartupService['onDidChangeLanguageIds'];
		proxy?: Partial<ExtHostLanguageRuntimeShape>;
		suspendStoreService?: IRuntimeSuspendStoreService;
	} = {},
) {
	const consoleEmitter = disposables.add(new Emitter<ILanguageRuntimeCodeExecutedEvent>());
	const notebookEmitter = disposables.add(new Emitter<ILanguageRuntimeCodeExecutedEvent>());
	const quartoEmitter = disposables.add(new Emitter<ILanguageRuntimeCodeExecutedEvent>());

	const $notifyCodeExecuted = vi.fn();
	const proxy = stubInterface<ExtHostLanguageRuntimeShape>({ $notifyCodeExecuted, $acceptLanguageIds: vi.fn(), ...options.proxy });
	const extHostContext = stubInterface<IExtHostContext>({
		getProxy: (() => proxy) as unknown as IExtHostContext['getProxy'],
	});

	const mainThread = new MainThreadLanguageRuntime(
		extHostContext,
		stubInterface<ILanguageRuntimeService>({ onDidRegisterRuntime: Event.None }),
		runtimeSessionService,
		stubInterface<IRuntimeStartupService>({
			registerRuntimeManager: () => Disposable.None,
			languageIds: ['python'],
			onDidChangeLanguageIds: options.onDidChangeLanguageIds ?? Event.None,
			...(options.getPreferredRuntime && { getPreferredRuntime: options.getPreferredRuntime }),
		}),
		stubInterface<IRuntimeNotebookKernelService>({ initialize: vi.fn(), onDidExecuteCode: notebookEmitter.event }),
		stubInterface<IPositronConsoleService>({
			initialize: vi.fn(),
			onDidExecuteCode: consoleEmitter.event,
			...(consoleExecuteCode && { executeCode: consoleExecuteCode }),
		}),
		stubInterface<IPositronDataExplorerService>({ initialize: vi.fn() }),
		stubInterface<IPositronVariablesService>({ initialize: vi.fn() }),
		stubInterface<IPositronHelpService>({ initialize: vi.fn() }),
		stubInterface<IPositronPlotsService>({ initialize: vi.fn() }),
		stubInterface<IPositronIPyWidgetsService>({ initialize: vi.fn() }),
		stubInterface<IPositronWebviewPreloadService>({ initialize: vi.fn() }),
		stubInterface<IPositronConnectionsService>({ initialize: vi.fn() }),
		stubInterface<INotificationService>({}),
		stubInterface<IQuartoExecutionManager>({ onDidExecuteCode: quartoEmitter.event }),
		stubInterface<IPathService>({}),
		new NullLogService(),
		stubInterface<ICommandService>({}),
		stubInterface<INotebookService>({}),
		stubInterface<IEditorService>({}),
		stubInterface<IOpenerService>({}),
		stubInterface<IWorkbenchEnvironmentService>({}),
		stubInterface<IExecutionHistoryService>({}),
		stubInterface<IConfigurationService>({}),
		options.suspendStoreService ?? stubInterface<IRuntimeSuspendStoreService>({}),
	);
	disposables.add(mainThread);
	return { mainThread, consoleEmitter, notebookEmitter, quartoEmitter, $notifyCodeExecuted };
}

describe('MainThreadLanguageRuntime - extension host restart', () => {
	const disposables = ensureNoLeakedDisposables();

	const runtimeSessionService = stubInterface<IRuntimeSessionService>({
		registerSessionManager: () => Disposable.None,
		onDidChangeForegroundSession: Event.None,
		onDidReceiveRuntimeEvent: Event.None,
	});
	const runtimeMetadata = stubInterface<ILanguageRuntimeMetadata>({ runtimeName: 'Python 3.12' });
	const sessionMetadata = stubInterface<IRuntimeSessionMetadata>({ sessionId: 'python-1', notebookUri: undefined });

	function initialState(handle: number) {
		return {
			handle,
			dynState: { inputPrompt: '>', continuationPrompt: '+', sessionName: 'test' },
			capabilities: { listMissingPackages: false, getMissingPackageProbe: false, suspend: false },
		};
	}

	function createProxy(handle: number): Partial<ExtHostLanguageRuntimeShape> {
		return {
			$createLanguageRuntimeSession: vi.fn().mockResolvedValue(initialState(handle)),
			$restoreLanguageRuntimeSession: vi.fn().mockResolvedValue(initialState(handle)),
			$openResource: vi.fn().mockResolvedValue(true),
			$disposeLanguageRuntime: vi.fn(),
		};
	}

	it('reconnects the same session object to the new extension host', async () => {
		// The first extension host starts the session, then goes away.
		const oldHostDisposables = new DisposableStore();
		const oldProxy = createProxy(0);
		const { mainThread: oldHost } = createMainThreadLanguageRuntime(oldHostDisposables, runtimeSessionService, undefined, { proxy: oldProxy });
		const session = disposables.add(await oldHost.createSession(runtimeMetadata, sessionMetadata, 'test') as ExtHostLanguageRuntimeSessionAdapter);
		const states: RuntimeState[] = [];
		const exits: RuntimeExitReason[] = [];
		disposables.add(session.onDidChangeRuntimeState(state => states.push(state)));
		disposables.add(session.onDidEndSession(exit => exits.push(exit.reason)));

		oldHostDisposables.dispose();

		expect(states).toEqual([RuntimeState.Exited]);
		expect(exits).toEqual([RuntimeExitReason.ExtensionHost]);
		await expect(session.openResource('x-r-help:utils::sessionInfo'))
			.rejects.toThrow('Session python-1 is not connected to an extension host.');

		// The new extension host restores it.
		const newProxy = createProxy(7);
		const { mainThread: newHost } = createMainThreadLanguageRuntime(disposables, runtimeSessionService, undefined, { proxy: newProxy });
		const restored = await newHost.restoreSession(runtimeMetadata, sessionMetadata, 'test', session);
		await restored.openResource('x-r-help:utils::sessionInfo');
		newHost.$emitLanguageRuntimeState('python-1', 1, RuntimeState.Ready);

		expect(restored).toBe(session);
		expect(oldProxy.$openResource).not.toHaveBeenCalled();
		expect(newProxy.$openResource).toHaveBeenCalledWith(7, 'x-r-help:utils::sessionInfo');
		expect(states).toEqual([RuntimeState.Exited, RuntimeState.Ready]);
	});

	it('creates a new session object when there is none to reuse', async () => {
		const { mainThread } = createMainThreadLanguageRuntime(disposables, runtimeSessionService, undefined, { proxy: createProxy(3) });

		const restored = disposables.add(await mainThread.restoreSession(runtimeMetadata, sessionMetadata, 'test') as ExtHostLanguageRuntimeSessionAdapter);

		expect(restored).toBeInstanceOf(ExtHostLanguageRuntimeSessionAdapter);
		expect(restored.sessionId).toBe('python-1');
	});
});

describe('MainThreadLanguageRuntime - language IDs', () => {
	const disposables = ensureNoLeakedDisposables();

	it('sends the language IDs at startup and when they change', () => {
		const changed = disposables.add(new Emitter<readonly string[]>());
		const $acceptLanguageIds = vi.fn();
		createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
			registerSessionManager: () => Disposable.None,
		}), undefined, { proxy: { $acceptLanguageIds }, onDidChangeLanguageIds: changed.event });

		changed.fire(['python', 'zig']);

		expect($acceptLanguageIds.mock.calls).toEqual([[['python']], [['python', 'zig']]]);
	});
});

describe('MainThreadLanguageRuntime - code execution event forwarding', () => {
	const disposables = ensureNoLeakedDisposables();

	function codeExecutedEvent(overrides: Partial<ILanguageRuntimeCodeExecutedEvent>): ILanguageRuntimeCodeExecutedEvent {
		return {
			executionId: 'exec-1',
			sessionId: 'session-1',
			languageId: 'python',
			code: 'print("hi")',
			attribution: { source: CodeAttributionSource.Notebook },
			runtimeName: 'Python 3.12',
			mode: RuntimeCodeExecutionMode.Interactive,
			errorBehavior: RuntimeErrorBehavior.Stop,
			...overrides,
		};
	}

	function createMainThread() {
		return createMainThreadLanguageRuntime(disposables);
	}

	it('forwards code execution events from the console, notebook, and Quarto sources to the extension host', () => {
		const { consoleEmitter, notebookEmitter, quartoEmitter, $notifyCodeExecuted } = createMainThread();

		const consoleEvent = codeExecutedEvent({ executionId: 'console' });
		const notebookEvent = codeExecutedEvent({ executionId: 'notebook' });
		const quartoEvent = codeExecutedEvent({ executionId: 'quarto' });

		consoleEmitter.fire(consoleEvent);
		notebookEmitter.fire(notebookEvent);
		quartoEmitter.fire(quartoEvent);

		expect($notifyCodeExecuted.mock.calls.map(([event]) => event)).toEqual([
			consoleEvent,
			notebookEvent,
			quartoEvent,
		]);
	});
});

describe('MainThreadLanguageRuntime - extension-requested sessions', () => {
	const disposables = ensureNoLeakedDisposables();

	it('names the calling extension in the start reason', async () => {
		const selectRuntime = vi.fn<IRuntimeSessionService['selectRuntime']>(async () => { });
		const startNewRuntimeSession = vi.fn<IRuntimeSessionService['startNewRuntimeSession']>(async () => 'session-1');
		const { mainThread } = createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
			registerSessionManager: () => Disposable.None,
			selectRuntime,
			startNewRuntimeSession,
		}));

		await mainThread.$selectLanguageRuntime('r-1', 'positron.positron-r');
		await mainThread.$startLanguageRuntime('python-1', 'Python 3.12', LanguageRuntimeSessionMode.Console, undefined, 'positron.positron-python', undefined);

		expect([selectRuntime.mock.calls[0][1], startNewRuntimeSession.mock.calls[0][4]]).toEqual([
			{ id: SessionStartReasonId.ExtensionApiSelect, requestingExtensionId: 'positron.positron-r' },
			{ id: SessionStartReasonId.ExtensionApiStart, requestingExtensionId: 'positron.positron-python' },
		]);
	});

	it('passes the calling extension to a restart', async () => {
		const restartSession = vi.fn<IRuntimeSessionService['restartSession']>(async () => true);
		const { mainThread } = createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
			registerSessionManager: () => Disposable.None,
			restartSession,
		}));

		await mainThread.$restartSession('session-1', 'positron.positron-run-app');

		expect(restartSession.mock.calls[0]).toEqual([
			'session-1', 'Extension-requested runtime restart via Positron API', true, 'positron.positron-run-app']);
	});

	it('attributes code to the calling extension and the kernel that sent it, ignoring caller-supplied values', async () => {
		const executeCode = vi.fn<IPositronConsoleService['executeCode']>(async () => 'session-1');
		const kernelSession = stubInterface<ILanguageRuntimeSession>({ sessionId: 'r-notebook-1' });
		const { mainThread } = createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
			registerSessionManager: () => Disposable.None,
			getSession: sessionId => sessionId === kernelSession.sessionId ? kernelSession : undefined,
		}), executeCode);
		const forged = { extensionId: 'example.forged', callerSessionId: 'forged-session' };

		await mainThread.$executeCode('r', 'posit.shiny', undefined, 'x', false,
			undefined, undefined, undefined, undefined, undefined, undefined, forged);
		await mainThread.$executeCode('r', 'positron.positron-supervisor', undefined, 'x', false,
			undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'r-notebook-1');
		// An extension can pass any session ID to `positron.methods.call`; one that names no
		// session doesn't count, so the extension is still credited.
		await mainThread.$executeCode('r', 'posit.shiny', undefined, 'x', false,
			undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'made-up-session');

		expect(executeCode.mock.calls.map(call => call[3])).toEqual([
			{ source: CodeAttributionSource.Extension, metadata: { extensionId: 'posit.shiny', callerSessionId: undefined } },
			{ source: CodeAttributionSource.Extension, metadata: { extensionId: 'positron.positron-supervisor', callerSessionId: 'r-notebook-1' } },
			{ source: CodeAttributionSource.Extension, metadata: { extensionId: 'posit.shiny', callerSessionId: undefined } },
		]);
	});

	it('attributes code run for a document as a script with its code location, ignoring caller-supplied values', async () => {
		const executeCode = vi.fn<IPositronConsoleService['executeCode']>(async () => 'session-1');
		const { mainThread } = createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
			registerSessionManager: () => Disposable.None,
		}), executeCode);
		const documentUri = URI.file('/test/script.R');

		await mainThread.$executeCode('r', 'posit.shiny', undefined, 'x', false,
			undefined, undefined, undefined, undefined, documentUri, undefined,
			{ extensionId: 'example.forged', codeLocation: 'forged', note: 'kept' });

		expect(executeCode.mock.calls[0][3]).toEqual({
			source: CodeAttributionSource.Script,
			metadata: {
				note: 'kept',
				extensionId: 'posit.shiny',
				callerSessionId: undefined,
				codeLocation: {
					uri: documentUri,
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
				},
			},
		});
	});

	it('attributes the console that evaluateCode starts to the calling extension', async () => {
		const executeCode = vi.fn<IPositronConsoleService['executeCode']>(async () => 'session-1');
		const { mainThread } = createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
			registerSessionManager: () => Disposable.None,
			getActiveSessions: () => [],
		}), executeCode);

		// No session ever appears, so the evaluation itself fails; this test only covers the start.
		await expect(mainThread.$evaluateCode('python', 'posit.shiny', undefined, '1', 'eval-1')).rejects.toThrow();

		expect(executeCode.mock.calls[0][3]).toEqual({ source: CodeAttributionSource.Extension, metadata: { extensionId: 'posit.shiny' } });
	});

	it('records an agent session started by an extension', async () => {
		const startNewRuntimeSession = vi.fn<IRuntimeSessionService['startNewRuntimeSession']>(async () => 'session-1');
		const { mainThread } = createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
			registerSessionManager: () => Disposable.None,
			startNewRuntimeSession,
		}));

		await mainThread.$startLanguageRuntime('python-1', 'Python 3.12', LanguageRuntimeSessionMode.Console, undefined, 'posit.assistant', { owner: 'agent', activate: false });

		expect(startNewRuntimeSession.mock.calls[0][4]).toEqual(
			{ id: SessionStartReasonId.ExtensionStartedAgentSession, requestingExtensionId: 'posit.assistant' },
		);
	});

	describe('$executeCodeInNewSession', () => {
		function setup(options: {
			startNewRuntimeSession?: IRuntimeSessionService['startNewRuntimeSession'];
			getPreferredRuntime?: IRuntimeStartupService['getPreferredRuntime'];
		} = {}) {
			const startNewRuntimeSession = vi.fn<IRuntimeSessionService['startNewRuntimeSession']>(options.startNewRuntimeSession ?? (async () => 'job-1'));
			const executeCode = vi.fn<IPositronConsoleService['executeCode']>(async () => 'job-1');
			const callerSession = stubInterface<ILanguageRuntimeSession>({
				sessionId: 'caller-1',
				runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'r-4.5', languageId: 'r', languageName: 'R' }),
			});
			const { mainThread } = createMainThreadLanguageRuntime(disposables, stubInterface<IRuntimeSessionService>({
				registerSessionManager: () => Disposable.None,
				getSession: sessionId => sessionId === callerSession.sessionId ? callerSession : undefined,
				startNewRuntimeSession,
			}), executeCode, options);
			return { mainThread, startNewRuntimeSession, executeCode };
		}

		it('starts a background session of the calling session\'s runtime and runs the code there', async () => {
			const { mainThread, startNewRuntimeSession, executeCode } = setup();

			const result = await mainThread.$executeCodeInNewSession('r', 'source("a.R")', 'a.R', 'positron.positron-supervisor', 'caller-1');

			const start = startNewRuntimeSession.mock.calls[0];
			expect({
				result,
				start: [start[0], start[1], start[2], start[4], start[6], start[7]],
				runSessionId: executeCode.mock.calls[0][1],
				runCode: executeCode.mock.calls[0][2],
				runPreserveActiveTab: executeCode.mock.calls[0][11],
				runActivate: executeCode.mock.calls[0][12],
				attribution: executeCode.mock.calls[0][3],
			}).toEqual({
				result: 'job-1',
				start: ['r-4.5', 'a.R', LanguageRuntimeSessionMode.Console, { id: SessionStartReasonId.CodeRequestedNewSession }, false, { owner: 'user', requireNewSession: true, takeForegroundIfEmpty: false }],
				runSessionId: 'job-1',
				runCode: 'source("a.R")',
				runPreserveActiveTab: true,
				runActivate: false,
				attribution: { source: CodeAttributionSource.Extension, metadata: { extensionId: 'positron.positron-supervisor', callerSessionId: 'caller-1', [COMPLETENESS_VERIFIED_METADATA_KEY]: true } },
			});
		});

		it('credits the calling extension in the start reason when there is no calling session', async () => {
			const { mainThread, startNewRuntimeSession } = setup({
				getPreferredRuntime: () => stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'r-pref' }),
			});

			await mainThread.$executeCodeInNewSession('r', 'x', 'a.R', 'posit.shiny', undefined);

			expect(startNewRuntimeSession.mock.calls[0][4]).toEqual(
				{ id: SessionStartReasonId.CodeRequestedNewSession, requestingExtensionId: 'posit.shiny' },
			);
		});

		it('falls back to the preferred runtime when there is no calling session', async () => {
			const { mainThread, startNewRuntimeSession } = setup({
				getPreferredRuntime: () => stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'r-pref' }),
			});

			await mainThread.$executeCodeInNewSession('r', 'x', 'a.R', 'positron.positron-supervisor', undefined);

			expect(startNewRuntimeSession.mock.calls[0][0]).toBe('r-pref');
		});

		it('fails when no interpreter is available', async () => {
			const { mainThread, startNewRuntimeSession } = setup({ getPreferredRuntime: () => undefined });

			await expect(mainThread.$executeCodeInNewSession('r', 'x', 'a.R', 'positron.positron-supervisor', undefined))
				.rejects.toThrow('No interpreter is available for the language \'r\' to start a new session.');
			expect(startNewRuntimeSession).not.toHaveBeenCalled();
		});

		it('propagates the rejection when the session service refuses an untrusted workspace', async () => {
			const { mainThread, executeCode } = setup({
				startNewRuntimeSession: async () => { throw new Error('workspace is not trusted'); },
			});

			await expect(mainThread.$executeCodeInNewSession('r', 'x', 'a.R', 'positron.positron-supervisor', 'caller-1'))
				.rejects.toThrow('workspace is not trusted');

			expect(executeCode).not.toHaveBeenCalled();
		});

		it('fails without starting a session when the calling session is for another language', async () => {
			const getPreferredRuntime = vi.fn<IRuntimeStartupService['getPreferredRuntime']>(() => stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'py-pref' }));
			const { mainThread, startNewRuntimeSession } = setup({ getPreferredRuntime });

			await expect(mainThread.$executeCodeInNewSession('python', 'x', 'a.py', 'positron.positron-supervisor', 'caller-1'))
				.rejects.toThrow('Could not start a new session for the language \'python\' because the calling session runs R.');
			expect([getPreferredRuntime.mock.calls.length, startNewRuntimeSession.mock.calls.length]).toEqual([0, 0]);
		});

		it('fails without starting a session when the calling session does not exist', async () => {
			const getPreferredRuntime = vi.fn<IRuntimeStartupService['getPreferredRuntime']>(() => stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'r-pref' }));
			const { mainThread, startNewRuntimeSession } = setup({ getPreferredRuntime });

			await expect(mainThread.$executeCodeInNewSession('r', 'x', 'a.R', 'positron.positron-supervisor', 'gone-1'))
				.rejects.toThrow('Could not start a new session because the calling session \'gone-1\' was not found.');
			expect([getPreferredRuntime.mock.calls.length, startNewRuntimeSession.mock.calls.length]).toEqual([0, 0]);
		});

		it('fails without running the code when no session starts', async () => {
			const { mainThread, executeCode } = setup({ startNewRuntimeSession: async () => '' });

			await expect(mainThread.$executeCodeInNewSession('r', 'x', 'a.R', 'positron.positron-supervisor', 'caller-1'))
				.rejects.toThrow('Could not start a new R session.');

			expect(executeCode).not.toHaveBeenCalled();
		});
	});
});

describe('MainThreadLanguageRuntime - suspend store provider', () => {
	const disposables = ensureNoLeakedDisposables();

	it('revives session metadata from the extension host and relays change events', async () => {
		let provider: IRuntimeSuspendStoreProvider | undefined;
		const unregister = vi.fn();
		const suspendStoreService = stubInterface<IRuntimeSuspendStoreService>({
			registerProvider: p => {
				provider = p;
				return { dispose: unregister };
			},
		});
		const record = {
			sessionId: 's1',
			sessionMetadata: { notebookUri: { scheme: 'file', path: '/a.ipynb' } },
		};
		const { mainThread } = createMainThreadLanguageRuntime(disposables, undefined, undefined, {
			suspendStoreService,
			proxy: { $listSuspendedSessions: async () => [record] as never },
		});

		mainThread.$registerSuspendStoreProvider(1);
		const changed = vi.fn();
		disposables.add(provider!.onDidChangeStore(changed));
		mainThread.$emitSuspendStoreChange(1);
		const [session] = await provider!.listSuspendedSessions();
		mainThread.$unregisterSuspendStoreProvider(1);

		expect({
			notebookUri: session.sessionMetadata?.notebookUri?.toString(),
			isUri: URI.isUri(session.sessionMetadata?.notebookUri),
			changed: changed.mock.calls.length,
			unregistered: unregister.mock.calls.length,
		}).toEqual({ notebookUri: 'file:///a.ipynb', isUri: true, changed: 1, unregistered: 1 });
	});
});
