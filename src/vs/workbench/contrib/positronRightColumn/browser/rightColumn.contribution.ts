/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { PositronWorkModesEnabledContext } from '../../../services/positronWorkModes/common/workModesContextKeys.js';
import { IPositronRightColumnService, PositronRightColumnService } from './rightColumnService.js';

registerSingleton(IPositronRightColumnService, PositronRightColumnService, InstantiationType.Delayed);

/**
 * Creates the right column service before the layout restores, so the restore
 * can only reopen a view group the current mode shows.
 */
class PositronRightColumnStartupContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronRightColumnStartup';

	constructor(@IPositronRightColumnService rightColumnService: IPositronRightColumnService) {
		// Reading a property creates the service, which does the startup work.
		void rightColumnService.shown;
	}
}

registerWorkbenchContribution2(PositronRightColumnStartupContribution.ID, PositronRightColumnStartupContribution, WorkbenchPhase.BlockStartup);

/**
 * The X in the right column's title while work modes are on. It hides the tab
 * in front, not the whole column. Upstream's X, which hides the column, is
 * hidden while work modes are on.
 */
export class HideRightColumnViewAction extends Action2 {
	static readonly ID = 'positron.workModes.hideRightColumnView';

	constructor() {
		super({
			id: HideRightColumnViewAction.ID,
			title: localize2('positron.workModes.hideRightColumnView', "Hide View"),
			icon: Codicon.close,
			f1: true,
			precondition: PositronWorkModesEnabledContext,
			metadata: {
				description: localize('positron.workModes.hideRightColumnView.description', "Hides the tab in front of the right column. The right column closes after its last tab hides."),
			},
			menu: {
				id: MenuId.AuxiliaryBarTitle,
				group: 'navigation',
				order: 2,
				when: PositronWorkModesEnabledContext,
			},
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IPositronRightColumnService).hideFrontView();
	}
}

registerAction2(HideRightColumnViewAction);
