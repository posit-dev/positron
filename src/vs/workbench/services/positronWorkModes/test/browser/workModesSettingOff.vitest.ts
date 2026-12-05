/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { OS } from '../../../../../base/common/platform.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpression, ContextKeyExprType, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { USLayoutResolvedKeybinding } from '../../../../../platform/keybinding/common/usLayoutResolvedKeybinding.js';
import { createSimpleKeybinding } from '../../../../../base/common/keybindings.js';
import { PositronWorkModesDisabledContext } from '../../common/workModesContextKeys.js';
import '../../../../browser/actions/layoutActions.js';
import '../../../../browser/parts/panel/panelActions.js';
import '../../browser/workModes.contribution.js';

const WORK_MODES_KEY = 'positronWorkModes.enabled';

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

/** The commands, other than work modes' own, whose precondition reads whether work modes are on. */
function commandsGatedOnWorkModes(): { id: string; precondition: ContextKeyExpression }[] {
	return [...MenuRegistry.getCommands().values()]
		.filter(command => !command.id.startsWith('positron.workModes.') && command.precondition?.keys().includes(WORK_MODES_KEY))
		.map(command => ({ id: command.id, precondition: command.precondition! }));
}

describe('with work modes off', () => {
	it('resolves Cmd+J to Toggle Panel, and to the right column toggle with work modes on', () => {
		const cmdJ = KeyMod.CtrlCmd | KeyCode.KeyJ;
		expect({
			off: resolveKey(cmdJ, {}),
			on: resolveKey(cmdJ, { [WORK_MODES_KEY]: true }),
		}).toEqual({ off: 'workbench.action.togglePanel', on: 'positron.workModes.toggleRightColumn' });
	});

	it('reads the work modes term as true when the key is unset, as in a window with work modes off', () => {
		expect({
			unset: PositronWorkModesDisabledContext.evaluate(context({})),
			off: PositronWorkModesDisabledContext.evaluate(context({ [WORK_MODES_KEY]: false })),
			on: PositronWorkModesDisabledContext.evaluate(context({ [WORK_MODES_KEY]: true })),
		}).toEqual({ unset: true, off: true, on: false });
	});

	it('only adds the work modes term to each gated command, so its precondition is upstream\'s with work modes off', () => {
		const gated = commandsGatedOnWorkModes();
		expect(gated.map(command => command.id)).toEqual(expect.arrayContaining([
			'workbench.action.togglePanel',
			'workbench.action.focusPanel',
			'workbench.action.maximizePanel',
			'workbench.action.minimizePanel',
			'workbench.action.restorePanel',
			'workbench.action.positionPanelBottom',
			'workbench.action.alignPanelCenter',
			'workbench.action.movePanelToSecondarySideBar',
			'workbench.action.moveSecondarySideBarToPanel',
			'workbench.action.previousPanelView',
			'workbench.action.nextPanelView',
			'workbench.action.moveView',
			'workbench.action.moveFocusedView',
			'workbench.action.positronFourPaneDataScienceLayout',
		]));
		// `and` rewrites an AND over an OR into an OR of ANDs, so each branch must carry the term.
		const termIsDirectPart = (precondition: ContextKeyExpression): boolean =>
			precondition.equals(PositronWorkModesDisabledContext)
			|| (precondition.type === ContextKeyExprType.And && precondition.expr.some(part => part.equals(PositronWorkModesDisabledContext)))
			|| (precondition.type === ContextKeyExprType.Or && precondition.expr.every(termIsDirectPart));
		const paletteGated = MenuRegistry.getMenuItems(MenuId.CommandPalette)
			.filter(isIMenuItem)
			.filter(item => !item.command.id.startsWith('positron.workModes.') && item.when?.keys().includes(WORK_MODES_KEY))
			.map(item => ({ id: item.command.id, precondition: item.when! }));
		expect([...gated, ...paletteGated].filter(command => !termIsDirectPart(command.precondition)).map(command => command.id)).toEqual([]);
	});
});
