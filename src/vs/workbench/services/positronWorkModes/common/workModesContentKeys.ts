/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

// Whether a right column view has something to show. Set only while work modes are on.

/** Whether there is at least one plot. */
export const POSITRON_PLOTS_HAS_PLOTS = new RawContextKey<boolean>(
	'positronPlots.hasPlots',
	false,
	localize('positron.workModes.plotsHasPlotsContext', "Whether there is at least one plot.")
);

/**
 * Whether any console exists in the window. Unlike `positronConsoleInstanceCount`, which the
 * Console view binds in its own scope, this key is set at the workbench level, so it is
 * available before the Console view is created.
 */
export const POSITRON_CONSOLE_HAS_INSTANCES = new RawContextKey<boolean>(
	'positronConsole.hasInstances',
	false,
	localize('positron.workModes.consoleHasInstancesContext', "Whether any console exists.")
);

/** Whether the Help view has a help topic to show. */
export const POSITRON_HELP_HAS_CONTENT = new RawContextKey<boolean>(
	'positronHelp.hasContent',
	false,
	localize('positron.workModes.helpHasContentContext', "Whether the Help view has a help topic to show.")
);

/**
 * Whether there is a foreground runtime session for the Variables view to show.
 *
 * This does not say whether the session has any variables. The variables service only keeps
 * variables while the Variables view is visible, and disposes them when the view hides, so a key
 * built from them would turn false whenever the view is not in front. The runtime session
 * service keeps the foreground session either way.
 */
export const POSITRON_VARIABLES_HAS_SESSION = new RawContextKey<boolean>(
	'positronVariables.hasSession',
	false,
	localize('positron.workModes.variablesHasSessionContext', "Whether there is a foreground interpreter session for the Variables view to show.")
);
