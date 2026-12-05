/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronConsoleInstanceCountContext } from '../../../common/contextkeys.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronPlotsService } from '../../../services/positronPlots/common/positronPlots.js';
import { POSITRON_HELP_HAS_CONTENT, POSITRON_PLOTS_HAS_PLOTS } from '../../../services/positronWorkModes/common/workModesContentKeys.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { IHelpEntry } from '../../positronHelp/browser/helpEntry.js';
import { IPositronHelpService } from '../../positronHelp/browser/positronHelpService.js';
import { IPositronPackagesService } from '../../positronPackages/browser/interfaces/positronPackagesService.js';

/**
 * The target URL of Help's bundled welcome page, from `PositronHelpService.showWelcomePage`.
 */
export const HELP_WELCOME_TARGET_URL = 'welcome.html';

/**
 * Whether a help entry is a help topic. The welcome page, which Help shows when it starts, is not one.
 */
export function isHelpTopic(helpEntry: IHelpEntry | undefined): helpEntry is IHelpEntry {
	return helpEntry !== undefined && helpEntry.targetUrl !== HELP_WELCOME_TARGET_URL;
}

/**
 * Keeps the keys that say whether Plots, Console, and Help have something to show in step with
 * their services. Does nothing while work modes are off.
 *
 * `positronConsoleInstanceCount` already exists, but the Console view sets it, so it has no value
 * until that view is created. This sets it for the whole window, so a hidden Console tab can read it.
 *
 * Variables uses `positronPackages.hasActiveSession`, which the Packages service sets.
 */
export class PositronWorkModesContentKeysContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronWorkModesContentKeys';

	constructor(
		@IPositronPlotsService positronPlotsService: IPositronPlotsService,
		@IPositronConsoleService positronConsoleService: IPositronConsoleService,
		@IPositronHelpService positronHelpService: IPositronHelpService,
		@IPositronPackagesService positronPackagesService: IPositronPackagesService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		if (!isWorkModesEnabled()) {
			return;
		}

		const hasPlots = POSITRON_PLOTS_HAS_PLOTS.bindTo(contextKeyService);
		const updatePlots = () => hasPlots.set(positronPlotsService.positronPlotInstances.length > 0);
		updatePlots();
		this._register(positronPlotsService.onDidEmitPlot(updatePlots));
		this._register(positronPlotsService.onDidRemovePlot(updatePlots));
		this._register(positronPlotsService.onDidReplacePlots(updatePlots));

		const consoleInstanceCount = PositronConsoleInstanceCountContext.bindTo(contextKeyService);
		const updateConsole = () => consoleInstanceCount.set(positronConsoleService.positronConsoleInstances.length);
		updateConsole();
		this._register(positronConsoleService.onDidStartPositronConsoleInstance(updateConsole));
		this._register(positronConsoleService.onDidDeletePositronConsoleInstance(updateConsole));

		const hasContent = POSITRON_HELP_HAS_CONTENT.bindTo(contextKeyService);
		const updateHelp = () => hasContent.set(isHelpTopic(positronHelpService.currentHelpEntry));
		updateHelp();
		this._register(positronHelpService.onDidChangeCurrentHelpEntry(updateHelp));

		// The Packages service sets `positronPackages.hasActiveSession`, but it is only created on first
		// use. Reading a property creates it, so the key is set even when nothing else has used it yet.
		void positronPackagesService.activePackagesInstance;
	}
}
