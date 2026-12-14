/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { isMacintosh, OS } from '../../../../../base/common/platform.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpression, ContextKeyExprType, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { createSimpleKeybinding } from '../../../../../base/common/keybindings.js';
import { PositronNewUIDisabledContext } from '../../common/newUIContextKeys.js';
import '../../../../browser/actions/layoutActions.js';
import '../../../../browser/parts/panel/panelActions.js';
import '../../../../browser/parts/auxiliarybar/auxiliaryBarActions.js';
import '../../browser/newUI.contribution.js';

const NEW_UI_KEY = 'positronNewUI.enabled';

function context(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

/** Resolves a key press against every default keybinding, as the workbench does. */
function resolveKey(keybinding: number, values: Record<string, unknown>): string | null {
	const items = KeybindingsRegistry.getDefaultKeybindings()
		.filter(item => item.keybinding)
		.map(item => new ResolvedKeybindingItem(
			USLayoutResolvedKeybinding.resolveKeybinding(item.keybinding!, OS)[0],
			item.command, item.commandArgs, item.when ?? undefined, true, item.extensionId, item.isBuiltinExtension,
		));
	const resolver = new KeybindingResolver(items, [], () => { });
	const chord = createSimpleKeybinding(keybinding, OS);
	const result = resolver.resolve(context(values), [], USLayoutResolvedKeybinding.getDispatchStr(chord)!);
	return result.kind === ResultKind.KbFound ? result.commandId : null;
}

/** The commands, other than the New UI's own, whose precondition reads whether the New UI is on. */
function commandsGatedOnNewUI(): { id: string; precondition: ContextKeyExpression }[] {
	return [...MenuRegistry.getCommands().values()]
		.filter(command => !command.id.startsWith('positron.newUI.') && command.precondition?.keys().includes(NEW_UI_KEY))
		.map(command => ({ id: command.id, precondition: command.precondition! }));
}

describe('with the New UI off', () => {
	it('resolves Cmd+J to Toggle Panel, and to the right column toggle with the New UI on', () => {
		const cmdJ = KeyMod.CtrlCmd | KeyCode.KeyJ;
		expect({
			off: resolveKey(cmdJ, {}),
			on: resolveKey(cmdJ, { [NEW_UI_KEY]: true }),
		}).toEqual({ off: 'workbench.action.togglePanel', on: 'positron.newUI.toggleRightColumn' });
	});

	it('leaves Delete and Cmd+Backspace alone, and closes the focused right column tab only with the New UI on', () => {
		const TAB_FOCUSED = 'positronNewUI.rightColumnTabFocused';
		const closeKey = isMacintosh ? KeyMod.CtrlCmd | KeyCode.Backspace : KeyCode.Delete;
		expect({
			off: resolveKey(closeKey, {}),
			// The tab row sets this key only with the New UI on. The binding also names the New UI
			// key, so it stays off even if the tab key were set.
			offWithTabFocused: resolveKey(closeKey, { [TAB_FOCUSED]: true }),
			onElsewhere: resolveKey(closeKey, { [NEW_UI_KEY]: true }),
			onWithTabFocused: resolveKey(closeKey, { [NEW_UI_KEY]: true, [TAB_FOCUSED]: true }),
			onWithTabFocusedDelete: resolveKey(KeyCode.Delete, { [NEW_UI_KEY]: true, [TAB_FOCUSED]: true }),
		}).toEqual({
			off: null,
			offWithTabFocused: null,
			onElsewhere: null,
			onWithTabFocused: 'positron.newUI.closeRightColumnTab',
			onWithTabFocusedDelete: 'positron.newUI.closeRightColumnTab',
		});
	});

	it('reads the New UI term as true when the key is unset, as in a window with the New UI off', () => {
		expect({
			unset: PositronNewUIDisabledContext.evaluate(context({})),
			off: PositronNewUIDisabledContext.evaluate(context({ [NEW_UI_KEY]: false })),
			on: PositronNewUIDisabledContext.evaluate(context({ [NEW_UI_KEY]: true })),
		}).toEqual({ unset: true, off: true, on: false });
	});

	it('only adds the New UI term to each gated command, so its precondition is upstream\'s with the New UI off', () => {
		const gated = commandsGatedOnNewUI();
		expect(gated.map(command => command.id)).toEqual(expect.arrayContaining([
			'workbench.action.togglePanel',
			'workbench.action.focusPanel',
			'workbench.action.toggleMaximizedPanel',
			'workbench.action.maximizePanel',
			'workbench.action.minimizePanel',
			'workbench.action.restorePanel',
			'workbench.action.positionPanelLeft',
			'workbench.action.positionPanelRight',
			'workbench.action.positionPanelBottom',
			'workbench.action.positionPanelTop',
			'workbench.action.alignPanelLeft',
			'workbench.action.alignPanelRight',
			'workbench.action.alignPanelCenter',
			'workbench.action.alignPanelJustify',
			'workbench.action.movePanelToSecondarySideBar',
			'workbench.action.moveSecondarySideBarToPanel',
			'workbench.action.previousPanelView',
			'workbench.action.nextPanelView',
			'workbench.action.resetViewLocations',
			'workbench.action.moveView',
			'workbench.action.moveFocusedView',
			'workbench.action.resetFocusedViewLocation',
			'workbench.action.positronFourPaneDataScienceLayout',
		]));
		// `and` rewrites an AND over an OR into an OR of ANDs, so each branch must carry the term.
		const termIsDirectPart = (precondition: ContextKeyExpression): boolean =>
			precondition.equals(PositronNewUIDisabledContext)
			|| (precondition.type === ContextKeyExprType.And && precondition.expr.some(part => part.equals(PositronNewUIDisabledContext)))
			|| (precondition.type === ContextKeyExprType.Or && precondition.expr.every(termIsDirectPart));
		const paletteGated = MenuRegistry.getMenuItems(MenuId.CommandPalette)
			.filter(isIMenuItem)
			.filter(item => !item.command.id.startsWith('positron.newUI.') && item.when?.keys().includes(NEW_UI_KEY))
			.map(item => ({ id: item.command.id, precondition: item.when! }));
		expect([...gated, ...paletteGated].filter(command => !termIsDirectPart(command.precondition)).map(command => command.id)).toEqual([]);
	});

	it('shows the panel items in View > Appearance and the layout menu, and hides them with the New UI on', () => {
		/** The panel items in both menus, shown in a window with these context values, or all of them. */
		const panelItems = (values?: Record<string, unknown>) => [MenuId.MenubarAppearanceMenu, MenuId.LayoutControlMenuSubmenu].flatMap(menu => MenuRegistry.getMenuItems(menu)
			.filter(item => isIMenuItem(item)
				? item.command.id === 'workbench.action.togglePanel'
				: item.submenu === MenuId.PanelPositionMenu || item.submenu === MenuId.PanelAlignmentMenu)
			.filter(item => !values || !item.when || item.when.evaluate(context(values)))
			.map(item => `${menu.id}: ${isIMenuItem(item) ? item.command.id : item.submenu.id}`));
		expect({ registered: panelItems().length, off: panelItems({}), on: panelItems({ [NEW_UI_KEY]: true }) })
			.toEqual({ registered: 4, off: panelItems(), on: [] });
	});

	it('keeps the Secondary Side Bar commands enabled with the New UI on', () => {
		const ids = [
			'workbench.action.toggleAuxiliaryBar',
			'workbench.action.closeAuxiliaryBar',
			'workbench.action.focusAuxiliaryBar',
			'workbench.action.showAuxiliaryBar',
		];
		const gated = ids.filter(id => MenuRegistry.getCommand(id)?.precondition?.keys().includes(NEW_UI_KEY));
		expect({ registered: ids.filter(id => MenuRegistry.getCommand(id)).length, gated }).toEqual({ registered: ids.length, gated: [] });
	});
});
