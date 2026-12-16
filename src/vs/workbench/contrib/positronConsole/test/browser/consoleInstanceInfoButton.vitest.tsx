/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, SessionStartReasonId } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { ConsoleInstanceInfoModalPopup } from '../../browser/components/consoleInstanceInfoButton.js';
import { IResourceUsageHistoryService } from '../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { formatCompactMemory } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';

describe('ConsoleInstanceInfoModalPopup', () => {
	const openUserSettings = vi.fn(async () => undefined);
	const openRemoteSettings = vi.fn(async () => undefined);
	const openWorkspaceSettings = vi.fn(async () => undefined);
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IPreferencesService, { openUserSettings, openRemoteSettings, openWorkspaceSettings })
		.stub(IExtensionService, {
			extensions: [
				stubInterface<IExtensionDescription>({
					identifier: new ExtensionIdentifier('positron.positron-python'),
					displayName: 'Python',
				}),
				stubInterface<IExtensionDescription>({
					identifier: new ExtensionIdentifier('posit.shiny'),
					displayName: 'Shiny',
				}),
			],
		})
		// Labels a folder by its path, with its host in a remote window.
		.stub(ILabelService, { getUriLabel: (uri: URI) => uri.authority ? `[${uri.authority}] ${uri.path}` : uri.path })
		.stub(IResourceUsageHistoryService, {
			getHistory: async () => [{ cpu_percent: 1, memory_bytes: 512 * 1024 * 1024, thread_count: 1, sampling_period_ms: 1000, timestamp: 1 }],
		})
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	const renderer = stubInterface<PositronModalReactRenderer>({
		onKeyDown: Event.None,
		onMouseDown: Event.None,
		onResize: Event.None,
		setBoundsProvider: vi.fn(),
		dispose: vi.fn(),
	});

	function renderPopup(detail: string, id?: SessionStartReasonId, extensionId = 'positron.positron-python', notebookUri?: URI, requestingExtensionId?: string) {
		const session = stubInterface<ILanguageRuntimeSession>({
			sessionId: 'python-1',
			metadata: {
				sessionId: 'python-1',
				sessionMode: notebookUri ? LanguageRuntimeSessionMode.Notebook : LanguageRuntimeSessionMode.Console,
				notebookUri,
				createdTimestamp: 0,
				startReason: detail,
				startReasonId: id,
				requestingExtensionId,
				owner: 'user',
			},
			runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({
				runtimeDisplayPath: '/usr/bin/python3',
				runtimeSource: 'System',
				languageName: 'Python',
				languageId: 'python',
				runtimeName: 'Python 3.12.4',
				extensionId: new ExtensionIdentifier(extensionId),
			}),
			dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'Python 3.12' }),
			getRuntimeState: () => RuntimeState.Idle,
			onDidChangeRuntimeState: Event.None,
			listOutputChannels: async () => [],
		});

		rtl.render(
			<ConsoleInstanceInfoModalPopup
				anchorElement={document.createElement('div')}
				renderer={renderer}
				session={session}
			/>
		);
	}

	it('shows the start reason label when the session has one', () => {
		renderPopup('User selected runtime', SessionStartReasonId.UserSelectedRuntime);

		expect(screen.getByTestId('session-start-reason')).toHaveTextContent('Start Reason: You selected this interpreter');
	});

	it('names the extension that provides the session\'s interpreter', () => {
		renderPopup('', SessionStartReasonId.ExtensionRecommendedRuntime);

		expect(screen.getByTestId('session-start-reason')).toHaveTextContent('Start Reason: The Python extension recommended this interpreter for this workspace');
	});

	it('names the session\'s language', () => {
		renderPopup('', SessionStartReasonId.LanguageFileOpened);

		expect(screen.getByTestId('session-start-reason')).toHaveTextContent('Start Reason: A file written in Python was opened');
	});

	it('falls back to the extension ID when the extension is not registered', () => {
		renderPopup('', SessionStartReasonId.ExtensionRecommendedRuntime, 'example.missing');

		expect(screen.getByTestId('session-start-reason')).toHaveTextContent('Start Reason: The example.missing extension recommended this interpreter for this workspace');
	});

	it('names the extension that asked for the session', () => {
		renderPopup('', SessionStartReasonId.ExtensionApiStart, undefined, undefined, 'posit.shiny');

		expect(screen.getByTestId('session-start-reason')).toHaveTextContent('Start Reason: The Shiny extension started this interpreter');
	});

	it('falls back to the requesting extension ID when the extension is not registered', () => {
		renderPopup('', SessionStartReasonId.ExtensionApiStart, undefined, undefined, 'example.missing');

		expect(screen.getByTestId('session-start-reason')).toHaveTextContent('Start Reason: The example.missing extension started this interpreter');
	});

	it('names the session\'s notebook', () => {
		renderPopup('', SessionStartReasonId.NotebookEditorOpened, undefined, URI.file('/work/analysis.ipynb'));

		expect(screen.getByTestId('session-start-reason')).toHaveTextContent('Start Reason: analysis.ipynb was opened');
	});

	async function clickStartupBehaviorLink(value: IConfigurationValue<string>, id = SessionStartReasonId.StartupBehaviorAlways) {
		const inspect = vi.spyOn(ctx.get(IConfigurationService), 'inspect').mockReturnValue(value);
		const user = userEvent.setup();
		renderPopup('', id);

		await user.click(screen.getByRole('link', { name: 'You can change the startup behavior in settings' }));

		expect(inspect).toHaveBeenCalledWith('interpreters.startupBehavior', { overrideIdentifier: 'python' });
		expect(renderer.dispose).toHaveBeenCalled();
		return {
			user: openUserSettings.mock.calls,
			remote: openRemoteSettings.mock.calls,
			workspace: openWorkspaceSettings.mock.calls,
		};
	}

	it('opens the language-specific Startup Behavior setting for its start reason', async () => {
		expect(await clickStartupBehaviorLink({ value: 'auto' })).toEqual({
			user: [[{ query: '@lang:python interpreters.startupBehavior', revealSetting: { key: '[python]' } }]],
			remote: [],
			workspace: [],
		});
	});

	it('opens the Startup Behavior setting for all languages for its start reason', async () => {
		expect(await clickStartupBehaviorLink({ value: 'auto' }, SessionStartReasonId.StartupBehaviorAlwaysAllLanguages)).toEqual({
			user: [[{ query: 'interpreters.startupBehavior', revealSetting: { key: 'interpreters.startupBehavior' } }]],
			remote: [],
			workspace: [],
		});
	});

	it('links to the Startup Behavior setting right after the start reason', () => {
		renderPopup('', SessionStartReasonId.StartupBehaviorAlways);

		const reasonLine = screen.getByTestId('session-start-reason');
		expect(reasonLine).toHaveTextContent(/^Start Reason: Startup Behavior is set to "Always" for Python\. You can change the startup behavior in settings$/);
		expect(within(reasonLine).getByRole('link', { name: 'You can change the startup behavior in settings' })).toBeInTheDocument();
	});

	it('omits the Startup Behavior setting link for other start reasons', () => {
		renderPopup('', SessionStartReasonId.UserSelectedRuntime);

		expect(screen.queryByRole('link', { name: 'You can change the startup behavior in settings' })).not.toBeInTheDocument();
	});

	it('omits the start reason line when the session has no start reason ID', () => {
		// Sessions persisted before start reason IDs existed only have a description.
		renderPopup('Affiliated Python runtime for workspace');

		expect(screen.queryByTestId('session-start-reason')).not.toBeInTheDocument();
	});
	describe('session details', () => {
		const interrupt = vi.fn();
		beforeEach(() => vi.clearAllMocks());
		afterEach(() => vi.restoreAllMocks());

		/** Renders the card as the New UI side bar opens it. */
		function renderDetails(state: RuntimeState, workingDirectory?: string) {
			const session = stubInterface<ILanguageRuntimeSession>({
				sessionId: 'python-1',
				metadata: {
					sessionId: 'python-1',
					sessionMode: LanguageRuntimeSessionMode.Console,
					notebookUri: undefined,
					workingDirectory,
					createdTimestamp: 0,
					startReason: '',
					owner: 'user',
				},
				runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({
					runtimeDisplayPath: '/usr/bin/python3',
					runtimeSource: 'System',
					languageName: 'Python',
					languageId: 'python',
					runtimeName: 'Python 3.12.4',
					extensionId: new ExtensionIdentifier('positron.positron-python'),
				}),
				dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'Python 3.12' }),
				getRuntimeState: () => state,
				onDidChangeRuntimeState: Event.None,
				onDidUpdateResourceUsage: Event.None,
				listOutputChannels: async () => [],
				interrupt,
			});
			return rtl.render(
				<ConsoleInstanceInfoModalPopup
					showSessionDetails
					anchorElement={document.createElement('div')}
					renderer={renderer}
					session={session}
				/>
			);
		}

		it('the Console\'s card leaves them out', () => {
			renderPopup('');

			expect({
				startFolder: screen.queryByTestId('session-start-folder'),
				started: screen.queryByTestId('session-started'),
				restart: screen.queryByRole('menuitem', { name: 'Restart' }) ?? screen.queryByRole('button', { name: 'Restart' }),
			}).toEqual({ startFolder: null, started: null, restart: null });
		});

		it('shows the start folder, start time and memory', async () => {
			renderDetails(RuntimeState.Idle, '/work/project');

			expect(screen.getByTestId('session-start-folder')).toHaveTextContent('Start Folder: /work/project');
			expect(screen.getByTestId('session-started')).toHaveTextContent(/^Started: \S/);
			expect(await screen.findByTestId('session-memory')).toHaveTextContent(`Memory: ${formatCompactMemory(512 * 1024 * 1024)}`);
		});

		it('leaves out memory once the session has exited', async () => {
			renderDetails(RuntimeState.Exited, '/work/project');
			await new Promise(resolve => setTimeout(resolve, 0));

			expect(screen.queryByTestId('session-memory')).not.toBeInTheDocument();
		});

		it('Restart and Delete close the card, then restart or delete the session', async () => {
			const restartSession = vi.spyOn(ctx.reactServices.runtimeSessionService, 'restartSession').mockResolvedValue(true);
			const deleteConsole = vi.spyOn(ctx.reactServices.positronConsoleService, 'deleteConsole').mockResolvedValue(true);
			const user = userEvent.setup();
			renderDetails(RuntimeState.Idle);

			await user.click(screen.getByText('Restart'));
			await user.click(screen.getByText('Delete'));

			expect({
				restarts: restartSession.mock.calls.map(call => call[0]),
				deletes: deleteConsole.mock.calls,
				closed: vi.mocked(renderer.dispose).mock.calls.length,
			}).toEqual({ restarts: ['python-1'], deletes: [['python-1']], closed: 2 });
		});

		it('Interrupt works only while the session is busy', async () => {
			const user = userEvent.setup();
			const idle = renderDetails(RuntimeState.Idle);
			await user.click(screen.getByText('Interrupt'));
			const callsWhileIdle = interrupt.mock.calls.length;
			idle.unmount();
			renderDetails(RuntimeState.Busy);
			await user.click(screen.getByText('Interrupt'));

			expect({ callsWhileIdle, callsWhileBusy: interrupt.mock.calls.length }).toEqual({ callsWhileIdle: 0, callsWhileBusy: 1 });
		});

		it('a failed Restart shows an error', async () => {
			vi.spyOn(ctx.reactServices.runtimeSessionService, 'restartSession').mockRejectedValue(new Error('Cannot restart'));
			const error = vi.spyOn(ctx.reactServices.notificationService, 'error');
			const user = userEvent.setup();
			renderDetails(RuntimeState.Idle);

			await user.click(screen.getByText('Restart'));

			await vi.waitFor(() => expect(error.mock.calls.map(call => String(call[0]))).toEqual(['Error: Cannot restart']));
		});
	});
});
