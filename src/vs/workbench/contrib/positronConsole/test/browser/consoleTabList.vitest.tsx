/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { TestPositronConsoleInstance, TestPositronConsoleService } from '../../../../services/positronConsole/test/browser/testPositronConsoleService.js';
import { IRuntimeSessionMetadata } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ConsoleTabList } from '../../browser/components/consoleTabList.js';
import { PositronConsoleContextProvider } from '../../browser/positronConsoleContext.js';

/**
 * Run as Windows or Linux, where Shift+F10 and the Menu key also fire a contextmenu event.
 */
vi.mock('../../../../../base/common/platform.js', async importOriginal => ({
	...await importOriginal<typeof import('../../../../../base/common/platform.js')>(),
	isMacintosh: false,
}));

/**
 * Mock the tabs. These tests observe only the tab list itself.
 */
vi.mock('../../browser/components/consoleTab.js', () => ({
	ConsoleTab: () => null,
}));

describe('ConsoleTabList', () => {
	const showContextMenu = vi.fn<(delegate: IContextMenuDelegate) => void>();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IContextMenuService, { showContextMenu })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	/**
	 * Adds a console instance to the console service.
	 * @param sessionId The session ID.
	 */
	function addConsoleInstance(sessionId: string): void {
		const sessionMetadata: IRuntimeSessionMetadata = {
			sessionId,
			sessionMode: LanguageRuntimeSessionMode.Console,
			notebookUri: undefined,
			createdTimestamp: 0,
			startReason: 'test',
			owner: 'user',
		};
		const instance = new TestPositronConsoleInstance(
			sessionId,
			sessionId,
			sessionMetadata,
			stubInterface<ILanguageRuntimeMetadata>({ languageId: 'python' })
		);
		(ctx.get(IPositronConsoleService) as TestPositronConsoleService).addTestConsoleInstance(instance);
	}

	it('draws the themed Positron scrollbar on the session list', () => {
		rtl.render(
			<PositronConsoleContextProvider>
				<ConsoleTabList height={160} width={200} />
			</PositronConsoleContextProvider>
		);
		expect(screen.getByRole('tablist')).toHaveClass('positron-scrollbar');
	});

	it('opens the context menu once for Shift+F10 on Windows and Linux: from the contextmenu event, not the key', async () => {
		addConsoleInstance('tab-list-1');
		addConsoleInstance('tab-list-2');
		rtl.render(
			<PositronConsoleContextProvider>
				<ConsoleTabList height={400} width={200} />
			</PositronConsoleContextProvider>
		);
		const user = userEvent.setup();
		const tabList = screen.getByRole('tablist');
		tabList.focus();

		// The key alone opens nothing on these platforms...
		await user.keyboard('{Shift>}{F10}{/Shift}');
		const menusAfterKey = showContextMenu.mock.calls.length;

		// ...because the browser follows it with a contextmenu event, which opens the menu.
		await user.pointer({ keys: '[MouseRight]', target: tabList });

		expect({ menusAfterKey, menusAfterContextMenuEvent: showContextMenu.mock.calls.length })
			.toEqual({ menusAfterKey: 0, menusAfterContextMenuEvent: 1 });
	});
});
