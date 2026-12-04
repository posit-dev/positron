/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { IPositronPlotsService, PlotsDisplayLocation } from '../../../services/positronPlots/common/positronPlots.js';

/**
 * Whether the Plots view has a plot to show. False while plots are shown in a separate window.
 *
 * Set only while work modes are on.
 */
export const POSITRON_PLOTS_HAS_PLOTS = new RawContextKey<boolean>(
	'positronPlots.hasPlots',
	false,
	localize('positron.plots.hasPlotsContextKey', "Whether the Plots view has a plot to show.")
);

/**
 * Keeps the `positronPlots.hasPlots` context key in step with the plots service.
 */
export class PositronPlotsContextKeysContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.positronPlotsContextKeys';

	constructor(
		@IPositronPlotsService positronPlotsService: IPositronPlotsService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		// The key exists only while work modes are on.
		if (!isWorkModesEnabled()) {
			return;
		}
		const hasPlots = POSITRON_PLOTS_HAS_PLOTS.bindTo(contextKeyService);
		const update = () => {
			hasPlots.set(
				positronPlotsService.displayLocation === PlotsDisplayLocation.MainWindow &&
				positronPlotsService.positronPlotInstances.length > 0
			);
		};
		update();
		this._register(positronPlotsService.onDidEmitPlot(update));
		this._register(positronPlotsService.onDidRemovePlot(update));
		this._register(positronPlotsService.onDidReplacePlots(update));
		this._register(positronPlotsService.onDidChangeDisplayLocation(update));
	}
}
