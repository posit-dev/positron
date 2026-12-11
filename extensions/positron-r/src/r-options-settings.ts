/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The kind of value a setting holds, which decides what counts as valid.
 * `positiveNumber` settings default to `null`, meaning that the R option is
 * left unset.
 */
export type ROptionKind = 'boolean' | 'positiveNumber' | 'stringArray';

export type ROptionValue = boolean | number | string[];

/**
 * Positron settings that set an R option in ark. `setting` is the key under
 * `r`. Ark's `doc/configuration.md` documents each option and names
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
 * Reads the settings. `vscode.WorkspaceConfiguration` for the `r` section
 * satisfies this interface.
 */
export interface RSettingsReader {
	/** The effective value, where an enforced value wins over the user's. */
	get(setting: string): unknown;
	/** The values that the user set. */
	inspect(setting: string): { globalValue?: unknown; workspaceValue?: unknown } | undefined;
}

/**
 * Collect the R options to pass to ark with `--global-options`.
 *
 * Includes a setting when the user set it or when its value is not the default
 * in the manifest, which is how a value enforced by a policy or by
 * `POSITRON_ENFORCED_SETTINGS` on Posit Workbench shows. Otherwise ark keeps
 * its own default. The value sent is the effective value, in which an enforced
 * value wins over the user's. VS Code does not check values from
 * `settings.json`, so a value of the wrong type is left out, and so are the
 * entries that a list setting does not allow.
 *
 * @param config The `r` configuration
 * @param manifestDefault Gives the default of a setting in the manifest
 * @returns A map from R option name to value
 */
export function collectROptions(config: RSettingsReader, manifestDefault: (setting: string) => unknown): Record<string, ROptionValue> {
	const options: Record<string, ROptionValue> = {};

	for (const { setting, option, kind, values } of R_OPTION_SETTINGS) {
		const effective = config.get(setting);
		const inspected = config.inspect(setting);
		const userSet = inspected?.globalValue !== undefined || inspected?.workspaceValue !== undefined;
		const isDefault = JSON.stringify(effective ?? null) === JSON.stringify(manifestDefault(setting) ?? null);
		if (!userSet && isDefault) {
			continue;
		}

		const value = validValue(effective, kind, values);
		if (value !== undefined) {
			options[option] = value;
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
		case 'stringArray': {
			if (!Array.isArray(value)) {
				return undefined;
			}
			const allowed = value.filter((item): item is string =>
				typeof item === 'string' && (values === undefined || values.includes(item)));
			// A list with no allowed entries is a mistake, not a choice of none
			return value.length > 0 && allowed.length === 0 ? undefined : allowed;
		}
	}
}
