/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/**
 * The kind of value a setting holds, which decides what counts as valid.
 * `positiveNumber` settings default to `null`, meaning that the R option is
 * left unset.
 */
export type ROptionKind = 'boolean' | 'positiveNumber' | 'stringArray';

export type ROptionValue = boolean | number | string[];

/**
 * Positron settings that set an R option in ark. `setting` is the key under
 * `positron.r`. Ark's `doc/configuration.md` documents each option and names
 * its setting here. `values` lists the strings that a `stringArray` setting
 * allows.
 */
export const R_OPTION_SETTINGS: ReadonlyArray<{
	readonly setting: string;
	readonly option: string;
	readonly kind: ROptionKind;
	readonly values?: readonly string[];
}> = [
	{ setting: 'variables.showLastValue', option: 'positron.show_last_value', kind: 'boolean' },
	{ setting: 'errors.entrace', option: 'ark.error_entrace', kind: 'boolean' },
	{ setting: 'graphics.ragg', option: 'ark.ragg', kind: 'boolean' },
	{ setting: 'graphics.svglite', option: 'ark.svglite', kind: 'boolean' },
	{ setting: 'debugging.breakpointsInSourcedFiles', option: 'ark.source_hook', kind: 'boolean' },
	{ setting: 'debugging.filterDebugOutput', option: 'ark.debugger.filter_debug_output', kind: 'boolean' },
	{ setting: 'debugging.showHiddenFrames', option: 'ark.debugger.show_hidden_frames', kind: 'stringArray', values: ['fenced', 'internal'] },
	{ setting: 'inlinePlots.width', option: 'ark.plot.width', kind: 'positiveNumber' },
	{ setting: 'inlinePlots.height', option: 'ark.plot.height', kind: 'positiveNumber' },
	{ setting: 'inlinePlots.pixelRatio', option: 'ark.plot.pixel_ratio', kind: 'positiveNumber' },
];

/**
 * Collect the R options to pass to ark with `--global-options`.
 *
 * Includes only the settings that the user set explicitly, so that ark's own
 * default applies to the rest. VS Code returns values from `settings.json`
 * without checking them, so each level is checked on its own, from the most
 * specific (workspace folder) to the least specific (user). The first valid
 * value wins, and a value of the wrong type does not hide a valid value at a
 * less specific level. In a list, entries that the setting does not allow are
 * left out.
 *
 * @param config The `positron.r` configuration
 * @returns A map from R option name to value
 */
export function collectROptions(config: vscode.WorkspaceConfiguration): Record<string, ROptionValue> {
	const options: Record<string, ROptionValue> = {};

	for (const { setting, option, kind, values } of R_OPTION_SETTINGS) {
		const inspected = config.inspect(setting);
		const levels = [inspected?.workspaceFolderValue, inspected?.workspaceValue, inspected?.globalValue];

		for (const level of levels) {
			const value = validValue(level, kind, values);
			if (value !== undefined) {
				options[option] = value;
				break;
			}
		}
	}

	return options;
}

function validValue(value: unknown, kind: ROptionKind, values?: readonly string[]): ROptionValue | undefined {
	switch (kind) {
		case 'boolean':
			return typeof value === 'boolean' ? value : undefined;
		case 'positiveNumber':
			return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
		case 'stringArray':
			if (!Array.isArray(value)) {
				return undefined;
			}
			return value.filter((item): item is string =>
				typeof item === 'string' && (values === undefined || values.includes(item)));
	}
}
