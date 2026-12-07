/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IViewDescriptor, IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { CompositeDragAndDropData } from '../../../dnd.js';
import { CompositeBar, CompositeDragAndDrop, ICompositeBarItem, ICompositeBarOptions } from '../../compositeBar.js';

describe('CompositeBar.setOrder', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.build();

	function createBar(items: ICompositeBarItem[]): CompositeBar {
		// The bar is never drawn, so it reads no other option.
		const options: Partial<ICompositeBarOptions> = { compositeSize: 10 };
		return ctx.disposables.add(ctx.instantiationService.createInstance(CompositeBar, items, options as ICompositeBarOptions));
	}

	it('reorders the items and keeps each one\'s pinned and visible state', () => {
		const bar = createBar([
			{ id: 'a', name: 'A', pinned: true, visible: true, order: 0 },
			{ id: 'b', name: 'B', pinned: false, visible: true, order: 1 },
			{ id: 'c', name: 'C', pinned: true, visible: false, order: 2 },
			{ id: 'd', name: 'D', pinned: false, visible: true, order: 3 },
		]);

		bar.setOrder(['c', 'b']);

		expect(bar.getCompositeBarItems().map(({ id, pinned, visible }) => ({ id, pinned, visible }))).toEqual([
			{ id: 'c', pinned: true, visible: false },
			{ id: 'b', pinned: false, visible: true },
			{ id: 'a', pinned: true, visible: true },
			{ id: 'd', pinned: false, visible: true },
		]);
	});
});

describe('CompositeDragAndDrop with the move lock', () => {
	afterEach(() => setNewUIEnabled(false));

	/** A drop target in the panel, over a view service whose moves are locked. */
	function createPanelDropTarget(): CompositeDragAndDrop {
		const viewDescriptorService = stubInterface<IViewDescriptorService>({
			canMoveViews: () => false,
			getViewContainerById: () => null,
			getViewContainerLocation: () => ViewContainerLocation.Sidebar,
			getViewDescriptorById: () => stubInterface<IViewDescriptor>({ canMoveView: true }),
		});
		return new CompositeDragAndDrop(viewDescriptorService, ViewContainerLocation.Panel, ActionsOrientation.HORIZONTAL, async () => null, () => { }, () => []);
	}

	function dropMarkers(): { viewGroup: boolean; view: boolean } {
		const target = createPanelDropTarget();
		const event = new DragEvent('dragover');
		return {
			viewGroup: target.onDragOver(new CompositeDragAndDropData('composite', 'sidebarGroup'), 'panelGroup', event),
			view: target.onDragOver(new CompositeDragAndDropData('view', 'sidebarView'), 'panelGroup', event),
		};
	}

	it('shows drop markers as upstream does with the New UI off', () => {
		setNewUIEnabled(false);
		expect(dropMarkers()).toEqual({ viewGroup: true, view: true });
	});

	it('no drop marker while views are locked', () => {
		setNewUIEnabled(true);
		expect(dropMarkers()).toEqual({ viewGroup: false, view: false });
	});
});
