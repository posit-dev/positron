/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isISubmenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { IContext } from '../../../../../../platform/contextkey/common/contextkey.js';
import '../../activitybarPart.js';

/** A context where every key is unset except the ones given. */
function contextWith(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

/** Whether the Activity Bar Position submenu shows in a menu, for a context. */
function showsPositionMenu(menu: MenuId, values: Record<string, unknown>): boolean {
	return MenuRegistry.getMenuItems(menu)
		.filter(isISubmenuItem)
		.filter(item => item.submenu === MenuId.ActivityBarPositionMenu)
		.some(item => item.when?.evaluate(contextWith(values)) ?? true);
}

describe('Activity Bar Position submenu', () => {
	const sideBarTitle = { viewContainerLocation: 'sidebar' };

	it('shows on a view title and in the Appearance menu with work modes off', () => {
		expect({
			viewTitle: showsPositionMenu(MenuId.ViewContainerTitleContext, { ...sideBarTitle, 'positronWorkModes.enabled': false }),
			appearance: showsPositionMenu(MenuId.MenubarAppearanceMenu, { 'positronWorkModes.enabled': false }),
		}).toEqual({ viewTitle: true, appearance: true });
	});

	it('is hidden with work modes on, since there is no activity bar to move', () => {
		expect({
			viewTitle: showsPositionMenu(MenuId.ViewContainerTitleContext, { ...sideBarTitle, 'positronWorkModes.enabled': true }),
			appearance: showsPositionMenu(MenuId.MenubarAppearanceMenu, { 'positronWorkModes.enabled': true }),
		}).toEqual({ viewTitle: false, appearance: false });
	});
});
