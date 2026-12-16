/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionService, RuntimeStartMode, SessionStartReasonId } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { AGENT_SESSIONS_ENABLED_KEY, AI_ENABLED_KEY } from '../../../positronAssistant/common/positronAIConfiguration.js';
import { agentSessionsAvailable, NewSessionFolder, NewSessionForm } from '../../browser/newSessionForm.js';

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

	function renderForm(options: { folderKey?: string; agentAvailable?: boolean; folders?: NewSessionFolder[] } = {}) {
		return rtl.render(
			<NewSessionForm
				agentAvailable={options.agentAvailable ?? false}
				anchorElement={document.createElement('div')}
				folderKey={options.folderKey}
				folders={options.folders ?? FOLDERS}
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

	it('agent sessions are available only while AI features and agent sessions are both on', async () => {
		const configuration = new TestConfigurationService();
		const results: boolean[] = [];
		for (const [ai, agents] of [[true, true], [true, false], [false, true]]) {
			await configuration.setUserConfiguration(AI_ENABLED_KEY, ai);
			await configuration.setUserConfiguration(AGENT_SESSIONS_ENABLED_KEY, agents);
			results.push(agentSessionsAvailable(configuration));
		}

		expect(results).toEqual([true, false, false]);
	});
});
