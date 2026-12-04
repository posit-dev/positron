/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpression, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { ToggleAuxiliaryBarAction } from '../../../../browser/parts/auxiliarybar/auxiliaryBarActions.js';
import { ActivityBarPosition, LayoutSettings } from '../../../../services/layout/browser/layoutService.js';
import { HideRightColumnViewAction } from '../../browser/rightColumn.contribution.js';

/** A context where every key is unset except the ones given. */
function contextWith(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

/** The `when` of the right column title menu item that runs a command. */
function titleMenuWhen(commandId: string): ContextKeyExpression | undefined {
	const item = MenuRegistry.getMenuItems(MenuId.AuxiliaryBarTitle)
		.find(item => isIMenuItem(item) && item.command.id === commandId);
	if (!item) {
		throw new Error(`No right column title menu item runs ${commandId}`);
	}
	return item.when;
}

describe('Right column title buttons with work modes off', () => {
	// The window main has: no work modes key, and the activity bar where it starts.
	const workModesOff = contextWith({ [`config.${LayoutSettings.ACTIVITY_BAR_LOCATION}`]: ActivityBarPosition.DEFAULT });

	it('shows the upstream X and hides Hide View', () => {
		const hideView = MenuRegistry.getCommand(HideRightColumnViewAction.ID);
		expect({
			upstreamX: titleMenuWhen(ToggleAuxiliaryBarAction.ID)?.evaluate(workModesOff),
			hideViewMenu: titleMenuWhen(HideRightColumnViewAction.ID)?.evaluate(workModesOff),
			hideViewPrecondition: hideView?.precondition?.evaluate(workModesOff),
		}).toEqual({ upstreamX: true, hideViewMenu: false, hideViewPrecondition: false });
	});
});
