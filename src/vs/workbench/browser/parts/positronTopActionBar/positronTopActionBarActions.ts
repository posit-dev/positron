/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { IsSessionsWindowContext, PositronTopActionBarVisibleContext } from '../../../common/contextkeys.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IWorkbenchLayoutService, LayoutSettings, Parts } from '../../../services/layout/browser/layoutService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { PositronNewUIDisabledContext } from '../../../services/positronNewUI/common/newUIContextKeys.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';

/**
 * The PositronToggleTopActionBarVisibilityAction.
 */
export class PositronToggleTopActionBarVisibilityAction extends Action2 {
	/**
	 * The action ID.
	 */
	static readonly ID = 'workbench.action.positron.toggleTopActionBarVisibility';

	/**
	 * Constructor.
	 */
	constructor() {
		super({
			id: PositronToggleTopActionBarVisibilityAction.ID,
			title: {
				value: localize('positron.toggleTopActionBarVisibility', "Toggle Top Bar Visibility"),
				mnemonicTitle: localize({ key: 'miTopActionBar', comment: ['&& denotes a mnemonic'] }, "&&Top Bar"),
				original: 'Toggle Top Bar Visibility'
			},
			category: Categories.View,
			f1: true,
			// The New UI has no top bar.
			precondition: PositronNewUIDisabledContext,
			toggled: PositronTopActionBarVisibleContext,
			menu: [{
				id: MenuId.MenubarAppearanceMenu,
				group: '1_workbench_layout',
				order: 0,
				// The New UI and the Agents window have no Positron top action bar.
				when: ContextKeyExpr.and(PositronNewUIDisabledContext, IsSessionsWindowContext.negate())
			}]
		});
	}

	/**
	 * Runs the action.
	 * @param accessor The ServicesAccessor.
	 */
	async run(accessor: ServicesAccessor): Promise<void> {
		// A keybinding or another command can run this past the precondition.
		// The New UI keeps the bar hidden, so leave the user's setting alone.
		if (isNewUIEnabled()) {
			return;
		}

		const layoutService = accessor.get(IWorkbenchLayoutService);
		const configurationService = accessor.get(IConfigurationService);

		const visibility = layoutService.isVisible(Parts.POSITRON_TOP_ACTION_BAR_PART, mainWindow);
		const newVisibilityValue = !visibility;

		return configurationService.updateValue(LayoutSettings.TOP_ACTION_BAR_VISIBLE, newVisibilityValue);
	}
}

/**
 * Register the PositronToggleTopActionBarVisibilityAction.
 */
registerAction2(PositronToggleTopActionBarVisibilityAction);

/**
 * The PositronFocusTopActionBarAction.
 */
export class PositronFocusTopActionBarAction extends Action2 {
	/**
	 * The action ID.
	 */
	static readonly ID = 'workbench.action.positron.focusTopActionBar';

	/**
	 * Constructor.
	 */
	constructor() {
		super({
			id: PositronFocusTopActionBarAction.ID,
			title: { value: localize('positron.focusTopActionBar', "Focus Top Bar"), original: 'Focus Top Bar' },
			category: Categories.View,
			f1: true,
			// The New UI has no top bar.
			precondition: PositronNewUIDisabledContext
		});
	}

	/**
	 * Runs the action.
	 * @param accessor The ServicesAccessor.
	 */
	async run(accessor: ServicesAccessor): Promise<void> {
		// Access the services we need.
		const layoutService = accessor.get(IWorkbenchLayoutService);

		// Focus the top action bar.
		layoutService.focusPart(Parts.POSITRON_TOP_ACTION_BAR_PART);
	}
}

/**
 * Register the PositronFocusTopActionBarAction.
 */
registerAction2(PositronFocusTopActionBarAction);
