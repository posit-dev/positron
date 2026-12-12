/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ViewContainerLocation } from '../../../../common/views.js';
import { DEBUG_CONTAINER_ID, newUILocationToOpenIn, newUIViewContainerLocation, PACKAGES_CONTAINER_ID, TESTING_CONTAINER_ID } from '../../common/newUIViewGroups.js';

const Sidebar = ViewContainerLocation.Sidebar;
const Panel = ViewContainerLocation.Panel;
const AuxiliaryBar = ViewContainerLocation.AuxiliaryBar;
const MOVED = [DEBUG_CONTAINER_ID, TESTING_CONTAINER_ID, PACKAGES_CONTAINER_ID];

describe('newUIViewContainerLocation', () => {
	it('setting off: every view group shows in the area it registered into, as on main', () => {
		const ids = [...MOVED, 'workbench.view.explorer', 'workbench.panel.positronConsole'];
		const locations = [Sidebar, Panel, AuxiliaryBar];
		expect(ids.map(id => locations.map(location => newUIViewContainerLocation(false, id, location))))
			.toEqual(ids.map(() => locations));
	});

	it('setting on: Run and Debug, Testing, Packages, and the bottom panel groups show in the right column', () => {
		expect({
			moved: MOVED.map(id => newUIViewContainerLocation(true, id, Sidebar)),
			files: newUIViewContainerLocation(true, 'workbench.view.explorer', Sidebar),
			panel: newUIViewContainerLocation(true, 'workbench.panel.positronConsole', Panel),
			rightColumn: newUIViewContainerLocation(true, 'workbench.panel.positronSession', AuxiliaryBar),
		}).toEqual({ moved: [AuxiliaryBar, AuxiliaryBar, AuxiliaryBar], files: Sidebar, panel: AuxiliaryBar, rightColumn: AuxiliaryBar });
	});
});

describe('newUILocationToOpenIn', () => {
	const onlyIn = (home: ViewContainerLocation) => (location: ViewContainerLocation) => location === home;

	it('setting off: the named area is used even when the view group is somewhere else, as on main', () => {
		expect([Sidebar, Panel, AuxiliaryBar].map(named => newUILocationToOpenIn(false, named, onlyIn(AuxiliaryBar))))
			.toEqual([Sidebar, Panel, AuxiliaryBar]);
	});

	it('setting on: a view group named in the side bar that is in the right column opens there', () => {
		expect({
			movedGroupNamedInSideBar: newUILocationToOpenIn(true, Sidebar, onlyIn(AuxiliaryBar)),
			sideBarGroupNamedInSideBar: newUILocationToOpenIn(true, Sidebar, onlyIn(Sidebar)),
			unknownGroup: newUILocationToOpenIn(true, Sidebar, () => false),
			sideBarGroupNamedInRightColumn: newUILocationToOpenIn(true, AuxiliaryBar, onlyIn(Sidebar)),
		}).toEqual({
			movedGroupNamedInSideBar: AuxiliaryBar,
			sideBarGroupNamedInSideBar: Sidebar,
			unknownGroup: Sidebar,
			sideBarGroupNamedInRightColumn: AuxiliaryBar,
		});
	});
});
