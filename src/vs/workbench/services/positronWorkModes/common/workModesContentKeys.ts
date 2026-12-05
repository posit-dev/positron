/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

// Whether a right column view has something to show. Set only while work modes are on.
// Console and Variables reuse existing keys: `positronConsoleInstanceCount`, which the
// content keys contribution also sets for the whole window, and `positronPackages.hasActiveSession`.

/** Whether there is at least one plot. */
export const POSITRON_PLOTS_HAS_PLOTS = new RawContextKey<boolean>(
	'positronPlots.hasPlots',
	false,
	localize('positron.workModes.plotsHasPlotsContext', "Whether there is at least one plot.")
);

/** Whether the Help view has a help topic to show. Help's welcome page does not count. */
export const POSITRON_HELP_HAS_CONTENT = new RawContextKey<boolean>(
	'positronHelp.hasContent',
	false,
	localize('positron.workModes.helpHasContentContext', "Whether the Help view has a help topic to show.")
);
