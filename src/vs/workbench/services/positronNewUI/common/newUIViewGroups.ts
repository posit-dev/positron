/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ViewContainerLocation } from '../../../common/views.js';

// The ids below are exported from contrib files, which this layer cannot
// import. The tests check them against the real constants.

/** The Run and Debug view group. */
export const DEBUG_CONTAINER_ID = 'workbench.view.debug';

/** The Testing view group. */
export const TESTING_CONTAINER_ID = 'workbench.view.extension.test';

/** The Packages view group. */
export const PACKAGES_CONTAINER_ID = 'workbench.viewContainer.positronPackages';

/** The Outline view. */
export const OUTLINE_VIEW_ID = 'outline';

/** The Timeline view. */
export const TIMELINE_VIEW_ID = 'timeline';

/** The right column view group that holds Outline while the New UI is on. */
export const POSITRON_OUTLINE_CONTAINER_ID = 'workbench.panel.positronOutlineContainer';

/** The right column view group that holds Timeline while the New UI is on. */
export const POSITRON_TIMELINE_CONTAINER_ID = 'workbench.panel.positronTimelineContainer';

/**
 * The area a view group shows in. With the New UI off, that is the area it
 * registered into. With it on, the bottom panel's view groups and the side
 * bar's view groups show in the right column. The side bar shows the folder
 * list instead.
 * @param newUI Whether the New UI is on.
 * @param registeredLocation The area the view group registered into.
 */
export function newUIViewContainerLocation(newUI: boolean, registeredLocation: ViewContainerLocation): ViewContainerLocation {
	if (newUI && (registeredLocation === ViewContainerLocation.Panel || registeredLocation === ViewContainerLocation.Sidebar)) {
		return ViewContainerLocation.AuxiliaryBar;
	}
	return registeredLocation;
}

/**
 * The area to open a view group in, given the area the caller named. Some
 * code opens a view group by naming the side bar. With the New UI on, a view
 * group that is not in the named area and is in the right column opens there.
 * With the New UI off, the named area is used as is.
 * @param newUI Whether the New UI is on.
 * @param namedLocation The area the caller named.
 * @param isIn Says whether the view group is in an area.
 */
export function newUILocationToOpenIn(newUI: boolean, namedLocation: ViewContainerLocation, isIn: (location: ViewContainerLocation) => boolean): ViewContainerLocation {
	if (!newUI || namedLocation === ViewContainerLocation.AuxiliaryBar || isIn(namedLocation)) {
		return namedLocation;
	}
	return isIn(ViewContainerLocation.AuxiliaryBar) ? ViewContainerLocation.AuxiliaryBar : namedLocation;
}
