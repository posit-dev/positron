/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService, IVisibleEditorsChangeEvent } from '../../../../services/editor/common/editorService.js';
import { LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { AUTO_SUSPEND_CONSOLE_SETTING, AUTO_SUSPEND_NOTEBOOK_SETTING, ILanguageRuntimeSession, ILanguageRuntimeSessionStateEvent, IRuntimeSessionMetadata, IRuntimeSessionService, SUSPEND_ENABLED_SETTING } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { AutoSuspendContribution } from '../../browser/autoSuspend.js';

const NOTEBOOK_URI = URI.file('/project/analysis.ipynb');

describe('AutoSuspendContribution', () => {
	const disposables = ensureNoLeakedDisposables();
	let stateEmitter: Emitter<ILanguageRuntimeSessionStateEvent>;
	let foregroundEmitter: Emitter<ILanguageRuntimeSession | undefined>;
	let editorsEmitter: Emitter<IVisibleEditorsChangeEvent>;
	let sessions: ILanguageRuntimeSession[];
	let foreground: ILanguageRuntimeSession | undefined;
	let visibleEditors: EditorInput[];
	let suspendSession: ReturnType<typeof vi.fn<IRuntimeSessionService['suspendSession']>>;
	let config: TestConfigurationService;

	function makeSession(sessionId: string, mode: LanguageRuntimeSessionMode, state = RuntimeState.Idle) {
		const metadata = stubInterface<IRuntimeSessionMetadata>({
			sessionMode: mode,
			notebookUri: mode === LanguageRuntimeSessionMode.Notebook ? NOTEBOOK_URI : undefined,
		});
		return stubInterface<ILanguageRuntimeSession>({
			sessionId,
			metadata,
			getRuntimeState: () => state,
			suspend: vi.fn(),
		});
	}

	function start() {
		disposables.add(new AutoSuspendContribution(
			stubInterface<IRuntimeSessionService>({
				onDidChangeRuntimeState: stateEmitter.event,
				onDidChangeForegroundSession: foregroundEmitter.event,
				onDidUpdateNotebookSessionUri: new Emitter<never>().event,
				get activeSessions() { return sessions; },
				get foregroundSession() { return foreground; },
				suspendSession,
			}),
			stubInterface<IEditorService>({
				onDidVisibleEditorsChange: editorsEmitter.event,
				get visibleEditors() { return visibleEditors; },
			}),
			config,
			new NullLogService(),
		));
	}

	beforeEach(() => {
		vi.useFakeTimers();
		stateEmitter = disposables.add(new Emitter());
		foregroundEmitter = disposables.add(new Emitter());
		editorsEmitter = disposables.add(new Emitter());
		sessions = [];
		foreground = undefined;
		visibleEditors = [];
		suspendSession = vi.fn<IRuntimeSessionService['suspendSession']>(async () => { });
		config = new TestConfigurationService({
			[SUSPEND_ENABLED_SETTING]: true,
			[AUTO_SUSPEND_CONSOLE_SETTING]: 60,
			[AUTO_SUSPEND_NOTEBOOK_SETTING]: 120,
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('suspends an idle background console after its timeout, without forcing', () => {
		sessions = [makeSession('console', LanguageRuntimeSessionMode.Console)];
		start();
		vi.advanceTimersByTime(59_999);
		expect(suspendSession).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(suspendSession).toHaveBeenCalledWith('console', false);
	});

	it('does not suspend the foreground console or a busy one', () => {
		const fg = makeSession('fg', LanguageRuntimeSessionMode.Console);
		sessions = [fg, makeSession('busy', LanguageRuntimeSessionMode.Console, RuntimeState.Busy)];
		foreground = fg;
		start();
		vi.advanceTimersByTime(600_000);
		expect(suspendSession).not.toHaveBeenCalled();
	});

	it('does not suspend consoles when the timeout is 0', () => {
		config.setUserConfiguration(AUTO_SUSPEND_CONSOLE_SETTING, 0);
		sessions = [makeSession('console', LanguageRuntimeSessionMode.Console)];
		start();
		vi.advanceTimersByTime(600_000);
		expect(suspendSession).not.toHaveBeenCalled();
	});

	it('restarts the wait when a session comes back to the foreground', () => {
		const console = makeSession('console', LanguageRuntimeSessionMode.Console);
		sessions = [console];
		start();
		vi.advanceTimersByTime(50_000);
		foreground = console;
		foregroundEmitter.fire(console);
		foreground = undefined;
		foregroundEmitter.fire(undefined);
		vi.advanceTimersByTime(50_000);
		expect(suspendSession).not.toHaveBeenCalled();
		vi.advanceTimersByTime(10_000);
		expect(suspendSession).toHaveBeenCalledOnce();
	});

	it('suspends a notebook only while it is not showing in an editor', () => {
		sessions = [makeSession('notebook', LanguageRuntimeSessionMode.Notebook)];
		visibleEditors = [stubInterface<EditorInput>({ resource: NOTEBOOK_URI })];
		start();
		vi.advanceTimersByTime(600_000);
		expect(suspendSession).not.toHaveBeenCalled();

		visibleEditors = [];
		editorsEmitter.fire({ isExplicit: true });
		vi.advanceTimersByTime(120_000);
		expect(suspendSession).toHaveBeenCalledWith('notebook', false);
	});
});
