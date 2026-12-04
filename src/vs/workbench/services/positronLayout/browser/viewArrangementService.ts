/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { getCompositeBarEntries, setCompositeBarOrder } from '../../../browser/parts/positronCompositeBarOrder.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation, ViewContainerLocationToString } from '../../../common/views.js';
import { IViewsService } from '../../views/common/viewsService.js';
import { AREA_IDS, AreaId, ArrangementRegistry, GroupArrangement, reconcileArrangement, ViewArrangement } from '../common/viewArrangement.js';

/**
 * The prefix VS Code gives view groups the user makes by dragging a view to an
 * empty spot. Copied from `ViewDescriptorService.COMMON_CONTAINER_ID_PREFIX`,
 * which is private. The service's tests make such a group with the real
 * `ViewDescriptorService`, so they fail if the two differ.
 */
const GENERATED_CONTAINER_PREFIX = 'workbench.views.service.';

const LOCATION_BY_AREA: Record<AreaId, ViewContainerLocation> = {
	sidebar: ViewContainerLocation.Sidebar,
	panel: ViewContainerLocation.Panel,
	auxiliarybar: ViewContainerLocation.AuxiliaryBar,
};

function isGeneratedContainer(container: ViewContainer): boolean {
	return container.id.startsWith(GENERATED_CONTAINER_PREFIX);
}

export const IPositronViewArrangementService = createDecorator<IPositronViewArrangementService>('positronViewArrangementService');

/**
 * Reads and writes where the window's view groups and views sit. It knows
 * nothing about layouts or modes.
 */
export interface IPositronViewArrangementService {
	readonly _serviceBrand: undefined;

	/** What is registered right now, for the arrangement functions. */
	getRegistry(): ArrangementRegistry;

	/** Reads the window's current arrangement. */
	capture(): ViewArrangement;

	/**
	 * Moves view groups and views to match an arrangement. The arrangement is
	 * first fitted to what is registered, so missing ids are skipped. Steps
	 * run in order: view groups to areas, views to view groups, icon and tab
	 * order with which ones are hidden, then view order inside each view group. If a step throws, the
	 * steps before it stay applied, and the error reaches the caller. A call
	 * waits for the one before it to finish.
	 *
	 * With work modes on, run it inside `positronAllowMoves`, or the moves do
	 * nothing.
	 */
	apply(arrangement: ViewArrangement): Promise<void>;
}

export class PositronViewArrangementService implements IPositronViewArrangementService {

	declare readonly _serviceBrand: undefined;

	/** Runs `apply` calls one at a time. */
	private readonly _applySequencer = new Sequencer();

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IViewDescriptorService private readonly _viewDescriptorService: IViewDescriptorService,
		@IViewsService private readonly _viewsService: IViewsService,
	) { }

	getRegistry(): ArrangementRegistry {
		const containers: { id: string; defaultArea: AreaId; order?: number }[] = [];
		const views: { id: string; defaultContainerId: string }[] = [];
		for (const container of this._viewDescriptorService.viewContainers) {
			const defaultLocation = this._viewDescriptorService.getDefaultViewContainerLocation(container);
			if (!isGeneratedContainer(container) && defaultLocation !== null) {
				containers.push({ id: container.id, defaultArea: ViewContainerLocationToString(defaultLocation), order: container.order });
			}
			for (const view of this._viewDescriptorService.getViewContainerModel(container).allViewDescriptors) {
				const defaultContainer = this._viewDescriptorService.getDefaultContainerById(view.id);
				if (defaultContainer) {
					views.push({ id: view.id, defaultContainerId: defaultContainer.id });
				}
			}
		}
		return { containers, views };
	}

	capture(): ViewArrangement {
		const areas: Record<AreaId, GroupArrangement[]> = { sidebar: [], panel: [], auxiliarybar: [] };
		for (const area of AREA_IDS) {
			const location = LOCATION_BY_AREA[area];
			const containers = this._viewDescriptorService.getViewContainersByLocation(location);
			const entries = getCompositeBarEntries(this._storageService, location);
			const rank = (container: ViewContainer) => {
				const index = entries.findIndex(entry => entry.id === container.id);
				return index === -1 ? Number.MAX_VALUE : index;
			};
			areas[area] = [...containers]
				.sort((a, b) => rank(a) - rank(b))
				.map(container => ({
					containerId: isGeneratedContainer(container) ? undefined : container.id,
					views: this._viewDescriptorService.getViewContainerModel(container).allViewDescriptors.map(view => view.id),
					hidden: entries.find(entry => entry.id === container.id)?.pinned === false,
				}))
				.filter(group => group.containerId !== undefined || group.views.length > 0);
		}
		return { version: 1, areas };
	}

	apply(saved: ViewArrangement): Promise<void> {
		return this._applySequencer.queue(() => this.applyNow(saved));
	}

	private async applyNow(saved: ViewArrangement): Promise<void> {
		const arrangement = reconcileArrangement(saved, this.getRegistry());

		this.moveContainersToAreas(arrangement);
		await Promise.resolve();

		const resolved = this.moveViewsToContainers(arrangement);
		await Promise.resolve();

		for (const area of AREA_IDS) {
			setCompositeBarOrder(this._storageService, LOCATION_BY_AREA[area], resolved[area].map(({ container, hidden }) => ({
				id: container.id,
				pinned: hidden === undefined ? undefined : !hidden,
			})));
		}
		await Promise.resolve();

		for (const area of AREA_IDS) {
			for (const { container, views } of resolved[area]) {
				this.orderViews(container, views);
			}
		}
	}

	/** Step 1: moves each registered view group to its area. */
	private moveContainersToAreas(arrangement: ViewArrangement): void {
		for (const area of AREA_IDS) {
			for (const group of arrangement.areas[area]) {
				const container = group.containerId ? this._viewDescriptorService.getViewContainerById(group.containerId) : null;
				if (container && this._viewDescriptorService.getViewContainerLocation(container) !== LOCATION_BY_AREA[area]) {
					this._viewDescriptorService.moveViewContainerToLocation(container, LOCATION_BY_AREA[area], undefined, 'positronViewArrangement');
				}
			}
		}
	}

	/**
	 * Step 2: moves each view to its view group. A view group the user made
	 * is created by moving its first view to the area, unless that view
	 * already sits alone in a matching one.
	 */
	private moveViewsToContainers(arrangement: ViewArrangement): Record<AreaId, { container: ViewContainer; views: readonly string[]; hidden?: boolean }[]> {
		const resolved: Record<AreaId, { container: ViewContainer; views: readonly string[]; hidden?: boolean }[]> = { sidebar: [], panel: [], auxiliarybar: [] };
		const usedGenerated = new Set<string>();
		for (const area of AREA_IDS) {
			const location = LOCATION_BY_AREA[area];
			for (const group of arrangement.areas[area]) {
				const container = group.containerId
					? this._viewDescriptorService.getViewContainerById(group.containerId)
					: this.getOrCreateGeneratedContainer(group, location, usedGenerated);
				if (!container) {
					continue;
				}
				for (const viewId of group.views) {
					const view = this._viewDescriptorService.getViewDescriptorById(viewId);
					if (view && this._viewDescriptorService.getViewContainerByViewId(viewId) !== container) {
						this._viewDescriptorService.moveViewsToContainer([view], container, undefined, 'positronViewArrangement');
					}
				}
				resolved[area].push({ container, views: group.views, hidden: group.hidden });
			}
		}
		return resolved;
	}

	private getOrCreateGeneratedContainer(group: GroupArrangement, location: ViewContainerLocation, usedGenerated: Set<string>): ViewContainer | null {
		const firstView = group.views.length ? this._viewDescriptorService.getViewDescriptorById(group.views[0]) : null;
		if (!firstView) {
			return null;
		}
		const current = this._viewDescriptorService.getViewContainerByViewId(firstView.id);
		if (current && isGeneratedContainer(current) && !usedGenerated.has(current.id)
			&& this._viewDescriptorService.getViewContainerLocation(current) === location) {
			usedGenerated.add(current.id);
			return current;
		}
		this._viewDescriptorService.moveViewToLocation(firstView, location, 'positronViewArrangement');
		const created = this._viewDescriptorService.getViewContainerByViewId(firstView.id);
		if (created) {
			usedGenerated.add(created.id);
		}
		return created;
	}

	/**
	 * Step 4: puts the views of a view group in order. An open view group
	 * moves its panes, so the screen updates, and that also updates its
	 * model. Then the model is put in order, which covers hidden views and
	 * view groups that are not open. A view group reads its model when it opens.
	 */
	private orderViews(container: ViewContainer, order: readonly string[]): void {
		const model = this._viewDescriptorService.getViewContainerModel(container);
		const wanted = order.filter(id => model.allViewDescriptors.some(view => view.id === id));
		const openContainer = this._viewsService.getActiveViewPaneContainerWithId(container.id);
		if (openContainer instanceof ViewPaneContainer) {
			wanted.filter(id => openContainer.getView(id)).forEach((id, index) => openContainer.movePaneToIndex(id, index));
		}
		for (let index = 0; index < wanted.length; index++) {
			const current = model.allViewDescriptors;
			if (current[index].id !== wanted[index]) {
				model.move(wanted[index], current[index].id);
			}
		}
	}
}

registerSingleton(IPositronViewArrangementService, PositronViewArrangementService, InstantiationType.Delayed);
