/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ViewContainerLocation } from '../../../../common/views.js';
import { newUILocationToOpenIn, newUIViewContainerLocation } from '../../common/newUIViewGroups.js';

const Sidebar = ViewContainerLocation.Sidebar;
const Panel = ViewContainerLocation.Panel;
const AuxiliaryBar = ViewContainerLocation.AuxiliaryBar;

describe('newUIViewContainerLocation', () => {
	const locations = [Sidebar, Panel, AuxiliaryBar];

	it('setting off: every view group shows in the area it registered into, as on main', () => {
		expect(locations.map(location => newUIViewContainerLocation(false, location))).toEqual(locations);
	});

	it('setting on: the side bar and bottom panel groups show in the right column', () => {
		expect(locations.map(location => newUIViewContainerLocation(true, location))).toEqual([AuxiliaryBar, AuxiliaryBar, AuxiliaryBar]);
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
