/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { MenuId, MenuRegistry, isIMenuItem } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpression, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { PositronDataExplorerCommandId, registerPositronDataExplorerActions } from '../../browser/positronDataExplorerActions.js';
import { POSITRON_DATA_EXPLORER_IS_DATA_GRID_SHOWN, POSITRON_DATA_EXPLORER_SUMMARY_CARDS_FOCUSED, POSITRON_DATA_EXPLORER_WIDTH_CLASS } from '../../browser/positronDataExplorerContextKeys.js';
import { PositronDataExplorerEditorInput } from '../../browser/positronDataExplorerEditorInput.js';

describe('Data Explorer action preconditions', () => {
	beforeAll(() => {
		registerPositronDataExplorerActions();
	});

	/**
	 * The context of an active Data Explorer with the adaptive layout off. The Data Explorer then
	 * always reports the wide layout, so the editor leaves the width class and data grid keys at
	 * the values it binds them with.
	 */
	const contextKeyService = new MockContextKeyService();
	contextKeyService.createKey('activeEditor', PositronDataExplorerEditorInput.EditorID);
	POSITRON_DATA_EXPLORER_WIDTH_CLASS.bindTo(contextKeyService);
	POSITRON_DATA_EXPLORER_IS_DATA_GRID_SHOWN.bindTo(contextKeyService);
	POSITRON_DATA_EXPLORER_SUMMARY_CARDS_FOCUSED.bindTo(contextKeyService);
	const settingOffContext: IContext = {
		getValue: <T>(key: string) => contextKeyService.getContextKeyValue(key) as T,
	};

	/**
	 * Evaluates an expression in the setting-off context. No expression means always true.
	 */
	function evaluate(expression: ContextKeyExpression | undefined) {
		return expression?.evaluate(settingOffContext) ?? true;
	}

	/**
	 * Gets the when clauses of a command's editor title bar menu items.
	 */
	function editorTitleWhens(commandId: string) {
		return MenuRegistry.getMenuItems(MenuId.EditorTitle)
			.filter(isIMenuItem)
			.filter(item => item.command.id === commandId)
			.map(item => evaluate(item.when));
	}

	it('enables the summary layout and context menu commands with the setting off', () => {
		const commandIds = [
			PositronDataExplorerCommandId.CollapseSummaryAction,
			PositronDataExplorerCommandId.ExpandSummaryAction,
			PositronDataExplorerCommandId.SummaryOnLeftAction,
			PositronDataExplorerCommandId.SummaryOnRightAction,
			PositronDataExplorerCommandId.ShowColumnContextMenuAction,
			PositronDataExplorerCommandId.ShowRowContextMenuAction,
			PositronDataExplorerCommandId.ShowCellContextMenuAction,
		];
		expect(commandIds.map(id => [id, evaluate(MenuRegistry.getCommand(id)?.precondition)]))
			.toEqual(commandIds.map(id => [id, true]));
	});

	it('shows the summary layout toggles in the editor title menu with the setting off', () => {
		expect({
			summaryOnLeft: editorTitleWhens(PositronDataExplorerCommandId.SummaryOnLeftAction),
			summaryOnRight: editorTitleWhens(PositronDataExplorerCommandId.SummaryOnRightAction),
		}).toEqual({ summaryOnLeft: [true], summaryOnRight: [true] });
	});

	it('does not bind the summary card keys with the setting off', () => {
		const cardCommandIds: string[] = [
			PositronDataExplorerCommandId.FocusNextSummaryCardAction,
			PositronDataExplorerCommandId.FocusPreviousSummaryCardAction,
			PositronDataExplorerCommandId.FocusFirstSummaryCardAction,
			PositronDataExplorerCommandId.FocusLastSummaryCardAction,
		];
		const cardKeybindings = KeybindingsRegistry.getDefaultKeybindings()
			.filter(keybinding => keybinding.command && cardCommandIds.includes(keybinding.command));
		expect({
			count: cardKeybindings.length,
			matching: cardKeybindings.filter(keybinding => evaluate(keybinding.when ?? undefined)).length,
		}).toEqual({ count: 4, matching: 0 });
	});

	it('keeps the summary layout toggles in the editor title menu, disabled, in the narrow layout', () => {
		const narrowContextKeyService = new MockContextKeyService();
		narrowContextKeyService.createKey('activeEditor', PositronDataExplorerEditorInput.EditorID);
		POSITRON_DATA_EXPLORER_WIDTH_CLASS.bindTo(narrowContextKeyService).set('narrow');
		const narrowContext: IContext = {
			getValue: <T>(key: string) => narrowContextKeyService.getContextKeyValue(key) as T,
		};
		const commandIds = [PositronDataExplorerCommandId.SummaryOnLeftAction, PositronDataExplorerCommandId.SummaryOnRightAction];
		expect(commandIds.map(id => ({
			shown: MenuRegistry.getMenuItems(MenuId.EditorTitle)
				.filter(isIMenuItem)
				.filter(item => item.command.id === id)
				.map(item => item.when?.evaluate(narrowContext) ?? true),
			enabled: MenuRegistry.getCommand(id)?.precondition?.evaluate(narrowContext) ?? true,
		}))).toEqual([{ shown: [true], enabled: false }, { shown: [true], enabled: false }]);
	});
});
