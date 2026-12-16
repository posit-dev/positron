/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Event } from '../../../../../base/common/event.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize2 } from '../../../../../nls.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPaneComposite } from '../../../../common/panecomposite.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { Parts } from '../../../../services/layout/browser/layoutService.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { ViewDescriptorService } from '../../../../services/views/browser/viewDescriptorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IPaneCompositePart } from '../../paneCompositePart.js';
import { IPaneCompositeBarOptions, PaneCompositeBar } from '../../paneCompositeBar.js';

const ViewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);

/** The right-click menu on a tab in the right column's tab row. */
describe('PaneCompositeBar tab menu', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.stub(IExtensionService, {
			whenInstalledExtensionsRegistered: () => new Promise<boolean>(() => { }),
			onDidRegisterExtensions: Event.None,
			onDidChangeExtensions: Event.None,
		})
		.stub(IViewsService, { getActiveViewPaneContainerWithId: () => null })
		.stub(IActivityService, { getViewContainerActivities: () => [], onDidChangeActivity: Event.None })
		.build();

	let container: ViewContainer;

	beforeEach(() => {
		container = ViewContainersRegistry.registerViewContainer({
			id: `tabMenu-${generateUuid()}`,
			title: localize2('test', 'Test'),
			// The pane container is never created in this test.
			// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
			ctorDescriptor: new SyncDescriptor(<any>{}),
		}, ViewContainerLocation.AuxiliaryBar);
	});

	afterEach(() => {
		ViewContainersRegistry.deregisterViewContainer(container);
		setNewUIEnabled(false);
	});

	/** The labels of the tab menu's items, for the test view group. */
	function tabMenuLabels(newUI: boolean): string[] {
		setNewUIEnabled(newUI);
		ctx.instantiationService.stub(IViewDescriptorService, ctx.disposables.add(ctx.instantiationService.createInstance(ViewDescriptorService)));
		const options: IPaneCompositeBarOptions = {
			partContainerClass: 'test',
			pinnedViewContainersKey: 'test.tabMenu.pinned',
			placeholderViewContainersKey: 'test.tabMenu.placeholder',
			viewContainersWorkspaceStateKey: 'test.tabMenu.workspaceState',
			icon: false,
			iconSize: 16,
			recomputeSizes: false,
			orientation: ActionsOrientation.HORIZONTAL,
			compositeSize: 0,
			overflowActionSize: 0,
			activityHoverOptions: { position: () => 0 },
			fillExtraContextMenuActions: () => { },
			colors: () => ({}),
		};
		const part = stubInterface<IPaneCompositePart>({
			onDidPaneCompositeOpen: Event.None as Event<IPaneComposite>,
			onDidPaneCompositeClose: Event.None as Event<IPaneComposite>,
			getActivePaneComposite: () => undefined,
		});
		const bar = ctx.disposables.add(ctx.instantiationService.createInstance(PaneCompositeBar, ViewContainerLocation.AuxiliaryBar, options, Parts.AUXILIARYBAR_PART, part));
		// The menu builder is private; the bar builds this menu when a tab is right-clicked.
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers
		return bar['getContextMenuActionsForComposite'](container.id).map(action => action.label).filter(label => label !== '');
	}

	it('tab menu keeps Move To with the setting off', () => {
		expect(tabMenuLabels(false)).toEqual(['Move To']);
	});

	it('tab menu has no Move To with the New UI on', () => {
		expect(tabMenuLabels(true)).toEqual([]);
	});
});
