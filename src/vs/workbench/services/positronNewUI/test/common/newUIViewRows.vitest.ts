/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { VIEWLET_ID as EXTENSIONS_VIEWLET_ID } from '../../../../contrib/extensions/common/extensions.js';
import { VIEWLET_ID as FILES_VIEWLET_ID } from '../../../../contrib/files/common/files.js';
import { VIEWLET_ID as SCM_VIEWLET_ID } from '../../../../contrib/scm/common/scm.js';
import { VIEWLET_ID as SEARCH_VIEWLET_ID } from '../../../search/common/search.js';
import { DEFAULT_ROW_CHOICES, EXTENSIONS_CONTAINER_ID, FILES_CONTAINER_ID, HIDDEN_CORE_ROWS_STORAGE_KEY, moreMenuGroups, otherViewGroupIds, parseStoredRowIds, PINNED_ROWS_STORAGE_KEY, REMOTE_CONTAINER_ID, SCM_CONTAINER_ID, SEARCH_CONTAINER_ID, sidebarRows, SidebarViewGroup, withRowShown } from '../../common/newUIViewRows.js';

const DEBUG = 'workbench.view.debug';
const GITHUB = 'workbench.view.extension.github';

/** The side bar's view groups in these tests. Testing has no views. */
const GROUPS: SidebarViewGroup[] = [
	{ id: FILES_CONTAINER_ID, hasViews: true },
	{ id: SEARCH_CONTAINER_ID, hasViews: true },
	{ id: SCM_CONTAINER_ID, hasViews: true },
	{ id: DEBUG, hasViews: true },
	{ id: 'workbench.view.testing', hasViews: false },
	{ id: EXTENSIONS_CONTAINER_ID, hasViews: true },
	{ id: REMOTE_CONTAINER_ID, hasViews: true },
	{ id: 'workbench.panel.positronDataConnections', hasViews: true },
	{ id: GITHUB, hasViews: true },
];

describe('New UI view rows', () => {
	it('uses the real view group ids', () => {
		expect([FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID, EXTENSIONS_CONTAINER_ID])
			.toEqual([FILES_VIEWLET_ID, SEARCH_VIEWLET_ID, SCM_VIEWLET_ID, EXTENSIONS_VIEWLET_ID]);
	});

	it('adds a temporary row only for an active group without its own row', () => {
		const rows = (active: string | undefined) => sidebarRows(active, DEFAULT_ROW_CHOICES, GROUPS);

		expect({ none: rows(undefined), files: rows(FILES_CONTAINER_ID), debug: rows(DEBUG), extensions: rows(EXTENSIONS_CONTAINER_ID).temporary }).toEqual({
			none: { core: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID], pinned: [], temporary: undefined },
			files: { core: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID], pinned: [], temporary: undefined },
			debug: { core: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID], pinned: [], temporary: DEBUG },
			extensions: EXTENSIONS_CONTAINER_ID,
		});
	});

	it('lists in Edit Sidebar only the other groups with views and no Setup item', () => {
		expect(otherViewGroupIds(GROUPS)).toEqual([DEBUG, GITHUB]);
	});

	it('a hidden top row view leaves the card, moves to More, and gets the temporary row when it opens', () => {
		const choices = withRowShown(DEFAULT_ROW_CHOICES, SEARCH_CONTAINER_ID, false);

		expect({
			closed: sidebarRows(FILES_CONTAINER_ID, choices, GROUPS),
			open: sidebarRows(SEARCH_CONTAINER_ID, choices, GROUPS).temporary,
			more: moreMenuGroups(choices, GROUPS),
			shownAgain: withRowShown(choices, SEARCH_CONTAINER_ID, true),
		}).toEqual({
			closed: { core: [FILES_CONTAINER_ID, SCM_CONTAINER_ID], pinned: [], temporary: undefined },
			open: SEARCH_CONTAINER_ID,
			more: { core: [SEARCH_CONTAINER_ID], others: [DEBUG, GITHUB] },
			shownAgain: DEFAULT_ROW_CHOICES,
		});
	});

	it('a checked view group gets its own row, leaves More, and has no temporary row', () => {
		const choices = withRowShown(withRowShown(DEFAULT_ROW_CHOICES, GITHUB, true), GITHUB, true);

		expect({
			choices,
			rows: sidebarRows(GITHUB, choices, GROUPS),
			more: moreMenuGroups(choices, GROUPS),
			unchecked: withRowShown(choices, GITHUB, false),
		}).toEqual({
			choices: { hiddenCoreIds: [], pinnedIds: [GITHUB] },
			rows: { core: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID], pinned: [GITHUB], temporary: undefined },
			more: { core: [], others: [DEBUG] },
			unchecked: DEFAULT_ROW_CHOICES,
		});
	});

	it('a checked view group that is missing or has no views draws no row and stays checked', () => {
		const choices = { hiddenCoreIds: [], pinnedIds: ['workbench.view.extension.gone', 'workbench.view.testing', GITHUB] };

		expect(sidebarRows(undefined, choices, GROUPS).pinned).toEqual([GITHUB]);
	});

	it('with every top row view hidden, the card has no rows', () => {
		const choices = { hiddenCoreIds: [FILES_CONTAINER_ID, SEARCH_CONTAINER_ID, SCM_CONTAINER_ID], pinnedIds: [] };

		expect(sidebarRows(undefined, choices, GROUPS)).toEqual({ core: [], pinned: [], temporary: undefined });
	});

	it('reads a stored list of ids, and reads anything else as empty', () => {
		expect({
			list: parseStoredRowIds('["a","b"]'),
			missing: parseStoredRowIds(undefined),
			notJson: parseStoredRowIds('{'),
			notAList: parseStoredRowIds('{"a":1}'),
			mixed: parseStoredRowIds('["a",1,null]'),
		}).toEqual({ list: ['a', 'b'], missing: [], notJson: [], notAList: [], mixed: ['a'] });
	});

	it('keeps the choices under New UI keys', () => {
		expect([HIDDEN_CORE_ROWS_STORAGE_KEY, PINNED_ROWS_STORAGE_KEY]).toEqual(['workbench.positronNewUI.sidebar.hiddenCoreRows', 'workbench.positronNewUI.sidebar.pinnedRows']);
	});
});
