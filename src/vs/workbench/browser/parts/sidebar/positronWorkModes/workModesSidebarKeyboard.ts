/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { ILocalizedString, localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { PositronWorkModesEnabledContext } from '../../../../services/positronWorkModes/common/workModesContextKeys.js';

/**
 * True while focus is in one of the left column's work modes lists: the mode
 * list or Setup. The arrow key commands below apply only then.
 */
export const PositronWorkModesSidebarListFocusContext = new RawContextKey<boolean>('positronWorkModesSidebarListFocus', false, localize('positron.workModes.sidebarListFocus', "Whether focus is in the work modes mode list or Setup list."));

/** The attribute on the element that holds one list's items. */
export const ROVING_GROUP_ATTRIBUTE = 'data-positron-roving-group';

/** The attribute on each item that arrow keys move focus between. */
export const ROVING_ITEM_ATTRIBUTE = 'data-positron-roving-item';

/** When the arrow key commands run: work modes on and focus in one of the lists. */
export const WORK_MODES_SIDEBAR_ARROW_KEY_WHEN = ContextKeyExpr.and(PositronWorkModesEnabledContext, PositronWorkModesSidebarListFocusContext);

type FocusMove = 'next' | 'previous' | 'first' | 'last';

/**
 * Moves focus between the items of the list that holds the focused element.
 * Does nothing when focus is not on an item. Exported for tests.
 */
export function moveFocusInList(move: FocusMove, activeElement: Element | null = getActiveElement()): void {
	if (!isHTMLElement(activeElement)) {
		return;
	}
	const group = activeElement.closest(`[${ROVING_GROUP_ATTRIBUTE}]`);
	if (!group) {
		return;
	}
	// React renders the items, so the command has no handles to them. It finds them by attribute.
	// eslint-disable-next-line no-restricted-syntax
	const items = Array.from(group.querySelectorAll(`[${ROVING_ITEM_ATTRIBUTE}]`)).filter(isHTMLElement);
	const index = items.indexOf(activeElement);
	if (index < 0 || items.length === 0) {
		return;
	}
	let target: number;
	switch (move) {
		case 'next': target = Math.min(index + 1, items.length - 1); break;
		case 'previous': target = Math.max(index - 1, 0); break;
		case 'first': target = 0; break;
		case 'last': target = items.length - 1; break;
	}
	items[target].focus();
}

/** Registers one arrow key command. Users can rebind it in the Keyboard Shortcuts editor. */
function registerFocusMoveAction(id: string, title: ILocalizedString, move: FocusMove, primary: KeyCode): void {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id,
				title,
				f1: false,
				precondition: PositronWorkModesEnabledContext,
				keybinding: {
					primary,
					weight: KeybindingWeight.WorkbenchContrib,
					when: WORK_MODES_SIDEBAR_ARROW_KEY_WHEN,
				},
			});
		}

		run(): void {
			moveFocusInList(move);
		}
	});
}

registerFocusMoveAction('positron.workModes.sidebar.focusNext', localize2('positron.workModes.sidebar.focusNext', "Focus Next Item in Work Modes List"), 'next', KeyCode.DownArrow);
registerFocusMoveAction('positron.workModes.sidebar.focusPrevious', localize2('positron.workModes.sidebar.focusPrevious', "Focus Previous Item in Work Modes List"), 'previous', KeyCode.UpArrow);
registerFocusMoveAction('positron.workModes.sidebar.focusFirst', localize2('positron.workModes.sidebar.focusFirst', "Focus First Item in Work Modes List"), 'first', KeyCode.Home);
registerFocusMoveAction('positron.workModes.sidebar.focusLast', localize2('positron.workModes.sidebar.focusLast', "Focus Last Item in Work Modes List"), 'last', KeyCode.End);
