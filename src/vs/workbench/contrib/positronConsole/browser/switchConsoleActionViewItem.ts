/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import './switchConsoleActionViewItem.css';

import { localize } from '../../../../nls.js';
import { IAction } from '../../../../base/common/actions.js';
import { DisposableMap } from '../../../../base/common/lifecycle.js';
import { SelectActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { ISelectOptionItem, SeparatorSelectOption } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable, selectBorder } from '../../../../platform/theme/common/colorRegistry.js';
import { hasNativeContextMenu } from '../../../../platform/window/common/window.js';
import { IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IPositronConsoleInstance, IPositronConsoleService, PositronConsoleState } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { getSessionDisplayName } from '../common/sessionDisplayUtils.js';
import { IConsoleTabsCommandOptions, PositronConsoleTabsCommandId, switchConsoleShowTabsTitle } from '../common/positronConsoleTabsCommands.js';

/**
 * The options of the Switch Console dropdown, and what picking each one does.
 */
export interface ISwitchConsoleOptions {
	/** The options, in the order the dropdown lists them. */
	readonly options: ISelectOptionItem[];
	/** For each console's option, the session ID the Switch Console command receives. */
	readonly commandArgs: string[];
	/** The index of the "Show Tabs" option, which runs the Show Tabs command instead. */
	readonly showTabsIndex: number;
	/** The index of the active console's option. */
	readonly selectedIndex: number;
}

/**
 * Builds the options of the Switch Console dropdown. The dropdown lists the same consoles as the
 * console tab list, in the same order (oldest first), followed by a separator and "Show Tabs".
 * @param consoleInstances The console instances.
 * @param activeSessionId The session ID of the active console, if there is one.
 * @returns The options.
 */
export function getSwitchConsoleOptions(
	consoleInstances: readonly IPositronConsoleInstance[],
	activeSessionId: string | undefined
): ISwitchConsoleOptions {
	const sortedInstances = [...consoleInstances].sort((a, b) =>
		a.sessionMetadata.createdTimestamp - b.sessionMetadata.createdTimestamp
	);

	const options: ISelectOptionItem[] = [];
	const commandArgs: string[] = [];
	for (const instance of sortedInstances) {
		const name = getSessionDisplayName({
			notebookUri: instance.sessionMetadata.notebookUri,
			sessionName: instance.sessionName,
		});
		options.push({
			text: instance.state === PositronConsoleState.Exited ?
				localize('positron.console.switchConsole.exited', "{0} (Exited)", name) :
				name
		});
		commandArgs.push(instance.sessionId);
	}

	options.push(SeparatorSelectOption);
	commandArgs.push('');
	const showTabsIndex = options.length;
	options.push({ text: switchConsoleShowTabsTitle });
	commandArgs.push('');

	const activeIndex = sortedInstances.findIndex(instance => instance.sessionId === activeSessionId);
	return { options, commandArgs, showTabsIndex, selectedIndex: Math.max(activeIndex, 0) };
}

/**
 * The Switch Console dropdown in the Console view title. It shows the active console and switches
 * consoles while the console tab list is hidden. Its last item shows the tab list again.
 */
export class SwitchConsoleActionViewItem extends SelectActionViewItem {
	/**
	 * For each option, the argument the Switch Console command receives when it is picked.
	 */
	private _commandArgs: string[] = [];

	/**
	 * The index of the "Show Tabs" option.
	 */
	private _showTabsIndex = -1;

	/**
	 * The option texts and selected index last set, so that console state changes that do not
	 * change the dropdown (such as busy to ready) do not rebuild it.
	 */
	private _lastOptionsKey = '';

	/**
	 * The state change listeners for each console, keyed by session ID. A console's label changes
	 * when its session exits.
	 */
	private readonly _stateListeners = this._register(new DisposableMap<string>());

	constructor(
		action: IAction,
		@IPositronConsoleService private readonly _positronConsoleService: IPositronConsoleService,
		@ICommandService private readonly _commandService: ICommandService,
		@IRuntimeSessionService runtimeSessionService: IRuntimeSessionService,
		@IContextViewService contextViewService: IContextViewService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super(
			null,
			action,
			[],
			0,
			contextViewService,
			defaultSelectBoxStyles,
			{
				ariaLabel: localize('positron.console.switchConsole.ariaLabel', "Open Consoles."),
				optionsAsChildren: true,
				useCustomDrawn: !hasNativeContextMenu(configurationService),
			}
		);

		this._register(_positronConsoleService.onDidStartPositronConsoleInstance(() => this._updateOptions()));
		this._register(_positronConsoleService.onDidDeletePositronConsoleInstance(() => this._updateOptions()));
		this._register(_positronConsoleService.onDidChangeActivePositronConsoleInstance(() => this._updateOptions()));
		this._register(runtimeSessionService.onDidUpdateSessionName(() => this._updateOptions()));
		this._updateOptions();
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('switch-console');
		container.style.borderColor = asCssVariable(selectBorder);
	}

	/**
	 * Passes the command the session ID of the picked console instead of the option's text.
	 */
	protected override getActionContext(_option: string, index: number): string {
		return this._commandArgs[index] ?? '';
	}

	/**
	 * Runs the command, then reselects the console that is really active. A pick doesn't always
	 * change it, for example "Show Tabs" or a switch that fails.
	 */
	protected override runAction(option: string, index: number): void {
		// "Show Tabs" runs its own command. The dropdown goes away with it, so focus moves to the
		// console.
		const run = index === this._showTabsIndex ?
			this._commandService.executeCommand(PositronConsoleTabsCommandId.ShowTabs, { focusConsole: true } satisfies IConsoleTabsCommandOptions) :
			this.actionRunner.run(this._action, this.getActionContext(option, index));
		Promise.resolve(run).finally(() => {
			// "Show Tabs" hides the dropdown, which disposes this item.
			if (this._store.isDisposed) {
				return;
			}
			this._lastOptionsKey = '';
			this._updateOptions();
		});
	}

	private _updateOptions(): void {
		const consoleInstances = this._positronConsoleService.positronConsoleInstances;

		// Listen for state changes on consoles we have not seen, and stop listening to deleted ones.
		const sessionIds = new Set(consoleInstances.map(instance => instance.sessionId));
		for (const sessionId of [...this._stateListeners.keys()]) {
			if (!sessionIds.has(sessionId)) {
				this._stateListeners.deleteAndDispose(sessionId);
			}
		}
		for (const instance of consoleInstances) {
			if (!this._stateListeners.has(instance.sessionId)) {
				this._stateListeners.set(instance.sessionId, instance.onDidChangeState(() => this._updateOptions()));
			}
		}

		const { options, commandArgs, showTabsIndex, selectedIndex } = getSwitchConsoleOptions(
			consoleInstances,
			this._positronConsoleService.activePositronConsoleInstance?.sessionId
		);
		const optionsKey = JSON.stringify([options.map(option => option.text), commandArgs, selectedIndex]);
		if (optionsKey === this._lastOptionsKey) {
			return;
		}
		this._lastOptionsKey = optionsKey;
		this._commandArgs = commandArgs;
		this._showTabsIndex = showTabsIndex;
		this.setOptions(options, selectedIndex);
	}
}
