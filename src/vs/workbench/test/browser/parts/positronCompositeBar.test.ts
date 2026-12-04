/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CompositeBar, CompositeDragAndDrop, ICompositeBarItem, ICompositeBarOptions } from '../../../browser/parts/compositeBar.js';
import { CompositeDragAndDropData } from '../../../browser/dnd.js';
import { ActionsOrientation } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../common/views.js';
import { setWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { workbenchInstantiationService } from '../workbenchTestServices.js';

suite('CompositeBar.setOrder', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createBar(items: ICompositeBarItem[]): CompositeBar {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		// The bar is never drawn, so it reads no other option.
		const options: Partial<ICompositeBarOptions> = { compositeSize: 10 };
		return disposables.add(instantiationService.createInstance(CompositeBar, items, options as ICompositeBarOptions));
	}

	test('reorders the items and keeps each one\'s pinned and visible state', () => {
		const bar = createBar([
			{ id: 'a', name: 'A', pinned: true, visible: true, order: 0 },
			{ id: 'b', name: 'B', pinned: false, visible: true, order: 1 },
			{ id: 'c', name: 'C', pinned: true, visible: false, order: 2 },
			{ id: 'd', name: 'D', pinned: false, visible: true, order: 3 },
		]);

		bar.setOrder(['c', 'b']);

		assert.deepStrictEqual(
			bar.getCompositeBarItems().map(({ id, pinned, visible }) => ({ id, pinned, visible })),
			[
				{ id: 'c', pinned: true, visible: false },
				{ id: 'b', pinned: false, visible: true },
				{ id: 'a', pinned: true, visible: true },
				{ id: 'd', pinned: false, visible: true },
			]
		);
	});
});

suite('CompositeDragAndDrop with the move lock', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => setWorkModesEnabled(false));

	/** A drop target in the panel, over a view service whose moves are locked. */
	function createPanelDropTarget(): CompositeDragAndDrop {
		const viewDescriptorService: Partial<IViewDescriptorService> = {
			canMoveViews: () => false,
			getViewContainerById: () => null,
			getViewContainerLocation: () => ViewContainerLocation.Sidebar,
			getViewDescriptorById: () => ({ canMoveView: true }) as ReturnType<IViewDescriptorService['getViewDescriptorById']>,
		};
		return new CompositeDragAndDrop(viewDescriptorService as IViewDescriptorService, ViewContainerLocation.Panel, ActionsOrientation.HORIZONTAL, async () => null, () => { }, () => []);
	}

	function dropMarkers(): { viewGroup: boolean; view: boolean } {
		const target = createPanelDropTarget();
		const event = {} as DragEvent;
		return {
			viewGroup: target.onDragOver(new CompositeDragAndDropData('composite', 'sidebarGroup'), 'panelGroup', event),
			view: target.onDragOver(new CompositeDragAndDropData('view', 'sidebarView'), 'panelGroup', event),
		};
	}

	test('shows drop markers as upstream does with work modes off', () => {
		setWorkModesEnabled(false);
		assert.deepStrictEqual(dropMarkers(), { viewGroup: true, view: true });
	});

	test('hides drop markers while work modes lock moves', () => {
		setWorkModesEnabled(true);
		assert.deepStrictEqual(dropMarkers(), { viewGroup: false, view: false });
	});
});
