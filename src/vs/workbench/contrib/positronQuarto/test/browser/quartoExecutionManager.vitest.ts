/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IPositronConnectionsService } from '../../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { TestRuntimeClientInstance } from '../../../../services/languageRuntime/test/common/testRuntimeClientInstance.js';
import { TestLanguageRuntimeSession } from '../../../../services/runtimeSession/test/common/testLanguageRuntimeSession.js';
import { TestPositronConsoleService } from '../../../../services/positronConsole/test/browser/testPositronConsoleService.js';
import { CellExecutionState, DEFAULT_EXECUTION_CONFIG, ExecutionOutputEvent, ICellFragmentProgress, ICellOutput } from '../../common/quartoExecutionTypes.js';
import { Range } from '../../../../../editor/common/core/range.js';
import type { IInputBoundary } from '../../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ICodeLocation } from '../../../../services/positronConsole/common/codeLocation.js';
import { IConsoleCodeAttribution } from '../../../../services/positronConsole/common/positronConsoleCodeExecution.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { createModelServices } from '../../../../../editor/test/common/testTextModel.js';
import { RuntimeCodeExecutionMode, RuntimeOnlineState, RuntimeOutputKind, LanguageRuntimeSessionLocation, LanguageRuntimeStartupBehavior, LanguageRuntimeSessionMode, ILanguageRuntimeMetadata, RuntimeErrorBehavior, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata, IRuntimeSessionService, IRuntimeSessionWillStartEvent, RuntimeClientType, RuntimeStartMode } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { QuartoExecutionManager, shouldSkipFirstCommandFinished } from '../../browser/quartoExecutionManager.js';
import { PromptInputState, IPromptInputModel } from '../../../../../platform/terminal/common/capabilities/commandDetection/promptInputModel.js';
import { IQuartoKernelManager } from '../../browser/quartoKernelManager.js';
import { createTestRuntimeStartupService } from './quartoTestRuntimeStartupService.js';
import { IQuartoDocumentModelService } from '../../browser/quartoDocumentModelService.js';
import { QuartoCodeCell } from '../../common/quartoTypes.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEphemeralStateService } from '../../../../../platform/ephemeralState/common/ephemeralState.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { IMissingPackagesPreflightService } from '../../../positronMissingPackages/browser/missingPackagesPreflightService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { QUARTO_INLINE_OUTPUT_SPLIT_STATEMENTS_KEY } from '../../common/positronQuartoConfig.js';
import { QUARTO_AUTO_LOAD_PARAMETERS_KEY } from '../../common/quartoParameters.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';

const TestLanguageRuntimeMetadata: ILanguageRuntimeMetadata = {
	base64EncodedIconSvg: '',
	extensionId: new ExtensionIdentifier('test.extension'),
	extraRuntimeData: {},
	languageId: 'python',
	runtimeId: 'test.runtime',
	runtimeName: 'Test Runtime',
	languageName: 'Python',
	languageVersion: '3.10.0',
	runtimePath: '/path/to/runtime',
	runtimeShortName: 'Test',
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

describe('shouldSkipFirstCommandFinished', () => {
	it('returns true when state is Input and value is non-empty', () => {
		const model = stubInterface<IPromptInputModel>({ state: PromptInputState.Input, value: 'pending' });
		expect(shouldSkipFirstCommandFinished(model)).toBe(true);
	});
});

/** Session connection codes, as Positron records them; set per test. */
const sessionConnectionCodes = new Map<string, string>();
const connectionsService = stubInterface<IPositronConnectionsService>({
	getSessionConnectionCode: (sessionId: string) => sessionConnectionCodes.get(sessionId),
	onDidChangeSessionConnectionCode: Event.None,
});

describe('QuartoExecutionManager', () => {
	const ctx = createLightTestContainer().build();
	const logService = new NullLogService();

	let executionManager: QuartoExecutionManager;
	let mockSession: TestLanguageRuntimeSession;
	let mockKernelManager: MockKernelManager;
	let mockDocumentModelService: MockDocumentModelService;
	let mockEditorService: MockEditorService;
	let mockEditorGroupsService: MockEditorGroupsService;
	let mockConsoleService: RecordingConsoleService;
	let mockRuntimeSessionService: MockRuntimeSessionService;
	let configurationService: TestConfigurationService;
	let modelService: IModelService;
	let languageService: ILanguageService;
	let languageFeaturesService: ILanguageFeaturesService;

	beforeEach(() => {
		// Create mock session
		const metadata = createSessionMetadata('test-session');

		mockSession = new TestLanguageRuntimeSession(metadata, TestLanguageRuntimeMetadata);
		ctx.disposables.add(mockSession);

		// Transition session to ready state so execute works
		mockSession.setRuntimeState(RuntimeState.Ready);

		// Create mock services
		mockKernelManager = ctx.disposables.add(new MockKernelManager(mockSession));
		mockDocumentModelService = new MockDocumentModelService();
		mockEditorService = new MockEditorService();
		mockEditorGroupsService = new MockEditorGroupsService();
		const mockEphemeralStateService = new MockEphemeralStateService();
		const mockWorkspaceContextService = new MockWorkspaceContextService();
		mockConsoleService = new RecordingConsoleService();
		mockRuntimeSessionService = ctx.disposables.add(new MockRuntimeSessionService());
		configurationService = new TestConfigurationService();
		const mockTerminalService = new MockTerminalService();
		const modelDisposables = ctx.disposables.add(new DisposableStore());
		const modelInstantiationService = createModelServices(modelDisposables);
		modelService = modelInstantiationService.get(IModelService);
		languageService = modelInstantiationService.get(ILanguageService);
		languageFeaturesService = modelInstantiationService.get(ILanguageFeaturesService);
		modelDisposables.add(languageService.registerLanguage({ id: 'r' }));
		modelDisposables.add(languageService.registerLanguage({ id: 'python' }));

		// Create execution manager
		executionManager = new QuartoExecutionManager(
			asKernelManager(mockKernelManager),
			asDocumentModelService(mockDocumentModelService),
			asEditorService(mockEditorService),
			asEditorGroupsService(mockEditorGroupsService),
			asEphemeralStateService(mockEphemeralStateService),
			asWorkspaceContextService(mockWorkspaceContextService),
			configurationService,
			logService,
			asConsoleService(mockConsoleService),
			asRuntimeSessionService(mockRuntimeSessionService),
			asTerminalService(mockTerminalService),
			modelService,
			languageService,
			languageFeaturesService,
			stubInterface<IMissingPackagesPreflightService>({
				confirmBeforeRun: () => Promise.resolve(true),
			}),
			createTestRuntimeStartupService(['python', 'r', 'ggsql']),
			new TestNotificationService(),
			connectionsService,
		);
		ctx.disposables.add(executionManager);
	});

	describe('Execution Options', () => {
		it('uses RuntimeErrorBehavior.Stop by default for inline execution', async () => {
			const documentUri = URI.file('/test-error-default.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-error-default',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 3,
				codeStartLine: 2,
				codeEndLine: 2,
				label: undefined,
				options: '',
				contentHash: 'error-default',
			};

			let executedErrorBehavior: RuntimeErrorBehavior | undefined;
			const executionListener = executionManager.onDidExecuteCode(event => {
				executedErrorBehavior = event.errorBehavior;
			});
			ctx.disposables.add(executionListener);

			const executionPromise = executionManager.executeCell(documentUri, cell);
			const executionId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			await executionPromise;

			expect(executedErrorBehavior).toBe(RuntimeErrorBehavior.Stop);
		});

		it('uses RuntimeErrorBehavior.Continue for console execution when error: false', async () => {
			const documentUri = URI.file('/test-console-error-false.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-console-error-false',
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'console-error-false',
			};

			const mockModel = new MockQuartoDocumentModel(
				[cell],
				['```{r}', '#| error: false', 'x <- 1', '```']
			);
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = () => '#| error: false\nx <- 1';
			mockRuntimeSessionService.setConsoleSessionForLanguage('r', mockSession);

			const executionPromise = executionManager.executeCell(documentUri, cell);
			const executionId = await mockConsoleService.waitForExecution();

			expect(mockConsoleService.lastErrorBehavior).toBe(RuntimeErrorBehavior.Continue);

			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			await executionPromise;
		});
	});

	describe('Code location', () => {
		// Ark accepts a code location only when the range spans one line per
		// newline in the code and the end character is the last line's length
		// in UTF-8 bytes (relative to the start on a one-line range). It drops
		// any other location, so each expected range below satisfies that.

		function rCell(id: string, codeStartLine: number, codeEndLine: number): QuartoCodeCell {
			return {
				id,
				index: 0,
				language: 'r',
				startLine: codeStartLine - 1,
				endLine: codeEndLine + 1,
				codeStartLine,
				codeEndLine,
				label: undefined,
				options: '',
				contentHash: id,
			};
		}

		/** Use a real text model with the given lines for the document. */
		function useDocument(cells: QuartoCodeCell[], documentLines: string[], primaryLanguage = 'r'): void {
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel(cells, documentLines, primaryLanguage));
			mockEditorService.textModel = ctx.disposables.add(modelService.createModel(documentLines.join('\n'), null));
		}

		function sentCode(code: string, attribution: IConsoleCodeAttribution | undefined): { code: string; range: ICodeLocation['range'] | undefined } {
			const location: ICodeLocation | undefined = attribution?.metadata?.codeLocation;
			return { code, range: location?.range };
		}

		/** Runs `run`, finishing each kernel execution, and returns what was sent. */
		async function executeOnKernel(run: () => Promise<void>, executions = 1) {
			const executeSpy = vi.spyOn(mockSession, 'execute');
			const promise = run();
			for (let i = 0; i < executions; i++) {
				const executionId = await mockKernelManager.waitForExecution();
				mockSession.receiveStateMessage({ parent_id: executionId, state: RuntimeOnlineState.Idle });
				mockSession.setRuntimeState(RuntimeState.Ready);
			}
			await promise;
			return executeSpy.mock.calls.map(([code, , , , attribution]) => sentCode(code, attribution));
		}

		it('sends the end of the last line for a whole cell, in UTF-8 bytes', async () => {
			const cell = rCell('location-whole-cell', 2, 4);
			useDocument([cell], ['```{r}', '#| echo: false', 'x <- 1', 'y <- "é"', '```']);

			const sent = await executeOnKernel(() => executionManager.executeCell(URI.file('/location-whole-cell.qmd'), cell));

			expect(sent).toEqual([{
				code: 'x <- 1\ny <- "é"',
				range: { start: { line: 2, character: 0 }, end: { line: 3, character: 9 } },
			}]);
		});

		it('sends a valid range for a one-line cell', async () => {
			const cell = rCell('location-one-line', 2, 2);
			useDocument([cell], ['```{r}', 'plot(1:10)', '```']);

			const sent = await executeOnKernel(() => executionManager.executeCell(URI.file('/location-one-line.qmd'), cell));

			expect(sent).toEqual([{
				code: 'plot(1:10)',
				range: { start: { line: 1, character: 0 }, end: { line: 1, character: 10 } },
			}]);
		});

		it('keeps the start column of a selection that starts mid-line', async () => {
			const cell = rCell('location-selection', 2, 3);
			useDocument([cell], ['```{r}', 'é <- f(a, b)', 'g(é)', '```']);

			// Select from `f(` on the first line to the end of the second line.
			const sent = await executeOnKernel(() => executionManager.executeInlineCells(
				URI.file('/location-selection.qmd'), [new Range(2, 6, 3, 5)]));

			expect(sent).toEqual([{
				code: 'f(a, b)\ng(é)',
				range: { start: { line: 1, character: 6 }, end: { line: 2, character: 5 } },
			}]);
		});

		it('clamps a range that runs past the end of the document', async () => {
			// The cell still claims line 3, but the document now ends at line 2,
			// as when lines are deleted while the cell is queued.
			const cell = rCell('location-stale', 2, 3);
			useDocument([cell], ['```{r}', 'x <- 1']);

			const sent = await executeOnKernel(() => executionManager.executeInlineCells(
				URI.file('/location-stale.qmd'), [new Range(2, 1, 3, 1)]));

			expect(sent).toEqual([{
				code: 'x <- 1',
				range: { start: { line: 1, character: 0 }, end: { line: 1, character: 6 } },
			}]);
		});

		it('sends each statement its own range when a cell is split', async () => {
			const cell = rCell('location-split', 2, 5);
			useDocument([cell], ['```{r}', 'values <- list(', '  1', ')', 'values[[1]]', '```']);
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(
				{ language: 'r', scheme: 'inmemory', pattern: '**/quarto-input-boundaries/*' },
				{
					provideInputBoundaries: () => [
						{ kind: 'complete', range: { start: 0, end: 3 } },
						{ kind: 'complete', range: { start: 3, end: 4 } },
					],
				}
			));

			const sent = await executeOnKernel(() => executionManager.executeCell(URI.file('/location-split.qmd'), cell), 2);

			expect(sent).toEqual([
				{
					code: 'values <- list(\n  1\n)',
					range: { start: { line: 1, character: 0 }, end: { line: 3, character: 1 } },
				},
				{
					code: 'values[[1]]',
					range: { start: { line: 4, character: 0 }, end: { line: 4, character: 11 } },
				},
			]);
		});

		it('sends the statement range for a single statement between blank lines', async () => {
			const cell = rCell('location-single-statement', 2, 4);
			useDocument([cell], ['```{r}', '', 'plot(1:10)', '', '```']);
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(
				{ language: 'r', scheme: 'inmemory', pattern: '**/quarto-input-boundaries/*' },
				{
					provideInputBoundaries: () => [
						{ kind: 'whitespace', range: { start: 0, end: 1 } },
						{ kind: 'complete', range: { start: 1, end: 2 } },
						{ kind: 'whitespace', range: { start: 2, end: 3 } },
					],
				}
			));

			const sent = await executeOnKernel(() => executionManager.executeCell(URI.file('/location-single-statement.qmd'), cell));

			expect(sent).toEqual([{
				code: 'plot(1:10)',
				range: { start: { line: 2, character: 0 }, end: { line: 2, character: 10 } },
			}]);
		});

		it('sends a valid range for a cell run through the console', async () => {
			const cell = rCell('location-console', 2, 3);
			useDocument([cell], ['```{r}', 'x <- 1', 'print(x)', '```'], 'python');
			mockRuntimeSessionService.setConsoleSessionForLanguage('r', mockSession);
			const consoleSpy = vi.spyOn(mockConsoleService, 'executeCode');

			const promise = executionManager.executeCell(URI.file('/location-console.qmd'), cell);
			const executionId = await mockConsoleService.waitForExecution();
			mockSession.receiveStateMessage({ parent_id: executionId, state: RuntimeOnlineState.Idle });
			await promise;

			const sent = consoleSpy.mock.calls.map(([, , code, attribution]) => sentCode(code, attribution));
			expect(sent).toEqual([{
				code: 'x <- 1\nprint(x)',
				range: { start: { line: 1, character: 0 }, end: { line: 2, character: 8 } },
			}]);
		});

		it('leaves the session to the console service when the language\'s console session has exited', async () => {
			const cell = rCell('location-console-exited', 2, 3);
			const documentUri = URI.file('/location-console-exited.qmd');
			useDocument([cell], ['```{r}', 'x <- 1', 'print(x)', '```'], 'python');
			const exited = ctx.disposables.add(new TestLanguageRuntimeSession(createSessionMetadata('exited-r'), TestLanguageRuntimeMetadata));
			exited.setRuntimeState(RuntimeState.Exited);
			mockRuntimeSessionService.setConsoleSessionForLanguage('r', exited);
			const consoleSpy = vi.spyOn(mockConsoleService, 'executeCode');

			// No session starts in the mocks to end the run, so it is cancelled.
			const cts = ctx.disposables.add(new CancellationTokenSource());
			const promise = executionManager.executeCell(documentUri, cell, cts.token);
			await mockConsoleService.waitForExecution();
			cts.cancel();
			await promise.catch(() => undefined);

			// the session ID: none, so that the console service starts or picks a live one
			expect(consoleSpy.mock.calls.map(call => call[1])).toEqual([undefined]);
		});
	});

	describe('connectPreamble', () => {
		const lines = [
			'```{sql}', '-- @connect: duckdb://a.db', 'SELECT 1;', 'SELECT 2;', '```',   // 1-5
			'```{sql}', 'SELECT 3', '```',                                              // 6-8
		];
		function cell(id: string, index: number, start: number, end: number): QuartoCodeCell {
			return { id, index, language: 'sql', startLine: start, endLine: end, codeStartLine: start + 1, codeEndLine: end - 1, label: undefined, options: '', contentHash: id };
		}

		it('names the cell\'s database ahead of code that does not, unless the session is already on it', async () => {
			const documentUri = URI.file('/test-connect-preamble.qmd');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([cell('a', 0, 1, 5), cell('b', 1, 6, 8)], lines));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return lines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};
			sessionConnectionCodes.set('on-a', '-- @connect: duckdb://a.db');

			expect([
				await executionManager.connectPreamble(documentUri, 3, 'SELECT 1;', undefined),
				await executionManager.connectPreamble(documentUri, 7, 'SELECT 3', 'fresh'),
				await executionManager.connectPreamble(documentUri, 7, 'SELECT 3', 'on-a'),
				await executionManager.connectPreamble(documentUri, 2, '-- @connect: duckdb://a.db\nSELECT 1;', undefined),
			]).toEqual(['-- @connect: duckdb://a.db\n', '-- @connect: duckdb://a.db\n', '', '']);
		});

		it('gives the console a cell\'s code without its option lines, and with the @connect it needs', async () => {
			const optionLines = [
				'```{ggsql}', '#| label: q', '-- @connect: duckdb://a.db', 'SELECT 1;', '```',   // 1-5
				'```{python}', '#| label: p', 'x = 1', '```',                                    // 6-9
			];
			const ggsql: QuartoCodeCell = { ...cell('a', 0, 1, 5), language: 'ggsql' };
			const python: QuartoCodeCell = { ...cell('p', 1, 6, 9), language: 'python' };
			const documentUri = URI.file('/test-console-code.qmd');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([ggsql, python], optionLines));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return optionLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			expect([
				// the whole cell selected: the options go, and its own @connect stays first
				await executionManager.consoleCode(documentUri, 2, '#| label: q\n-- @connect: duckdb://a.db\nSELECT 1;', undefined),
				// a statement below the @connect: the cell's @connect goes ahead of it
				await executionManager.consoleCode(documentUri, 4, 'SELECT 1;', undefined),
				// a cell that doesn't run in ggsql is sent as it is
				await executionManager.consoleCode(documentUri, 7, '#| label: p\nx = 1', undefined),
			]).toEqual([
				'-- @connect: duckdb://a.db\nSELECT 1;',
				'-- @connect: duckdb://a.db\nSELECT 1;',
				'#| label: p\nx = 1',
			]);
		});

		it('finds a cell the Quarto extension runs by its code, to give it the @connect it inherits', async () => {
			const documentUri = URI.file('/test-console-cell.qmd');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([cell('a', 0, 1, 5), cell('b', 1, 6, 8)], lines));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return lines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			expect([
				// the second cell, which inherits the first one's database
				await executionManager.consoleCode(documentUri, undefined, 'SELECT 3\n', undefined),
				// code that is no cell's runs as it is
				await executionManager.consoleCode(documentUri, undefined, 'SELECT 4', undefined),
			]).toEqual([
				'-- @connect: duckdb://a.db\nSELECT 3\n',
				'SELECT 4',
			]);
		});

		it('reads the cells as they are after an edit that is not yet parsed', async () => {
			const edited = [...lines.slice(0, 7), 'SELECT 4', '```'];   // a line added to the second cell
			const documentUri = URI.file('/test-connect-unparsed.qmd');
			const model = new MockQuartoDocumentModel([cell('a', 0, 1, 5), cell('b', 1, 6, 8)], edited);
			model.pendingCells = [cell('a', 0, 1, 5), cell('b', 1, 6, 9)];
			mockDocumentModelService.setMockModel(model);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return edited.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			// line 8 is past the second cell's code as last parsed
			expect(await executionManager.consoleCode(documentUri, 8, 'SELECT 4', undefined))
				.toBe('-- @connect: duckdb://a.db\nSELECT 4');
		});

		it('returns CRLF code that needs nothing added as it came', async () => {
			const documentUri = URI.file('/test-console-crlf.qmd');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([cell('a', 0, 1, 5), cell('b', 1, 6, 8)], lines));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return lines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};
			const code = '-- @connect: duckdb://a.db\r\nSELECT 1;';

			expect(await executionManager.consoleCode(documentUri, 2, code, undefined)).toBe(code);
		});

		it('sends a cell\'s database once to a session it has seen start, and resets one that names none', async () => {
			const resetLines = [
				'```{sql}', 'SELECT 0', '```',                                                // 1-3
				'```{sql}', '-- @connect: duckdb://a.db', 'CREATE TEMP TABLE t AS SELECT 1;', 'SELECT * FROM t;', '```', // 4-8
			];
			const documentUri = URI.file('/test-connect-once.qmd');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([cell('z', 0, 1, 3), cell('a', 1, 4, 8)], resetLines));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return resetLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};
			const ggsql = ctx.disposables.add(new TestLanguageRuntimeSession(createSessionMetadata('ggsql-session'), { ...TestLanguageRuntimeMetadata, languageId: 'ggsql' }));
			mockRuntimeSessionService.willStartSession.fire({ session: ggsql, startMode: RuntimeStartMode.Starting, activate: false, hasConsole: true });
			const startupComm = ctx.disposables.add(new TestRuntimeClientInstance('startup', RuntimeClientType.Connection));
			ggsql.receiveClientCreatedMessage(startupComm, { data: { code: '-- @connect: duckdb://memory' } });

			expect([
				// two statements run in quick succession, before ggsql reports the first move
				await executionManager.consoleCode(documentUri, 6, 'CREATE TEMP TABLE t AS SELECT 1;', 'ggsql-session'),
				await executionManager.consoleCode(documentUri, 7, 'SELECT * FROM t;', 'ggsql-session'),
				// a cell before any @connect runs against the database the session started on
				await executionManager.consoleCode(documentUri, 2, 'SELECT 0', 'ggsql-session'),
			]).toEqual([
				'-- @connect: duckdb://a.db\nCREATE TEMP TABLE t AS SELECT 1;',
				'SELECT * FROM t;',
				'-- @connect: duckdb://memory\nSELECT 0',
			]);
		});

		it('resets a restarted session to ggsql\'s default database for a cell that names none', async () => {
			const restartLines = [
				'```{sql}', 'SELECT current_database() AS db;', '```',                // 1-3
				'```{sql}', '-- @connect: sqlite://out/bikeshare.sqlite', 'SELECT 1;', '```', // 4-7
			];
			const documentUri = URI.file('/test-connect-restart.qmd');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([cell('z', 0, 1, 3), cell('s', 1, 4, 7)], restartLines));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return restartLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};
			const ggsql = ctx.disposables.add(new TestLanguageRuntimeSession(createSessionMetadata('ggsql-restart'), { ...TestLanguageRuntimeMetadata, languageId: 'ggsql' }));
			mockRuntimeSessionService.willStartSession.fire({ session: ggsql, startMode: RuntimeStartMode.Starting, activate: false, hasConsole: true });
			ggsql.setRuntimeState(RuntimeState.Exited);
			// The new kernel's startup comm opens before Positron listens for
			// comms, and is never listed for a restart, so nothing reports it.
			const sqlite = await executionManager.consoleCode(documentUri, 5, '-- @connect: sqlite://out/bikeshare.sqlite\nSELECT 1;', 'ggsql-restart');
			ggsql.receiveInputMessage({ parent_id: 'sqlite', code: sqlite });
			const moveComm = ctx.disposables.add(new TestRuntimeClientInstance('move', RuntimeClientType.Connection));
			ggsql.receiveClientCreatedMessage(moveComm, { data: { code: '-- @connect: sqlite://out/bikeshare.sqlite' } });

			expect(await executionManager.consoleCode(documentUri, 2, 'SELECT current_database() AS db;', 'ggsql-restart'))
				.toBe('-- @connect: duckdb://memory\nSELECT current_database() AS db;');
		});

		it('passes over an earlier cell with eval: false, which a render never runs', async () => {
			const evalLines = [
				'```{sql}', '-- @connect: duckdb://a.db', 'SELECT 1;', '```',                       // 1-4
				'```{sql}', '--| eval: false  # draft only', '-- @connect: duckdb://scratch.db', 'SELECT 2;', '```', // 5-9
				'```{sql}', 'SELECT 3', '```',                                                    // 10-12
			];
			const documentUri = URI.file('/test-connect-eval-false.qmd');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel(
				[cell('a', 0, 1, 4), cell('s', 1, 5, 9), cell('b', 2, 10, 12)], evalLines));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return evalLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			expect([
				// a later cell inherits from the cell before the skipped one
				await executionManager.connectPreamble(documentUri, 11, 'SELECT 3', undefined),
				// the eval: false cell, run by hand, still runs against its own database
				await executionManager.connectPreamble(documentUri, 8, 'SELECT 2;', undefined),
			]).toEqual(['-- @connect: duckdb://a.db\n', '-- @connect: duckdb://scratch.db\n']);
		});
	});

	describe('SQL cells', () => {
		function sqlCell(id: string): QuartoCodeCell {
			return {
				id,
				index: 0,
				language: 'sql',
				startLine: 1,
				endLine: 3,
				codeStartLine: 2,
				codeEndLine: 2,
				label: undefined,
				options: '',
				contentHash: id,
			};
		}

		it('runs a {sql} cell in the ggsql console, and finishes when ggsql goes idle', async () => {
			const documentUri = URI.file('/test-sql-cell.qmd');
			const cell = sqlCell('sql-cell');
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([cell], ['```{sql}', 'SELECT 1', '```']));
			mockEditorService.getValueInRangeCallback = () => 'SELECT 1';
			mockRuntimeSessionService.setConsoleSessionForLanguage('ggsql', mockSession);
			const consoleSpy = vi.spyOn(mockConsoleService, 'executeCode');

			const executionPromise = executionManager.executeCell(documentUri, cell);
			const executionId = await mockConsoleService.waitForExecution();
			mockSession.receiveStateMessage({ parent_id: executionId, state: RuntimeOnlineState.Idle });
			await executionPromise;

			// Sent whole even if incomplete, so the runtime reports it rather than the
			// console holding it for more input and the cell never finishing.
			expect([consoleSpy.mock.calls[0][0], consoleSpy.mock.calls[0][5]]).toEqual(['ggsql', true]);
			expect(executionManager.getExecutionState(cell.id)).toBe(CellExecutionState.Completed);
		});

		it('leaves a {sql} cell to knitr in a document knitr renders, without failing it', async () => {
			const documentUri = URI.file('/test-sql-knitr.qmd');
			const cell = sqlCell('sql-knitr');
			const model = new MockQuartoDocumentModel([cell], ['```{sql}', 'SELECT 1', '```'], 'r');
			model.knitrEngine = true;
			mockDocumentModelService.setMockModel(model);
			mockEditorService.getValueInRangeCallback = () => 'SELECT 1';
			const consoleSpy = vi.spyOn(mockConsoleService, 'executeCode');

			await executionManager.executeCell(documentUri, cell);

			expect(consoleSpy).not.toHaveBeenCalled();
			expect(executionManager.getExecutionState(cell.id)).toBe(CellExecutionState.Idle);
		});
	});

	describe('Session lifecycle', () => {
		function inlineCell(id: string): QuartoCodeCell {
			return {
				id,
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 3,
				codeStartLine: 2,
				codeEndLine: 2,
				label: undefined,
				options: '',
				contentHash: id,
			};
		}

		it('fails the running cell instead of hanging when its kernel exits', async () => {
			const documentUri = URI.file('/test-kernel-exit.qmd');
			const cell = inlineCell('kernel-exit');

			const executionPromise = executionManager.executeCell(documentUri, cell);
			await mockKernelManager.waitForExecution();

			// Kernel dies mid-execution: the idle that would complete the cell
			// never arrives, so the cell must fail rather than wait forever.
			mockSession.setRuntimeState(RuntimeState.Exited);

			await executionPromise;
			expect(executionManager.getExecutionState(cell.id)).toBe(CellExecutionState.Error);
		});

		it('stops a run-all when the session ends mid-run', async () => {
			const documentUri = URI.file('/test-session-ended.qmd');
			const first = inlineCell('session-ended-1');
			const second = { ...inlineCell('session-ended-2'), index: 1 };

			const executionPromise = executionManager.executeCells(documentUri, [first, second]);
			await mockKernelManager.waitForExecution();

			// End the session while the first cell is running. The second cell
			// must not run on a session that no longer holds the state.
			mockSession.endSession();

			await executionPromise;
			expect(executionManager.getExecutionState(first.id)).toBe(CellExecutionState.Error);
			expect(executionManager.getExecutionState(second.id)).toBe(CellExecutionState.Idle);
		});
	});

	describe('Non-executable languages', () => {
		it('skips diagram cells with no runtime during a multi-cell run (#15819)', async () => {
			const documentUri = URI.file('/test-mermaid-run-above.qmd');
			const mermaidCell: QuartoCodeCell = {
				id: 'mermaid-cell',
				index: 0,
				language: 'mermaid',
				startLine: 1,
				endLine: 3,
				codeStartLine: 2,
				codeEndLine: 2,
				label: undefined,
				options: '',
				contentHash: 'mermaid',
			};
			const pythonCell: QuartoCodeCell = {
				id: 'python-cell',
				index: 1,
				language: 'python',
				startLine: 4,
				endLine: 6,
				codeStartLine: 5,
				codeEndLine: 5,
				label: undefined,
				options: '',
				contentHash: 'python',
			};
			const documentLines = [
				'```{mermaid}',
				'graph TD; A-->B;',
				'```',
				'```{python}',
				'x = 1',
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([mermaidCell, pythonCell], documentLines);
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			const consoleSpy = vi.spyOn(mockConsoleService, 'executeCode');

			// A "Run Cells Above" gesture including the mermaid cell must run the
			// python cell rather than aborting on the mermaid cell.
			const executionPromise = executionManager.executeCells(documentUri, [mermaidCell, pythonCell]);
			const executionId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			await executionPromise;

			expect(consoleSpy).not.toHaveBeenCalled();
			expect(executionManager.getExecutionState(mermaidCell.id)).toBe(CellExecutionState.Idle);
			expect(executionManager.getExecutionState(pythonCell.id)).toBe(CellExecutionState.Completed);
		});
	});

	describe('Rcpp cells', () => {
		// knitr's Rcpp engine compiles an {Rcpp} cell in R with Rcpp::sourceCpp(),
		// so Positron runs it the same way, in R's session.

		function rcppCell(id: string, codeStartLine: number, codeEndLine: number, index = 0): QuartoCodeCell {
			return {
				id,
				index,
				language: 'Rcpp',
				startLine: codeStartLine - 1,
				endLine: codeEndLine + 1,
				codeStartLine,
				codeEndLine,
				label: undefined,
				options: '',
				contentHash: id,
			};
		}

		const documentLines = [
			'```{Rcpp}',
			'//| label: one',
			'#include <Rcpp.h>',
			'// [[Rcpp::export]]',
			'int one() { return 1; }',
			'```',
		];
		const compiled = 'Rcpp::sourceCpp(code = r"--(#include <Rcpp.h>\n// [[Rcpp::export]]\nint one() { return 1; })--")';

		/** Use a real text model with the given lines for the document, which knitr renders unless `knitrEngine` is false. */
		function useDocument(cells: QuartoCodeCell[], lines: string[], primaryLanguage: string, knitrEngine = true): void {
			const model = new MockQuartoDocumentModel(cells, lines, primaryLanguage);
			model.knitrEngine = knitrEngine;
			mockDocumentModelService.setMockModel(model);
			mockEditorService.textModel = ctx.disposables.add(modelService.createModel(lines.join('\n'), null));
		}

		/** Runs `run`, finishing each kernel execution, and returns the code sent. */
		async function executeOnKernel(run: () => Promise<void>, executions = 1): Promise<string[]> {
			const executeSpy = vi.spyOn(mockSession, 'execute');
			const promise = run();
			for (let i = 0; i < executions; i++) {
				const executionId = await mockKernelManager.waitForExecution();
				mockSession.receiveStateMessage({ parent_id: executionId, state: RuntimeOnlineState.Idle });
				mockSession.setRuntimeState(RuntimeState.Ready);
			}
			await promise;
			return executeSpy.mock.calls.map(([code]) => code);
		}

		it('compiles the cell with Rcpp::sourceCpp() in the R kernel', async () => {
			const cell = rcppCell('rcpp-kernel', 2, 5);
			useDocument([cell], documentLines, 'r');
			const languages: string[] = [];
			ctx.disposables.add(executionManager.onDidExecuteCode(event => languages.push(event.languageId)));
			const executeSpy = vi.spyOn(mockSession, 'execute');

			const sent = await executeOnKernel(() => executionManager.executeCell(URI.file('/rcpp-kernel.qmd'), cell));

			expect(sent).toEqual([compiled]);
			expect(languages).toEqual(['r']);
			// The compiled code isn't the cell's text, so it has no code location
			// (Ark rejects one that doesn't match the code), but keeps its cell.
			const attribution = executeSpy.mock.calls[0][4];
			expect(attribution?.metadata).not.toHaveProperty('codeLocation');
			expect(attribution?.metadata?.cell?.uri).toBe(cell.id);
		});

		it('runs the whole cell when a line in it is run', async () => {
			const cell = rcppCell('rcpp-line', 2, 5);
			useDocument([cell], documentLines, 'r');

			// Run the `int one()` line, as Execute Code does with no selection.
			const sent = await executeOnKernel(() => executionManager.executeInlineCells(
				URI.file('/rcpp-line.qmd'), [new Range(5, 1, 5, 24)]));

			expect(sent).toEqual([compiled]);
		});

		it('compiles the cell in the R console when R is not the primary language', async () => {
			const cell = rcppCell('rcpp-console', 2, 5);
			useDocument([cell], documentLines, 'python');
			mockRuntimeSessionService.setConsoleSessionForLanguage('r', mockSession);
			const consoleSpy = vi.spyOn(mockConsoleService, 'executeCode');

			const promise = executionManager.executeCell(URI.file('/rcpp-console.qmd'), cell);
			const executionId = await mockConsoleService.waitForExecution();
			mockSession.receiveStateMessage({ parent_id: executionId, state: RuntimeOnlineState.Idle });
			await promise;

			expect(consoleSpy.mock.calls.map(([language, , code]) => ({ language, code })))
				.toEqual([{ language: 'r', code: compiled }]);
			expect(consoleSpy.mock.calls[0][3]?.metadata).not.toHaveProperty('codeLocation');
		});

		it('runs Rcpp cells in a multi-cell run, skipping one with //| eval: false', async () => {
			const lines = [
				...documentLines,
				'```{Rcpp}',
				'//| eval: false',
				'int two() { return 2; }',
				'```',
			];
			const first = rcppCell('rcpp-run-all-1', 2, 5);
			const second = rcppCell('rcpp-run-all-2', 8, 9, 1);
			useDocument([first, second], lines, 'r');

			const sent = await executeOnKernel(() => executionManager.executeCells(
				URI.file('/rcpp-run-all.qmd'), [first, second]));

			expect(sent).toEqual([compiled]);
			expect(executionManager.getExecutionState(first.id)).toBe(CellExecutionState.Completed);
			expect(executionManager.getExecutionState(second.id)).toBe(CellExecutionState.Idle);
		});

		it('leaves an {Rcpp} cell alone in a document knitr does not render, without failing it', async () => {
			// e.g. `engine: jupyter` with an R kernel: render never compiles the cell
			const cell = rcppCell('rcpp-jupyter', 2, 5);
			useDocument([cell], documentLines, 'r', false);
			const executeSpy = vi.spyOn(mockSession, 'execute');
			const consoleSpy = vi.spyOn(mockConsoleService, 'executeCode');

			await executionManager.executeCell(URI.file('/rcpp-jupyter.qmd'), cell);

			expect(executeSpy).not.toHaveBeenCalled();
			expect(consoleSpy).not.toHaveBeenCalled();
			expect(executionManager.getExecutionState(cell.id)).toBe(CellExecutionState.Idle);
		});
	});

	describe('Output Handling', () => {
		const quartoInputBoundarySelector = { language: 'r', scheme: 'inmemory', pattern: '**/quarto-input-boundaries/*' };

		async function executeRCellWithBoundaries(
			testId: string,
			codeLines: string[],
			boundaries: IInputBoundary[],
			expectedFragments: string[],
			eol: '\n' | '\r\n' = '\n'
		): Promise<{ requestedCode: string | undefined; providerCalls: number; executedCode: string[] }> {
			const documentUri = URI.file(`/${testId}.qmd`);
			const cell: QuartoCodeCell = {
				id: testId,
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: codeLines.length + 2,
				codeStartLine: 2,
				codeEndLine: codeLines.length + 1,
				label: undefined,
				options: '',
				contentHash: testId,
			};
			const documentLines = [
				'```{r}',
				...codeLines,
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines, 'r');
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join(eol);
			};

			let requestedCode: string | undefined;
			let providerCalls = 0;
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(quartoInputBoundarySelector, {
				provideInputBoundaries(model, range, _token) {
					providerCalls++;
					requestedCode = model.getValueInRange(range);
					return boundaries;
				}
			}));
			const completenessSpy = vi.spyOn(mockSession, 'isCodeFragmentComplete');
			const executeSpy = vi.spyOn(mockSession, 'execute');

			const executionPromise = executionManager.executeCell(documentUri, cell);

			for (let i = 0; i < expectedFragments.length; i++) {
				const executionId = await mockKernelManager.waitForExecution();
				mockSession.receiveStateMessage({
					parent_id: executionId,
					state: RuntimeOnlineState.Idle,
				});
				mockSession.setRuntimeState(RuntimeState.Ready);
			}

			await executionPromise;

			expect(completenessSpy).not.toHaveBeenCalled();
			return {
				requestedCode,
				providerCalls,
				executedCode: executeSpy.mock.calls.map(call => call[0]),
			};
		}

		async function executeRCellWithMalformedBoundaries(
			testId: string,
			boundaries: unknown
		): Promise<{ providerCalls: number; executedCode: string[] }> {
			const documentUri = URI.file(`/${testId}.qmd`);
			const cell: QuartoCodeCell = {
				id: testId,
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: testId,
			};
			const documentLines = [
				'```{r}',
				'1',
				'2',
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines, 'r');
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			let providerCalls = 0;
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(quartoInputBoundarySelector, {
				provideInputBoundaries() {
					providerCalls++;
					return boundaries as IInputBoundary[];
				}
			}));
			const executeSpy = vi.spyOn(mockSession, 'execute');

			const executionPromise = executionManager.executeCell(documentUri, cell);

			const executionId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			mockSession.setRuntimeState(RuntimeState.Ready);

			await executionPromise;

			return {
				providerCalls,
				executedCode: executeSpy.mock.calls.map(call => call[0]),
			};
		}

		it('queries input boundaries once through the R provider and keeps each R result', async () => {
			const documentUri = URI.file('/test-r-expressions.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-r-expressions',
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 7,
				codeStartLine: 2,
				codeEndLine: 6,
				label: undefined,
				options: '',
				contentHash: 'r-expressions',
			};
			const documentLines = [
				'```{r}',
				'values <- list(',
				'  1',
				')',
				'values[[1]]',
				'2',
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines, 'r');
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			let requestedCode: string | undefined;
			let providerCalls = 0;
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(quartoInputBoundarySelector, {
				provideInputBoundaries(model, range, _token) {
					providerCalls++;
					requestedCode = model.getValueInRange(range);
					return [
						{ range: { start: 0, end: 3 }, kind: 'complete' },
						{ range: { start: 3, end: 4 }, kind: 'complete' },
						{ range: { start: 4, end: 5 }, kind: 'complete' },
					];
				}
			}));
			const callMethodSpy = vi.spyOn(mockSession, 'callMethod');
			const completenessSpy = vi.spyOn(mockSession, 'isCodeFragmentComplete');
			const executeSpy = vi.spyOn(mockSession, 'execute');
			const outputsReceived: ICellOutput[] = [];
			ctx.disposables.add(executionManager.onDidReceiveOutput(event => {
				outputsReceived.push(event.output);
			}));

			const executionPromise = executionManager.executeCell(documentUri, cell);

			const assignmentId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: assignmentId,
				state: RuntimeOnlineState.Idle,
			});
			mockSession.setRuntimeState(RuntimeState.Ready);

			const firstResultId = await mockKernelManager.waitForExecution();
			mockSession.receiveResultMessage({
				parent_id: firstResultId,
				kind: RuntimeOutputKind.Text,
				data: { 'text/plain': '1' },
			});
			mockSession.receiveStateMessage({
				parent_id: firstResultId,
				state: RuntimeOnlineState.Idle,
			});
			mockSession.setRuntimeState(RuntimeState.Ready);

			const secondResultId = await mockKernelManager.waitForExecution();
			mockSession.receiveResultMessage({
				parent_id: secondResultId,
				kind: RuntimeOutputKind.Text,
				data: { 'text/plain': '2' },
			});
			mockSession.receiveStateMessage({
				parent_id: secondResultId,
				state: RuntimeOnlineState.Idle,
			});
			mockSession.setRuntimeState(RuntimeState.Ready);

			await executionPromise;

			expect(providerCalls).toBe(1);
			expect(requestedCode).toBe('values <- list(\n  1\n)\nvalues[[1]]\n2');
			expect(callMethodSpy).not.toHaveBeenCalled();
			expect(completenessSpy).not.toHaveBeenCalled();
			expect(executeSpy.mock.calls.map(call => call[0])).toEqual([
				'values <- list(\n  1\n)',
				'values[[1]]',
				'2',
			]);
			expect(outputsReceived.map(output => output.items[0].data)).toEqual(['1', '2']);
		});

		it('executes R code as one range when statement splitting is disabled', async () => {
			await configurationService.setUserConfiguration(QUARTO_INLINE_OUTPUT_SPLIT_STATEMENTS_KEY, false);

			const result = await executeRCellWithBoundaries(
				'test-r-splitting-disabled',
				['1', '2'],
				[
					{ range: { start: 0, end: 1 }, kind: 'complete' },
					{ range: { start: 1, end: 2 }, kind: 'complete' },
				],
				['1\n2']
			);

			expect(result.providerCalls).toBe(0);
			expect(result.requestedCode).toBeUndefined();
			expect(result.executedCode).toEqual(['1\n2']);
		});

		it('splits non-R primary-language code when a matching input boundary provider exists', async () => {
			const documentUri = URI.file('/test-python-boundaries.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-python-boundaries',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'python-boundaries',
			};
			const documentLines = [
				'```{python}',
				'x = 1',
				'x + 1',
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines);
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			let requestedCode: string | undefined;
			let requestedLanguage: string | undefined;
			let providerCalls = 0;
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(
				{ language: 'python', scheme: 'inmemory', pattern: '**/quarto-input-boundaries/*' },
				{
					provideInputBoundaries(model, range, _token) {
						providerCalls++;
						requestedLanguage = model.getLanguageId();
						requestedCode = model.getValueInRange(range);
						return [
							{ range: { start: 0, end: 1 }, kind: 'complete' },
							{ range: { start: 1, end: 2 }, kind: 'complete' },
						];
					}
				}
			));
			const executeSpy = vi.spyOn(mockSession, 'execute');

			const executionPromise = executionManager.executeCell(documentUri, cell);

			for (let i = 0; i < 2; i++) {
				const executionId = await mockKernelManager.waitForExecution();
				mockSession.receiveStateMessage({
					parent_id: executionId,
					state: RuntimeOnlineState.Idle,
				});
				mockSession.setRuntimeState(RuntimeState.Ready);
			}

			await executionPromise;

			expect(providerCalls).toBe(1);
			expect(requestedLanguage).toBe('python');
			expect(requestedCode).toBe('x = 1\nx + 1');
			expect(executeSpy.mock.calls.map(call => call[0])).toEqual(['x = 1', 'x + 1']);
		});

		it('does not match notebook-cell-only providers for Quarto input boundary models', async () => {
			const documentUri = URI.file('/test-r-boundary-selector-fallback.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-r-boundary-selector-fallback',
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'r-boundary-selector-fallback',
			};
			const documentLines = [
				'```{r}',
				'1',
				'2',
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines, 'r');
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			let providerCalls = 0;
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register({ language: 'r', scheme: 'vscode-notebook-cell' }, {
				provideInputBoundaries() {
					providerCalls++;
					return [
						{ range: { start: 0, end: 2 }, kind: 'complete' },
					];
				}
			}));
			const executeSpy = vi.spyOn(mockSession, 'execute');

			const executionPromise = executionManager.executeCell(documentUri, cell);

			const executionId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			mockSession.setRuntimeState(RuntimeState.Ready);

			await executionPromise;

			expect(providerCalls).toBe(0);
			expect(executeSpy.mock.calls.map(call => call[0])).toEqual(['1\n2']);
		});

		it('cancels a pending R input boundary provider request without executing code', async () => {
			const documentUri = URI.file('/test-r-boundary-cancel.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-r-boundary-cancel',
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 3,
				codeStartLine: 2,
				codeEndLine: 2,
				label: undefined,
				options: '',
				contentHash: 'r-boundary-cancel',
			};
			const documentLines = [
				'```{r}',
				'1',
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines, 'r');
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			let providerToken: CancellationToken | undefined;
			let providerStartedResolve!: () => void;
			const providerStarted = new Promise<void>(resolve => {
				providerStartedResolve = resolve;
			});
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(quartoInputBoundarySelector, {
				provideInputBoundaries(_model, _range, token) {
					providerToken = token;
					providerStartedResolve();
					return new Promise<IInputBoundary[]>(() => { });
				}
			}));
			const executeSpy = vi.spyOn(mockSession, 'execute');

			const executionPromise = executionManager.executeCell(documentUri, cell);
			await providerStarted;
			await executionManager.cancelExecution(documentUri, cell.id);
			await executionPromise;

			expect(providerToken?.isCancellationRequested).toBe(true);
			expect(executeSpy).not.toHaveBeenCalled();
			expect(executionManager.getExecutionState(cell.id)).toBe(CellExecutionState.Idle);
		});

		it('prefers the Quarto input boundary provider over a broad in-memory R provider', async () => {
			const documentUri = URI.file('/test-r-boundary-selector-conflict.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-r-boundary-selector-conflict',
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'r-boundary-selector-conflict',
			};
			const documentLines = [
				'```{r}',
				'1',
				'2',
				'```',
			];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines, 'r');
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			let broadProviderCalls = 0;
			let quartoProviderCalls = 0;
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register({ language: 'r', scheme: 'inmemory' }, {
				provideInputBoundaries() {
					broadProviderCalls++;
					return [
						{ range: { start: 0, end: 2 }, kind: 'complete' },
					];
				}
			}));
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(quartoInputBoundarySelector, {
				provideInputBoundaries() {
					quartoProviderCalls++;
					return [
						{ range: { start: 0, end: 1 }, kind: 'complete' },
						{ range: { start: 1, end: 2 }, kind: 'complete' },
					];
				}
			}));
			const completenessSpy = vi.spyOn(mockSession, 'isCodeFragmentComplete');
			const executeSpy = vi.spyOn(mockSession, 'execute');

			const executionPromise = executionManager.executeCell(documentUri, cell);

			for (let i = 0; i < 2; i++) {
				const executionId = await mockKernelManager.waitForExecution();
				mockSession.receiveStateMessage({
					parent_id: executionId,
					state: RuntimeOnlineState.Idle,
				});
				mockSession.setRuntimeState(RuntimeState.Ready);
			}

			await executionPromise;

			expect(broadProviderCalls).toBe(0);
			expect(quartoProviderCalls).toBe(1);
			expect(completenessSpy).not.toHaveBeenCalled();
			expect(executeSpy.mock.calls.map(call => call[0])).toEqual(['1', '2']);
		});

		it.each([
			{
				name: 'out-of-bounds range',
				boundaries: [{ range: { start: 0, end: 3 }, kind: 'complete' }],
			},
			{
				name: 'non-array response',
				boundaries: { range: { start: 0, end: 2 }, kind: 'complete' },
			},
			{
				name: 'invalid kind',
				boundaries: [{ range: { start: 0, end: 2 }, kind: 'unknown' }],
			},
			{
				name: 'gap or partial coverage',
				boundaries: [{ range: { start: 0, end: 1 }, kind: 'complete' }],
			},
			{
				name: 'overlap or out-of-order range',
				boundaries: [
					{ range: { start: 0, end: 2 }, kind: 'complete' },
					{ range: { start: 1, end: 2 }, kind: 'complete' },
				],
			},
			{
				name: 'empty non-whitespace range',
				boundaries: [
					{ range: { start: 0, end: 0 }, kind: 'complete' },
					{ range: { start: 0, end: 2 }, kind: 'complete' },
				],
			},
		])('executes the full range for malformed input boundaries: $name', async ({ name, boundaries }) => {
			const result = await executeRCellWithMalformedBoundaries(
				`test-r-malformed-boundaries-${name.replace(/\W/g, '-')}`,
				boundaries
			);

			expect(result.providerCalls).toBe(1);
			expect(result.executedCode).toEqual(['1\n2']);
		});

		it('executes an incomplete R section as one fragment from input boundaries', async () => {
			const codeLines = [
				'if (TRUE) {',
				'  1',
			];
			const expectedFragments = [
				'if (TRUE) {\n  1',
			];

			const result = await executeRCellWithBoundaries(
				'test-r-incomplete',
				codeLines,
				[
					{ range: { start: 0, end: 2 }, kind: 'incomplete' },
				],
				expectedFragments
			);

			expect(result.providerCalls).toBe(1);
			expect(result.requestedCode).toBe('if (TRUE) {\n  1');
			expect(result.executedCode).toEqual(expectedFragments);
		});

		it('keeps a trailing R parse-error section as its own fragment from input boundaries', async () => {
			const codeLines = [
				'1',
				')',
				'2',
			];
			const expectedFragments = [
				'1',
				')\n2',
			];

			const result = await executeRCellWithBoundaries(
				'test-r-invalid',
				codeLines,
				[
					{ range: { start: 0, end: 1 }, kind: 'complete' },
					{ range: { start: 1, end: 3 }, kind: 'invalid', data: { message: 'unexpected )' } },
				],
				expectedFragments
			);

			expect(result.providerCalls).toBe(1);
			expect(result.requestedCode).toBe('1\n)\n2');
			expect(result.executedCode).toEqual(expectedFragments);
		});

		it('strips carriage returns from fragments split out of a CRLF document', async () => {
			const codeLines = [
				'options(max.print = 5000)',
				'runif(5000)',
			];
			const expectedFragments = [
				'options(max.print = 5000)',
				'runif(5000)',
			];

			const result = await executeRCellWithBoundaries(
				'test-r-crlf',
				codeLines,
				[
					{ range: { start: 0, end: 1 }, kind: 'complete' },
					{ range: { start: 1, end: 2 }, kind: 'complete' },
				],
				expectedFragments,
				'\r\n'
			);

			// A fragment ending in a bare carriage return is a syntax error to R,
			// which is what broke multi-statement R cells on Windows.
			expect(result.executedCode).toEqual(expectedFragments);
			expect(result.providerCalls).toBe(1);
			expect(result.requestedCode).toBe('options(max.print = 5000)\nrunif(5000)');
		});

		it('filters out text/plain when text/html is present (DataFrame case)', async () => {
			// This test verifies that when both text/html and text/plain are returned
			// (as happens with pandas DataFrames), only text/html is included in output.
			const documentUri = URI.file('/test.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-cell-df',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'df123',
			};

			const outputsReceived: ICellOutput[] = [];
			const outputListener = executionManager.onDidReceiveOutput((event: ExecutionOutputEvent) => {
				outputsReceived.push(event.output);
			});
			ctx.disposables.add(outputListener);

			// Start execution
			const executionPromise = executionManager.executeCell(documentUri, cell);

			// Wait for the session's execute to fire (TestLanguageRuntimeSession
			// transitions to Busy then fires onDidExecute on subsequent ticks)
			const executionId = await mockKernelManager.waitForExecution();
			expect(executionId, 'Should have captured execution ID').toBeDefined();

			// Simulate a pandas DataFrame output that includes both HTML and plain text
			// This is what pandas sends: both a rich HTML table and a plain text fallback
			mockSession.receiveOutputMessage({
				parent_id: executionId,
				kind: RuntimeOutputKind.Text,
				data: {
					'text/html': '<table><tr><th>col1</th><th>col2</th></tr><tr><td>1</td><td>2</td></tr></table>',
					'text/plain': '   col1  col2\n0     1     2'
				},
			});

			// Complete execution
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});

			await executionPromise;

			// VERIFY: Only ONE output should be received (the HTML version)
			expect(outputsReceived.length, 'Should receive exactly one output').toBe(1);

			// The output should contain HTML but NOT text/plain
			const output = outputsReceived[0];
			const mimeTypes = output.items.map(item => item.mime);

			expect(mimeTypes, 'Output should include text/html').toContain('text/html');
			expect(mimeTypes, 'Output should NOT include text/plain when HTML is present').not.toContain('text/plain');

			// Verify the HTML content is correct
			const htmlItem = output.items.find(item => item.mime === 'text/html');
			expect(htmlItem, 'Should have HTML item').toBeDefined();
			expect(htmlItem!.data, 'HTML should contain table').toContain('<table>');
		});

		it('filters out text/plain when image is present', async () => {
			// This test verifies that when both an image and text/plain are returned
			// (as happens with matplotlib plots), only the image is included in output.
			const documentUri = URI.file('/test.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-cell-img',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'img123',
			};

			const outputsReceived: ICellOutput[] = [];
			const outputListener = executionManager.onDidReceiveOutput((event: ExecutionOutputEvent) => {
				outputsReceived.push(event.output);
			});
			ctx.disposables.add(outputListener);

			// Start execution
			const executionPromise = executionManager.executeCell(documentUri, cell);

			// Wait for the session's execute to fire
			const executionId = await mockKernelManager.waitForExecution();
			expect(executionId, 'Should have captured execution ID').toBeDefined();

			// Simulate a matplotlib plot output that includes both image and plain text
			mockSession.receiveOutputMessage({
				parent_id: executionId,
				kind: RuntimeOutputKind.PlotWidget,
				data: {
					'image/png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
					'text/plain': '<Figure size 640x480 with 1 Axes>'
				},
			});

			// Complete execution
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});

			await executionPromise;

			// VERIFY: Only ONE output should be received
			expect(outputsReceived.length, 'Should receive exactly one output').toBe(1);

			// The output should contain image/png but NOT text/plain
			const output = outputsReceived[0];
			const mimeTypes = output.items.map(item => item.mime);

			expect(mimeTypes, 'Output should include image/png').toContain('image/png');
			expect(mimeTypes, 'Output should NOT include text/plain when image is present').not.toContain('text/plain');
		});

		it('keeps text/plain when no rich format is present', async () => {
			// This test verifies that text/plain is kept when it's the only format available
			const documentUri = URI.file('/test.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-cell-plain',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'plain123',
			};

			const outputsReceived: ICellOutput[] = [];
			const outputListener = executionManager.onDidReceiveOutput((event: ExecutionOutputEvent) => {
				outputsReceived.push(event.output);
			});
			ctx.disposables.add(outputListener);

			// Start execution
			const executionPromise = executionManager.executeCell(documentUri, cell);

			// Wait for the session's execute to fire
			const executionId = await mockKernelManager.waitForExecution();
			expect(executionId, 'Should have captured execution ID').toBeDefined();

			// Simulate a simple text-only result (like from "2 + 3")
			mockSession.receiveResultMessage({
				parent_id: executionId,
				kind: RuntimeOutputKind.Text,
				data: {
					'text/plain': '5'
				},
			});

			// Complete execution
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});

			await executionPromise;

			// VERIFY: Output should be received with text/plain
			expect(outputsReceived.length, 'Should receive exactly one output').toBe(1);

			const output = outputsReceived[0];
			const mimeTypes = output.items.map(item => item.mime);

			expect(mimeTypes, 'Output should include text/plain when no rich format is available').toContain('text/plain');
			expect(output.items[0].data, 'Should have correct text content').toBe('5');
		});

		it.each([
			'application/vnd.positron.dataExplorer+json',
			'application/vnd.positron.objectExplorer+json',
		])('keeps %s and its text/plain fallback, dropping other Positron MIME types', async explorerMime => {
			const documentUri = URI.file('/test.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-cell-explorer',
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'explorer123',
			};

			const outputsReceived: ICellOutput[] = [];
			ctx.disposables.add(executionManager.onDidReceiveOutput((event: ExecutionOutputEvent) => {
				outputsReceived.push(event.output);
			}));

			const executionPromise = executionManager.executeCell(documentUri, cell);
			const executionId = await mockKernelManager.waitForExecution();

			mockSession.receiveResultMessage({
				parent_id: executionId,
				kind: RuntimeOutputKind.Text,
				data: {
					'text/html': '<p>stub</p>',
					'text/plain': '$a\n[1] 1',
					[explorerMime]: { version: 1, comm_id: 'comm-1', title: 'list' },
					'application/vnd.positron.internal+json': {},
				},
			});
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			await executionPromise;

			expect(outputsReceived.map(output => output.items.map(item => item.mime))).toEqual([
				['text/html', 'text/plain', explorerMime],
			]);
		});

		it('handles both stream output and execute_result output', async () => {
			const documentUri = URI.file('/test.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-cell-1',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'abc123',
			};

			const outputsReceived: ICellOutput[] = [];
			const outputListener = executionManager.onDidReceiveOutput((event: ExecutionOutputEvent) => {
				outputsReceived.push(event.output);
			});
			ctx.disposables.add(outputListener);

			// Start execution (but don't await yet)
			const executionPromise = executionManager.executeCell(documentUri, cell);

			// Wait for the session's execute to fire
			const executionId = await mockKernelManager.waitForExecution();
			expect(executionId, 'Should have captured execution ID').toBeDefined();

			// Simulate stdout stream output (like from print("hello"))
			mockSession.receiveStreamMessage({
				parent_id: executionId,
				name: 'stdout',
				text: 'hello\n',
			});

			// Simulate execute_result output (like from "2 + 3")
			mockSession.receiveResultMessage({
				parent_id: executionId,
				kind: RuntimeOutputKind.Text,
				data: { 'text/plain': '5' },
			});

			// Complete execution
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});

			await executionPromise;

			// VERIFY BOTH OUTPUTS WERE CAPTURED
			// The first output should be the stream output (stdout)
			expect(outputsReceived.length, 'Should receive at least one output (stream)').toBeGreaterThanOrEqual(1);
			expect(outputsReceived[0].items[0].mime).toBe('application/vnd.code.notebook.stdout');
			expect(outputsReceived[0].items[0].data).toBe('hello\n');

			// The second output should be the execute_result output
			expect(outputsReceived.length, 'Should receive two outputs (stream + execute_result)').toBe(2);
			expect(outputsReceived[1].items[0].mime).toBe('text/plain');
			expect(outputsReceived[1].items[0].data).toBe('5');
		});
	});

	describe('Display Updates', () => {
		const PNG_A = 'iVBORw0KGgoAAAA';
		const PNG_B = 'iVBORw0KGgoBBBB';
		const PNG_C = 'iVBORw0KGgoCCCC';
		const documentUri = URI.file('/display-updates.qmd');

		let received: ExecutionOutputEvent[];
		let updated: ExecutionOutputEvent[];

		beforeEach(async () => {
			await configurationService.setUserConfiguration(QUARTO_INLINE_OUTPUT_SPLIT_STATEMENTS_KEY, false);
			received = [];
			updated = [];
			ctx.disposables.add(executionManager.onDidReceiveOutput(event => received.push(event)));
			ctx.disposables.add(executionManager.onDidUpdateOutput(event => updated.push(event)));
		});

		function pythonCell(id: string, index = 0): QuartoCodeCell {
			return {
				id,
				index,
				language: 'python',
				startLine: 1,
				endLine: 3,
				codeStartLine: 2,
				codeEndLine: 2,
				label: undefined,
				options: '',
				contentHash: id,
			};
		}

		/** Runs one single-fragment cell, sending messages through `drive` before going idle. */
		async function runCell(cell: QuartoCodeCell, drive: (executionId: string) => void): Promise<void> {
			const executionPromise = executionManager.executeCell(documentUri, cell);
			const executionId = await mockKernelManager.waitForExecution();
			drive(executionId);
			mockSession.receiveStateMessage({ parent_id: executionId, state: RuntimeOnlineState.Idle });
			mockSession.setRuntimeState(RuntimeState.Ready);
			await executionPromise;
		}

		it('replaces the display output that has the same output_id', async () => {
			await runCell(pythonCell('cell-a'), executionId => {
				mockSession.receiveOutputMessage({
					parent_id: executionId,
					output_id: 'plot-1',
					data: { 'image/png': PNG_A },
					outputMetadata: { 'image/png': { width: 504, height: 504 } },
				});
				mockSession.receiveUpdateOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_B } });
			});

			expect(received).toHaveLength(1);
			expect(updated).toEqual([{
				cellId: 'cell-a',
				documentUri,
				output: {
					outputId: received[0].output.outputId,
					items: [{ mime: 'image/png', data: PNG_B }],
					webviewMetadata: undefined,
					outputMetadata: { 'image/png': { width: 504, height: 504 } },
				},
			}]);
		});

		it('applies an update from a later statement in the same chunk (#15544)', async () => {
			await configurationService.setUserConfiguration(QUARTO_INLINE_OUTPUT_SPLIT_STATEMENTS_KEY, true);
			const cell: QuartoCodeCell = {
				id: 'cell-r',
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'cell-r',
			};
			const documentLines = ['```{r}', 'plot(1:10)', 'points(5, 5)', '```'];
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel([cell], documentLines, 'r'));
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(
				{ language: 'r', scheme: 'inmemory', pattern: '**/quarto-input-boundaries/*' },
				{
					provideInputBoundaries() {
						return [
							{ range: { start: 0, end: 1 }, kind: 'complete' },
							{ range: { start: 1, end: 2 }, kind: 'complete' },
						];
					}
				}));

			const executionPromise = executionManager.executeCell(documentUri, cell);

			const firstId = await mockKernelManager.waitForExecution();
			mockSession.receiveOutputMessage({ parent_id: firstId, output_id: 'plot-1', data: { 'image/png': PNG_A } });
			mockSession.receiveStateMessage({ parent_id: firstId, state: RuntimeOnlineState.Idle });
			mockSession.setRuntimeState(RuntimeState.Ready);

			const secondId = await mockKernelManager.waitForExecution();
			mockSession.receiveUpdateOutputMessage({ parent_id: secondId, output_id: 'plot-1', data: { 'image/png': PNG_B } });
			mockSession.receiveStateMessage({ parent_id: secondId, state: RuntimeOnlineState.Idle });
			mockSession.setRuntimeState(RuntimeState.Ready);

			await executionPromise;

			expect(received).toHaveLength(1);
			expect(updated.map(e => [e.output.outputId, e.output.items[0].data]))
				.toEqual([[received[0].output.outputId, PNG_B]]);
		});

		it('shows an update for a display from an earlier chunk as new output in the current chunk', async () => {
			await runCell(pythonCell('cell-a', 0), executionId => {
				mockSession.receiveOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_A } });
			});
			await runCell(pythonCell('cell-b', 1), executionId => {
				mockSession.receiveUpdateOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_B } });
				mockSession.receiveUpdateOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_C } });
			});

			expect(received.map(e => [e.cellId, e.output.items[0].data]))
				.toEqual([['cell-a', PNG_A], ['cell-b', PNG_B]]);
			expect(updated.map(e => [e.cellId, e.output.outputId, e.output.items[0].data]))
				.toEqual([['cell-b', received[1].output.outputId, PNG_C]]);
		});

		it('uses the update metadata for an orphan update, and keeps it on later updates without metadata', async () => {
			await runCell(pythonCell('cell-a', 0), executionId => {
				mockSession.receiveOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_A } });
			});
			await runCell(pythonCell('cell-b', 1), executionId => {
				mockSession.receiveUpdateOutputMessage({
					parent_id: executionId,
					output_id: 'plot-1',
					data: { 'image/png': PNG_B },
					outputMetadata: { 'image/png': { width: 400, height: 300 } },
				});
				mockSession.receiveUpdateOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_C } });
			});

			expect(received[1].output.outputMetadata).toEqual({ 'image/png': { width: 400, height: 300 } });
			expect(updated[0].output.outputMetadata).toEqual({ 'image/png': { width: 400, height: 300 } });
		});

		it('ignores updates whose parent_id is another execution', async () => {
			await runCell(pythonCell('cell-a'), executionId => {
				mockSession.receiveOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_A } });
				mockSession.receiveUpdateOutputMessage({ parent_id: 'someone-else', output_id: 'plot-1', data: { 'image/png': PNG_B } });
			});

			expect(received).toHaveLength(1);
			expect(updated).toHaveLength(0);
		});

		it('keeps the old output when an update would exceed the output size limit', async () => {
			await runCell(pythonCell('cell-a'), executionId => {
				mockSession.receiveOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_A } });
				mockSession.receiveUpdateOutputMessage({
					parent_id: executionId,
					output_id: 'plot-1',
					data: { 'image/png': 'x'.repeat(DEFAULT_EXECUTION_CONFIG.maxOutputSize + 1) },
				});
			});

			expect(updated).toHaveLength(0);
			expect(received).toHaveLength(1);
		});

		it('adds one truncation notice when updates follow a truncated display', async () => {
			await runCell(pythonCell('cell-a'), executionId => {
				mockSession.receiveOutputMessage({
					parent_id: executionId,
					output_id: 'plot-1',
					data: { 'image/png': 'x'.repeat(DEFAULT_EXECUTION_CONFIG.maxOutputSize + 1) },
				});
				for (const data of [PNG_A, PNG_B, PNG_C]) {
					mockSession.receiveUpdateOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': data } });
				}
			});

			expect(received.map(e => e.output.items[0].data))
				.toEqual(['[Output truncated due to size limit]']);
			expect(updated).toHaveLength(0);
		});

		it('drops output after truncation even when a smaller update replaces a display', async () => {
			const bigPng = 'x'.repeat(DEFAULT_EXECUTION_CONFIG.maxOutputSize - 10);
			await runCell(pythonCell('cell-a'), executionId => {
				mockSession.receiveOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': bigPng } });
				mockSession.receiveOutputMessage({ parent_id: executionId, data: { 'text/plain': 'too much text' } });
				mockSession.receiveUpdateOutputMessage({ parent_id: executionId, output_id: 'plot-1', data: { 'image/png': PNG_A } });
				mockSession.receiveOutputMessage({ parent_id: executionId, data: { 'text/plain': 'after the notice' } });
			});

			expect(received.map(e => e.output.items[0].data))
				.toEqual([bigPng, '[Output truncated due to size limit]']);
			expect(updated.map(e => e.output.items[0].data)).toEqual([PNG_A]);
		});

		it('applies a Python display handle update (text/html)', async () => {
			await runCell(pythonCell('cell-a'), executionId => {
				mockSession.receiveOutputMessage({ parent_id: executionId, output_id: 'disp-1', data: { 'text/html': '<b>0%</b>' } });
				mockSession.receiveUpdateOutputMessage({ parent_id: executionId, output_id: 'disp-1', data: { 'text/html': '<b>100%</b>' } });
			});

			expect(received).toHaveLength(1);
			expect(updated.map(e => [e.output.outputId, e.output.items]))
				.toEqual([[received[0].output.outputId, [{ mime: 'text/html', data: '<b>100%</b>' }]]]);
		});
	});

	describe('Fragment Progress', () => {
		const quartoInputBoundarySelector = { language: 'r', scheme: 'inmemory', pattern: '**/quarto-input-boundaries/*' };

		// A cell with three single-line statements at document lines 2, 3, and 4.
		function setupThreeStatementCell(testId: string): { documentUri: URI; cell: QuartoCodeCell } {
			const cell: QuartoCodeCell = {
				id: testId,
				index: 0,
				language: 'r',
				startLine: 1,
				endLine: 5,
				codeStartLine: 2,
				codeEndLine: 4,
				label: undefined,
				options: '',
				contentHash: testId,
			};
			const documentLines = ['```{r}', '1', '2', '3', '```'];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines, 'r');
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};
			return { documentUri: URI.file(`/${testId}.qmd`), cell };
		}

		function registerLinewiseProvider(): void {
			ctx.disposables.add(languageFeaturesService.inputBoundaryProvider.register(quartoInputBoundarySelector, {
				provideInputBoundaries() {
					return [
						{ range: { start: 0, end: 1 }, kind: 'complete' },
						{ range: { start: 1, end: 2 }, kind: 'complete' },
						{ range: { start: 2, end: 3 }, kind: 'complete' },
					];
				}
			}));
		}

		// Project a progress snapshot to plain line-number pairs for easy assertion.
		function project(progress: ICellFragmentProgress | undefined) {
			if (!progress) {
				return undefined;
			}
			const toPair = (r: Range) => [r.startLineNumber, r.endLineNumber];
			return {
				executed: progress.executed.map(toPair),
				executing: progress.executing ? toPair(progress.executing) : undefined,
				pending: progress.pending.map(toPair),
			};
		}

		it('reports per-statement progress as each statement executes', async () => {
			const { documentUri, cell } = setupThreeStatementCell('test-fragment-progress');
			registerLinewiseProvider();

			const progressEvents: string[] = [];
			ctx.disposables.add(executionManager.onDidChangeFragmentProgress(e => progressEvents.push(e.cellId)));

			const steps: unknown[] = [];
			const executionPromise = executionManager.executeCell(documentUri, cell);

			for (let i = 0; i < 3; i++) {
				const executionId = await mockKernelManager.waitForExecution();
				steps.push(project(executionManager.getFragmentProgress(cell.id)));
				mockSession.receiveStateMessage({
					parent_id: executionId,
					state: RuntimeOnlineState.Idle,
				});
				mockSession.setRuntimeState(RuntimeState.Ready);
			}

			await executionPromise;

			// Progress advances statement by statement, then is cleared once the
			// whole cell finishes.
			expect(steps).toMatchInlineSnapshot(`
				[
				  {
				    "executed": [],
				    "executing": [
				      2,
				      2,
				    ],
				    "pending": [
				      [
				        3,
				        3,
				      ],
				      [
				        4,
				        4,
				      ],
				    ],
				  },
				  {
				    "executed": [
				      [
				        2,
				        2,
				      ],
				    ],
				    "executing": [
				      3,
				      3,
				    ],
				    "pending": [
				      [
				        4,
				        4,
				      ],
				    ],
				  },
				  {
				    "executed": [
				      [
				        2,
				        2,
				      ],
				      [
				        3,
				        3,
				      ],
				    ],
				    "executing": [
				      4,
				      4,
				    ],
				    "pending": [],
				  },
				]
			`);
			expect(executionManager.getFragmentProgress(cell.id)).toBeUndefined();
			expect(progressEvents).toEqual([cell.id, cell.id, cell.id]);
		});

		it('does not report fragment progress when statement splitting is disabled', async () => {
			await configurationService.setUserConfiguration(QUARTO_INLINE_OUTPUT_SPLIT_STATEMENTS_KEY, false);
			const { documentUri, cell } = setupThreeStatementCell('test-no-split-progress');
			registerLinewiseProvider();

			const executionPromise = executionManager.executeCell(documentUri, cell);
			const executionId = await mockKernelManager.waitForExecution();

			// The cell runs as a single range, so there is no per-statement
			// progress and the gutter falls back to the whole-cell treatment.
			expect(executionManager.getExecutionState(cell.id)).toBe(CellExecutionState.Running);
			expect(executionManager.getFragmentProgress(cell.id)).toBeUndefined();

			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			mockSession.setRuntimeState(RuntimeState.Ready);
			await executionPromise;
		});
	});

	describe('Cell Line Number Tracking', () => {
		it('uses current cell line numbers when document is edited before execution', async () => {
			// This test verifies the bug where cell line numbers become stale
			// when the document is edited between queueing and execution.
			//
			// Bug reproduction scenario:
			// 1. Open a document with a cell at lines 5-7 (code at line 6)
			// 2. Edit the document, adding 3 lines before the cell
			// 3. Document re-parses: cell is now at lines 8-10 (code at line 9)
			// 4. User runs the cell (from UI, which may still have old cell object)
			//
			// The bug: When the execution manager receives a cell object with OLD
			// line numbers (6), it would use those stale numbers instead of looking
			// up the current line numbers from the re-parsed document model.
			//
			// The fix: The execution manager looks up the cell by ID from the
			// current document model to get fresh line numbers.

			const documentUri = URI.file('/test-line-tracking.qmd');

			// The CURRENT cell state in the model (after re-parsing)
			// has updated line numbers
			const currentCell: QuartoCodeCell = {
				id: '0-abc12345-unlabeled',
				index: 0,
				language: 'python',
				startLine: 8,
				endLine: 10,
				codeStartLine: 9,  // Current correct line
				codeEndLine: 9,
				label: undefined,
				options: '',
				contentHash: 'abc12345',
			};

			// Create mock model with CURRENT state (already re-parsed)
			const editedDocumentLines = [
				'---', 'title: test', '---', '',
				'Some added text',       // Line 5 - new
				'More added text',       // Line 6 - new (where old code was!)
				'Even more text',        // Line 7 - new
				'```{python}',           // Line 8 - cell start (moved)
				'x = 1',                 // Line 9 - code (moved)
				'```',                   // Line 10 - cell end (moved)
			];
			const mockModel = new MockQuartoDocumentModel([currentCell], editedDocumentLines);
			const mockDocumentModelService = new MockDocumentModelService();
			mockDocumentModelService.setMockModel(mockModel);

			// Track what range getValueInRange is called with to verify
			// the execution manager uses the CURRENT line numbers
			let capturedRange: { startLineNumber: number; endLineNumber: number } | undefined;
			const trackingEditorService = new MockEditorService();
			trackingEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				capturedRange = { startLineNumber: r.startLineNumber, endLineNumber: r.endLineNumber };
				return 'x = 1';
			};

			// Create execution manager with the mock model service
			const executionManagerWithMock = new QuartoExecutionManager(
				asKernelManager(mockKernelManager),
				asDocumentModelService(mockDocumentModelService),
				asEditorService(trackingEditorService),
				asEditorGroupsService(new MockEditorGroupsService()),
				asEphemeralStateService(new MockEphemeralStateService()),
				asWorkspaceContextService(new MockWorkspaceContextService()),
				configurationService,
				logService,
				new TestPositronConsoleService(),
				asRuntimeSessionService(ctx.disposables.add(new MockRuntimeSessionService())),
				asTerminalService(new MockTerminalService()),
				modelService,
				languageService,
				languageFeaturesService,
				stubInterface<IMissingPackagesPreflightService>({
					confirmBeforeRun: () => Promise.resolve(true),
				}),
				createTestRuntimeStartupService(['python', 'r']),
				new TestNotificationService(),
				connectionsService,
			);
			ctx.disposables.add(executionManagerWithMock);

			// Create a STALE cell object (simulating what UI might pass)
			// This has the OLD line numbers from before the document edit
			const staleCellObject: QuartoCodeCell = {
				id: '0-abc12345-unlabeled',  // Same ID - this is key!
				index: 0,
				language: 'python',
				startLine: 5,       // OLD line numbers
				endLine: 7,
				codeStartLine: 6,   // OLD - would read wrong content!
				codeEndLine: 6,
				label: undefined,
				options: '',
				contentHash: 'abc12345',
			};

			// Start execution with the STALE cell object
			// The fix should look up by ID and use current line numbers
			const executionPromise = executionManagerWithMock.executeCell(documentUri, staleCellObject);

			// Wait for the session's execute to fire
			const executionId = await mockKernelManager.waitForExecution();

			// Complete the execution
			if (executionId) {
				mockSession.receiveStateMessage({
					parent_id: executionId,
					state: RuntimeOnlineState.Idle,
				});
			}

			await executionPromise;

			// VERIFY: The execution manager should have looked up the cell by ID
			// and used the CURRENT line numbers (9), not the stale ones (6).
			// We check the range passed to getValueInRange, which reflects the
			// code range built from getCellById's result.
			expect(capturedRange, 'Should have called getValueInRange with a range').toBeDefined();
			expect(capturedRange!.startLineNumber, 'Should use CURRENT cell line numbers (9), not stale ones (6)').toBe(9);
			expect(capturedRange!.endLineNumber, 'Should use CURRENT cell end line (9), not stale one (6)').toBe(9);
		});
	});

	describe('Queued Range Cleanup', () => {
		it('clears queued ranges after executeInlineCells with option lines (#12662)', async () => {
			// When executeInlineCells receives a range that includes Jupyter
			// code options (e.g. #| label: test), the range is added to the
			// queue including the option lines. But during execution, the
			// effective range (excluding options) was used for removal,
			// causing a mismatch and leaving stale queued decorations.

			const documentUri = URI.file('/test-options-queued.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-options',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 5,
				codeStartLine: 2,
				codeEndLine: 4,
				label: undefined,
				options: '',
				contentHash: 'options123',
			};

			const documentLines = [
				'```{python}',      // Line 1 - fence
				'#| label: test',   // Line 2 - option line (codeStartLine)
				'x = 1',            // Line 3 - actual code
				'print(x)',         // Line 4 - actual code (codeEndLine)
				'```',              // Line 5 - fence
			];

			const mockModel = new MockQuartoDocumentModel([cell], documentLines);
			const localMockDocumentModelService = new MockDocumentModelService();
			localMockDocumentModelService.setMockModel(mockModel);

			const localMockEditorService = new MockEditorService();
			localMockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			const localExecutionManager = new QuartoExecutionManager(
				asKernelManager(mockKernelManager),
				asDocumentModelService(localMockDocumentModelService),
				asEditorService(localMockEditorService),
				asEditorGroupsService(new MockEditorGroupsService()),
				asEphemeralStateService(new MockEphemeralStateService()),
				asWorkspaceContextService(new MockWorkspaceContextService()),
				configurationService,
				logService,
				new TestPositronConsoleService(),
				asRuntimeSessionService(ctx.disposables.add(new MockRuntimeSessionService())),
				asTerminalService(new MockTerminalService()),
				modelService,
				languageService,
				languageFeaturesService,
				stubInterface<IMissingPackagesPreflightService>({
					confirmBeforeRun: () => Promise.resolve(true),
				}),
				createTestRuntimeStartupService(['python', 'r']),
				new TestNotificationService(),
				connectionsService,
			);
			ctx.disposables.add(localExecutionManager);

			// Execute via executeInlineCells with range that includes option lines
			const codeRange = new Range(2, 1, 4, 100);

			const executionPromise = localExecutionManager.executeInlineCells(
				documentUri, [codeRange]
			);

			// Wait for execution to start (the cell transitions
			// from Queued to Running as the async setup completes)
			const executionId = await mockKernelManager.waitForExecution();

			// Complete execution
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});

			await executionPromise;

			// Queued ranges should be empty after execution completes
			const queuedRanges = localExecutionManager.getQueuedRanges('test-options');
			expect(queuedRanges.length, 'Queued ranges should be empty after execution completes').toBe(0);

			// State should not be Queued
			expect(localExecutionManager.getExecutionState('test-options'), 'Cell should not be in Queued state after execution').not.toBe(CellExecutionState.Queued);
		});
	});

	describe('Cell Options as Execution Metadata', () => {
		// Helper that runs a cell with the given chunk options and returns the
		// executionMetadata argument the kernel session received. Optionally
		// passes external per-range metadata to executeInlineCells -- the same
		// channel the Quarto extension uses to inject viewport sizing.
		async function runCellAndCaptureMetadata(
			documentLines: string[],
			cellRange: Range,
			externalMetadata?: Record<string, unknown>[],
		) {
			const documentUri = URI.file('/test-cell-metadata.qmd');
			const cell: QuartoCodeCell = {
				id: 'cell-metadata',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: documentLines.length,
				codeStartLine: 2,
				codeEndLine: documentLines.length - 1,
				label: undefined,
				options: '',
				contentHash: 'metadata123',
			};
			const mockModel = new MockQuartoDocumentModel([cell], documentLines);
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			const executeSpy = vi.spyOn(mockSession, 'execute');

			const executionPromise = executionManager.executeInlineCells(documentUri, [cellRange], undefined, externalMetadata);
			const executionId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			await executionPromise;

			expect(executeSpy).toHaveBeenCalledOnce();
			// session.execute(code, id, mode, errorBehavior, _attribution, executionMetadata)
			return (executeSpy.mock.calls[0] as unknown[])[5] as Record<string, unknown> | undefined;
		}

		it('passes fig-width and fig-height from chunk options to session.execute', async () => {
			const metadata = await runCellAndCaptureMetadata(
				[
					'```{python}',          // 1: fence
					'#| fig-width: 4',      // 2: option
					'#| fig-height: 3',     // 3: option
					'plot()',               // 4: code
					'```',                  // 5: fence
				],
				new Range(2, 1, 4, 100)
			);

			expect(metadata).toBeDefined();
			expect(metadata!['fig-width']).toBe(4);
			expect(metadata!['fig-height']).toBe(3);
		});

		it('passes a non-execution option like label as metadata', async () => {
			const metadata = await runCellAndCaptureMetadata(
				[
					'```{python}',
					'#| label: my-cell',
					'x = 1',
					'```',
				],
				new Range(2, 1, 3, 100)
			);

			expect(metadata).toBeDefined();
			expect(metadata!['label']).toBe('my-cell');
		});

		it('does not include execution-control options (eval, error) in metadata', async () => {
			// `eval` and `error` are EXECUTION_OPTION_KEYS handled separately;
			// they should not leak into the metadata payload sent to the kernel.
			const metadata = await runCellAndCaptureMetadata(
				[
					'```{python}',
					'#| eval: true',
					'#| error: false',
					'#| fig-width: 5',
					'x = 1',
					'```',
				],
				new Range(2, 1, 5, 100)
			);

			expect(metadata).toBeDefined();
			expect(metadata!['fig-width']).toBe(5);
			expect(metadata!['eval']).toBeUndefined();
			expect(metadata!['error']).toBeUndefined();
		});

		it('passes undefined when there are no chunk options and no layout metadata', async () => {
			const metadata = await runCellAndCaptureMetadata(
				[
					'```{python}',
					'x = 1',
					'```',
				],
				new Range(2, 1, 2, 100)
			);

			// With no cell options and no editor (so no layoutMetadata),
			// session.execute should receive undefined for executionMetadata.
			expect(metadata).toBeUndefined();
		});

		it('cell options take precedence over external metadata on key conflicts', async () => {
			// Both cell and external set fig-width; cell should win.
			// External-only keys flow through to the kernel.
			const metadata = await runCellAndCaptureMetadata(
				[
					'```{python}',
					'#| fig-width: 4',
					'plot()',
					'```',
				],
				new Range(2, 1, 3, 100),
				[{ 'fig-width': 99, 'output_pixel_ratio': 2 }],
			);

			expect(metadata).toBeDefined();
			expect(metadata!['fig-width'], 'cell value should win').toBe(4);
			expect(metadata!['output_pixel_ratio'], 'external-only key should pass through').toBe(2);
		});
	});

	describe('Parameters', () => {
		const documentUri = URI.file('/parameters.qmd');

		/**
		 * Use a document with the given primary language, made of the given
		 * front matter and cells (each the lines of a fenced code block), and
		 * return its cells.
		 */
		function useDocumentIn(primaryLanguage: string, frontMatter: string[], ...blocks: string[][]): QuartoCodeCell[] {
			const lines = frontMatter.length > 0 ? ['---', ...frontMatter, '---', ''] : [];
			const cells = blocks.map((block, index): QuartoCodeCell => {
				const startLine = lines.length + 1;
				lines.push(...block, '');
				return {
					id: `parameters-test-${index}`,
					index,
					language: /^```\{(\w+)/.exec(block[0])![1],
					startLine,
					endLine: startLine + block.length - 1,
					codeStartLine: startLine + 1,
					codeEndLine: startLine + block.length - 2,
					label: undefined,
					options: '',
					contentHash: `parameters-test-${index}`,
				};
			});
			mockDocumentModelService.setMockModel(new MockQuartoDocumentModel(cells, lines, primaryLanguage));
			mockEditorService.textModel = ctx.disposables.add(modelService.createModel(lines.join('\n'), null));
			return cells;
		}

		/**
		 * Runs `run`, finishing each kernel execution, and returns the arguments
		 * of each. `beforeIdle` is called ahead of finishing an execution.
		 */
		async function executionsSent(
			run: () => Promise<void>,
			executions: number,
			beforeIdle?: (executionId: string, index: number) => void
		): Promise<Parameters<TestLanguageRuntimeSession['execute']>[]> {
			const executeSpy = vi.spyOn(mockSession, 'execute');
			const promise = run();
			for (let i = 0; i < executions; i++) {
				const executionId = await mockKernelManager.waitForExecution();
				beforeIdle?.(executionId, i);
				mockSession.receiveStateMessage({ parent_id: executionId, state: RuntimeOnlineState.Idle });
				mockSession.setRuntimeState(RuntimeState.Ready);
			}
			await promise;
			const sent = [...executeSpy.mock.calls];
			executeSpy.mockRestore();
			return sent;
		}

		/** Runs `run`, finishing each kernel execution, and returns the code that was sent. */
		async function codeSent(run: () => Promise<void>, executions: number): Promise<string[]> {
			return (await executionsSent(run, executions)).map(([code]) => code);
		}

		it('does not run a cell tagged parameters ahead of other cells', async () => {
			const [, use] = useDocumentIn(
				'python',
				['jupyter: python3'],
				['```{python}', '#| tags: [parameters]', 'alpha = 0.1', '```'],
				['```{python}', 'print(alpha)', '```']
			);

			expect(await codeSent(() => executionManager.executeCell(documentUri, use), 1))
				.toEqual(['print(alpha)']);
		});

		describe('in the front matter of a knitr document', () => {
			const kFrontMatter = ['title: Report', 'params:', '  alpha: 0.1', '  day: !expr Sys.Date()', 'engine: knitr'];
			const kParamsCode = 'if (requireNamespace("knitr", quietly = TRUE)) ' +
				'params <- lapply(knitr::knit_params(c("---", "params:", "  alpha: 0.1", "  day: !expr Sys.Date()", "---")), function(param) param$value) ' +
				'else message("Install the knitr package to load this document\'s params.")';
			const kUseR = ['```{r}', 'print(params$alpha)', '```'];
			const kOtherR = ['```{r}', 'y <- 2', '```'];

			it('loads the params before a cell, once', async () => {
				const [use, other] = useDocumentIn('r', kFrontMatter, kUseR, kOtherR);

				expect(await codeSent(() => executionManager.executeCell(documentUri, use), 2))
					.toEqual([kParamsCode, 'print(params$alpha)']);
				expect(await codeSent(() => executionManager.executeCell(documentUri, other), 1))
					.toEqual(['y <- 2']);
			});

			it('loads them before code that is run inline, once', async () => {
				const [use] = useDocumentIn('r', kFrontMatter, kUseR);
				const useRange = new Range(use.codeStartLine, 1, use.codeEndLine, 20);

				expect(await codeSent(() => executionManager.executeInlineCells(documentUri, [useRange]), 2))
					.toEqual([kParamsCode, 'print(params$alpha)']);
				expect(await codeSent(() => executionManager.executeInlineCells(documentUri, [useRange]), 1))
					.toEqual(['print(params$alpha)']);
			});

			it('loads them out of sight, in no cell', async () => {
				const [use] = useDocumentIn('r', kFrontMatter, kUseR);
				const states: CellExecutionState[] = [];
				ctx.disposables.add(executionManager.onDidChangeExecutionState(e => states.push(e.execution.state)));

				const sent = await executionsSent(() => executionManager.executeCell(documentUri, use), 2);

				expect(sent.map(([, , mode]) => mode))
					.toEqual([RuntimeCodeExecutionMode.Transient, RuntimeCodeExecutionMode.Interactive]);
				expect(states.filter(state => state === CellExecutionState.Running)).toHaveLength(1);
			});

			it('loads them once for cells that are queued together', async () => {
				const [use, other] = useDocumentIn('r', kFrontMatter, kUseR, kOtherR);

				const sent = await codeSent(async () => {
					await Promise.all([
						executionManager.executeCell(documentUri, use),
						executionManager.executeCell(documentUri, other),
					]);
				}, 3);

				expect(sent).toEqual([kParamsCode, 'print(params$alpha)', 'y <- 2']);
			});

			it('loads them again once the front matter is edited', async () => {
				let [use] = useDocumentIn('r', kFrontMatter, kUseR);
				await codeSent(() => executionManager.executeCell(documentUri, use), 2);

				[use] = useDocumentIn('r', ['params:', '  alpha: 0.5', 'engine: knitr'], kUseR);

				const sent = await codeSent(() => executionManager.executeCell(documentUri, use), 2);
				expect(sent[0]).toContain('"  alpha: 0.5"');
			});

			it('does not load them again when other front matter is edited', async () => {
				let [use] = useDocumentIn('r', kFrontMatter, kUseR);
				await codeSent(() => executionManager.executeCell(documentUri, use), 2);

				[use] = useDocumentIn('r', ['title: Another', ...kFrontMatter.slice(1)], kUseR);

				expect(await codeSent(() => executionManager.executeCell(documentUri, use), 1))
					.toEqual(['print(params$alpha)']);
			});

			it('loads them again once the kernel has restarted', async () => {
				const [use] = useDocumentIn('r', kFrontMatter, kUseR);
				await codeSent(() => executionManager.executeCell(documentUri, use), 2);

				mockSession.setRuntimeState(RuntimeState.Restarting);
				mockSession.setRuntimeState(RuntimeState.Ready);

				expect(await codeSent(() => executionManager.executeCell(documentUri, use), 2))
					.toEqual([kParamsCode, 'print(params$alpha)']);
			});

			it('does not load them again after they fail to load, and still runs the cell', async () => {
				const [use] = useDocumentIn('r', kFrontMatter, kUseR);

				const sent = await executionsSent(() => executionManager.executeCell(documentUri, use), 2, (executionId, index) => {
					if (index === 0) {
						mockSession.receiveErrorMessage({ parent_id: executionId, name: 'Error', message: 'object not found', traceback: [] });
					}
				});

				expect(sent.map(([code]) => code)).toEqual([kParamsCode, 'print(params$alpha)']);
				expect(await codeSent(() => executionManager.executeCell(documentUri, use), 1))
					.toEqual(['print(params$alpha)']);
			});

			it('leaves a document without params alone', async () => {
				const [use] = useDocumentIn('r', ['title: Report', 'engine: knitr'], kUseR);

				expect(await codeSent(() => executionManager.executeCell(documentUri, use), 1))
					.toEqual(['print(params$alpha)']);
			});

			it('leaves a Jupyter document alone', async () => {
				const [use] = useDocumentIn('r', ['params:', '  alpha: 0.1', 'jupyter: ir'], kUseR);

				expect(await codeSent(() => executionManager.executeCell(documentUri, use), 1))
					.toEqual(['print(params$alpha)']);
			});

			it('does nothing when the setting is off', async () => {
				await configurationService.setUserConfiguration(QUARTO_AUTO_LOAD_PARAMETERS_KEY, false);
				const [use] = useDocumentIn('r', kFrontMatter, kUseR);

				expect(await codeSent(() => executionManager.executeCell(documentUri, use), 1))
					.toEqual(['print(params$alpha)']);
			});
		});
	});

	describe('Editor Pinning', () => {
		it('pins the document tab when a cell is executed (#14736)', async () => {
			const documentUri = URI.file('/test-pin-cell.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-pin-cell',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 4,
				codeStartLine: 2,
				codeEndLine: 3,
				label: undefined,
				options: '',
				contentHash: 'pin-cell',
			};

			const executionPromise = executionManager.executeCell(documentUri, cell);
			const executionId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			await executionPromise;

			expect(mockEditorGroupsService.pinnedEditors.length).toBe(1);
		});

		it('pins the document tab when inline cells are executed (#14736)', async () => {
			const documentUri = URI.file('/test-pin-inline.qmd');
			const cell: QuartoCodeCell = {
				id: 'test-pin-inline',
				index: 0,
				language: 'python',
				startLine: 1,
				endLine: 3,
				codeStartLine: 2,
				codeEndLine: 2,
				label: undefined,
				options: '',
				contentHash: 'pin-inline',
			};
			const documentLines = ['```{python}', 'x = 1', '```'];
			const mockModel = new MockQuartoDocumentModel([cell], documentLines);
			mockDocumentModelService.setMockModel(mockModel);
			mockEditorService.getValueInRangeCallback = (range: unknown) => {
				const r = range as { startLineNumber: number; endLineNumber: number };
				return documentLines.slice(r.startLineNumber - 1, r.endLineNumber).join('\n');
			};

			const executionPromise = executionManager.executeInlineCells(documentUri, [new Range(2, 1, 2, 100)]);
			const executionId = await mockKernelManager.waitForExecution();
			mockSession.receiveStateMessage({
				parent_id: executionId,
				state: RuntimeOnlineState.Idle,
			});
			await executionPromise;

			expect(mockEditorGroupsService.pinnedEditors.length).toBe(1);
		});
	});
});

// Mock implementations
//
// These mocks are Quarto-specific and don't have shared test counterparts.
// For shared test services, we use existing infrastructure:
// - TestLanguageRuntimeSession (from runtimeSession/test)
// - TestPositronConsoleService (from positronConsole/test)

/**
 * Mock kernel manager that returns the TestLanguageRuntimeSession directly.
 *
 * Uses the session's built-in onDidExecute event to capture execution IDs,
 * rather than wrapping the session with a fragile object spread.
 */
class MockKernelManager extends Disposable {
	lastExecutionId?: string;
	private _executionResolve?: (id: string) => void;

	constructor(private readonly _session: TestLanguageRuntimeSession) {
		super();
		// Listen for executions via the session's built-in test event
		this._register(_session.onDidExecute(id => {
			const executionResolve = this._executionResolve;
			if (executionResolve) {
				this.lastExecutionId = undefined;
				executionResolve(id);
			} else {
				this.lastExecutionId = id;
			}
		}));
	}

	/**
	 * Wait for the next execution to start. Returns the execution ID.
	 */
	waitForExecution(timeoutMs = 5000): Promise<string> {
		if (this.lastExecutionId) {
			const id = this.lastExecutionId;
			this.lastExecutionId = undefined;
			return Promise.resolve(id);
		}
		return new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => {
				this._executionResolve = undefined;
				reject(new Error('Timed out waiting for execution'));
			}, timeoutMs);
			this._executionResolve = (id: string) => {
				clearTimeout(timer);
				this._executionResolve = undefined;
				resolve(id);
			};
		});
	}

	async ensureKernelForDocument(_documentUri: URI, _token?: CancellationToken): Promise<ILanguageRuntimeSession | undefined> {
		// Return the real TestLanguageRuntimeSession directly.
		// Its execute() method will fire onDidExecute with the execution ID.
		return this._session;
	}

	interruptKernelForDocument(_documentUri: URI): void {
		// No-op
	}
}

function asKernelManager(mock: MockKernelManager): IQuartoKernelManager {
	return stubInterface<IQuartoKernelManager>({
		ensureKernelForDocument: mock.ensureKernelForDocument.bind(mock),
		interruptKernelForDocument: mock.interruptKernelForDocument.bind(mock),
	});
}

class RecordingConsoleService extends TestPositronConsoleService {
	lastErrorBehavior: RuntimeErrorBehavior | undefined;
	lastExecutionId: string | undefined;
	private _executionResolve?: (id: string) => void;

	override async executeCode(...args: Parameters<TestPositronConsoleService['executeCode']>): Promise<string> {
		this.lastErrorBehavior = args[7];
		this.lastExecutionId = args[8];
		if (this.lastExecutionId) {
			this._executionResolve?.(this.lastExecutionId);
		}
		return super.executeCode(...args);
	}

	waitForExecution(timeoutMs = 5000): Promise<string> {
		if (this.lastExecutionId) {
			return Promise.resolve(this.lastExecutionId);
		}
		return new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => {
				this._executionResolve = undefined;
				reject(new Error('Timed out waiting for console execution'));
			}, timeoutMs);
			this._executionResolve = (id: string) => {
				clearTimeout(timer);
				this._executionResolve = undefined;
				resolve(id);
			};
		});
	}
}

class MockDocumentModelService {
	private _mockModel: MockQuartoDocumentModel | undefined;

	setMockModel(model: MockQuartoDocumentModel): void {
		this._mockModel = model;
	}

	getModel(_textModel: unknown): unknown {
		if (this._mockModel) {
			return this._mockModel;
		}
		// Default mock that returns cell unchanged (for tests that don't need line tracking)
		return {
			primaryLanguage: 'python',
			cells: [] as QuartoCodeCell[],
			synchronize(): void { },
			getCellById(id: string): QuartoCodeCell | undefined {
				return {
					id,
					index: 0,
					language: 'python',
					startLine: 1,
					endLine: 4,
					codeStartLine: 2,
					codeEndLine: 3,
					label: undefined,
					options: '',
					contentHash: 'test',
				};
			}
		};
	}
}

function asDocumentModelService(mock: MockDocumentModelService): IQuartoDocumentModelService {
	return stubInterface<IQuartoDocumentModelService>({
		// Cast: the mock's getModel returns a structurally-compatible model
		// but isn't typed as the full QuartoDocumentModel because we don't
		// want to depend on its concrete type in the mock layer.
		getModel: mock.getModel.bind(mock) as IQuartoDocumentModelService['getModel'],
	});
}

/**
 * Mock Quarto document model that allows simulating document edits
 * by updating cell line numbers.
 */
class MockQuartoDocumentModel {
	private _cells: Map<string, QuartoCodeCell> = new Map();
	private _documentLines: string[] = [];
	readonly primaryLanguage: string;
	knitrEngine: boolean | undefined = undefined;

	get cells(): QuartoCodeCell[] {
		return Array.from(this._cells.values());
	}

	constructor(cells: QuartoCodeCell[], documentLines: string[], primaryLanguage = 'python') {
		this.primaryLanguage = primaryLanguage;
		for (const cell of cells) {
			this._cells.set(cell.id, cell);
		}
		this._documentLines = documentLines;
	}

	/** Cells a pending re-parse will find, which `synchronize` puts in place. */
	pendingCells: QuartoCodeCell[] | undefined;

	synchronize(): void {
		if (this.pendingCells) {
			this._cells = new Map(this.pendingCells.map(cell => [cell.id, cell]));
			this.pendingCells = undefined;
		}
	}

	getCellById(id: string): QuartoCodeCell | undefined {
		return this._cells.get(id);
	}

	getCellCode(cell: QuartoCodeCell): string {
		const lines: string[] = [];
		for (let i = cell.codeStartLine; i <= cell.codeEndLine; i++) {
			// documentLines is 0-indexed, cell lines are 1-indexed
			if (i - 1 >= 0 && i - 1 < this._documentLines.length) {
				lines.push(this._documentLines[i - 1]);
			}
		}
		return lines.join('\n');
	}
}

class MockEditorService {
	getValueInRangeCallback?: (range: unknown) => string;
	/** A real text model to resolve instead of the stub, when set. */
	textModel?: ITextModel;

	findEditors(_resource: unknown): unknown[] {
		const self = this;
		return [{
			groupId: MOCK_EDITOR_GROUP_ID,
			editor: {
				resolve: async () => ({
					textEditorModel: self.textModel ?? {
						getValue: () => 'test code',
						getLineContent: (_line: number) => 'test code',
						getLineMaxColumn: (_line: number) => 100,
						validateRange: (range: unknown) => range,
						getValueInRange: (range: unknown) => {
							if (self.getValueInRangeCallback) {
								return self.getValueInRangeCallback(range);
							}
							return 'test code';
						},
					}
				})
			}
		}];
	}
}

function asEditorService(mock: MockEditorService): IEditorService {
	return stubInterface<IEditorService>({
		// Cast: findEditors has overloaded signatures that we can't easily
		// model in the mock; we narrow at the boundary.
		findEditors: mock.findEditors.bind(mock) as IEditorService['findEditors'],
		// activeTextEditorControl is a getter, not a method -- production
		// reads it to derive layout metadata when an editor is active. The
		// existing tests don't activate an editor, so undefined is correct.
		activeTextEditorControl: undefined,
	});
}

/** Group id reported by MockEditorService.findEditors, resolved by MockEditorGroupsService.getGroup. */
const MOCK_EDITOR_GROUP_ID = 1;

/**
 * Mock editor groups service that records every editor pinned via its group's
 * pinEditor. Lets tests assert that running a cell pins the document's tab.
 */
class MockEditorGroupsService {
	readonly pinnedEditors: unknown[] = [];

	private readonly _group = {
		pinEditor: (editor: unknown) => {
			this.pinnedEditors.push(editor);
		},
	};

	getGroup(groupId: number): unknown {
		return groupId === MOCK_EDITOR_GROUP_ID ? this._group : undefined;
	}
}

function asEditorGroupsService(mock: MockEditorGroupsService): IEditorGroupsService {
	return stubInterface<IEditorGroupsService>({
		// Cast: the mock's group only implements pinEditor, which is all the
		// execution manager calls; we narrow at the boundary.
		getGroup: mock.getGroup.bind(mock) as IEditorGroupsService['getGroup'],
	});
}

class MockEphemeralStateService {
	async setItem(_key: string, _value: unknown): Promise<void> {
		// No-op: production calls setItem for queue persistence; tests don't read it back.
	}
}

function asEphemeralStateService(mock: MockEphemeralStateService): IEphemeralStateService {
	return stubInterface<IEphemeralStateService>({
		setItem: mock.setItem.bind(mock),
	});
}

class MockWorkspaceContextService {
	getWorkspace(): unknown {
		return { id: 'test-workspace' };
	}
}

function asWorkspaceContextService(mock: MockWorkspaceContextService): IWorkspaceContextService {
	return stubInterface<IWorkspaceContextService>({
		getWorkspace: mock.getWorkspace.bind(mock) as IWorkspaceContextService['getWorkspace'],
	});
}

class MockRuntimeSessionService extends Disposable {
	private readonly _consoleSessions = new Map<string, ILanguageRuntimeSession>();
	readonly willStartSession = this._register(new Emitter<IRuntimeSessionWillStartEvent>());

	getSession(_sessionId: string): ILanguageRuntimeSession | undefined {
		return undefined;
	}

	getConsoleSessionForLanguage(languageId: string): ILanguageRuntimeSession | undefined {
		return this._consoleSessions.get(languageId);
	}

	setConsoleSessionForLanguage(languageId: string, session: ILanguageRuntimeSession): void {
		this._consoleSessions.set(languageId, session);
	}
}

function asRuntimeSessionService(mock: MockRuntimeSessionService): IRuntimeSessionService {
	return stubInterface<IRuntimeSessionService>({
		getConsoleSessionForLanguage: mock.getConsoleSessionForLanguage.bind(mock),
		// Production subscribes to onDidStartRuntime but never fires it from
		// the test side; Event.None is the documented no-op event.
		onDidStartRuntime: Event.None,
		activeSessions: [],
		onWillStartSession: mock.willStartSession.event,
		onDidDeleteRuntimeSession: Event.None,
	});
}

class MockTerminalService {
	async getActiveOrCreateInstance() {
		return undefined;
	}
}

function asTerminalService(mock: MockTerminalService): ITerminalService {
	return stubInterface<ITerminalService>({
		// Cast: the mock's return type is loose; production expects an
		// ITerminalInstance. None of the cell-metadata tests hit shell
		// languages, so this branch is never exercised in this file.
		getActiveOrCreateInstance: mock.getActiveOrCreateInstance.bind(mock) as unknown as ITerminalService['getActiveOrCreateInstance'],
	});
}

function asConsoleService(mock: RecordingConsoleService): IPositronConsoleService {
	// RecordingConsoleService extends TestPositronConsoleService which already
	// implements the full IPositronConsoleService interface; no adapter needed.
	return mock;
}
