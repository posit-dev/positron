/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Action } from '../../../../../base/common/actions.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleService, PositronConsoleState } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { TestPositronConsoleInstance, TestPositronConsoleService } from '../../../../services/positronConsole/test/browser/testPositronConsoleService.js';
import { IRuntimeSessionMetadata, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';

/**
 * The index the item last told the select box to select.
 */
const selectBoxState = vi.hoisted(() => ({ selectedIndex: undefined as number | undefined }));

// The real select box sets options.length, which happy-dom doesn't support. Record the options
// the item hands it instead.
vi.mock('../../../../../base/browser/ui/selectBox/selectBox.js', async importOriginal => {
	const actual = await importOriginal<typeof import('../../../../../base/browser/ui/selectBox/selectBox.js')>();
	const { Disposable } = await import('../../../../../base/common/lifecycle.js');
	const { Emitter } = await import('../../../../../base/common/event.js');
	class FakeSelectBox extends Disposable {
		readonly onDidSelect = this._register(new Emitter<{ selected: string; index: number }>()).event;
		setOptions(_options: unknown, selected?: number): void {
			selectBoxState.selectedIndex = selected;
		}
		select(index: number): void {
			selectBoxState.selectedIndex = index;
		}
		setFocusable(): void { }
		render(): void { }
		focus(): void { }
		blur(): void { }
		setEnabled(): void { }
		setAriaLabel(): void { }
	}
	return { ...actual, SelectBox: FakeSelectBox };
});
import { PositronConsoleTabsCommandId } from '../../common/positronConsoleTabsCommands.js';
import { getSwitchConsoleOptions, SwitchConsoleActionViewItem } from '../../browser/switchConsoleActionViewItem.js';

/**
 * Creates a console instance.
 * @param sessionId The session ID.
 * @param sessionName The session name.
 * @param createdTimestamp When the session was created.
 * @param notebookUri The notebook the session belongs to, for a notebook console.
 */
function createConsoleInstance(
	sessionId: string,
	sessionName: string,
	createdTimestamp: number,
	notebookUri?: URI
): TestPositronConsoleInstance {
	const sessionMetadata: IRuntimeSessionMetadata = {
		sessionId,
		sessionMode: notebookUri ? LanguageRuntimeSessionMode.Notebook : LanguageRuntimeSessionMode.Console,
		notebookUri,
		createdTimestamp,
		startReason: 'test',
		owner: 'user',
	};
	return new TestPositronConsoleInstance(
		sessionId,
		sessionName,
		sessionMetadata,
		stubInterface<ILanguageRuntimeMetadata>({ languageId: 'python' })
	);
}

describe('getSwitchConsoleOptions', () => {
	it('lists consoles oldest first, then a separator and Show Tabs', () => {
		const newer = createConsoleInstance('newer', 'R 4.5.0', 2);
		const older = createConsoleInstance('older', 'Python 3.13.0', 1);

		const { options, commandArgs, showTabsIndex, selectedIndex } = getSwitchConsoleOptions([newer, older], 'newer');

		expect({
			texts: options.map(option => option.isSeparator ? '<separator>' : option.text),
			commandArgs,
			showTabsIndex,
			selectedIndex,
		}).toMatchInlineSnapshot(`
			{
			  "commandArgs": [
			    "older",
			    "newer",
			    "",
			    "",
			  ],
			  "selectedIndex": 1,
			  "showTabsIndex": 3,
			  "texts": [
			    "Python 3.13.0",
			    "R 4.5.0",
			    "<separator>",
			    "Show Tabs",
			  ],
			}
		`);
	});

	it('marks exited consoles and names notebook consoles after their notebook', () => {
		const exited = createConsoleInstance('exited', 'Python 3.13.0', 1);
		exited.setState(PositronConsoleState.Exited);
		const notebook = createConsoleInstance('notebook', 'Python 3.13.0', 2, URI.file('/work/analysis.ipynb'));

		const { options } = getSwitchConsoleOptions([exited, notebook], 'notebook');

		expect(options.slice(0, 2).map(option => option.text)).toEqual(['Python 3.13.0 (Exited)', 'analysis.ipynb']);
	});

	it('selects the first console when no console is active', () => {
		const instance = createConsoleInstance('only', 'Python 3.13.0', 1);

		expect(getSwitchConsoleOptions([instance], undefined).selectedIndex).toBe(0);
	});
});

describe('SwitchConsoleActionViewItem', () => {
	const executeCommand = vi.fn(async () => undefined);
	const ctx = createLightTestContainer()
		.stub(IRuntimeSessionService, { onDidUpdateSessionName: Event.None })
		.stub(ICommandService, { executeCommand })
		.stub(IContextViewService, {})
		.stub(IConfigurationService, new TestConfigurationService())
		.build();

	/**
	 * Exposes the option picking that the select box does when the user picks an option.
	 */
	class TestSwitchConsoleActionViewItem extends SwitchConsoleActionViewItem {
		pick(index: number): void {
			this.runAction('', index);
		}
	}

	/**
	 * Gives each test its own console service.
	 */
	function useConsoleService(): TestPositronConsoleService {
		const consoleService = new TestPositronConsoleService();
		ctx.instantiationService.stub(IPositronConsoleService, consoleService);
		return consoleService;
	}

	function createItem(): { item: TestSwitchConsoleActionViewItem; run: ReturnType<typeof vi.fn> } {
		const run = vi.fn();
		const action = ctx.disposables.add(new Action('switchConsole', 'Switch Console', undefined, true, run));
		const item = ctx.disposables.add(ctx.instantiationService.createInstance(TestSwitchConsoleActionViewItem, action));
		return { item, run };
	}

	it('runs Switch Console with the picked session ID, and Show Tabs for the Show Tabs item', () => {
		const consoleService = useConsoleService();
		consoleService.addTestConsoleInstance(createConsoleInstance('first', 'Python 3.13.0', 1));
		consoleService.addTestConsoleInstance(createConsoleInstance('second', 'R 4.5.0', 2));
		const { item, run } = createItem();

		item.pick(1);
		item.pick(3);

		expect({
			switchConsoleArgs: run.mock.calls.map(call => call[0]),
			commands: executeCommand.mock.calls,
		}).toEqual({
			switchConsoleArgs: ['second'],
			commands: [[PositronConsoleTabsCommandId.ShowTabs, { focusConsole: true }]],
		});
	});

	it('picks up a console started after it was created', () => {
		const consoleService = useConsoleService();
		consoleService.addTestConsoleInstance(createConsoleInstance('first', 'Python 3.13.0', 1));
		const { item, run } = createItem();

		consoleService.addTestConsoleInstance(createConsoleInstance('second', 'R 4.5.0', 2));
		item.pick(1);

		expect(run).toHaveBeenCalledWith('second');
	});

	it('selects the active console again after a pick that does not change it', async () => {
		const consoleService = useConsoleService();
		consoleService.addTestConsoleInstance(createConsoleInstance('first', 'Python 3.13.0', 1));
		consoleService.addTestConsoleInstance(createConsoleInstance('second', 'R 4.5.0', 2));
		const { item } = createItem();
		const activeIndex = selectBoxState.selectedIndex;

		// The select box shows the picked option, but the command run does not switch consoles.
		selectBoxState.selectedIndex = 1 - activeIndex!;
		item.pick(selectBoxState.selectedIndex);

		await vi.waitFor(() => expect(selectBoxState.selectedIndex).toBe(activeIndex));
	});
});
