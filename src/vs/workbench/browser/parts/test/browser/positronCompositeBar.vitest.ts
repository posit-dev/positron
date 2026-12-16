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
		const listShown: { focus: boolean }[] = [];
		// The bar is never drawn, so it reads no other option.
		const options: Partial<ICompositeBarOptions> = {
			compositeSize: 10,
			positronClosableTabs: closable,
			getDefaultCompositeId: () => 'console',
			getActivityAction: () => stubInterface<CompositeBarAction>({ activate: () => { }, deactivate: () => { }, enabled: true, label: '' }),
			fillExtraContextMenuActions: () => { },
			positronShowViewsList: focus => listShown.push({ focus }),
			openComposite: async (id, preserveFocus) => {
				opened.push({ id, preserveFocus });
				return null;
			},
		};
		const bar = ctx.disposables.add(ctx.instantiationService.createInstance(CompositeBar, ITEMS.map(item => ({ ...item })), options as ICompositeBarOptions));
		return { bar, opened, listShown };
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

		it('the tab row menu cannot hide the last tab', () => {
			const { bar } = createBar(undefined);
			bar.unpin('console');
			bar.unpin('plots');

			expect(bar.getContextMenuActions().find(action => action.id === 'help')?.enabled).toBe(false);
		});

		it('a view group seen for the first time gets a tab', () => {
			const { bar } = createBar(undefined);

			bar.addComposite({ id: 'history', name: 'History' });

			expect(bar.getPinnedCompositeIds()).toEqual(['console', 'plots', 'help', 'history']);
		});

		it('a view group that loses its views hands over to the default view group', () => {
			const { bar, opened, listShown } = createBar(undefined);
			bar.activateComposite('plots');

			bar.hideComposite('plots');

			expect({ opened, listShown }).toEqual({ opened: [{ id: 'console', preserveFocus: true }], listShown: [] });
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

		it('closing the last tab shows the views list and focuses it', () => {
			const { bar, opened, listShown } = createBar(true);
			bar.positronCloseTab('console', 'content');
			bar.positronCloseTab('plots', 'content');
			bar.activateComposite('help');

			const closed = bar.positronCloseTab('help', 'tabRow');

			expect({ closed, open: bar.getPinnedCompositeIds(), opened, listShown }).toEqual({
				closed: true,
				open: [],
				opened: [],
				listShown: [{ focus: true }],
			});
		});

		it('closing the last tab from code leaves focus alone', () => {
			const { bar, listShown } = createBar(true);
			bar.positronCloseTab('console', 'content');
			bar.positronCloseTab('plots', 'content');
			bar.activateComposite('help');

			bar.positronCloseTab('help', 'keep');

			expect(listShown).toEqual([{ focus: false }]);
		});

		it('the tab row menu can close the last tab', () => {
			const { bar } = createBar(true);
			bar.positronCloseTab('console', 'content');
			bar.positronCloseTab('plots', 'content');

			expect(bar.getContextMenuActions().find(action => action.id === 'help')?.enabled).toBe(true);
		});

		it('a view group seen for the first time has no tab until it is opened', () => {
			const { bar } = createBar(true);

			bar.addComposite({ id: 'history', name: 'History' });

			expect(bar.getPinnedCompositeIds()).toEqual(['console', 'plots', 'help']);
		});

		it('a view group that loses its views hands over to the next tab, and keeps its tab for later', () => {
			const { bar, opened } = createBar(true);
			bar.activateComposite('plots');

			bar.hideComposite('plots');
			const openWhileHidden = bar.getPinnedCompositeIds();
			bar.addComposite({ id: 'plots', name: 'Plots' });

			expect({ opened, openWhileHidden, openAfter: bar.getPinnedCompositeIds() }).toEqual({
				opened: [{ id: 'help', preserveFocus: true }],
				openWhileHidden: ['console', 'help'],
				openAfter: ['console', 'plots', 'help'],
			});
		});

		it('a view group that goes away does not pull focus into the next tab', () => {
			const { bar, opened } = createBar(true);
			bar.activateComposite('plots');

			bar.removeComposite('plots');

			expect(opened).toEqual([{ id: 'help', preserveFocus: true }]);
		});

		it('a close from another window hides the active view group', () => {
			const { bar, opened } = createBar(true);
			bar.activateComposite('plots');

			// Open tabs are saved per profile. Another window closed Plots, and the new state arrives.
			bar.setCompositeBarItems(ITEMS.map(item => ({ ...item, pinned: item.id !== 'plots' && item.pinned })));
			bar.positronCloseActiveWithoutTab();

			expect({ open: bar.getPinnedCompositeIds(), opened }).toEqual({
				open: ['console', 'help'],
				opened: [{ id: 'help', preserveFocus: true }],
			});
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
