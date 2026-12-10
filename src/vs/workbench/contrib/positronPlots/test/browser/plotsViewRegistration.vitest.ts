/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewsRegistry } from '../../../../common/views.js';
import { POSITRON_PLOTS_CONTAINER_ID, POSITRON_PLOTS_VIEW_ID } from '../../../../services/positronPlots/common/positronPlots.js';
import { POSITRON_SESSION_CONTAINER, POSITRON_SESSION_VIEW_ID } from '../../../positronSession/browser/positronSessionContainer.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { PositronPlotsViewRegistration } from '../../browser/positronPlots.contribution.js';

const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const ViewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

describe('Plots view registration', () => {
	afterEach(() => {
		// Put Plots back where the file registered it, for the next test.
		const plotsView = ViewsRegistry.getView(POSITRON_PLOTS_VIEW_ID);
		if (plotsView && ViewsRegistry.getViewContainer(POSITRON_PLOTS_VIEW_ID)?.id !== POSITRON_SESSION_VIEW_ID) {
			ViewsRegistry.moveViews([plotsView], POSITRON_SESSION_CONTAINER);
		}
		const plotsContainer = ViewContainersRegistry.get(POSITRON_PLOTS_CONTAINER_ID);
		if (plotsContainer) {
			ViewContainersRegistry.deregisterViewContainer(plotsContainer);
		}
		setNewUIEnabled(false);
	});

	it('registers Plots in the Session view group when the file loads, as on main', () => {
		expect(ViewsRegistry.getViewContainer(POSITRON_PLOTS_VIEW_ID)?.id).toBe(POSITRON_SESSION_VIEW_ID);
	});

	it('leaves Plots in the Session view group with the New UI off', () => {
		setNewUIEnabled(false);
		new PositronPlotsViewRegistration();

		expect(ViewsRegistry.getViewContainer(POSITRON_PLOTS_VIEW_ID)?.id).toBe(POSITRON_SESSION_VIEW_ID);
		expect(ViewContainersRegistry.get(POSITRON_PLOTS_CONTAINER_ID)).toBeUndefined();
	});

	it('moves Plots into its own view group with the New UI on', () => {
		setNewUIEnabled(true);
		new PositronPlotsViewRegistration();

		expect(ViewsRegistry.getViewContainer(POSITRON_PLOTS_VIEW_ID)?.id).toBe(POSITRON_PLOTS_CONTAINER_ID);
		expect(ViewsRegistry.getViews(POSITRON_SESSION_CONTAINER).map(view => view.id)).not.toContain(POSITRON_PLOTS_VIEW_ID);
	});
});
