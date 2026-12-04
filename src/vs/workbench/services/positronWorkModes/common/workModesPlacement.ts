/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ArrangementRegistry, buildDefaultArrangement, ViewArrangement } from '../../positronLayout/common/viewArrangement.js';

/**
 * Where the window's view placement was before work modes first placed the
 * views. Restored at the first startup with work modes off.
 */
export const PREVIOUS_ARRANGEMENT_STORAGE_KEY = 'positron.workModes.previousArrangement';

/** The view groups the left column keeps in front, in this order. */
const LEFT_COLUMN_CONTAINERS = ['workbench.view.explorer', 'workbench.view.scm'];

/**
 * Builds the one place each view has while work modes are on. Every view
 * group and view starts in its registered place. Then the bottom panel's
 * view groups move to the end of the right column, and Explorer and Source
 * Control move to the front of the left column.
 */
export function buildWorkModesArrangement(registry: ArrangementRegistry): ViewArrangement {
	const defaults = buildDefaultArrangement(registry);
	const all = [...defaults.areas.sidebar, ...defaults.areas.panel, ...defaults.areas.auxiliarybar];
	const isLeft = (containerId: string | undefined) => containerId !== undefined && LEFT_COLUMN_CONTAINERS.includes(containerId);

	const leftFront = LEFT_COLUMN_CONTAINERS
		.map(id => all.find(group => group.containerId === id))
		.filter(group => group !== undefined);

	return {
		version: 1,
		areas: {
			sidebar: [...leftFront, ...defaults.areas.sidebar.filter(group => !isLeft(group.containerId))],
			panel: [],
			auxiliarybar: [...defaults.areas.auxiliarybar, ...defaults.areas.panel].filter(group => !isLeft(group.containerId)),
		},
	};
}
