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
import { CompositeBarAction } from '../../compositeBarActions.js';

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

describe('CompositeBar closable tabs', () => {
	const ctx = createTestContainer()
		.withWorkbenchServices()
		.build();

	const ITEMS: ICompositeBarItem[] = [
		{ id: 'console', name: 'Console', pinned: true, visible: true, order: 0 },
		{ id: 'plots', name: 'Plots', pinned: true, visible: true, order: 1 },
		{ id: 'help', name: 'Help', pinned: true, visible: true, order: 2 },
		{ id: 'viewer', name: 'Viewer', pinned: false, visible: true, order: 3 },
	];

	/** A tab row whose default view group is Console. It records each view group it opens. */
	function createBar(closable: boolean | undefined) {
		const opened: { id: string; preserveFocus: boolean | undefined }[] = [];
		// The bar is never drawn, so it reads no other option.
		const options: Partial<ICompositeBarOptions> = {
			compositeSize: 10,
			positronClosableTabs: closable,
			getDefaultCompositeId: () => 'console',
			getActivityAction: () => stubInterface<CompositeBarAction>({ activate: () => { }, deactivate: () => { } }),
			openComposite: async (id, preserveFocus) => {
				opened.push({ id, preserveFocus });
				return null;
			},
		};
		const bar = ctx.disposables.add(ctx.instantiationService.createInstance(CompositeBar, ITEMS.map(item => ({ ...item })), options as ICompositeBarOptions));
		return { bar, opened };
	}

	describe('with the option off, as in every tab row with the New UI off', () => {
		it('hiding the active tab opens the default view group', () => {
			const { bar, opened } = createBar(undefined);
			bar.activateComposite('help');

			bar.unpin('help');

			expect({ open: bar.getPinnedCompositeIds(), opened }).toEqual({
				open: ['console', 'plots'],
				opened: [{ id: 'console', preserveFocus: true }],
			});
		});

		it('opening a hidden view group does not give it a tab that stays', () => {
			const { bar } = createBar(undefined);

			bar.activateComposite('viewer');

			expect(bar.getPinnedCompositeIds()).toEqual(['console', 'plots', 'help']);
		});

		it('has no focused tab to close', () => {
			const { bar } = createBar(undefined);
			expect(bar.positronCloseFocusedTab()).toBe(false);
		});
	});

	describe('with the option on', () => {
		it('closing the active tab opens the tab that followed it, not the default view group', () => {
			const { bar, opened } = createBar(true);
			bar.activateComposite('plots');

			const closed = bar.positronCloseTab('plots', 'content');

			expect({ closed, open: bar.getPinnedCompositeIds(), opened }).toEqual({
				closed: true,
				open: ['console', 'help'],
				opened: [{ id: 'help', preserveFocus: false }],
			});
		});

		it('closing the last tab in the row opens the one before it', () => {
			const { bar, opened } = createBar(true);
			bar.activateComposite('help');

			bar.positronCloseTab('help', 'tabRow');

			expect(opened).toEqual([{ id: 'plots', preserveFocus: true }]);
		});

		it('closing a tab that is not active opens nothing', () => {
			const { bar, opened } = createBar(true);
			bar.activateComposite('console');

			bar.positronCloseTab('help', 'content');

			expect({ open: bar.getPinnedCompositeIds(), opened }).toEqual({ open: ['console', 'plots'], opened: [] });
		});

		it('keeps the last tab open', () => {
			const { bar } = createBar(true);
			bar.positronCloseTab('console', 'content');
			bar.positronCloseTab('plots', 'content');

			const closed = bar.positronCloseTab('help', 'content');

			expect({ closed, open: bar.getPinnedCompositeIds() }).toEqual({ closed: false, open: ['help'] });
		});

		it('Hide in the tab menu closes the tab by the same rule', () => {
			const { bar, opened } = createBar(true);
			bar.activateComposite('help');

			bar.unpin('help');

			expect({ open: bar.getPinnedCompositeIds(), opened }).toEqual({
				open: ['console', 'plots'],
				opened: [{ id: 'plots', preserveFocus: false }],
			});
		});

		it('opening a closed view group gives it a tab that stays', () => {
			const { bar } = createBar(true);

			bar.activateComposite('viewer');
			bar.activateComposite('console');

			expect(bar.getPinnedCompositeIds()).toEqual(['console', 'plots', 'help', 'viewer']);
		});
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
