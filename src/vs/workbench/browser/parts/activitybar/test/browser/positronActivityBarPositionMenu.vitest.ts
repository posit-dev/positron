/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isISubmenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContext } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ServiceIdentifier, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { setNewUIEnabled } from '../../../../../services/positronNewUI/common/newUIStartup.js';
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

	it('shows on a view title and in the Appearance menu with the New UI off', () => {
		expect({
			viewTitle: showsPositionMenu(MenuId.ViewContainerTitleContext, { ...sideBarTitle, 'positronNewUI.enabled': false }),
			appearance: showsPositionMenu(MenuId.MenubarAppearanceMenu, { 'positronNewUI.enabled': false }),
		}).toEqual({ viewTitle: true, appearance: true });
	});

	it('is hidden with the New UI on, since there is no activity bar to move', () => {
		expect({
			viewTitle: showsPositionMenu(MenuId.ViewContainerTitleContext, { ...sideBarTitle, 'positronNewUI.enabled': true }),
			appearance: showsPositionMenu(MenuId.MenubarAppearanceMenu, { 'positronNewUI.enabled': true }),
		}).toEqual({ viewTitle: false, appearance: false });
	});
});

describe('Activity bar position commands', () => {
	const commandIds = [
		'workbench.action.activityBarLocation.default',
		'workbench.action.activityBarLocation.top',
		'workbench.action.activityBarLocation.bottom',
		'workbench.action.activityBarLocation.hide',
	];

	/** Runs each position command and returns the setting values it wrote. */
	function runAll(): unknown[] {
		const written: unknown[] = [];
		const configurationService = { updateValue: (_key: string, value: unknown) => { written.push(value); } };
		const accessor: ServicesAccessor = {
			get: <T>(id: ServiceIdentifier<T>): T => {
				if (id !== IConfigurationService) {
					throw new Error(`Unexpected service: ${id}`);
				}
				return configurationService as unknown as T;
			},
		};
		for (const id of commandIds) {
			CommandsRegistry.getCommand(id)?.handler(accessor);
		}
		return written;
	}

	afterEach(() => setNewUIEnabled(false));

	it('write the setting with the New UI off', () => {
		expect(runAll()).toEqual(['default', 'top', 'bottom', 'hidden']);
	});

	it('do not write the setting with the New UI on', () => {
		setNewUIEnabled(true);
		expect(runAll()).toEqual([]);
	});
});
