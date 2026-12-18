/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IAction } from '../../../../../base/common/actions.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleInstance, PositronConsoleState } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { ILanguageRuntimeSession } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { ConsoleInstance } from '../../browser/components/consoleInstance.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';

/**
 * Whether the mocked console context reports the tab list as visible.
 */
const consoleContext = vi.hoisted(() => ({ consoleTabListVisible: false }));

/**
 * Mock the console's items, which render the console input and its editor.
 */
vi.mock('../../browser/components/consoleInstanceItems.js', () => ({
	ConsoleInstanceItems: () => null,
}));

/**
 * Mock the font configuration, which measures fonts from editor settings.
 */
vi.mock('../../../../browser/fontConfigurationManager.js', () => ({
	FontConfigurationManager: {
		getFontInfo: () => ({ spaceWidth: 10 }),
		fontConfigurationWatcher: () => ({ dispose: () => { } }),
	},
}));

/**
 * Mock the console context, whose real provider needs the console service.
 */
vi.mock('../../browser/positronConsoleContext.js', () => ({
	usePositronConsoleContext: () => ({
		activePositronConsoleInstance: undefined,
		consoleTabListVisible: consoleContext.consoleTabListVisible,
	}),
}));

describe('ConsoleInstance - context menu', () => {
	const showContextMenu = vi.fn<(delegate: IContextMenuDelegate) => void>();
	const executeCommand = vi.fn();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IContextMenuService, { showContextMenu })
		.stub(IClipboardService, { readText: async () => '' })
		.stub(ICommandService, { executeCommand })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	beforeEach(() => {
		consoleContext.consoleTabListVisible = false;
		vi.spyOn(ctx.reactServices.runtimeSessionService, 'getSession').mockReturnValue(stubInterface<ILanguageRuntimeSession>({ sessionId: 'r' }));
	});

	/**
	 * Renders a console.
	 * @param sessionMode The mode of the console's session.
	 */
	function renderConsole(sessionMode: LanguageRuntimeSessionMode): void {
		const positronConsoleInstance = stubInterface<IPositronConsoleInstance>({
			sessionId: 'r',
			sessionName: 'R 4.4.1',
			sessionMetadata: stubInterface<IPositronConsoleInstance['sessionMetadata']>({ sessionId: 'r', sessionMode, notebookUri: undefined }),
			state: PositronConsoleState.Ready,
			trace: false,
			wordWrap: true,
			runtimeAttached: true,
			scrollLocked: false,
			lastScrollTop: 0,
			findWidgetDomNode: undefined,
			setWidthInChars: () => { },
			refreshFindHighlights: () => { },
			layoutFindWidget: () => { },
			onDidChangeState: Event.None,
			onDidChangeCodeSubmissionInProgress: Event.None,
			onDidChangeTrace: Event.None,
			onDidChangeWordWrap: Event.None,
			onDidChangeRuntimeItems: Event.None,
			onDidExecuteCode: Event.None,
			onDidSelectPlot: Event.None,
			onDidRequestRestart: Event.None,
			onDidSelectAll: Event.None,
			onDidAttachSession: Event.None,
			onDidRequestRevealExecution: Event.None,
		});
		const reactComponentContainer = stubInterface<IReactComponentContainer>({
			onSizeChanged: Event.None,
			onVisibilityChanged: Event.None,
			onSaveScrollPosition: Event.None,
			onRestoreScrollPosition: Event.None,
			onFocused: Event.None,
		});
		rtl.render(
			<ConsoleInstance
				active
				height={400}
				positronConsoleInstance={positronConsoleInstance}
				reactComponentContainer={reactComponentContainer}
				width={600}
			/>
		);
	}

	/**
	 * Renders a console, right-clicks it, and returns the labels of the menu it shows.
	 * @param sessionMode The mode of the console's session.
	 * @returns The menu's actions, by label. Separators are left out.
	 */
	async function openContextMenu(sessionMode: LanguageRuntimeSessionMode): Promise<Map<string, IAction>> {
		renderConsole(sessionMode);

		await userEvent.setup().pointer({ keys: '[MouseRight]', target: screen.getByRole('tabpanel') });
		await vi.waitFor(() => expect(showContextMenu).toHaveBeenCalledOnce());
		const actions = showContextMenu.mock.calls[0][0].getActions();
		return new Map(actions.filter(action => action.label).map(action => [action.label, action]));
	}

	it('offers Rename Console for the console', async () => {
		const actions = await openContextMenu(LanguageRuntimeSessionMode.Console);

		actions.get('Rename Console...')?.run();

		expect({
			labels: [...actions.keys()],
			commands: executeCommand.mock.calls,
		}).toMatchInlineSnapshot(`
			{
			  "commands": [
			    [
			      "workbench.action.language.runtime.renameSession",
			      "r",
			    ],
			  ],
			  "labels": [
			    "Copy",
			    "Paste",
			    "Select All",
			    "Rename Console...",
			  ],
			}
		`);
	});

	it('leaves out Rename Console for a notebook console', async () => {
		const actions = await openContextMenu(LanguageRuntimeSessionMode.Notebook);

		expect([...actions.keys()]).toEqual(['Copy', 'Paste', 'Select All']);
	});

	it('leaves out Rename Console for a console whose session never connected', async () => {
		vi.spyOn(ctx.reactServices.runtimeSessionService, 'getSession').mockReturnValue(undefined);

		const actions = await openContextMenu(LanguageRuntimeSessionMode.Console);

		expect([...actions.keys()]).toEqual(['Copy', 'Paste', 'Select All']);
	});

	it('offers Rename Console while the tab list is visible too', async () => {
		consoleContext.consoleTabListVisible = true;

		const actions = await openContextMenu(LanguageRuntimeSessionMode.Console);

		expect([...actions.keys()]).toEqual(['Copy', 'Paste', 'Select All', 'Rename Console...']);
	});
	it('with the New UI on, there are no console tabs, so the console is a region named for its session', () => {
		setNewUIEnabled(true);
		try {
			renderConsole(LanguageRuntimeSessionMode.Console);

			expect(screen.getByRole('region', { name: 'Console: R 4.4.1' })).toBeInTheDocument();
		} finally {
			setNewUIEnabled(false);
		}
	});
	it('with the New UI on, the console\'s name follows a rename', () => {
		const onDidUpdateSessionName = ctx.disposables.add(new Emitter<ILanguageRuntimeSession>());
		Object.defineProperty(ctx.reactServices.runtimeSessionService, 'onDidUpdateSessionName', { value: onDidUpdateSessionName.event, configurable: true });
		setNewUIEnabled(true);
		try {
			renderConsole(LanguageRuntimeSessionMode.Console);

			act(() => onDidUpdateSessionName.fire(stubInterface<ILanguageRuntimeSession>({
				sessionId: 'r',
				dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'Analysis', currentNotebookUri: undefined }),
			})));

			expect(screen.getByRole('region', { name: 'Console: Analysis' })).toBeInTheDocument();
		} finally {
			setNewUIEnabled(false);
		}
	});
});
