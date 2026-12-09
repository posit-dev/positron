/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptor, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { VIEWLET_ID as DEBUG_VIEWLET_ID } from '../../../../contrib/debug/common/debug.js';
import { IOutlinePane } from '../../../../contrib/outline/browser/outline.js';
import { POSITRON_PACKAGES_VIEW_CONTAINER_ID } from '../../../../contrib/positronPackages/browser/positronPackages.contribution.js';
import { Testing } from '../../../../contrib/testing/common/constants.js';
import { TimelinePaneId } from '../../../../contrib/timeline/common/timeline.js';
import { PositronNewUIViewGroupsContribution } from '../../browser/newUI.contribution.js';
import { setNewUIEnabled } from '../../common/newUIStartup.js';
import { DEBUG_CONTAINER_ID, OUTLINE_VIEW_ID, PACKAGES_CONTAINER_ID, POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID, TESTING_CONTAINER_ID, TIMELINE_VIEW_ID } from '../../common/newUIViewGroups.js';

describe('Outline and Timeline view groups', () => {
	const containers = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
	const views = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
	const groupIds = [POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID];

	let files: ViewContainer;
	let contribution: PositronNewUIViewGroupsContribution | undefined;

	function view(id: string): IViewDescriptor {
		return { id, name: { value: id, original: id }, ctorDescriptor: new SyncDescriptor(class { }) };
	}

	/** Where each view is registered, by view group id. */
	function placement(): Record<string, string | undefined> {
		return {
			[OUTLINE_VIEW_ID]: views.getViewContainer(OUTLINE_VIEW_ID)?.id,
			[TIMELINE_VIEW_ID]: views.getViewContainer(TIMELINE_VIEW_ID)?.id,
		};
	}

	/** Removes the real Outline and Timeline views, which other imports of this file register. */
	function deregisterMovedViews(): void {
		for (const id of [OUTLINE_VIEW_ID, TIMELINE_VIEW_ID]) {
			const descriptor = views.getView(id);
			const container = views.getViewContainer(id);
			if (descriptor && container) {
				views.deregisterViews([descriptor], container);
			}
		}
	}

	beforeEach(() => {
		deregisterMovedViews();
		files = containers.registerViewContainer({
			id: 'test.files',
			title: { value: 'Files', original: 'Files' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		}, ViewContainerLocation.Sidebar);
	});

	afterEach(() => {
		contribution?.dispose();
		contribution = undefined;
		setNewUIEnabled(false);
		deregisterMovedViews();
		for (const id of [...groupIds, files.id]) {
			const container = containers.get(id);
			if (container) {
				containers.deregisterViewContainer(container);
			}
		}
	});

	it('setting off: Outline and Timeline stay in Files, and no group is registered', () => {
		views.registerViews([view(OUTLINE_VIEW_ID), view(TIMELINE_VIEW_ID)], files);
		contribution = new PositronNewUIViewGroupsContribution();
		// A view that registers later stays where it registers too.
		views.registerViews([view('test.later')], files);

		expect({ groups: groupIds.map(id => containers.get(id)), placement: placement() }).toEqual({
			groups: [undefined, undefined],
			placement: { [OUTLINE_VIEW_ID]: files.id, [TIMELINE_VIEW_ID]: files.id },
		});
		views.deregisterViews([views.getView('test.later')!], files);
	});

	it('setting on: Outline and Timeline move into right column groups', () => {
		setNewUIEnabled(true);
		views.registerViews([view(OUTLINE_VIEW_ID)], files);
		contribution = new PositronNewUIViewGroupsContribution();
		// Timeline registers after the contribution runs.
		views.registerViews([view(TIMELINE_VIEW_ID)], files);

		expect({
			groups: groupIds.map(id => {
				const container = containers.get(id);
				return { title: container?.title.value, location: container && containers.getViewContainerLocation(container) };
			}),
			placement: placement(),
		}).toEqual({
			groups: [
				{ title: 'Outline', location: ViewContainerLocation.AuxiliaryBar },
				{ title: 'Timeline', location: ViewContainerLocation.AuxiliaryBar },
			],
			placement: { [OUTLINE_VIEW_ID]: POSITRON_OUTLINE_CONTAINER_ID, [TIMELINE_VIEW_ID]: POSITRON_TIMELINE_CONTAINER_ID },
		});
	});
});

describe('New UI copies of view and view group ids', () => {
	it('match the ids the Debug, Testing, Packages, Outline, and Timeline code exports', () => {
		expect([DEBUG_CONTAINER_ID, TESTING_CONTAINER_ID, PACKAGES_CONTAINER_ID, OUTLINE_VIEW_ID, TIMELINE_VIEW_ID])
			.toEqual([DEBUG_VIEWLET_ID, Testing.ViewletId, POSITRON_PACKAGES_VIEW_CONTAINER_ID, IOutlinePane.Id, TimelinePaneId]);
	});
});
