/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { IAction } from '../../../../../base/common/actions.js';
import { Event } from '../../../../../base/common/event.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IHoverManager } from '../../../../../platform/hover/browser/hoverManager.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IResourceUsageHistoryService } from '../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { TestPositronConsoleInstance, TestPositronConsoleService } from '../../../../services/positronConsole/test/browser/testPositronConsoleService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { ConsoleTab } from '../../browser/components/consoleTab.js';
import { PositronConsoleContextProvider } from '../../browser/positronConsoleContext.js';

describe('ConsoleTab', () => {
	// One container for the whole file: the workbench preset registers global
	// extension point handlers, which can only be set once per module instance.
	const showContextMenu = vi.fn<(delegate: IContextMenuDelegate) => void>();

	// The tab takes its hover manager as a prop (the tab list owns the one the
	// whole strip shares), so the tests hand it a fake rather than reaching
	// into IHoverService.
	const showHover = vi.fn<IHoverManager['showHover']>();
	const hideHover = vi.fn<IHoverManager['hideHover']>();
	const hoverManager: IHoverManager = { showHover, hideHover };

	const ctx = createTestContainer()
		.withReactServices()
		.stub(IContextMenuService, { showContextMenu })
		.stub(IResourceUsageHistoryService, { getHistory: async () => [] })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	function addActiveConsoleInstance(sessionId: string, sessionName: string, notebookUri?: URI): TestPositronConsoleInstance {
		const sessionMetadata: IRuntimeSessionMetadata = {
			sessionId,
			sessionMode: notebookUri ? LanguageRuntimeSessionMode.Notebook : LanguageRuntimeSessionMode.Console,
			notebookUri,
			createdTimestamp: 0,
			startReason: 'test',
			owner: 'user',
		};
		// ConsoleTab/RuntimeIcon read base64EncodedIconSvg and languageId off runtimeMetadata.
		const runtimeMetadata = stubInterface<ILanguageRuntimeMetadata>({
			base64EncodedIconSvg: undefined,
			languageId: 'python',
		});
		const instance = new TestPositronConsoleInstance(
			sessionId,
			sessionName,
			sessionMetadata,
			runtimeMetadata,
		);
		const consoleService = ctx.get(IPositronConsoleService) as TestPositronConsoleService;
		consoleService.addTestConsoleInstance(instance);
		return instance;
	}

	describe('rename session', () => {
		async function openRenameInput(instance: TestPositronConsoleInstance, sessionName: string) {
			const user = userEvent.setup();
			rtl.render(
				<PositronConsoleContextProvider>
					<ConsoleTab
						hideSessionName={false}
						hoverManager={hoverManager}
						positronConsoleInstance={instance}
						width={200}
						onChangeSession={() => { }}
						onSessionNameHiddenChange={() => { }}
					/>
				</PositronConsoleContextProvider>
			);

			// Right-click on the tab invokes services.contextMenuService.showContextMenu,
			// which our stub captures so we can drive the Rename action directly.
			await user.pointer({
				keys: '[MouseRight]',
				target: screen.getByRole('tab', { name: sessionName }),
			});

			const delegate = showContextMenu.mock.calls.at(-1)![0];
			const renameAction = (delegate.getActions() as IAction[])
				.find(a => a.id === 'workbench.action.positronConsole.renameConsoleSession');
			expect(renameAction, 'rename action should be in the tab context menu').toBeDefined();

			// Invoking the rename action flips isRenamingSession to true, which mounts
			// the input and fires the useEffect that focuses + selects its text.
			await act(async () => {
				await renameAction!.run();
			});

			return user;
		}

		function spyOnUpdateSessionName() {
			return vi.spyOn(
				ctx.reactServices.runtimeSessionService,
				'updateSessionName'
			).mockImplementation(() => { });
		}

		it('focuses the input and selects the entire session name when rename action is selected', async () => {
			const sessionName = 'My Python Session';
			const instance = addActiveConsoleInstance('test-session-1', sessionName);

			await openRenameInput(instance, sessionName);
			expect(showContextMenu).toHaveBeenCalledOnce();

			const input = screen.getByRole('textbox') as HTMLInputElement;
			expect(input).toHaveFocus();
			expect(input.selectionStart).toBe(0);
			expect(input.selectionEnd).toBe(sessionName.length);
		});

		it('submits the rename via Enter and persists the new name through runtimeSessionService', async () => {
			const sessionName = 'My Python Session';
			const newName = 'Pleasure meeting you here. 👋';
			const instance = addActiveConsoleInstance('test-session-2', sessionName);
			const updateSessionName = spyOnUpdateSessionName();

			const user = await openRenameInput(instance, sessionName);

			// The input mounts with its existing name selected, so typing
			// replaces the selection.
			await user.keyboard(newName);
			await user.keyboard('{Enter}');

			expect(updateSessionName).toHaveBeenCalledWith('test-session-2', newName);
		});

		it('submits the rename on blur', async () => {
			const sessionName = 'My Python Session';
			const newName = 'Renamed via blur';
			const instance = addActiveConsoleInstance('test-session-3', sessionName);
			const updateSessionName = spyOnUpdateSessionName();

			const user = await openRenameInput(instance, sessionName);

			await user.keyboard(newName);
			await user.tab(); // moves focus off the input -> fires onBlur -> handleRenameSubmit

			expect(updateSessionName).toHaveBeenCalledWith('test-session-3', newName);
		});

		it('cancels the rename on Escape without calling updateSessionName', async () => {
			const sessionName = 'My Python Session';
			const instance = addActiveConsoleInstance('test-session-4', sessionName);
			const updateSessionName = spyOnUpdateSessionName();

			const user = await openRenameInput(instance, sessionName);

			await user.keyboard('Some new name the user typed but does not want');
			await user.keyboard('{Escape}');

			expect(updateSessionName).not.toHaveBeenCalled();
			// Input is unmounted; the tab shows the original name.
			expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
			expect(screen.getByRole('tab', { name: sessionName })).toBeInTheDocument();
		});

		// Whitespace-only submit: production trims, finds an empty name, and
		// silently dismisses the input without calling the service. Each
		// observable contract is asserted in its own test so a future shift
		// (e.g., "show inline error and keep input open") fails with a name
		// that pinpoints which guarantee drifted.
		it('does not call updateSessionName when the trimmed input is empty', async () => {
			const sessionName = 'My Python Session';
			const instance = addActiveConsoleInstance('test-session-5', sessionName);
			const updateSessionName = spyOnUpdateSessionName();

			const user = await openRenameInput(instance, sessionName);
			await user.keyboard('   ');
			await user.keyboard('{Enter}');

			expect(updateSessionName).not.toHaveBeenCalled();
		});

		it('dismisses the rename input when the trimmed input is empty', async () => {
			const sessionName = 'My Python Session';
			const instance = addActiveConsoleInstance('test-session-5b', sessionName);
			spyOnUpdateSessionName();

			const user = await openRenameInput(instance, sessionName);
			await user.keyboard('   ');
			await user.keyboard('{Enter}');

			expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
		});

		it('keeps the original session name when the trimmed input is empty', async () => {
			const sessionName = 'My Python Session';
			const instance = addActiveConsoleInstance('test-session-5c', sessionName);
			spyOnUpdateSessionName();

			const user = await openRenameInput(instance, sessionName);
			await user.keyboard('   ');
			await user.keyboard('{Enter}');

			expect(screen.getByRole('tab', { name: sessionName })).toBeInTheDocument();
		});

		it('does not call updateSessionName when the input is unchanged', async () => {
			const sessionName = 'My Python Session';
			const instance = addActiveConsoleInstance('test-session-6', sessionName);
			const updateSessionName = spyOnUpdateSessionName();

			const user = await openRenameInput(instance, sessionName);

			// Submit immediately -- name still equals the original.
			await user.keyboard('{Enter}');

			expect(updateSessionName).not.toHaveBeenCalled();
		});

		it('shows a notification and restores the original name when updateSessionName throws', async () => {
			const sessionName = 'My Python Session';
			const newName = 'New name';
			const instance = addActiveConsoleInstance('test-session-7', sessionName);
			vi.spyOn(ctx.reactServices.runtimeSessionService, 'updateSessionName')
				.mockImplementation(() => { throw new Error('rename failed'); });
			const notify = vi.spyOn(ctx.reactServices.notificationService, 'error');

			const user = await openRenameInput(instance, sessionName);

			// While typing, the input shows the new name -- proving we
			// observe the in-flight state before submission.
			await user.keyboard(newName);
			expect(screen.getByRole('textbox')).toHaveValue(newName);

			await user.keyboard('{Enter}');

			// After the failed submit: notification fired, the new name is
			// gone from the DOM, and the original name is back on the tab.
			expect(notify).toHaveBeenCalledOnce();
			expect(screen.queryByRole('tab', { name: newName })).not.toBeInTheDocument();
			expect(screen.getByRole('tab', { name: sessionName })).toBeInTheDocument();
		});
	});

	describe('delete session', () => {
		function renderTab(sessionId: string) {
			const instance = addActiveConsoleInstance(sessionId, 'My Python Session');
			rtl.render(
				<PositronConsoleContextProvider>
					<ConsoleTab
						hideSessionName={false}
						hoverManager={hoverManager}
						positronConsoleInstance={instance}
						width={200}
						onChangeSession={() => { }}
						onSessionNameHiddenChange={() => { }}
					/>
				</PositronConsoleContextProvider>
			);
			return screen.getByTestId('trash-session');
		}

		it('deletes the console through the console service', async () => {
			const deleteConsole = vi.spyOn(ctx.reactServices.positronConsoleService, 'deleteConsole').mockResolvedValue(true);

			await userEvent.setup().click(renderTab('test-session-delete-1'));

			expect(deleteConsole).toHaveBeenCalledWith('test-session-delete-1');
		});

		it('turns the delete button back on when the user cancels deleting a busy session', async () => {
			vi.spyOn(ctx.reactServices.positronConsoleService, 'deleteConsole').mockResolvedValue(false);
			const deleteButton = renderTab('test-session-delete-2');

			await userEvent.setup().click(deleteButton);

			await waitFor(() => expect(deleteButton).toBeEnabled());
		});
	});

	describe('session name tooltip', () => {
		function renderTab(sessionId: string, sessionName: string, hideSessionName: boolean) {
			const instance = addActiveConsoleInstance(sessionId, sessionName);
			rtl.render(
				<PositronConsoleContextProvider>
					<ConsoleTab
						hideSessionName={hideSessionName}
						hoverManager={hoverManager}
						positronConsoleInstance={instance}
						width={200}
						onChangeSession={() => { }}
						onSessionNameHiddenChange={() => { }}
					/>
				</PositronConsoleContextProvider>
			);
			return { user: userEvent.setup(), tab: screen.getByRole('tab') };
		}

		// jsdom reports every element as zero-width, so getFittedSessionName
		// always finds that the full name fits: the rendered name is never cut
		// short on its own here. hideSessionName is a plain prop, so it drives
		// the truncated case. Undefined content is how IHoverManager is told not
		// to show a hover at all.
		it('offers the full session name when the tab has no room to show it', async () => {
			const { user, tab } = renderTab('tooltip-session-1', 'My Python Session', true);

			await user.hover(tab);

			expect(showHover).toHaveBeenCalledWith(tab, 'My Python Session');
		});

		it('offers no tooltip when the tab shows the whole session name', async () => {
			const { user, tab } = renderTab('tooltip-session-2', 'My Python Session', false);

			await user.hover(tab);

			expect(showHover).toHaveBeenCalledWith(tab, undefined);
		});

		// The hover must be driven by mouseenter, which doesn't bubble, and not
		// by mouseover, which does: the tab wraps two icons, a resource graph
		// and a delete button, so a bubbling trigger re-fires every time the
		// pointer crosses between them and restarts the hover delay each time.
		// fireEvent rather than user-event because the point is which single
		// raw event reaches the tab.
		it('ignores a mouseover bubbling up from inside the tab', () => {
			const { tab } = renderTab('tooltip-session-3', 'My Python Session', true);

			// A move from the tab onto its own delete button. relatedTarget is
			// what makes it that rather than an arrival from outside the
			// document, and it's what React reads to decide that the tab was
			// never re-entered.
			// eslint-disable-next-line testing-library/prefer-user-event -- userEvent.hover fires a whole pointer sequence; this test is about the single raw event a bubbling trigger would catch.
			fireEvent.mouseOver(screen.getByTestId('trash-session'), { relatedTarget: tab });

			expect(showHover).not.toHaveBeenCalled();
		});

		it('hides the hover when the pointer leaves the tab', async () => {
			const { user, tab } = renderTab('tooltip-session-4', 'My Python Session', true);

			await user.hover(tab);
			await user.unhover(tab);

			expect(hideHover).toHaveBeenCalled();
		});
	});

	describe('unread executions', () => {
		/** Render a tab for a console that is not the active one. */
		function renderInactiveTab(sessionId: string, sessionName: string, count: number, hideSessionName = false) {
			const instance = addActiveConsoleInstance(sessionId, sessionName);
			instance.setUnreadExecutionCount(count);
			// Adding another console makes it the active one, sending this one to the background.
			addActiveConsoleInstance(`${sessionId}-foreground`, 'Foreground Session');
			rtl.render(
				<PositronConsoleContextProvider>
					<ConsoleTab
						hideSessionName={hideSessionName}
						hoverManager={hoverManager}
						positronConsoleInstance={instance}
						width={200}
						onChangeSession={() => { }}
						onSessionNameHiddenChange={() => { }}
					/>
				</PositronConsoleContextProvider>
			);
			return { user: userEvent.setup(), tab: screen.getByRole('tab') };
		}

		it('says how many executions are unread in the tooltip', async () => {
			const { user, tab } = renderInactiveTab('unread-session-1', 'My Python Session', 3);

			await user.hover(tab);

			expect(showHover).toHaveBeenCalledWith(tab, '3 new executions');
		});

		it('names the session in the unread tooltip when the tab has no room to show it', async () => {
			const { user, tab } = renderInactiveTab('unread-session-5', 'My Python Session', 3, true);

			await user.hover(tab);

			expect(showHover).toHaveBeenCalledWith(tab, 'My Python Session \u2022 3 new executions');
		});

		it('says how many executions are unread in the accessible name', () => {
			renderInactiveTab('unread-session-2', 'My Python Session', 3);

			expect(screen.getByRole('tab', { name: 'My Python Session, 3 new executions' })).toBeInTheDocument();
		});

		it('uses the singular for a single unread execution', () => {
			renderInactiveTab('unread-session-3', 'My Python Session', 1);

			expect(screen.getByRole('tab', { name: 'My Python Session, 1 new execution' })).toBeInTheDocument();
		});

		it('names the delete button', () => {
			renderInactiveTab('unread-session-4', 'My Python Session', 1);

			expect(screen.getByRole('button', { name: 'Delete Session' })).toBeInTheDocument();
		});
	});

	describe('context menu', () => {
		function renderTab(sessionId: string, sessionName: string, notebookUri?: URI) {
			const instance = addActiveConsoleInstance(sessionId, sessionName, notebookUri);
			rtl.render(
				<PositronConsoleContextProvider>
					<ConsoleTab
						hideSessionName={false}
						hoverManager={hoverManager}
						positronConsoleInstance={instance}
						width={200}
						onChangeSession={() => { }}
						onSessionNameHiddenChange={() => { }}
					/>
				</PositronConsoleContextProvider>
			);
			const tabName = notebookUri ? basename(notebookUri) : sessionName;
			return { user: userEvent.setup(), tab: screen.getByRole('tab', { name: tabName }) };
		}

		it('opens from the keyboard with Shift+F10 and the Menu key', async () => {
			const { user, tab } = renderTab('menu-session-1', 'My Python Session');
			tab.focus();

			await user.keyboard('{Shift>}{F10}{/Shift}');
			await user.keyboard('{ContextMenu}');

			expect(showContextMenu).toHaveBeenCalledTimes(2);
		});

		it('has a Hide Tabs item that runs the Hide Tabs command', async () => {
			const executeCommand = vi.spyOn(ctx.reactServices.commandService, 'executeCommand').mockResolvedValue(undefined);
			const { user, tab } = renderTab('menu-session-2', 'My Python Session');

			await user.pointer({ keys: '[MouseRight]', target: tab });
			const actions = showContextMenu.mock.calls.at(-1)![0].getActions() as IAction[];
			const hideTabs = actions.find(action => action.label === 'Hide Tabs');
			await act(async () => {
				await hideTabs!.run();
			});

			expect(executeCommand).toHaveBeenCalledWith('workbench.action.positronConsole.hideTabs', { focusConsole: true });
		});

		it('leaves Rename out of a notebook console\'s menu', async () => {
			const { user, tab } = renderTab('menu-session-3', 'Python 3.13.0', URI.file('/work/analysis.ipynb'));

			await user.pointer({ keys: '[MouseRight]', target: tab });
			const actions = showContextMenu.mock.calls.at(-1)![0].getActions() as IAction[];

			expect(actions.map(action => action.label)).toEqual(['Delete', 'Show Resource Monitor', '', 'Hide Tabs']);
		});
	});

	describe('compact', () => {
		function renderCompactTab(sessionId: string, hasSession = true) {
			const instance = addActiveConsoleInstance(sessionId, 'My Python Session');
			vi.spyOn(ctx.reactServices.runtimeSessionService, 'getSession')
				.mockReturnValue(hasSession ? stubInterface<ILanguageRuntimeSession>({
					sessionId,
					getRuntimeState: () => RuntimeState.Idle,
					onDidChangeRuntimeState: Event.None,
					onDidUpdateResourceUsage: Event.None,
				}) : undefined);
			rtl.render(
				<PositronConsoleContextProvider>
					<ConsoleTab
						compact={true}
						hideSessionName={false}
						hoverManager={hoverManager}
						positronConsoleInstance={instance}
						width={32}
						onChangeSession={() => { }}
						onSessionNameHiddenChange={() => { }}
					/>
				</PositronConsoleContextProvider>
			);
			return { user: userEvent.setup(), tab: screen.getByRole('tab', { name: 'My Python Session' }) };
		}

		async function openContextMenu(sessionId: string, hasSession = true) {
			const { user, tab } = renderCompactTab(sessionId, hasSession);
			await user.pointer({ keys: '[MouseRight]', target: tab });
			return showContextMenu.mock.calls.at(-1)![0].getActions() as IAction[];
		}

		it('shows the session status but not its name', () => {
			renderCompactTab('compact-session-1');

			expect(screen.getByTestId('runtime-status-idle')).toBeInTheDocument();
			expect(screen.queryByText('My Python Session')).not.toBeInTheDocument();
		});

		it('offers the session name on hover', async () => {
			const { user, tab } = renderCompactTab('compact-session-2');

			await user.hover(tab);

			expect(showHover).toHaveBeenCalledWith(tab, 'My Python Session');
		});

		it('renames through the Rename Interpreter Session command, which has room to prompt', async () => {
			const executeCommand = vi.spyOn(ctx.reactServices.commandService, 'executeCommand').mockResolvedValue(undefined);
			const actions = await openContextMenu('compact-session-3');
			const rename = actions.find(action => action.id === 'workbench.action.positronConsole.renameConsoleSession');

			await act(async () => {
				await rename!.run();
			});

			expect(executeCommand).toHaveBeenCalledWith('workbench.action.language.runtime.renameSession', 'compact-session-3');
			expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
		});

		it('leaves Rename out of the menu when the console has no session for the command to rename', async () => {
			const actions = await openContextMenu('compact-session-4', false);

			expect(actions.map(action => action.label)).not.toContain('Rename...');
		});
	});
});

