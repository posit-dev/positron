/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptor, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { PositronNewUIViewGroupsContribution } from '../../browser/newUI.contribution.js';
import { setNewUIEnabled } from '../../common/newUIStartup.js';
import { FILES_VIEW_CONTAINER_ID, OUTLINE_VIEW_ID as COPIED_OUTLINE_VIEW_ID, POSITRON_OUTLINE_CONTAINER_ID, POSITRON_TIMELINE_CONTAINER_ID, TIMELINE_VIEW_ID as COPIED_TIMELINE_VIEW_ID } from '../../common/newUIViewGroups.js';
import { VIEWLET_ID as FILES_VIEWLET_ID } from '../../../../contrib/files/common/files.js';
import { IOutlinePane } from '../../../../contrib/outline/browser/outline.js';
import { TimelinePaneId } from '../../../../contrib/timeline/common/timeline.js';
import { IViewsService } from '../../../views/common/viewsService.js';

const OUTLINE_VIEW_ID = IOutlinePane.Id;
const TIMELINE_VIEW_ID = TimelinePaneId;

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
		setNewUIEnabled(false);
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

	it('leave Outline and Timeline in Files with the New UI off', () => {
		views.registerViews([view(OUTLINE_VIEW_ID), view(TIMELINE_VIEW_ID)], files);
		contribution = new PositronNewUIViewGroupsContribution();

		expect({ groups: groupIds.map(id => containers.get(id)), placement: placement() }).toEqual({
			groups: [undefined, undefined],
			placement: { [OUTLINE_VIEW_ID]: files.id, [TIMELINE_VIEW_ID]: files.id },
		});
	});

	it('move Outline and Timeline into right column groups with the New UI on', () => {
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

describe('Show Outline and Show Timeline', () => {
	const openView = vi.fn<IViewsService['openView']>(async () => null);
	const ctx = createLightTestContainer()
		.stub(IViewsService, { openView })
		.build();

	beforeEach(() => openView.mockClear());

	async function run(commandId: string): Promise<void> {
		await ctx.instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(commandId)!.handler(accessor));
	}

	it('Show Outline opens and focuses the view', async () => {
		await run('positron.newUI.showOutline');
		await run('positron.newUI.showTimeline');

		expect(openView.mock.calls).toEqual([[OUTLINE_VIEW_ID, true], [TIMELINE_VIEW_ID, true]]);
	});
});

describe('New UI copies of view ids', () => {
	test('match the ids the Files, Outline, and Timeline code exports', () => {
		expect([FILES_VIEW_CONTAINER_ID, COPIED_OUTLINE_VIEW_ID, COPIED_TIMELINE_VIEW_ID]).toEqual([FILES_VIEWLET_ID, IOutlinePane.Id, TimelinePaneId]);
	});
});
