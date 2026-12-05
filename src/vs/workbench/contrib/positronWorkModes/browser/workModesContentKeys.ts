/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IPositronConsoleService } from '../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { IPositronPlotsService } from '../../../services/positronPlots/common/positronPlots.js';
import { POSITRON_CONSOLE_HAS_INSTANCES, POSITRON_HELP_HAS_CONTENT, POSITRON_PLOTS_HAS_PLOTS, POSITRON_VARIABLES_HAS_SESSION } from '../../../services/positronWorkModes/common/workModesContentKeys.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IPositronHelpService } from '../../positronHelp/browser/positronHelpService.js';

/**
 * Keeps the keys that say whether Plots, Console, Help, and Variables have something to show
 * in step with their services. Does nothing while work modes are off.
 */
export class PositronWorkModesContentKeysContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronWorkModesContentKeys';

	constructor(
		@IPositronPlotsService positronPlotsService: IPositronPlotsService,
		@IPositronConsoleService positronConsoleService: IPositronConsoleService,
		@IPositronHelpService positronHelpService: IPositronHelpService,
		@IRuntimeSessionService runtimeSessionService: IRuntimeSessionService,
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

		const hasInstances = POSITRON_CONSOLE_HAS_INSTANCES.bindTo(contextKeyService);
		const updateConsole = () => hasInstances.set(positronConsoleService.positronConsoleInstances.length > 0);
		updateConsole();
		this._register(positronConsoleService.onDidStartPositronConsoleInstance(updateConsole));
		this._register(positronConsoleService.onDidDeletePositronConsoleInstance(updateConsole));

		const hasContent = POSITRON_HELP_HAS_CONTENT.bindTo(contextKeyService);
		const updateHelp = () => hasContent.set(!!positronHelpService.currentHelpEntry);
		updateHelp();
		this._register(positronHelpService.onDidChangeCurrentHelpEntry(updateHelp));

		const hasSession = POSITRON_VARIABLES_HAS_SESSION.bindTo(contextKeyService);
		const updateVariables = () => hasSession.set(!!runtimeSessionService.foregroundSession);
		updateVariables();
		this._register(runtimeSessionService.onDidChangeForegroundSession(updateVariables));
	}
}
