/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionService, RuntimeStartMode, SessionStartReasonId } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { AGENT_SESSIONS_ENABLED_KEY, AI_ENABLED_KEY } from '../../../positronAssistant/common/positronAIConfiguration.js';
import { NewSessionFolder, NewSessionForm } from '../../browser/newSessionForm.js';
import { NewSessionNotebookActions, NewSessionNotebooks } from '../../browser/newSessionNotebook.js';

const PYTHON = stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'python-1', runtimeName: 'Python 3.12' });
const R = stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'r-1', runtimeName: 'R 4.4' });

const FOLDERS: NewSessionFolder[] = [
	{ key: 'file:///work/a', name: 'a', path: '/work/a' },
	{ key: 'file:///work/b', name: 'b', path: '/work/b' },
];

describe('New Session form', () => {
	let runtimes: ILanguageRuntimeMetadata[];
	const startNewRuntimeSession = vi.fn(async () => 'new-session');
	const executeCommand = vi.fn(async () => undefined);
	const notifyError = vi.fn();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(ICommandService, { executeCommand })
		.stub(INotificationService, { error: notifyError })
		.stub(ILanguageRuntimeService, { get registeredRuntimes() { return runtimes; } })
		.stub(IRuntimeSessionService, { foregroundSession: undefined, startNewRuntimeSession })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	const renderer = stubInterface<PositronModalReactRenderer>({
		onKeyDown: Event.None,
		onMouseDown: Event.None,
		onResize: Event.None,
		setBoundsProvider: vi.fn(),
		dispose: vi.fn(),
	});

	beforeEach(() => {
		runtimes = [PYTHON, R];
		vi.clearAllMocks();
	});

	/** Turns AI features and agent sessions on or off, and tells listeners. */
	function setAgentSettings(ai: boolean, agents: boolean) {
		const configuration = ctx.get(IConfigurationService) as TestConfigurationService;
		configuration.setUserConfiguration(AI_ENABLED_KEY, ai);
		configuration.setUserConfiguration(AGENT_SESSIONS_ENABLED_KEY, agents);
		configuration.onDidChangeConfigurationEmitter.fire(stubInterface<IConfigurationChangeEvent>({
			affectsConfiguration: (key: string) => key === AI_ENABLED_KEY || key === AGENT_SESSIONS_ENABLED_KEY,
		}));
	}

	function renderForm(options: { folderKey?: string; agentAvailable?: boolean; folders?: NewSessionFolder[]; notebookActions?: NewSessionNotebookActions } = {}) {
		setAgentSettings(options.agentAvailable ?? false, options.agentAvailable ?? false);
		return rtl.render(
			<NewSessionForm
				anchorElement={document.createElement('div')}
				folderKey={options.folderKey}
				folders={options.folders ?? FOLDERS}
				notebookActions={options.notebookActions}
				renderer={renderer}
			/>
		);
	}

	it('starts a new console with the first interpreter in the folder whose row opened it, then closes and focuses the Console', async () => {
		renderForm({ folderKey: 'file:///work/b' });

		await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

		expect({
			starts: startNewRuntimeSession.mock.calls,
			closed: vi.mocked(renderer.dispose).mock.calls.length,
			commands: executeCommand.mock.calls,
		}).toEqual({
			starts: [['python-1', 'Python 3.12', LanguageRuntimeSessionMode.Console, undefined, { id: SessionStartReasonId.UserSelectedRuntime }, RuntimeStartMode.Starting, true, { userSelected: true, owner: 'user', workingDirectory: '/work/b', requireNewSession: true }]],
			closed: 1,
			commands: [['workbench.panel.positronConsole.focus']],
		});
	});

	it('offers Agent only when agent sessions are available, and starts an agent-owned session', async () => {
		const first = renderForm({ agentAvailable: false });
		const withoutAgent = screen.getAllByRole('radio').map(radio => radio.getAttribute('value'));
		first.unmount();
		renderForm({ agentAvailable: true });

		await userEvent.click(screen.getByRole('radio', { name: 'Agent' }));
		await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

		expect({
			withoutAgent,
			owner: (startNewRuntimeSession.mock.calls[0] as unknown[])[7],
			reason: (startNewRuntimeSession.mock.calls[0] as unknown[])[4],
		}).toEqual({
			withoutAgent: ['positron-new-session-kind-console'],
			owner: { userSelected: true, owner: 'agent', workingDirectory: '/work/a', requireNewSession: true },
			reason: { id: SessionStartReasonId.UserStartedAgentSession },
		});
	});

	it('a failed start shows the error and keeps the form open', async () => {
		startNewRuntimeSession.mockRejectedValueOnce(new Error('Kernel did not start'));
		renderForm();

		await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

		expect({
			alert: (await screen.findByRole('alert')).textContent,
			closed: vi.mocked(renderer.dispose).mock.calls.length,
		}).toEqual({ alert: 'The session did not start: Kernel did not start', closed: 0 });
	});

	it('a start that fails after the form closed shows the error as a notification', async () => {
		let fail: (error: Error) => void = () => { };
		startNewRuntimeSession.mockImplementationOnce(() => new Promise<string>((_, reject) => { fail = reject; }));
		const form = renderForm();
		await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

		form.unmount();
		fail(new Error('Kernel did not start'));
		await vi.waitFor(() => expect(notifyError).toHaveBeenCalled());

		expect({ notifications: notifyError.mock.calls, closed: vi.mocked(renderer.dispose).mock.calls.length }).toEqual({
			notifications: [['The session did not start: Kernel did not start']],
			closed: 0,
		});
	});

	it('with no interpreters, says so and does not start', async () => {
		runtimes = [];
		renderForm();

		await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

		expect({ empty: screen.getByText('No interpreters found').textContent, starts: startNewRuntimeSession.mock.calls.length }).toEqual({ empty: 'No interpreters found', starts: 0 });
	});

	it('with no folder open, leaves out Start In', () => {
		renderForm({ folders: [] });

		expect(screen.queryByText('Start In')).not.toBeInTheDocument();
	});

	it('focuses the Console choice when it opens', () => {
		renderForm();

		expect(screen.getByRole('radio', { name: 'Console' })).toHaveFocus();
	});

	it('offers Agent only while AI features and agent sessions are both on', () => {
		const offered: boolean[] = [];
		for (const [ai, agents] of [[true, true], [true, false], [false, true]]) {
			const form = renderForm();
			act(() => setAgentSettings(ai, agents));
			offered.push(screen.queryByRole('radio', { name: 'Agent' }) !== null);
			form.unmount();
		}

		expect(offered).toEqual([true, false, false]);
	});

	it('drops Agent and goes back to Console when AI features turn off while the form is open', async () => {
		renderForm({ agentAvailable: true });
		await userEvent.click(screen.getByRole('radio', { name: 'Agent' }));

		act(() => setAgentSettings(false, true));
		await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

		expect({
			agentOffered: screen.queryByRole('radio', { name: 'Agent' }) !== null,
			consoleChecked: (screen.queryByRole('radio', { name: 'Console' }) as HTMLInputElement | null)?.checked,
			owner: ((startNewRuntimeSession.mock.calls[0] as unknown[] | undefined)?.[7] as { owner?: string } | undefined)?.owner,
		}).toEqual({ agentOffered: false, consoleChecked: true, owner: 'user' });
	});

	describe('Notebook choice', () => {
		const NOTEBOOK = URI.parse('file:///work/a/reports/q1.ipynb');

		function notebookActions(found: Promise<NewSessionNotebooks>, start: NewSessionNotebookActions['start'] = vi.fn(async () => undefined)) {
			return { find: vi.fn((_folder: URI) => found), start };
		}

		it('is offered only with a folder open', () => {
			const actions = notebookActions(new Promise(() => { }));
			const first = renderForm({ notebookActions: actions, folders: [] });
			const withoutFolder = screen.getAllByRole('radio').map(radio => radio.getAttribute('value'));
			first.unmount();
			renderForm({ notebookActions: actions });

			expect({ withoutFolder, withFolder: screen.getAllByRole('radio').map(radio => radio.getAttribute('value')) }).toEqual({
				withoutFolder: ['positron-new-session-kind-console'],
				withFolder: ['positron-new-session-kind-console', 'positron-new-session-kind-notebook'],
			});
		});

		it('lists the notebooks in the folder by their path in it, and opens the first with the interpreter', async () => {
			const start = vi.fn(async (_runtimeId: string, _notebook: URI, closeForm: () => void) => { closeForm(); });
			const actions = notebookActions(Promise.resolve({ notebooks: [NOTEBOOK], limitHit: false }), start);
			renderForm({ notebookActions: actions });

			await userEvent.click(screen.getByRole('radio', { name: 'Notebook' }));
			const listed = (await screen.findByText('reports/q1.ipynb')).textContent;
			await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

			expect({
				searched: actions.find.mock.calls.map(([folder]) => folder.toString()),
				listed,
				starts: start.mock.calls.map(([runtimeId, notebook]) => [runtimeId, notebook.toString()]),
				closed: vi.mocked(renderer.dispose).mock.calls.length,
				commands: executeCommand.mock.calls,
			}).toEqual({
				searched: ['file:///work/a'],
				listed: 'reports/q1.ipynb',
				starts: [['python-1', NOTEBOOK.toString()]],
				closed: 1,
				commands: [],
			});
		});

		it('says it is looking, then that there are none, and cannot start until a notebook is found', async () => {
			let finish: (found: NewSessionNotebooks) => void = () => { };
			const actions = notebookActions(new Promise(resolve => { finish = resolve; }));
			renderForm({ notebookActions: actions });

			await userEvent.click(screen.getByRole('radio', { name: 'Notebook' }));
			const looking = screen.getByRole('status').textContent;
			finish({ notebooks: [], limitHit: false });
			const none = (await screen.findByText('No notebooks in this folder')).textContent;
			await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

			expect({ looking, none, starts: vi.mocked(actions.start).mock.calls.length }).toEqual({
				looking: 'Looking for notebooks...',
				none: 'No notebooks in this folder',
				starts: 0,
			});
		});

		it('says when the list stops at the limit', async () => {
			renderForm({ notebookActions: notebookActions(Promise.resolve({ notebooks: [NOTEBOOK], limitHit: true })) });

			await userEvent.click(screen.getByRole('radio', { name: 'Notebook' }));

			expect(await screen.findByText(/^Showing the first/)).toHaveTextContent('Showing the first 200 notebooks.');
		});

		it('an error before the form closes shows in the form', async () => {
			const start = vi.fn(async () => { throw new Error('Notebook sessions cannot start until the workspace is trusted.'); });
			renderForm({ notebookActions: notebookActions(Promise.resolve({ notebooks: [NOTEBOOK], limitHit: false }), start) });

			await userEvent.click(screen.getByRole('radio', { name: 'Notebook' }));
			expect(await screen.findByText('reports/q1.ipynb')).toBeInTheDocument();
			await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

			expect({ alert: (await screen.findByRole('alert')).textContent, closed: vi.mocked(renderer.dispose).mock.calls.length }).toEqual({
				alert: 'The session did not start: Notebook sessions cannot start until the workspace is trusted.',
				closed: 0,
			});
		});

		it('going back to Console starts a console even while no notebook is found', async () => {
			renderForm({ notebookActions: notebookActions(Promise.resolve({ notebooks: [], limitHit: false })) });

			await userEvent.click(screen.getByRole('radio', { name: 'Notebook' }));
			expect(await screen.findByText('No notebooks in this folder')).toBeInTheDocument();
			await userEvent.click(screen.getByRole('radio', { name: 'Console' }));
			await userEvent.click(screen.getByRole('button', { name: 'Start Session' }));

			expect(startNewRuntimeSession.mock.calls.length).toBe(1);
		});
	});
});
