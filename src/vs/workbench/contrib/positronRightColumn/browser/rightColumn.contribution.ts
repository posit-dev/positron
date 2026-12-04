/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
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
