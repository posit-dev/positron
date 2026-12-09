/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IMoreMenuViewSource, moreMenuActions } from '../../newUIMoreButton.js';

/** View groups in the side bar, by id, with their title and view count. */
function viewSource(groups: Record<string, { title: string; views: number }>): IMoreMenuViewSource {
	return {
		getViewContainersByLocation: () => Object.keys(groups).map(id => ({ id })),
		getViewContainerById: id => groups[id] ? { id } : null,
		getViewContainerModel: container => ({
			title: groups[container.id].title,
			activeViewDescriptors: Array.from({ length: groups[container.id].views }),
		}),
	};
}

describe('New UI More menu', () => {
	it('lists the groups with views and no row of their own, and opens the one picked', () => {
		const opened: string[] = [];
		const actions = moreMenuActions(viewSource({
			'workbench.view.explorer': { title: 'Files', views: 3 },
			'workbench.view.debug': { title: 'Run and Debug', views: 2 },
			'workbench.view.testing': { title: 'Testing', views: 0 },
			'workbench.view.extensions': { title: 'Extensions', views: 4 },
		}), id => opened.push(id));

		actions[0].run();

		expect({ labels: actions.map(action => action.label), opened }).toEqual({ labels: ['Run and Debug'], opened: ['workbench.view.debug'] });
	});

	it('shows a disabled item when there is nothing to list', () => {
		const actions = moreMenuActions(viewSource({ 'workbench.view.explorer': { title: 'Files', views: 3 } }), () => { });

		expect(actions.map(action => ({ label: action.label, enabled: action.enabled }))).toEqual([{ label: 'No Other Views', enabled: false }]);
	});
});
