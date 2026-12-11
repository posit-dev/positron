/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { VIEWLET_ID as EXTENSIONS_VIEWLET_ID } from '../../../../contrib/extensions/common/extensions.js';
import { VIEWLET_ID as FILES_VIEWLET_ID } from '../../../../contrib/files/common/files.js';
import { VIEWLET_ID as SCM_VIEWLET_ID } from '../../../../contrib/scm/common/scm.js';
import { VIEWLET_ID as SEARCH_VIEWLET_ID } from '../../../search/common/search.js';
import { EXTENSIONS_CONTAINER_ID, FILES_CONTAINER_ID, moreMenuContainerIds, REMOTE_CONTAINER_ID, SCM_CONTAINER_ID, SEARCH_CONTAINER_ID, temporaryRowContainerId, viewRowContainerIds } from '../../common/newUIViewRows.js';

describe('New UI view rows', () => {
	it('uses the real view group ids', () => {
		expect([FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID, EXTENSIONS_CONTAINER_ID])
			.toEqual([FILES_VIEWLET_ID, SEARCH_VIEWLET_ID, SCM_VIEWLET_ID, EXTENSIONS_VIEWLET_ID]);
	});

	it('adds a temporary row only for an active group without its own row', () => {
		expect({
			none: viewRowContainerIds(undefined),
			files: viewRowContainerIds(FILES_CONTAINER_ID),
			debug: viewRowContainerIds('workbench.view.debug'),
			temporaryForSearch: temporaryRowContainerId(SEARCH_CONTAINER_ID),
			temporaryForExtensions: temporaryRowContainerId(EXTENSIONS_CONTAINER_ID),
		}).toEqual({
			none: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID],
			files: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID],
			debug: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID, 'workbench.view.debug'],
			temporaryForSearch: undefined,
			temporaryForExtensions: EXTENSIONS_CONTAINER_ID,
		});
	});

	it('lists in More only the groups with views and no row of their own', () => {
		expect(moreMenuContainerIds([
			{ id: FILES_CONTAINER_ID, hasViews: true },
			{ id: 'workbench.view.debug', hasViews: true },
			{ id: 'workbench.view.testing', hasViews: false },
			{ id: EXTENSIONS_CONTAINER_ID, hasViews: true },
			{ id: REMOTE_CONTAINER_ID, hasViews: true },
			{ id: 'workbench.panel.positronDataConnections', hasViews: true },
			{ id: 'workbench.view.extension.github', hasViews: true },
		])).toEqual(['workbench.view.debug', 'workbench.view.extension.github']);
	});
});
