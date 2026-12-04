/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** The three areas that hold view groups. */
export type AreaId = 'sidebar' | 'panel' | 'auxiliarybar';

/** The areas, in the order an arrangement lists them. */
export const AREA_IDS: readonly AreaId[] = ['sidebar', 'panel', 'auxiliarybar'];

/**
 * Where every view group and view sits in a window: which view groups are in
 * each area, in icon or tab order, and which views are in each view group, in
 * order. A plain object, so it can be saved, compared, and applied.
 *
 * It does not record which areas are open, their sizes, or collapsed views.
 */
export interface ViewArrangement {
	readonly version: 1;
	readonly areas: Readonly<Record<AreaId, readonly GroupArrangement[]>>;
}

/** One view group in an arrangement. */
export interface GroupArrangement {
	/**
	 * A registered view group id. Undefined for a view group the user made by
	 * dragging a view to an empty spot. VS Code gives those a new id each time
	 * it creates one, so only their views are saved.
	 */
	readonly containerId?: string;
	/** The view ids in the group, in order. */
	readonly views: readonly string[];
	/**
	 * Whether the user hid the group's icon or tab. Undefined leaves it as it
	 * is. Moving a group to another area shows it again, so a restore needs it.
	 */
	readonly hidden?: boolean;
}

/** What is registered right now, as the arrangement functions need it. */
export interface ArrangementRegistry {
	/** Registered view groups, not counting ones the user made by dragging. */
	readonly containers: readonly {
		readonly id: string;
		readonly defaultArea: AreaId;
		/** The registered sort order. Groups without one sort last. */
		readonly order?: number;
	}[];
	/** Registered views, each with the view group it registered into. */
	readonly views: readonly {
		readonly id: string;
		readonly defaultContainerId: string;
	}[];
}

function compareContainers(a: { id: string; order?: number }, b: { id: string; order?: number }): number {
	const orderA = a.order ?? Number.MAX_VALUE;
	const orderB = b.order ?? Number.MAX_VALUE;
	return orderA !== orderB ? orderA - orderB : a.id.localeCompare(b.id);
}

/**
 * Builds the arrangement where every view group is in its registered area,
 * sorted by its registered order, and every view is in the view group it
 * registered into.
 */
export function buildDefaultArrangement(registry: ArrangementRegistry): ViewArrangement {
	const areas: Record<AreaId, GroupArrangement[]> = { sidebar: [], panel: [], auxiliarybar: [] };
	const sorted = [...registry.containers].sort(compareContainers);
	for (const container of sorted) {
		areas[container.defaultArea].push({
			containerId: container.id,
			views: registry.views.filter(view => view.defaultContainerId === container.id).map(view => view.id),
		});
	}
	return { version: 1, areas };
}

/**
 * Fits a saved arrangement to what is registered now:
 *
 * - drops view group and view ids that are not registered, and view groups
 *   the user made that end up with no views
 * - keeps only the first place of an id that appears twice
 * - adds registered view groups the arrangement does not mention, at their
 *   default place, and registered views it does not mention, at the end of
 *   their default view group
 */
export function reconcileArrangement(saved: ViewArrangement, registry: ArrangementRegistry): ViewArrangement {
	const registeredContainers = new Set(registry.containers.map(container => container.id));
	const registeredViews = new Set(registry.views.map(view => view.id));
	const seenContainers = new Set<string>();
	const seenViews = new Set<string>();

	const areas: Record<AreaId, { containerId?: string; views: string[]; hidden?: boolean }[]> = { sidebar: [], panel: [], auxiliarybar: [] };
	for (const area of AREA_IDS) {
		for (const group of saved.areas?.[area] ?? []) {
			const hidden = typeof group.hidden === 'boolean' ? { hidden: group.hidden } : {};
			if (group.containerId !== undefined && (!registeredContainers.has(group.containerId) || seenContainers.has(group.containerId))) {
				continue;
			}
			const views = (group.views ?? []).filter(view => registeredViews.has(view) && !seenViews.has(view));
			views.forEach(view => seenViews.add(view));
			if (group.containerId === undefined) {
				if (views.length > 0) {
					areas[area].push({ views, ...hidden });
				}
				continue;
			}
			seenContainers.add(group.containerId);
			areas[area].push({ containerId: group.containerId, views, ...hidden });
		}
	}

	// Add missing view groups at their default place: after the last group in
	// the same area that comes earlier in the default order.
	const defaults = buildDefaultArrangement(registry);
	for (const area of AREA_IDS) {
		const defaultIds = defaults.areas[area].map(group => group.containerId!);
		defaultIds.forEach((containerId, defaultIndex) => {
			if (seenContainers.has(containerId)) {
				return;
			}
			let insertAt = 0;
			areas[area].forEach((group, index) => {
				const groupDefaultIndex = group.containerId === undefined ? -1 : defaultIds.indexOf(group.containerId);
				if (groupDefaultIndex !== -1 && groupDefaultIndex < defaultIndex) {
					insertAt = index + 1;
				}
			});
			areas[area].splice(insertAt, 0, { containerId, views: [] });
			seenContainers.add(containerId);
		});
	}

	// Add missing views to the end of their default view group.
	for (const view of registry.views) {
		if (seenViews.has(view.id)) {
			continue;
		}
		for (const area of AREA_IDS) {
			const group = areas[area].find(group => group.containerId === view.defaultContainerId);
			if (group) {
				group.views.push(view.id);
				seenViews.add(view.id);
				break;
			}
		}
	}

	return { version: 1, areas };
}

/**
 * Builds the work modes placement. It starts from the default arrangement.
 * Every view group whose default area is the bottom panel moves to the end
 * of the right column, in its default order, so the panel is empty. The
 * Plots view group stays in the right column. The left column keeps its
 * defaults.
 *
 * The rule works on default areas, not on a list of ids, so a panel view
 * group an extension adds later also lands in the right column.
 */
export function buildWorkModesArrangement(registry: ArrangementRegistry, plotsContainerId: string): ViewArrangement {
	const defaults = buildDefaultArrangement(registry);
	const isPlots = (group: GroupArrangement) => group.containerId === plotsContainerId;
	return {
		version: 1,
		areas: {
			sidebar: defaults.areas.sidebar.filter(group => !isPlots(group)),
			panel: [],
			auxiliarybar: [
				...defaults.areas.auxiliarybar,
				...defaults.areas.sidebar.filter(isPlots),
				...defaults.areas.panel,
			],
		},
	};
}

/** Drops ids that are not registered, and view groups the user made that end up with no views. */
function onlyRegistered(arrangement: ViewArrangement, registry: ArrangementRegistry): Record<AreaId, GroupArrangement[]> {
	const containers = new Set(registry.containers.map(container => container.id));
	const views = new Set(registry.views.map(view => view.id));
	const areas: Record<AreaId, GroupArrangement[]> = { sidebar: [], panel: [], auxiliarybar: [] };
	for (const area of AREA_IDS) {
		for (const group of arrangement.areas?.[area] ?? []) {
			const groupViews = (group.views ?? []).filter(view => views.has(view));
			if (group.containerId === undefined ? groupViews.length > 0 : containers.has(group.containerId)) {
				areas[area].push({ containerId: group.containerId, views: groupViews });
			}
		}
	}
	return areas;
}

/**
 * Whether two arrangements put every registered view group and view in the
 * same place and order. Ids that are not registered, and which icons or tabs
 * are hidden, are ignored.
 */
export function arrangementsEqual(a: ViewArrangement, b: ViewArrangement, registry: ArrangementRegistry): boolean {
	const areasA = onlyRegistered(a, registry);
	const areasB = onlyRegistered(b, registry);
	return AREA_IDS.every(area => {
		const groupsA = areasA[area];
		const groupsB = areasB[area];
		return groupsA.length === groupsB.length && groupsA.every((group, index) =>
			group.containerId === groupsB[index].containerId
			&& group.views.length === groupsB[index].views.length
			&& group.views.every((view, viewIndex) => view === groupsB[index].views[viewIndex])
		);
	});
}

/**
 * Moves the views of one view group to the end of another, and drops the
 * first group. Returns the arrangement unchanged if either group is missing.
 */
export function mergeViewGroupInto(arrangement: ViewArrangement, fromContainerId: string, intoContainerId: string): ViewArrangement {
	const from = AREA_IDS.flatMap(area => arrangement.areas[area]).find(group => group.containerId === fromContainerId);
	const intoExists = AREA_IDS.some(area => arrangement.areas[area].some(group => group.containerId === intoContainerId));
	if (!from || !intoExists) {
		return arrangement;
	}
	const areas: Record<AreaId, GroupArrangement[]> = { sidebar: [], panel: [], auxiliarybar: [] };
	for (const area of AREA_IDS) {
		areas[area] = arrangement.areas[area]
			.filter(group => group !== from)
			.map(group => group.containerId === intoContainerId ? { ...group, views: [...group.views, ...from.views] } : group);
	}
	return { version: 1, areas };
}

/**
 * Reads a saved arrangement. Returns undefined for a value that is missing,
 * is not JSON, or has another version.
 */
export function parseArrangement(value: string | undefined): ViewArrangement | undefined {
	if (!value) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(value) as Partial<ViewArrangement> | null;
		if (parsed?.version !== 1 || typeof parsed.areas !== 'object' || parsed.areas === null) {
			return undefined;
		}
		return parsed as ViewArrangement;
	} catch {
		return undefined;
	}
}
