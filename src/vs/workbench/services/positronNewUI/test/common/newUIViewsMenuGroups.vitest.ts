/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { VIEWLET_ID as FILES_VIEWLET_ID } from '../../../../contrib/files/common/files.js';
import { VIEWLET_ID as SCM_VIEWLET_ID } from '../../../../contrib/scm/common/scm.js';
import { TERMINAL_VIEW_ID } from '../../../../contrib/terminal/common/terminal.js';
import { Testing } from '../../../../contrib/testing/common/constants.js';
import { VIEWLET_ID as SEARCH_VIEWLET_ID } from '../../../search/common/search.js';
import { CONSOLE_CONTAINER_ID, FILES_CONTAINER_ID, groupViewsMenuItems, POSIT_ASSISTANT_CONTAINER_ID, SCM_CONTAINER_ID, SEARCH_CONTAINER_ID, TERMINAL_CONTAINER_ID, TEST_RESULTS_CONTAINER_ID, ViewsMenuItem } from '../../common/newUIViewsMenuGroups.js';
import { HELP_CONTAINER_ID, PLOTS_CONTAINER_ID } from '../../common/newUIViewGroupEditors.js';

const item = (id: string, title: string, fromExtension = false): ViewsMenuItem => ({ id, title, fromExtension });

/** Each group as its label and its items' titles. */
const summarize = (items: ViewsMenuItem[], aiEnabled = true) =>
	groupViewsMenuItems(items, aiEnabled).map(group => [group.label, group.items.map(i => i.title)]);

describe('the Views menu groups', () => {
	it('puts known view groups in their group, in a fixed order that ignores the order they come in', () => {
		expect(summarize([
			item(PLOTS_CONTAINER_ID, 'Plots'),
			item(TERMINAL_CONTAINER_ID, 'Terminal'),
			item(SCM_CONTAINER_ID, 'Source Control'),
			item(CONSOLE_CONTAINER_ID, 'Console'),
			item(FILES_CONTAINER_ID, 'Files'),
			item(HELP_CONTAINER_ID, 'Help'),
		])).toEqual([
			['Project', ['Files', 'Source Control']],
			['Run Code', ['Console', 'Terminal']],
			['Data and Results', ['Plots']],
			['Get Help', ['Help']],
		]);
	});

	it('puts unknown view groups last: from extensions in "From Extensions", from Positron in "Other", each by title', () => {
		expect(summarize([
			item('workbench.view.extension.zeta', 'Zeta', true),
			item('workbench.view.remote', 'Remote Explorer'),
			item('workbench.view.extension.alpha', 'Alpha', true),
			item(FILES_CONTAINER_ID, 'Files'),
		])).toEqual([
			['Project', ['Files']],
			['Other', ['Remote Explorer']],
			['From Extensions', ['Alpha', 'Zeta']],
		]);
	});

	it('lists Posit Assistant in its own Assistant group, only while AI features are on', () => {
		const items = [item(HELP_CONTAINER_ID, 'Help'), item(POSIT_ASSISTANT_CONTAINER_ID, 'Posit Assistant', true)];
		expect({
			on: summarize(items, true),
			off: summarize(items, false),
		}).toEqual({
			on: [['Assistant', ['Posit Assistant']], ['Get Help', ['Help']]],
			off: [['Get Help', ['Help']]],
		});
	});

	it('leaves out groups with no view groups', () => {
		expect(summarize([])).toEqual([]);
	});
});

describe('Views menu copies of view group ids', () => {
	it('match the ids the view groups\' own code exports', () => {
		expect({
			files: FILES_CONTAINER_ID,
			search: SEARCH_CONTAINER_ID,
			scm: SCM_CONTAINER_ID,
			terminal: TERMINAL_CONTAINER_ID,
			testResults: TEST_RESULTS_CONTAINER_ID,
		}).toEqual({
			files: FILES_VIEWLET_ID,
			search: SEARCH_VIEWLET_ID,
			scm: SCM_VIEWLET_ID,
			terminal: TERMINAL_VIEW_ID,
			testResults: Testing.ResultsPanelId,
		});
	});
});
