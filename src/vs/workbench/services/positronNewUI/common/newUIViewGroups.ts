/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { PositronNewUIEnabledContext } from './newUIContextKeys.js';

// A service cannot import from contrib, so these copy the ids of the Files
// view group (files' VIEWLET_ID), the Outline view (IOutlinePane.Id), and the
// Timeline view (TimelinePaneId). A test checks that they still match.

/** The id of the Files view group. */
export const FILES_VIEW_CONTAINER_ID = 'workbench.view.explorer';

/** The id of the Outline view. */
export const OUTLINE_VIEW_ID = 'outline';

/** The id of the Timeline view. */
export const TIMELINE_VIEW_ID = 'timeline';

/** The right column view group that holds Outline while the New UI is on. */
export const POSITRON_OUTLINE_CONTAINER_ID = 'workbench.panel.positronOutlineContainer';

/** The right column view group that holds Timeline while the New UI is on. */
export const POSITRON_TIMELINE_CONTAINER_ID = 'workbench.panel.positronTimelineContainer';

/** When Show Outline and Show Timeline appear in the Files "..." menu: only while the New UI is on. */
export const SHOW_MOVED_VIEW_MENU_WHEN = ContextKeyExpr.and(ContextKeyExpr.equals('viewContainer', FILES_VIEW_CONTAINER_ID), PositronNewUIEnabledContext);
