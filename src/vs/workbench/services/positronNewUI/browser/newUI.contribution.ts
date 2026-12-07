/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import '../common/newUIConfiguration.js';
import { PositronNewUIEnabledContext } from '../common/newUIContextKeys.js';
import { isNewUIEnabled } from '../common/newUIStartup.js';

/**
 * Sets up the New UI before the layout restores. With the New UI off, it
 * does nothing: the context key keeps its default of false, and nothing is
 * watched.
 */
export class PositronNewUIStartupContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronNewUIStartup';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		if (!isNewUIEnabled()) {
			return;
		}
		PositronNewUIEnabledContext.bindTo(contextKeyService).set(true);
	}
}

registerWorkbenchContribution2(PositronNewUIStartupContribution.ID, PositronNewUIStartupContribution, WorkbenchPhase.BlockStartup);
