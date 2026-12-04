/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IPositronEmptyStateService } from '../../../services/positronEmptyState/browser/positronEmptyStateService.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { EmptyStateController } from './emptyStateController.js';
import { renderEmptyState } from './renderEmptyState.js';
import { registerWorkModesStartupEditorDefault } from './startupEditorDefault.js';

/**
 * With work modes on, stops the Welcome tab from opening at startup by
 * default. Runs before the startup page decides what to open.
 */
export class PositronWorkModesStartupEditorContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronWorkModesStartupEditor';

	constructor() {
		super();
		if (isWorkModesEnabled()) {
			this._register(registerWorkModesStartupEditorDefault());
		}
	}
}

registerWorkbenchContribution2(PositronWorkModesStartupEditorContribution.ID, PositronWorkModesStartupEditorContribution, WorkbenchPhase.BlockStartup);

/**
 * With work modes on, gives the empty state service what each mode's empty
 * state shows.
 */
class PositronEmptyStatesContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronEmptyStates';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IPositronEmptyStateService emptyStateService: IPositronEmptyStateService,
	) {
		super();
		if (!isWorkModesEnabled()) {
			return;
		}
		const controller = this._register(instantiationService.createInstance(EmptyStateController, renderEmptyState));
		this._register(emptyStateService.setProvider(controller));
	}
}

registerWorkbenchContribution2(PositronEmptyStatesContribution.ID, PositronEmptyStatesContribution, WorkbenchPhase.AfterRestored);
