/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronWorkModesEnabledContext } from './workModesContextKeys.js';

/** The right column view group that holds Outline while work modes are on. */
export const POSITRON_OUTLINE_CONTAINER_ID = 'workbench.panel.positronOutlineContainer';

/** The right column view group that holds Timeline while work modes are on. */
export const POSITRON_TIMELINE_CONTAINER_ID = 'workbench.panel.positronTimelineContainer';

/** The Outline view's id. Same as `IOutlinePane.Id`, which a service cannot import. */
export const OUTLINE_VIEW_ID = 'outline';

/** The Timeline view's id. Same as `TimelinePaneId`, which a service cannot import. */
export const TIMELINE_VIEW_ID = 'timeline';

/** A view that work modes move out of the view group it registers into. */
export interface WorkModesViewMove {
	readonly viewId: string;
	readonly containerId: string;
}

/** Outline and Timeline leave Files and get a right column view group each. */
export const WORK_MODES_VIEW_MOVES: readonly WorkModesViewMove[] = [
	{ viewId: OUTLINE_VIEW_ID, containerId: POSITRON_OUTLINE_CONTAINER_ID },
	{ viewId: TIMELINE_VIEW_ID, containerId: POSITRON_TIMELINE_CONTAINER_ID },
];

/** The Files view group's id. Same as the Explorer's `VIEWLET_ID`, which a service cannot import. */
const FILES_CONTAINER_ID = 'workbench.view.explorer';

/** When Show Outline and Show Timeline appear in the Files "..." menu: only while work modes are on. */
export const SHOW_MOVED_VIEW_MENU_WHEN = ContextKeyExpr.and(ContextKeyExpr.equals('viewContainer', FILES_CONTAINER_ID), PositronWorkModesEnabledContext);
