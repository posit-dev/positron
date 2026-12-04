/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { registerWorkModesStartupEditorDefault } from './startupEditorDefault.js';

/**
 * With work modes on, stops the Welcome tab from opening at startup by
 * default. Runs before the startup page decides what to open.
 */
class PositronWorkModesStartupEditorContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronWorkModesStartupEditor';

	constructor() {
		super();
		if (isWorkModesEnabled()) {
			this._register(registerWorkModesStartupEditorDefault());
		}
	}
}

registerWorkbenchContribution2(PositronWorkModesStartupEditorContribution.ID, PositronWorkModesStartupEditorContribution, WorkbenchPhase.BlockStartup);
