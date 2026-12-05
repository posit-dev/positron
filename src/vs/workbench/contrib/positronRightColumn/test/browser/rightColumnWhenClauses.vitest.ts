/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IMenuItem, isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { ToggleAuxiliaryBarAction } from '../../../../browser/parts/auxiliarybar/auxiliaryBarActions.js';
import { ActivityBarPosition, LayoutSettings } from '../../../../services/layout/browser/layoutService.js';
import { HideRightColumnViewAction } from '../../browser/rightColumn.contribution.js';

/** A context where every key is unset except the ones given. */
function contextWith(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

/** The right column title menu item that runs a command. */
function titleMenuItem(commandId: string): IMenuItem {
	const item = MenuRegistry.getMenuItems(MenuId.AuxiliaryBarTitle)
		.find((item): item is IMenuItem => isIMenuItem(item) && item.command.id === commandId);
	if (!item) {
		throw new Error(`No right column title menu item runs ${commandId}`);
	}
	return item;
}

describe('Right column title buttons with work modes off', () => {
	// The window main has: no work modes key, and the activity bar where it starts.
	const workModesOff = contextWith({ [`config.${LayoutSettings.ACTIVITY_BAR_LOCATION}`]: ActivityBarPosition.DEFAULT });

	it('shows the upstream X and hides Hide Tab', () => {
		const hideTab = titleMenuItem(HideRightColumnViewAction.ID);
		expect({
			upstreamX: titleMenuItem(ToggleAuxiliaryBarAction.ID).when?.evaluate(workModesOff),
			hideViewMenu: hideTab.when?.evaluate(workModesOff),
			hideViewPrecondition: hideTab.command.precondition?.evaluate(workModesOff),
		}).toEqual({ upstreamX: true, hideViewMenu: false, hideViewPrecondition: false });
	});
});
