/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Event } from '../../../../../base/common/event.js';
import { createModelServices } from '../../../../../editor/test/common/testTextModel.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import type { IInputBoundary } from '../../../../../editor/common/languages.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { TestLanguageRuntimeSession } from '../../../runtimeSession/test/common/testLanguageRuntimeSession.js';
import { PositronConsoleInstance } from '../../browser/positronConsoleService.js';
import { RuntimeItemPendingInput } from '../../browser/classes/runtimeItemPendingInput.js';
import { RuntimeItemActivity } from '../../browser/classes/runtimeItemActivity.js';
import { ActivityItemInput } from '../../browser/classes/activityItemInput.js';
import { CodeSubmissionResult, IConsoleFindWidget, IConsoleFindWidgetFactory, SessionAttachMode } from '../../browser/interfaces/positronConsoleService.js';
import { ConsoleErrorFollowupService, IConsoleErrorFollowupService } from '../../common/consoleErrorFollowup.js';
import { CodeAttributionSource, COMPLETENESS_VERIFIED_METADATA_KEY } from '../../common/positronConsoleCodeExecution.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionLocation, LanguageRuntimeSessionMode, LanguageRuntimeStartupBehavior, RuntimeCodeExecutionMode, RuntimeCodeFragmentStatus, RuntimeOnlineState, RuntimeState, RUNTIME_CODE_INCOMPLETE_ERROR } from '../../../languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionMetadata } from '../../../runtimeSession/common/runtimeSessionService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IRuntimeSuspendStoreService } from '../../../runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { mock } from '../../../../../base/test/common/mock.js';

/** A no-op find widget so the instance's constructor can create one. */
class TestConsoleFindWidgetFactory implements IConsoleFindWidgetFactory {
	declare readonly _serviceBrand: undefined;
	createFindWidget(): IConsoleFindWidget {
		return {
			reveal() { },
			hide() { },
			find() { },
			refreshSearch() { },
			layout() { },
			getDomNode() { return document.createElement('div'); },
			onDidHide: Event.None,
			dispose() { },
		};
	}
}

const TestRuntimeMetadata: ILanguageRuntimeMetadata = {
	base64EncodedIconSvg: '',
	extensionId: new ExtensionIdentifier('test.extension'),
	extraRuntimeData: {},
	languageId: 'r',
	runtimeId: 'test.runtime',
	runtimeName: 'Test R',
	languageName: 'R',
	languageVersion: '4.3.0',
	runtimePath: '/path/to/runtime',
	runtimeShortName: 'R',
	runtimeSource: 'test',
	runtimeVersion: '1.0.0',
	sessionLocation: LanguageRuntimeSessionLocation.Machine,
	startupBehavior: LanguageRuntimeStartupBehavior.Explicit
};

function createSessionMetadata(sessionId: string): IRuntimeSessionMetadata {
	return {
		sessionId,
		createdTimestamp: Date.now(),
		sessionMode: LanguageRuntimeSessionMode.Console,
		notebookUri: undefined,
		startReason: 'Unit Test',
		owner: 'user',
	};
}

function createInstance(disposables: DisposableStore): {
	instance: PositronConsoleInstance;
	languageFeaturesService: ILanguageFeaturesService;
	session: TestLanguageRuntimeSession;
} {
	const instantiationService = createModelServices(disposables, [
		[IConsoleFindWidgetFactory, TestConsoleFindWidgetFactory],
		[IConsoleErrorFollowupService, ConsoleErrorFollowupService],
		[IRuntimeSuspendStoreService, new (mock<IRuntimeSuspendStoreService>())()],
	]);
	const languageService = instantiationService.get(ILanguageService);
	const languageFeaturesService = instantiationService.get(ILanguageFeaturesService);
	// The model service is created lazily; force it so the instance can use it.
	instantiationService.get(IModelService);
	disposables.add(languageService.registerLanguage({ id: 'r' }));

	// Give the instance a real scrollback budget so transcript items (the
	// pending-input preview, the submitting placeholder) are not trimmed away
	// the moment another item is added. The constructor reads this value.
	const configurationService = instantiationService.get(IConfigurationService) as TestConfigurationService;
	configurationService.setUserConfiguration('console.scrollbackSize', 1000);

	const sessionMetadata = createSessionMetadata('test-session');
	const session = disposables.add(new TestLanguageRuntimeSession(sessionMetadata, TestRuntimeMetadata));
	session.setRuntimeState(RuntimeState.Ready);

	const instance = disposables.add(instantiationService.createInstance(
		PositronConsoleInstance,
		'Test R',
		sessionMetadata,
		TestRuntimeMetadata,
	));
	instance.attachRuntimeSession(session, SessionAttachMode.Connected);

	return { instance, languageFeaturesService, session };
}

/** Polls `predicate` until it is true or the timeout elapses. */
async function waitFor(predicate: () => boolean, timeout = 1000): Promise<void> {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeout) {
			throw new Error('waitFor timed out');
		}
		await new Promise(resolve => setTimeout(resolve, 5));
	}
}

/** Registers a boundary provider that returns the given boundaries. */
function registerBoundaryProvider(
	disposables: DisposableStore,
	languageFeaturesService: ILanguageFeaturesService,
	boundaries: IInputBoundary[]
): void {
	disposables.add(languageFeaturesService.inputBoundaryProvider.register(
		{ language: 'r', scheme: 'inmemory' },
		{ provideInputBoundaries: () => boundaries }
	));
}

describe('PositronConsoleInstance.submitCode', () => {
	const disposables = new DisposableStore();

	afterEach(() => {
		disposables.clear();
	});

	it('does not clear the input editor when the code is incomplete', async () => {
		const { instance, languageFeaturesService } = createInstance(disposables);

		// The R provider reports `2 +` as a single incomplete statement.
		registerBoundaryProvider(disposables, languageFeaturesService, [
			{ range: { start: 0, end: 1 }, kind: 'incomplete' }
		]);

		// Record any request to overwrite the input editor's contents. The
		// continuation-prompt flow relies on the typed code staying in the
		// editor, so an incomplete submission must not fire this.
		const pendingCodeCalls: (string | undefined)[] = [];
		disposables.add(instance.onDidSetPendingCode(code => pendingCodeCalls.push(code)));

		const result = await instance.submitCode(
			'2 +',
			{ source: CodeAttributionSource.Interactive }
		);

		expect(result).toBe(CodeSubmissionResult.Incomplete);
		expect(pendingCodeCalls).toEqual([]);
	});

	it('executes the full multi-line code once it is complete', async () => {
		const { instance, languageFeaturesService } = createInstance(disposables);

		// After the continuation prompt, the input holds both lines. The R
		// provider now reports them as a single complete statement.
		registerBoundaryProvider(disposables, languageFeaturesService, [
			{ range: { start: 0, end: 2 }, kind: 'complete' }
		]);

		const executedCode: string[] = [];
		disposables.add(instance.onDidExecuteCode(e => executedCode.push(e.code)));

		const result = await instance.submitCode(
			'2 +\n3',
			{ source: CodeAttributionSource.Interactive }
		);

		expect(result).toBe(CodeSubmissionResult.Executed);
		expect(executedCode).toEqual(['2 +\n3']);
	});

	it('normalizes CRLF line endings before the boundary provider and split', async () => {
		const { instance, languageFeaturesService } = createInstance(disposables);

		// The boundary provider parses the code line-by-line; a stray carriage
		// return outside a string is a syntax error, so CRLF input must be
		// normalized to LF before it reaches the provider (and before the local
		// split), matching how R normalizes source. Record what the provider is
		// handed so we can assert it never sees a carriage return.
		let providerText: string | undefined;
		disposables.add(languageFeaturesService.inputBoundaryProvider.register(
			{ language: 'r', scheme: 'inmemory' },
			{
				provideInputBoundaries: model => {
					providerText = model.getValue();
					return [
						{ range: { start: 0, end: 2 }, kind: 'complete' },
						{ range: { start: 2, end: 3 }, kind: 'complete' },
					];
				}
			}
		));

		const executedCode: string[] = [];
		disposables.add(instance.onDidExecuteCode(e => executedCode.push(e.code)));

		// A multi-line quoted statement followed by another line, with Windows
		// CRLF line endings (as an editor selection from a CRLF file produces).
		await instance.submitCode(
			`text1 <- 'First line \r\n second line'\r\ntext2 <- ''`,
			{ source: CodeAttributionSource.Interactive }
		);

		expect(providerText).not.toContain('\r');
		expect(executedCode).toEqual([`text1 <- 'First line \n second line'`]);
	});

	it('shows the continuation prompt when the session reports incomplete code (no provider)', async () => {
		const { instance, session } = createInstance(disposables);

		// No input boundary provider is registered, so completeness is checked by
		// the session over the Unprocessed mode (the Python path). Reject the
		// execution with a CodeIncompleteError, as the supervisor does for
		// incomplete input.
		const incompleteError = new Error('Code fragment is incomplete');
		incompleteError.name = RUNTIME_CODE_INCOMPLETE_ERROR;
		const executeSpy = vi.spyOn(session, 'execute').mockRejectedValue(incompleteError);

		const executedCode: string[] = [];
		disposables.add(instance.onDidExecuteCode(e => executedCode.push(e.code)));

		const result = await instance.submitCode(
			'def f():',
			{ source: CodeAttributionSource.Interactive }
		);

		expect(result).toBe(CodeSubmissionResult.Incomplete);
		// The session was asked to run the code in Unprocessed mode.
		expect(executeSpy).toHaveBeenCalledTimes(1);
		const [executedCodeArg, , modeArg] = executeSpy.mock.calls[0];
		expect(executedCodeArg).toBe('def f():');
		expect(modeArg).toBe(RuntimeCodeExecutionMode.Unprocessed);
		// Nothing executed, and the submission visuals are cleared.
		expect(executedCode).toEqual([]);
		expect(instance.codeSubmissionInProgress).toBe(false);
	});

	it('executes code the session accepts (no provider)', async () => {
		const { instance, session } = createInstance(disposables);

		// No provider: the session accepts the Unprocessed execution.
		vi.spyOn(session, 'execute').mockResolvedValue(undefined);

		const executedCode: string[] = [];
		disposables.add(instance.onDidExecuteCode(e => executedCode.push(e.code)));

		const result = await instance.submitCode(
			'40 + 2',
			{ source: CodeAttributionSource.Interactive }
		);

		expect(result).toBe(CodeSubmissionResult.Executed);
		// It is reported to the console as Interactive, not Unprocessed.
		expect(executedCode).toEqual(['40 + 2']);
	});

	it('does not duplicate the input echo when the session echoes it during execute (Unprocessed as Interactive)', async () => {
		const { instance, session } = createInstance(disposables);

		// A session that cannot check completeness treats Unprocessed as
		// Interactive: it echoes the input during execute(), before resolving
		// the acceptance promise (as positron-zed does). The console must not
		// then add its own provisional echo on top of it.
		vi.spyOn(session, 'execute').mockImplementation((code, id) => {
			session.receiveInputMessage({ parent_id: id, code });
			return Promise.resolve();
		});

		const result = await instance.submitCode(
			'40 + 2',
			{ source: CodeAttributionSource.Interactive }
		);
		expect(result).toBe(CodeSubmissionResult.Executed);

		// The submitted code is echoed exactly once, not twice.
		const inputEchoes = instance.runtimeItems
			.filter((item): item is RuntimeItemActivity => item instanceof RuntimeItemActivity)
			.flatMap(item => item.activityItems)
			.filter((item): item is ActivityItemInput => item instanceof ActivityItemInput)
			.map(item => item.code);
		expect(inputEchoes).toEqual(['40 + 2']);
	});

	it('queues code enqueued during an in-flight submission and runs it once the submission settles', async () => {
		const { instance, languageFeaturesService, session } = createInstance(disposables);

		// Make the boundary provider hang so the console submission stays in the
		// "submitting" state while we enqueue code from the editor.
		let resolveBoundaries!: (boundaries: IInputBoundary[]) => void;
		const boundariesPromise = new Promise<IInputBoundary[]>(resolve => {
			resolveBoundaries = resolve;
		});
		disposables.add(languageFeaturesService.inputBoundaryProvider.register(
			{ language: 'r', scheme: 'inmemory' },
			{ provideInputBoundaries: () => boundariesPromise }
		));

		// The queued code drains through the runtime completeness check (it is
		// not a provider-verified fragment); report it complete so it executes.
		vi.spyOn(session, 'isCodeFragmentComplete').mockResolvedValue(RuntimeCodeFragmentStatus.Complete);

		const executedCode: string[] = [];
		disposables.add(instance.onDidExecuteCode(e => executedCode.push(e.code)));

		// Start a console submission but do not await it; it is now in flight.
		const submission = instance.submitCode('2 +', { source: CodeAttributionSource.Interactive });
		expect(instance.codeSubmissionInProgress).toBe(true);

		// Enqueue code from the editor while the submission is in flight. This
		// must produce visible feedback (a pending input item) rather than
		// silently doing nothing.
		await instance.enqueueCode('editor_code', { source: CodeAttributionSource.Interactive });

		// The submitting code is promoted into the transcript (as a submitting
		// pending-input item), and the queued code appears after it, so run order
		// reads top-to-bottom.
		const pendingItems = instance.runtimeItems.filter(
			(item): item is RuntimeItemPendingInput => item instanceof RuntimeItemPendingInput);
		expect(pendingItems.map(item => ({ code: item.code, submitting: item.submitting }))).toEqual([
			{ code: '2 +', submitting: true },
			{ code: 'editor_code', submitting: false },
		]);
		expect(executedCode).toEqual([]);

		// The submitting code is promoted into the transcript (its code lives in
		// the transcript placeholder, not the input line). The input line stays
		// visible so the user can keep typing ahead.
		expect(instance.submittingInputPromoted).toBe(true);

		// Resolve the console submission as incomplete: nothing executes and the
		// runtime is left idle, so no busy->idle transition would drain the queue.
		resolveBoundaries([{ range: { start: 0, end: 1 }, kind: 'incomplete' }]);
		expect(await submission).toBe(CodeSubmissionResult.Incomplete);

		// The placeholder is gone once the submission settles, so the input line
		// is shown again.
		expect(instance.submittingInputPromoted).toBe(false);

		// The queued editor code drains and executes once the submission settles.
		await waitFor(() => executedCode.includes('editor_code'));
	});
});

describe('PositronConsoleInstance.enqueueCode (statement range provenance)', () => {
	const disposables = new DisposableStore();

	afterEach(() => {
		disposables.clear();
	});

	/** Script attribution marked as already completeness-verified. */
	const verifiedScriptAttribution = {
		source: CodeAttributionSource.Script,
		metadata: { [COMPLETENESS_VERIFIED_METADATA_KEY]: true },
	};

	it('runs completeness-verified code as-is without any completeness check', async () => {
		const { instance, languageFeaturesService, session } = createInstance(disposables);

		// Wire up spies for both completeness paths. Neither should be consulted:
		// the code came from a statement range provider, which already verified it.
		const boundaryProvider = { provideInputBoundaries: vi.fn(() => []) };
		disposables.add(languageFeaturesService.inputBoundaryProvider.register(
			{ language: 'r', scheme: 'inmemory' },
			boundaryProvider
		));
		const completeSpy = vi.spyOn(session, 'isCodeFragmentComplete');

		const executedCode: string[] = [];
		disposables.add(instance.onDidExecuteCode(e => executedCode.push(e.code)));

		await instance.enqueueCode('x <- 1', verifiedScriptAttribution);

		expect(executedCode).toEqual(['x <- 1']);
		expect(boundaryProvider.provideInputBoundaries).not.toHaveBeenCalled();
		expect(completeSpy).not.toHaveBeenCalled();
	});

	it('runs completeness-verified code queued while busy without a completeness roundtrip', async () => {
		const { instance, session } = createInstance(disposables);

		// The runtime is busy, so the code is queued as pending input rather than
		// dispatched immediately.
		session.setRuntimeState(RuntimeState.Busy);
		const completeSpy = vi.spyOn(session, 'isCodeFragmentComplete');

		const executedCode: string[] = [];
		disposables.add(instance.onDidExecuteCode(e => executedCode.push(e.code)));

		await instance.enqueueCode('x <- 1', verifiedScriptAttribution);
		expect(executedCode).toEqual([]);

		// When the runtime goes idle the queued input drains. Because it was
		// already verified, it executes without the isCodeFragmentComplete
		// roundtrip that unverified pending input would incur.
		session.setRuntimeState(RuntimeState.Idle);
		await waitFor(() => executedCode.includes('x <- 1'));
		expect(completeSpy).not.toHaveBeenCalled();
	});
});

describe('PositronConsoleInstance.enqueueCode (execution ID)', () => {
	const disposables = new DisposableStore();

	afterEach(() => {
		disposables.clear();
	});

	const threeStatements: IInputBoundary[] = [0, 1, 2].map(i => ({ range: { start: i, end: i + 1 }, kind: 'complete' }));

	function executions(instance: PositronConsoleInstance) {
		const executed: { id: string; code: string }[] = [];
		disposables.add(instance.onDidExecuteCode(e => executed.push({ id: e.executionId, code: e.code })));
		return executed;
	}

	it.each([
		['one statement', 'shiny::runApp("app")', threeStatements.slice(0, 1)],
		['multi-statement code', 'setwd("app")\nshiny::devmode()\nshiny::runApp("app")', threeStatements],
	])('runs %s as one execution with the execution ID that the caller gives', async (_name, code, boundaries) => {
		const { instance, languageFeaturesService } = createInstance(disposables);
		registerBoundaryProvider(disposables, languageFeaturesService, boundaries);
		const executed = executions(instance);

		await instance.enqueueCode(code, { source: CodeAttributionSource.Extension },
			false, RuntimeCodeExecutionMode.Interactive, undefined, 'exec-1');

		expect(executed).toEqual([{ id: 'exec-1', code }]);
	});

	it('runs multi-statement code statement by statement when the caller gives no execution ID', async () => {
		const { instance, languageFeaturesService } = createInstance(disposables);
		registerBoundaryProvider(disposables, languageFeaturesService, threeStatements);
		const executed = executions(instance);

		await instance.enqueueCode('x <- 1\ny <- 2\nz <- 3', { source: CodeAttributionSource.Extension },
			false, RuntimeCodeExecutionMode.Interactive);

		expect(executed.map(e => e.code)).toEqual(['x <- 1']);
	});

	it('leaves incomplete code with an execution ID for the user to finish', async () => {
		const { instance, languageFeaturesService } = createInstance(disposables);
		registerBoundaryProvider(disposables, languageFeaturesService, [
			{ range: { start: 0, end: 1 }, kind: 'complete' },
			{ range: { start: 1, end: 2 }, kind: 'incomplete' },
		]);
		const executed = executions(instance);

		await instance.enqueueCode('x <- 1\n2 +', { source: CodeAttributionSource.Extension },
			false, RuntimeCodeExecutionMode.Interactive, undefined, 'exec-1');

		expect(executed).toEqual([]);
	});
});

describe('PositronConsoleInstance.enqueueCode (preserveActiveTab)', () => {
	const disposables = new DisposableStore();

	afterEach(() => {
		disposables.clear();
	});

	it('preserves the active tab for multi-statement code, which runs as one execution', async () => {
		const { instance, languageFeaturesService } = createInstance(disposables);
		registerBoundaryProvider(disposables, languageFeaturesService, [0, 1].map(i => ({ range: { start: i, end: i + 1 }, kind: 'complete' })));

		const preserved: Record<string, boolean> = {};
		disposables.add(instance.onDidExecuteCode(e => preserved[e.executionId] = instance.shouldPreserveActiveTab(e.executionId)));

		await instance.enqueueCode('x <- 0\nx <- 1', { source: CodeAttributionSource.Extension },
			false, RuntimeCodeExecutionMode.Interactive, undefined, 'exec-1', undefined, true);

		expect(preserved).toEqual({ 'exec-1': true });
	});

	it('retains running and queued policies when more than 100 requests are pending', async () => {
		const { instance, session } = createInstance(disposables);
		await instance.enqueueCode('plot(1)', { source: CodeAttributionSource.Extension }, true,
			RuntimeCodeExecutionMode.NonInteractive, undefined, 'exec-running', undefined, true);
		session.setRuntimeState(RuntimeState.Busy);
		for (let i = 0; i < 101; i++) {
			await instance.enqueueCode(`x <- ${i}`, { source: CodeAttributionSource.Extension }, true,
				RuntimeCodeExecutionMode.NonInteractive, undefined, `exec-queued-${i}`, undefined, true);
		}
		expect(['exec-running', 'exec-queued-0', 'exec-queued-100'].map(id => instance.shouldPreserveActiveTab(id)))
			.toEqual([true, true, true]);
	});

	it('bounds completed history without evicting a running execution', async () => {
		const { instance, session } = createInstance(disposables);
		vi.spyOn(session, 'execute').mockResolvedValue();
		await instance.enqueueCode('plot(1)', { source: CodeAttributionSource.Extension }, true,
			RuntimeCodeExecutionMode.NonInteractive, undefined, 'exec-running', undefined, true);
		for (let i = 0; i < 101; i++) {
			const id = `exec-completed-${i}`;
			await instance.enqueueCode('1', { source: CodeAttributionSource.Extension }, true,
				RuntimeCodeExecutionMode.Silent, undefined, id, undefined, true);
			session.receiveStateMessage({ parent_id: id, state: RuntimeOnlineState.Idle });
		}
		expect(['exec-running', 'exec-completed-0', 'exec-completed-100'].map(id => instance.shouldPreserveActiveTab(id)))
			.toEqual([true, false, true]);
	});

	it('forgets queued policies when pending input is interrupted', async () => {
		const { instance, session } = createInstance(disposables);
		vi.spyOn(session, 'interrupt').mockResolvedValue();
		session.setRuntimeState(RuntimeState.Busy);
		await instance.enqueueCode('plot(1)', { source: CodeAttributionSource.Extension }, true,
			RuntimeCodeExecutionMode.NonInteractive, undefined, 'exec-queued', undefined, true);
		instance.interrupt();
		expect(instance.shouldPreserveActiveTab('exec-queued')).toBe(false);
	});

	it('forgets the policy when the submitted code is incomplete', async () => {
		const { instance, languageFeaturesService } = createInstance(disposables);
		registerBoundaryProvider(disposables, languageFeaturesService, [{ range: { start: 0, end: 1 }, kind: 'incomplete' }]);
		await instance.enqueueCode('2 +', { source: CodeAttributionSource.Extension }, false,
			RuntimeCodeExecutionMode.Interactive, undefined, 'exec-incomplete', undefined, true);
		expect(instance.shouldPreserveActiveTab('exec-incomplete')).toBe(false);
	});

	it.each([false, true])('forgets the policy when execution is rejected (queued: %s)', async queued => {
		const { instance, session } = createInstance(disposables);
		vi.spyOn(session, 'execute').mockRejectedValue(new Error('Execution rejected'));
		vi.spyOn(session, 'isCodeFragmentComplete').mockResolvedValue(RuntimeCodeFragmentStatus.Complete);
		if (queued) {
			session.setRuntimeState(RuntimeState.Busy);
		}
		await instance.enqueueCode('plot(1)', { source: CodeAttributionSource.Extension }, true,
			RuntimeCodeExecutionMode.NonInteractive, undefined, 'exec-rejected', undefined, true);
		if (queued) {
			expect(instance.shouldPreserveActiveTab('exec-rejected')).toBe(true);
			session.setRuntimeState(RuntimeState.Idle);
		}
		await waitFor(() => !instance.shouldPreserveActiveTab('exec-rejected'));
	});

	it('bounds policies when a runtime exits without execution idle messages', async () => {
		const { instance, session } = createInstance(disposables);
		vi.spyOn(session, 'execute').mockResolvedValue();
		for (let i = 0; i < 101; i++) {
			await instance.enqueueCode('1', { source: CodeAttributionSource.Extension }, true,
				RuntimeCodeExecutionMode.Silent, undefined, `exec-${i}`, undefined, true);
		}
		session.endSession();
		expect(['exec-0', 'exec-100'].map(id => instance.shouldPreserveActiveTab(id))).toEqual([false, true]);
	});

	it('retains queued policies across runtime reattachment', async () => {
		const { instance, session } = createInstance(disposables);
		vi.spyOn(session, 'isCodeFragmentComplete').mockResolvedValue(RuntimeCodeFragmentStatus.Complete);
		session.setRuntimeState(RuntimeState.Busy);
		await instance.enqueueCode('plot(1)', { source: CodeAttributionSource.Extension }, true,
			RuntimeCodeExecutionMode.NonInteractive, undefined, 'exec-queued', undefined, true);
		session.endSession();
		expect(instance.shouldPreserveActiveTab('exec-queued')).toBe(true);

		instance.attachRuntimeSession(session, SessionAttachMode.Reconnecting);
		const executed = Event.toPromise(instance.onDidExecuteCode);
		session.setRuntimeState(RuntimeState.Ready);
		expect((await executed).executionId).toBe('exec-queued');
		expect(instance.shouldPreserveActiveTab('exec-queued')).toBe(true);
	});
});
