/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { VIEWLET_ID as FILES_VIEWLET_ID } from '../../../contrib/files/common/files.js';
import { PositronWorkModesEnabledContext } from './workModesContextKeys.js';

/** The right column view group that holds Outline while work modes are on. */
export const POSITRON_OUTLINE_CONTAINER_ID = 'workbench.panel.positronOutlineContainer';

/** The right column view group that holds Timeline while work modes are on. */
export const POSITRON_TIMELINE_CONTAINER_ID = 'workbench.panel.positronTimelineContainer';

/** When Show Outline and Show Timeline appear in the Files "..." menu: only while work modes are on. */
export const SHOW_MOVED_VIEW_MENU_WHEN = ContextKeyExpr.and(ContextKeyExpr.equals('viewContainer', FILES_VIEWLET_ID), PositronWorkModesEnabledContext);
