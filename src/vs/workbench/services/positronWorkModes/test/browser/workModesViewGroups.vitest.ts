/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptor, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { PositronWorkModesViewGroupsContribution } from '../../browser/workModes.contribution.js';
import { setWorkModesEnabled } from '../../common/workModesStartup.js';
import { POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID } from '../../common/workModesViewGroups.js';
import { IOutlinePane } from '../../../../contrib/outline/browser/outline.js';
import { TimelinePaneId } from '../../../../contrib/timeline/common/timeline.js';

const OUTLINE_VIEW_ID = IOutlinePane.Id;
const TIMELINE_VIEW_ID = TimelinePaneId;

describe('Outline and Timeline view groups', () => {
	const containers = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
	const views = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
	const groupIds = [POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID];

	let files: ViewContainer;
	let contribution: PositronWorkModesViewGroupsContribution | undefined;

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

	beforeEach(() => {
		files = containers.registerViewContainer({
			id: 'test.files',
			title: { value: 'Files', original: 'Files' },
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer),
		}, ViewContainerLocation.Sidebar);
	});

	afterEach(() => {
		contribution?.dispose();
		contribution = undefined;
		setWorkModesEnabled(false);
		for (const id of [OUTLINE_VIEW_ID, TIMELINE_VIEW_ID]) {
			const descriptor = views.getView(id);
			const container = views.getViewContainer(id);
			if (descriptor && container) {
				views.deregisterViews([descriptor], container);
			}
		}
		for (const id of [...groupIds, files.id]) {
			const container = containers.get(id);
			if (container) {
				containers.deregisterViewContainer(container);
			}
		}
	});

	it('leave Outline and Timeline in Files with work modes off', () => {
		views.registerViews([view(OUTLINE_VIEW_ID), view(TIMELINE_VIEW_ID)], files);
		contribution = new PositronWorkModesViewGroupsContribution();

		expect({ groups: groupIds.map(id => containers.get(id)), placement: placement() }).toEqual({
			groups: [undefined, undefined],
			placement: { [OUTLINE_VIEW_ID]: files.id, [TIMELINE_VIEW_ID]: files.id },
		});
	});

	it('move Outline and Timeline into right column groups with work modes on', () => {
		setWorkModesEnabled(true);
		views.registerViews([view(OUTLINE_VIEW_ID)], files);
		contribution = new PositronWorkModesViewGroupsContribution();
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
