/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationValue } from '../../../../platform/configuration/common/configuration.js';
import { isWorkModesEnabled } from './workModesStartup.js';

/** The setting that places the activity bar. Work modes hide the activity bar. */
export const ACTIVITY_BAR_LOCATION_KEY = 'workbench.activityBar.location';

/** The value every reader sees for the activity bar location while work modes are on. */
const HIDDEN = 'hidden';

/**
 * Returns the value a settings read should see. While work modes are on, a
 * read of the activity bar location returns `hidden`, and so does the same
 * setting inside a read of a whole section, like `workbench`. The user's
 * settings file is not changed, so nothing syncs and nothing needs restoring
 * after work modes turn off.
 *
 * @param section The section that was read, or undefined for all settings.
 * @param value The value the settings service found.
 */
export function overrideActivityBarValue(section: string | undefined, value: unknown): unknown {
	if (!isWorkModesEnabled()) {
		return value;
	}
	if (section === ACTIVITY_BAR_LOCATION_KEY) {
		return HIDDEN;
	}
	if (section !== undefined && !ACTIVITY_BAR_LOCATION_KEY.startsWith(`${section}.`)) {
		return value;
	}
	const path = ACTIVITY_BAR_LOCATION_KEY.split('.').slice(section === undefined ? 0 : section.split('.').length);
	return withValueAt(value, path);
}

/**
 * Returns the inspect result a settings read should see. While work modes are
 * on, only `value`, the value that wins, becomes `hidden`. The per-file fields,
 * like `userValue`, keep the user's value, because `updateValue` reads them to
 * pick which file to write.
 */
export function overrideActivityBarInspect<T>(key: string, result: IConfigurationValue<T>): IConfigurationValue<T> {
	if (!isWorkModesEnabled() || key !== ACTIVITY_BAR_LOCATION_KEY) {
		return result;
	}
	// The result computes its fields with getters on its class, so a spread
	// would drop them. Inherit from it and replace only `value`.
	return Object.create(result, { value: { value: HIDDEN as T, enumerable: true } });
}

/** Copies the objects along `path` and puts `hidden` at its end. Never changes `value`. */
function withValueAt(value: unknown, path: readonly string[]): unknown {
	if (path.length === 0) {
		return HIDDEN;
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return value;
	}
	const [head, ...rest] = path;
	const record = value as Record<string, unknown>;
	return { ...record, [head]: withValueAt(record[head] ?? {}, rest) };
}

/**
 * Returns the Customize Layout visibility items to show. While work modes are
 * on, the activity bar toggle is left out, because the activity bar is hidden.
 *
 * @param items The visibility items Customize Layout would show.
 * @param activityBarToggleId The id of the activity bar toggle.
 */
export function filterActivityBarToggle<T extends { readonly id: string }>(items: readonly T[], activityBarToggleId: string): T[] {
	return items.filter(item => !(isWorkModesEnabled() && item.id === activityBarToggleId));
}
