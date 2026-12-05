/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { PositronWorkModesContentKeysContribution } from './workModesContentKeys.js';

registerWorkbenchContribution2(PositronWorkModesContentKeysContribution.ID, PositronWorkModesContentKeysContribution, WorkbenchPhase.AfterRestored);
