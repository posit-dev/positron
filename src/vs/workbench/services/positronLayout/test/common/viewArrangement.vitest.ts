/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { arrangementsEqual, ArrangementRegistry, buildDefaultArrangement, buildWorkModesArrangement, mergeViewGroupInto, parseArrangement, reconcileArrangement, ViewArrangement } from '../../common/viewArrangement.js';

const registry: ArrangementRegistry = {
	containers: [
		{ id: 'explorer', defaultArea: 'sidebar', order: 0 },
		{ id: 'scm', defaultArea: 'sidebar', order: 2 },
		{ id: 'console', defaultArea: 'panel', order: 1 },
		{ id: 'terminal', defaultArea: 'panel', order: 3 },
		{ id: 'session', defaultArea: 'auxiliarybar' },
	],
	views: [
		{ id: 'files', defaultContainerId: 'explorer' },
		{ id: 'outline', defaultContainerId: 'explorer' },
		{ id: 'changes', defaultContainerId: 'scm' },
		{ id: 'consoleView', defaultContainerId: 'console' },
		{ id: 'terminalView', defaultContainerId: 'terminal' },
		{ id: 'variables', defaultContainerId: 'session' },
	],
};

const defaults: ViewArrangement = {
	version: 1,
	areas: {
		sidebar: [
			{ containerId: 'explorer', views: ['files', 'outline'] },
			{ containerId: 'scm', views: ['changes'] },
		],
		panel: [
			{ containerId: 'console', views: ['consoleView'] },
			{ containerId: 'terminal', views: ['terminalView'] },
		],
		auxiliarybar: [
			{ containerId: 'session', views: ['variables'] },
		],
	},
};

describe('buildDefaultArrangement', () => {
	it('puts each view group in its area by order and each view in its view group', () => {
		expect(buildDefaultArrangement(registry)).toEqual(defaults);
	});
});

describe('reconcileArrangement', () => {
	it('returns the same arrangement when everything is registered and listed once', () => {
		expect(reconcileArrangement(defaults, registry)).toEqual(defaults);
	});

	it('drops unregistered ids, repeated ids, and empty user-made view groups', () => {
		const saved: ViewArrangement = {
			version: 1,
			areas: {
				sidebar: [
					{ containerId: 'gone', views: ['files'] },
					{ containerId: 'explorer', views: ['files', 'missingView', 'outline'] },
					{ views: ['missingView'] },
				],
				panel: [
					{ containerId: 'explorer', views: [] },
					{ containerId: 'console', views: ['consoleView', 'files'] },
					{ containerId: 'terminal', views: ['terminalView'] },
				],
				auxiliarybar: [
					{ containerId: 'session', views: ['variables'] },
					{ containerId: 'scm', views: ['changes'] },
				],
			},
		};

		expect(reconcileArrangement(saved, registry)).toEqual({
			version: 1,
			areas: {
				sidebar: [
					{ containerId: 'explorer', views: ['files', 'outline'] },
				],
				panel: [
					{ containerId: 'console', views: ['consoleView'] },
					{ containerId: 'terminal', views: ['terminalView'] },
				],
				auxiliarybar: [
					{ containerId: 'session', views: ['variables'] },
					{ containerId: 'scm', views: ['changes'] },
				],
			},
		});
	});

	it('keeps which icons or tabs are hidden', () => {
		const saved: ViewArrangement = {
			version: 1,
			areas: { ...defaults.areas, panel: [{ containerId: 'console', views: ['consoleView'], hidden: true }, { containerId: 'terminal', views: ['terminalView'], hidden: false }] },
		};
		expect(reconcileArrangement(saved, registry).areas.panel).toEqual(saved.areas.panel);
	});

	it('keeps a user-made view group that still has views', () => {
		const saved: ViewArrangement = {
			version: 1,
			areas: {
				...defaults.areas,
				sidebar: [{ containerId: 'explorer', views: ['files'] }, { views: ['outline'] }, { containerId: 'scm', views: ['changes'] }],
			},
		};

		expect(reconcileArrangement(saved, registry).areas.sidebar).toEqual([
			{ containerId: 'explorer', views: ['files'] },
			{ views: ['outline'] },
			{ containerId: 'scm', views: ['changes'] },
		]);
	});

	it('adds a missing view group after the groups that come before it by default', () => {
		const saved: ViewArrangement = {
			version: 1,
			areas: {
				sidebar: defaults.areas.sidebar,
				panel: [{ containerId: 'terminal', views: ['terminalView'] }],
				auxiliarybar: [{ containerId: 'session', views: ['variables'] }],
			},
		};

		expect(reconcileArrangement(saved, registry).areas.panel).toEqual([
			{ containerId: 'console', views: ['consoleView'] },
			{ containerId: 'terminal', views: ['terminalView'] },
		]);
	});

	it('adds a missing view to the end of its default view group, wherever that group is', () => {
		const saved: ViewArrangement = {
			version: 1,
			areas: {
				sidebar: [{ containerId: 'scm', views: ['changes'] }],
				panel: defaults.areas.panel,
				auxiliarybar: [{ containerId: 'explorer', views: ['outline'] }, { containerId: 'session', views: ['variables'] }],
			},
		};

		expect(reconcileArrangement(saved, registry).areas.auxiliarybar).toEqual([
			{ containerId: 'explorer', views: ['outline', 'files'] },
			{ containerId: 'session', views: ['variables'] },
		]);
	});
});

describe('arrangementsEqual', () => {
	it('is true for the same places and order', () => {
		expect(arrangementsEqual(defaults, buildDefaultArrangement(registry), registry)).toBe(true);
	});

	it('is false when two views swap', () => {
		const swapped: ViewArrangement = {
			version: 1,
			areas: { ...defaults.areas, sidebar: [{ containerId: 'explorer', views: ['outline', 'files'] }, defaults.areas.sidebar[1]] },
		};
		expect(arrangementsEqual(defaults, swapped, registry)).toBe(false);
	});

	it('is false when a view group moves to another area', () => {
		const moved: ViewArrangement = {
			version: 1,
			areas: { ...defaults.areas, panel: [defaults.areas.panel[0]], auxiliarybar: [defaults.areas.auxiliarybar[0], defaults.areas.panel[1]] },
		};
		expect(arrangementsEqual(defaults, moved, registry)).toBe(false);
	});
});

describe('arrangementsEqual with ids that are not registered', () => {
	it('ignores them', () => {
		const withExtra: ViewArrangement = {
			version: 1,
			areas: {
				...defaults.areas,
				sidebar: [{ containerId: 'explorer', views: ['files', 'uninstalled', 'outline'] }, { containerId: 'gone', views: [] }, { views: ['uninstalled'] }, defaults.areas.sidebar[1]],
			},
		};
		expect(arrangementsEqual(defaults, withExtra, registry)).toBe(true);
	});
});

describe('buildWorkModesArrangement', () => {
	it('moves every view group whose default area is the panel to the end of the right column', () => {
		expect(buildWorkModesArrangement(registry, 'plots')).toEqual({
			version: 1,
			areas: {
				sidebar: defaults.areas.sidebar,
				panel: [],
				auxiliarybar: [
					{ containerId: 'session', views: ['variables'] },
					{ containerId: 'console', views: ['consoleView'] },
					{ containerId: 'terminal', views: ['terminalView'] },
				],
			},
		});
	});

	it('puts a panel view group an extension adds later in the right column too', () => {
		const withExtension: ArrangementRegistry = {
			containers: [...registry.containers, { id: 'extensionPanel', defaultArea: 'panel', order: 2 }],
			views: [...registry.views, { id: 'extensionView', defaultContainerId: 'extensionPanel' }],
		};
		expect(buildWorkModesArrangement(withExtension, 'plots').areas.auxiliarybar.map(group => group.containerId)).toEqual(['session', 'console', 'extensionPanel', 'terminal']);
	});

	it('keeps the Plots view group in the right column', () => {
		const withPlots: ArrangementRegistry = {
			containers: [...registry.containers, { id: 'plots', defaultArea: 'auxiliarybar', order: 2 }],
			views: [...registry.views, { id: 'plotsView', defaultContainerId: 'plots' }],
		};
		expect(buildWorkModesArrangement(withPlots, 'plots').areas.auxiliarybar.map(group => group.containerId)).toEqual(['plots', 'session', 'console', 'terminal']);
	});
});

describe('mergeViewGroupInto', () => {
	const withPlots: ViewArrangement = {
		version: 1,
		areas: {
			sidebar: defaults.areas.sidebar,
			panel: [],
			auxiliarybar: [{ containerId: 'plots', views: ['plotsView'] }, { containerId: 'session', views: ['variables'] }, ...defaults.areas.panel],
		},
	};

	it('moves the views to the end of the other group and drops the first group', () => {
		expect(mergeViewGroupInto(withPlots, 'plots', 'session').areas.auxiliarybar).toEqual([
			{ containerId: 'session', views: ['variables', 'plotsView'] },
			...defaults.areas.panel,
		]);
	});

	it.each([['plots', 'missing'], ['missing', 'session']])('returns the arrangement unchanged when a group is missing (%s into %s)', (from, into) => {
		expect(mergeViewGroupInto(withPlots, from, into)).toBe(withPlots);
	});
});

describe('parseArrangement', () => {
	it('reads a saved arrangement', () => {
		expect(parseArrangement(JSON.stringify(defaults))).toEqual(defaults);
	});

	it.each([
		['missing', undefined],
		['not JSON', '{'],
		['null', 'null'],
		['another version', JSON.stringify({ version: 2, areas: {} })],
		['no areas', JSON.stringify({ version: 1 })],
	])('returns undefined for a value that is %s', (_name, value) => {
		expect(parseArrangement(value)).toBeUndefined();
	});
});
