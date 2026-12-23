/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { DynamicActionBarAction } from '../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js';
import { CustomContextMenuProps } from '../../../../browser/positronComponents/customContextMenu/customContextMenu.js';
import { CustomContextMenuItem } from '../../../../browser/positronComponents/customContextMenu/customContextMenuItem.js';

/**
 * The right actions from the action bar's latest render, with their overflow menu items.
 */
const renderedActions = vi.hoisted(() => ({ rightActions: [] as DynamicActionBarAction[] }));

// The real PositronDynamicActionBar lays its actions out by measured width,
// which is 0 in jsdom, so it renders nothing. Render the action components
// directly instead so the buttons are present.
vi.mock('../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js')>();
	return {
		...actual,
		PositronDynamicActionBar: ({ leftActions, rightActions }: { leftActions: DynamicActionBarAction[]; rightActions: DynamicActionBarAction[] }) => {
			renderedActions.rightActions = rightActions;
			return <div>
				{[...leftActions, ...rightActions].map((action, i) => (
					<div key={i}>{typeof action.component === 'function' ? action.component() : action.component}</div>
				))}
			</div>;
		},
	};
});

// The menu renders a popup into the workbench DOM; these tests are about its entries.
const { showCustomContextMenu } = vi.hoisted(() => ({ showCustomContextMenu: vi.fn<(props: CustomContextMenuProps) => void>() }));
vi.mock('../../../../browser/positronComponents/customContextMenu/customContextMenu.js', async (importOriginal) => ({
	...await importOriginal<typeof import('../../../../browser/positronComponents/customContextMenu/customContextMenu.js')>(),
	showCustomContextMenu,
}));
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata, RESUME_SESSION_COMMAND_ID, SUSPEND_ENABLED_SETTING, SUSPEND_SESSION_COMMAND_ID } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IPositronConsoleService, PositronConsoleState, SessionAttachMode } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IResourceUsageHistoryService } from '../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { TestPositronConsoleInstance, TestPositronConsoleService } from '../../../../services/positronConsole/test/browser/testPositronConsoleService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { ActionBar } from '../../browser/components/actionBar.js';
import { RESOURCE_MONITOR_MAX_WIDTH } from '../../browser/components/consoleResourceMonitor.js';
import { PositronConsoleContextProvider } from '../../browser/positronConsoleContext.js';

describe('ActionBar', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IResourceUsageHistoryService, { getHistory: async () => [] })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	const takeFocus = vi.fn();
	const container = stubInterface<IReactComponentContainer>({ takeFocus });

	// Disposes emitters created for busy sessions.
	const disposables = new DisposableStore();
	afterEach(() => disposables.clear());

	/**
	 * The items of the session submenu in the overflow menu, from the latest render.
	 */
	function sessionMenuEntries() {
		const submenu = renderedActions.rightActions.find(action => action.overflowContextMenuSubmenu)?.overflowContextMenuSubmenu;
		return (submenu?.entries() ?? []).filter(entry => entry instanceof CustomContextMenuItem);
	}

	/**
	 * The icon, label, and disabled state of each session submenu item.
	 */
	function sessionMenuItems() {
		return sessionMenuEntries().map(entry => ({ icon: entry.options.icon, label: entry.options.label, disabled: entry.options.disabled }));
	}

	// Adds a busy, attached console session whose runtime is executing a
	// command. Returns a callback that fires the runtime's Busy state change,
	// which is what surfaces the interrupt button.
	function addBusyConsoleInstance(sessionId: string): { fireBusy: () => void } {
		const sessionMetadata: IRuntimeSessionMetadata = {
			sessionId,
			sessionMode: LanguageRuntimeSessionMode.Console,
			notebookUri: undefined,
			createdTimestamp: 0,
			startReason: 'test',
			owner: 'user',
		};
		const runtimeMetadata = stubInterface<ILanguageRuntimeMetadata>({
			languageName: 'Python',
			languageId: 'python',
			base64EncodedIconSvg: undefined,
		});
		const instance = new TestPositronConsoleInstance(sessionId, 'Python', sessionMetadata, runtimeMetadata);
		const runtimeStateEmitter = disposables.add(new Emitter<RuntimeState>());
		// The runtime reports Busy while executing, but dynState.busy stays
		// false: it's a separate UI-comm signal that not every runtime emits
		// (Python never does), so it can't gate the interrupt button.
		const busySession = stubInterface<ILanguageRuntimeSession>({
			sessionId,
			getRuntimeState: () => RuntimeState.Busy,
			onDidChangeRuntimeState: runtimeStateEmitter.event,
			onDidReceiveRuntimeClientEvent: Event.None,
			dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ busy: false, currentWorkingDirectory: '' }),
		});
		instance.attachRuntimeSession(busySession, SessionAttachMode.Connected);
		instance.setState(PositronConsoleState.Busy);

		const consoleService = ctx.get(IPositronConsoleService) as TestPositronConsoleService;
		consoleService.addTestConsoleInstance(instance);
		return { fireBusy: () => runtimeStateEmitter.fire(RuntimeState.Busy) };
	}

	// Adds an idle, attached console session and makes it the active instance,
	// so the restart button renders enabled.
	function addIdleConsoleInstance(sessionId: string): TestPositronConsoleInstance {
		const sessionMetadata: IRuntimeSessionMetadata = {
			sessionId,
			sessionMode: LanguageRuntimeSessionMode.Console,
			notebookUri: undefined,
			createdTimestamp: 0,
			startReason: 'test',
			owner: 'user',
		};
		const runtimeMetadata = stubInterface<ILanguageRuntimeMetadata>({
			languageName: 'Python',
			languageId: 'python',
			base64EncodedIconSvg: undefined,
		});
		const instance = new TestPositronConsoleInstance(sessionId, 'Python', sessionMetadata, runtimeMetadata);
		const idleSession = stubInterface<ILanguageRuntimeSession>({
			sessionId,
			checkSuspend: vi.fn(),
			getRuntimeState: () => RuntimeState.Idle,
			onDidChangeRuntimeState: Event.None,
			onDidReceiveRuntimeClientEvent: Event.None,
			dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ busy: false, currentWorkingDirectory: '' }),
		});
		instance.attachRuntimeSession(idleSession, SessionAttachMode.Connected);
		instance.setState(PositronConsoleState.Ready);

		const consoleService = ctx.get(IPositronConsoleService) as TestPositronConsoleService;
		consoleService.addTestConsoleInstance(instance);
		return instance;
	}

	it('re-enables the restart button after a restart request fails', async () => {
		// A slow restart can have restartSession reject (e.g. the readiness
		// timeout fires) even though the kernel eventually comes back. The
		// button must not stay stuck disabled.
		const restartSession = vi
			.spyOn(ctx.reactServices.runtimeSessionService, 'restartSession')
			.mockRejectedValue(new Error('Timed out waiting for runtime to be ready.'));
		addIdleConsoleInstance('s1');
		const user = userEvent.setup();

		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);

		const restartButton = screen.getByRole('button', { name: /Restart/ });
		expect(restartButton).toBeEnabled();

		await user.click(restartButton);

		expect(restartSession).toHaveBeenCalledOnce();
		await waitFor(() => expect(restartButton).toBeEnabled());
	});

	it('keeps the interrupt button after switching consoles and back', () => {
		const consoleService = ctx.get(IPositronConsoleService) as TestPositronConsoleService;
		const busy = addBusyConsoleInstance('busy');
		addIdleConsoleInstance('idle');

		// Start on the busy console.
		act(() => consoleService.setActivePositronConsoleSession('busy'));

		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);

		// The running command surfaces the interrupt button.
		act(() => busy.fireBusy());
		expect(screen.getByRole('button', { name: /Interrupt/ })).toBeInTheDocument();

		// Switch to the idle console: no command running, no interrupt button.
		act(() => consoleService.setActivePositronConsoleSession('idle'));
		expect(screen.queryByRole('button', { name: /Interrupt/ })).not.toBeInTheDocument();

		// Switch back to the still-busy console: the interrupt button must return.
		act(() => consoleService.setActivePositronConsoleSession('busy'));
		expect(screen.getByRole('button', { name: /Interrupt/ })).toBeInTheDocument();
	});

	it('focuses the Console view after the delete button deletes a console, but not after a cancel', async () => {
		addIdleConsoleInstance('delete-focus');
		const deleteConsole = vi.spyOn(ctx.reactServices.positronConsoleService, 'deleteConsole')
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(true);

		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar showDeleteButton reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);
		const user = userEvent.setup();
		const deleteButton = screen.getByRole('button', { name: 'Delete Session' });

		// The user cancels deleting a busy session.
		await user.click(deleteButton);
		await waitFor(() => expect(deleteConsole).toHaveBeenCalledTimes(1));
		const focusRequestsAfterCancel = takeFocus.mock.calls.length;

		await user.click(deleteButton);
		await waitFor(() => expect(deleteConsole).toHaveBeenCalledTimes(2));

		await waitFor(() => expect({ focusRequestsAfterCancel, focusRequestsAfterDelete: takeFocus.mock.calls.length })
			.toEqual({ focusRequestsAfterCancel: 0, focusRequestsAfterDelete: 1 }));
		expect(deleteConsole).toHaveBeenCalledWith('delete-focus');
	});

	it('disables Restart and Delete in the overflow menu whenever their buttons are disabled', () => {
		const sessionMetadata: IRuntimeSessionMetadata = {
			sessionId: 'starting',
			sessionMode: LanguageRuntimeSessionMode.Console,
			notebookUri: undefined,
			createdTimestamp: 0,
			startReason: 'test',
			owner: 'user',
		};
		const runtimeMetadata = stubInterface<ILanguageRuntimeMetadata>({
			languageName: 'Python',
			languageId: 'python',
			base64EncodedIconSvg: undefined,
		});
		const instance = new TestPositronConsoleInstance('starting', 'Python', sessionMetadata, runtimeMetadata);
		const runtimeStateEmitter = disposables.add(new Emitter<RuntimeState>());
		instance.attachRuntimeSession(stubInterface<ILanguageRuntimeSession>({
			sessionId: 'starting',
			checkSuspend: undefined,
			getRuntimeState: () => RuntimeState.Idle,
			onDidChangeRuntimeState: runtimeStateEmitter.event,
			onDidReceiveRuntimeClientEvent: Event.None,
			dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ busy: false, currentWorkingDirectory: '' }),
		}), SessionAttachMode.Connected);
		instance.setState(PositronConsoleState.Ready);
		(ctx.get(IPositronConsoleService) as TestPositronConsoleService).addTestConsoleInstance(instance);

		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar showDeleteButton reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);
		/**
		 * Reports which buttons and overflow menu items are disabled.
		 */
		const disabledControls = () => {
			const overflowMenuItemDisabled = (commandId: string) => renderedActions.rightActions
				.find(action => action.overflowContextMenuItem?.commandId === commandId)
				?.overflowContextMenuItem?.disabled ?? false;
			return {
				restartButton: screen.getByRole('button', { name: /Restart/ }).matches(':disabled'),
				restartMenuItem: sessionMenuItems().find(item => item.label === 'Restart Python')?.disabled ?? false,
				deleteButton: screen.getByRole('button', { name: 'Delete Session' }).matches(':disabled'),
				deleteMenuItem: overflowMenuItemDisabled('positron.trashSession'),
			};
		};
		const whileIdle = disabledControls();

		// While the runtime starts, the console can neither shut down nor start.
		act(() => runtimeStateEmitter.fire(RuntimeState.Starting));

		expect({ whileIdle, whileStarting: disabledControls() }).toMatchInlineSnapshot(`
			{
			  "whileIdle": {
			    "deleteButton": false,
			    "deleteMenuItem": false,
			    "restartButton": false,
			    "restartMenuItem": false,
			  },
			  "whileStarting": {
			    "deleteButton": true,
			    "deleteMenuItem": true,
			    "restartButton": true,
			    "restartMenuItem": true,
			  },
			}
		`);
	});

	it('offers Shut Down and Suspend under Restart, and Resume once suspended', () => {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		configurationService.setUserConfiguration(SUSPEND_ENABLED_SETTING, true);
		onTestFinished(() => configurationService.setUserConfiguration(SUSPEND_ENABLED_SETTING, false));
		const executeCommand = vi.spyOn(ctx.reactServices.commandService, 'executeCommand').mockResolvedValue(undefined);
		const instance = addIdleConsoleInstance('suspendable');

		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);
		const whileReady = sessionMenuItems();
		sessionMenuEntries().find(entry => entry.options.label === 'Suspend')!.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
		act(() => instance.setState(PositronConsoleState.Suspended));

		expect(executeCommand).toHaveBeenCalledWith(SUSPEND_SESSION_COMMAND_ID, 'suspendable');
		expect({ whileReady, whileSuspended: sessionMenuItems() }).toMatchInlineSnapshot(`
			{
			  "whileReady": [
			    {
			      "disabled": false,
			      "icon": "refresh",
			      "label": "Restart Python",
			    },
			    {
			      "disabled": false,
			      "icon": "positron-power-button-thin",
			      "label": "Shut Down",
			    },
			    {
			      "disabled": false,
			      "icon": "debug-pause",
			      "label": "Suspend",
			    },
			  ],
			  "whileSuspended": [
			    {
			      "disabled": false,
			      "icon": "refresh",
			      "label": "Restart Python",
			    },
			    {
			      "disabled": true,
			      "icon": "positron-power-button-thin",
			      "label": "Shut Down",
			    },
			    {
			      "disabled": false,
			      "icon": "play",
			      "label": "Resume",
			    },
			  ],
			}
		`);
	});

	it('opens the session menu from the Restart dropdown', async () => {
		addIdleConsoleInstance('dropdown');
		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);
		const dropdown = screen.getByRole('button', { name: 'More Session Actions' });

		await userEvent.setup().click(dropdown);

		expect(dropdown).toHaveAttribute('aria-expanded', 'true');
		const menu = showCustomContextMenu.mock.calls.at(-1)![0];
		expect(menu.entries).toEqual(sessionMenuEntries().map(entry => expect.objectContaining({
			options: expect.objectContaining({ icon: entry.options.icon, label: entry.options.label })
		})));

		act(() => menu.onClose?.());
		expect(dropdown).toHaveAttribute('aria-expanded', 'false');
	});

	it('resumes from the main button while suspended, and restarts otherwise', async () => {
		const executeCommand = vi.spyOn(ctx.reactServices.commandService, 'executeCommand').mockResolvedValue(undefined);
		const restartSession = vi.spyOn(ctx.reactServices.runtimeSessionService, 'restartSession').mockResolvedValue(true);
		const instance = addIdleConsoleInstance('resumable');
		const user = userEvent.setup();
		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);

		act(() => instance.setState(PositronConsoleState.Suspended));
		expect(screen.queryByRole('button', { name: /Restart/ })).not.toBeInTheDocument();
		await user.click(screen.getByRole('button', { name: 'Resume' }));
		expect(executeCommand).toHaveBeenCalledWith(RESUME_SESSION_COMMAND_ID, 'resumable');
		expect(restartSession).not.toHaveBeenCalled();

		act(() => instance.setState(PositronConsoleState.Ready));
		await user.click(screen.getByRole('button', { name: 'Restart Python' }));
		expect(restartSession).toHaveBeenCalledOnce();
	});

	it('hides the resource monitor while the session is suspended', async () => {
		vi.spyOn(ctx.get(IResourceUsageHistoryService), 'getHistory').mockResolvedValue([
			{ cpu_percent: 1, memory_bytes: 1024, thread_count: 1, sampling_period_ms: 1000, timestamp: 0 }
		]);
		const instance = addIdleConsoleInstance('monitored');
		const monitorShown = () => renderedActions.rightActions.some(action => action.maxWidth === RESOURCE_MONITOR_MAX_WIDTH);

		rtl.render(
			<PositronConsoleContextProvider>
				<ActionBar reactComponentContainer={container} />
			</PositronConsoleContextProvider>
		);
		await waitFor(() => expect(monitorShown()).toBe(true));

		act(() => instance.setState(PositronConsoleState.Suspended));
		expect(monitorShown()).toBe(false);

		act(() => instance.setState(PositronConsoleState.Ready));
		expect(monitorShown()).toBe(true);
	});
});
