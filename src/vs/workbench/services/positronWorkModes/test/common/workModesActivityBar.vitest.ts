/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ResourceMap } from '../../../../../base/common/map.js';
import { Configuration, ConfigurationModel, ConfigurationModelParser } from '../../../../../platform/configuration/common/configurationModels.js';
import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ACTIVITY_BAR_LOCATION_KEY, filterActivityBarToggle, overrideActivityBarInspect, overrideActivityBarValue } from '../../common/workModesActivityBar.js';
import { PositronWorkModesDisabledContext } from '../../common/workModesContextKeys.js';
import { setWorkModesEnabled } from '../../common/workModesStartup.js';

function toModel(content: Record<string, unknown>): ConfigurationModel {
	const parser = new ConfigurationModelParser('test', new NullLogService());
	parser.parse(JSON.stringify(content));
	return parser.configurationModel;
}

/** Settings with the activity bar at the default place, and the user's value at `top`. */
function createConfiguration(): Configuration {
	const logService = new NullLogService();
	const empty = () => ConfigurationModel.createEmptyModel(logService);
	return new Configuration(
		toModel({ [ACTIVITY_BAR_LOCATION_KEY]: 'default', 'workbench.activityBar.compact': false, 'editor.fontSize': 12 }),
		empty(),
		empty(),
		toModel({ [ACTIVITY_BAR_LOCATION_KEY]: 'top' }),
		empty(),
		empty(),
		new ResourceMap(),
		empty(),
		new ResourceMap(),
		logService,
	);
}

/** Reads a section the way `WorkspaceService.getValue` does. */
function getValue(configuration: Configuration, section: string | undefined): unknown {
	return overrideActivityBarValue(section, configuration.getValue(section, {}, undefined));
}

describe('activity bar override', () => {
	afterEach(() => setWorkModesEnabled(false));

	it('returns the user\'s value for every read with work modes off', () => {
		const configuration = createConfiguration();
		const inspected = overrideActivityBarInspect(ACTIVITY_BAR_LOCATION_KEY, configuration.inspect<string>(ACTIVITY_BAR_LOCATION_KEY, {}, undefined));

		expect({
			key: getValue(configuration, ACTIVITY_BAR_LOCATION_KEY),
			section: getValue(configuration, 'workbench.activityBar'),
			inspectValue: inspected.value,
			inspectUserValue: inspected.userValue,
		}).toEqual({
			key: 'top',
			section: { location: 'top', compact: false },
			inspectValue: 'top',
			inspectUserValue: 'top',
		});
	});

	it('returns hidden for the key and inside whole-section reads with work modes on', () => {
		setWorkModesEnabled(true);
		const configuration = createConfiguration();
		const all = getValue(configuration, undefined) as { workbench: { activityBar: unknown }; editor: unknown };

		expect({
			key: getValue(configuration, ACTIVITY_BAR_LOCATION_KEY),
			activityBar: getValue(configuration, 'workbench.activityBar'),
			workbench: getValue(configuration, 'workbench'),
			allActivityBar: all.workbench.activityBar,
			allEditor: all.editor,
			unrelated: getValue(configuration, 'editor.fontSize'),
			sibling: getValue(configuration, 'workbench.activityBar.compact'),
		}).toEqual({
			key: 'hidden',
			activityBar: { location: 'hidden', compact: false },
			workbench: { activityBar: { location: 'hidden', compact: false } },
			allActivityBar: { location: 'hidden', compact: false },
			allEditor: { fontSize: 12 },
			unrelated: 12,
			sibling: false,
		});
	});

	it('changes only the winning value of inspect, so writes still find the user\'s file', () => {
		setWorkModesEnabled(true);
		const configuration = createConfiguration();
		const inspected = overrideActivityBarInspect(ACTIVITY_BAR_LOCATION_KEY, configuration.inspect<string>(ACTIVITY_BAR_LOCATION_KEY, {}, undefined));
		const other = configuration.inspect<number>('editor.fontSize', {}, undefined);

		expect({
			value: inspected.value,
			userValue: inspected.userValue,
			defaultValue: inspected.defaultValue,
			userLayer: inspected.user?.value,
			otherIsUnchanged: overrideActivityBarInspect('editor.fontSize', other) === other,
		}).toEqual({
			value: 'hidden',
			userValue: 'top',
			defaultValue: 'default',
			userLayer: 'top',
			otherIsUnchanged: true,
		});
	});

	it('does not change the settings it read', () => {
		const configuration = createConfiguration();
		setWorkModesEnabled(true);
		getValue(configuration, undefined);
		getValue(configuration, 'workbench');
		setWorkModesEnabled(false);

		expect(getValue(configuration, ACTIVITY_BAR_LOCATION_KEY)).toBe('top');
	});
});

describe('activity bar commands with work modes', () => {
	const emptyContext: IContext = { getValue: () => undefined };
	const toggleId = 'workbench.action.toggleActivityBarVisibility';
	const items = [{ id: 'workbench.action.toggleSidebarVisibility' }, { id: toggleId }];

	afterEach(() => setWorkModesEnabled(false));

	it('enables the activity bar commands in a window without work modes', () => {
		expect(PositronWorkModesDisabledContext.evaluate(emptyContext)).toBe(true);
	});

	it('keeps the activity bar toggle in Customize Layout when work modes are off', () => {
		expect(filterActivityBarToggle(items, toggleId)).toEqual(items);
	});

	it('leaves the activity bar toggle out of Customize Layout when work modes are on', () => {
		setWorkModesEnabled(true);
		expect(filterActivityBarToggle(items, toggleId)).toEqual([items[0]]);
	});
});
