/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// No `vscode` import here, so these functions can be unit tested with Vitest.

/** The namespace of the R settings. */
export const R_CONFIG_SECTION = 'r';

/**
 * The deprecated namespace of the R settings. Each `positron.r.*` key is a
 * working alias of the `r.*` key with the same name.
 */
export const LEGACY_R_CONFIG_SECTION = 'positron.r';

/**
 * The values of one setting, as `WorkspaceConfiguration.inspect()` gives them.
 * The extension API has no `policyValue`: a value that a policy or
 * `POSITRON_ENFORCED_SETTINGS` on Posit Workbench enforces arrives as
 * `defaultValue`.
 */
export interface InspectedValues<T> {
	defaultValue?: T;
	globalValue?: T;
	workspaceValue?: T;
	workspaceFolderValue?: T;
}

/** The scopes a user can set a value in, from the most specific to the least. */
const USER_SCOPES = ['workspaceFolderValue', 'workspaceValue', 'globalValue'] as const;

/**
 * Whether the inspected default is a value that a policy enforces, and not the
 * default from the manifest.
 */
function isEnforced<T>(inspected: InspectedValues<T> | undefined, manifestDefault: unknown): boolean {
	if (inspected?.defaultValue === undefined) {
		return false;
	}
	return JSON.stringify(inspected.defaultValue ?? null) !== JSON.stringify(manifestDefault ?? null);
}

/**
 * Chooses which key supplies the value of an R setting: the `r.*` key or its
 * deprecated `positron.r.*` alias.
 *
 * An enforced value comes first, as it does in Positron. Then, in each scope
 * from the most specific to the least, the `r.*` key wins over the alias. So a
 * `positron.r.*` value in the workspace settings still overrides an `r.*` value
 * in the user settings. When neither key is set, the `r.*` key supplies the
 * default. The Runtime Startup Diagnostics page follows the same rule, in
 * `deprecatedRSettingWins`: change both together.
 *
 * @param current The values of the `r.*` key.
 * @param legacy The values of the `positron.r.*` key.
 * @param manifestDefault The default of the setting in the manifest.
 * @returns 'current' for the `r.*` key, or 'legacy' for the `positron.r.*` key.
 */
export function chooseRConfigSource<T>(
	current: InspectedValues<T> | undefined,
	legacy: InspectedValues<T> | undefined,
	manifestDefault: unknown,
): 'current' | 'legacy' {
	if (isEnforced(current, manifestDefault)) {
		return 'current';
	}
	if (isEnforced(legacy, manifestDefault)) {
		return 'legacy';
	}
	for (const scope of USER_SCOPES) {
		if (current?.[scope] !== undefined) {
			return 'current';
		}
		if (legacy?.[scope] !== undefined) {
			return 'legacy';
		}
	}
	return 'current';
}

/**
 * Combines the values of an `r.*` key and its `positron.r.*` alias, scope by
 * scope, with the `r.*` value first.
 *
 * @param current The values of the `r.*` key.
 * @param legacy The values of the `positron.r.*` key.
 * @param manifestDefault The default of the setting in the manifest.
 * @returns The combined values.
 */
export function mergeRConfigValues<T>(
	current: InspectedValues<T> | undefined,
	legacy: InspectedValues<T> | undefined,
	manifestDefault: unknown,
): InspectedValues<T> {
	const enforced = isEnforced(current, manifestDefault) ? current :
		isEnforced(legacy, manifestDefault) ? legacy : current;
	return {
		defaultValue: enforced?.defaultValue,
		globalValue: current?.globalValue ?? legacy?.globalValue,
		workspaceValue: current?.workspaceValue ?? legacy?.workspaceValue,
		workspaceFolderValue: current?.workspaceFolderValue ?? legacy?.workspaceFolderValue,
	};
}

/**
 * R settings that Ark's language server asks for with `workspace/configuration`,
 * by their `positron.r.*` names. The client answers for the `r.*` key, with the
 * `positron.r.*` key as a fallback, and tells Ark when an `r.*` key changes.
 */
export const R_LSP_SETTINGS: readonly string[] = [
	'diagnostics.enabled',
	'symbols.includeAssignmentsInBlocks',
	'workspaceSymbols.includeCommentSections',
];

/**
 * The name without the namespace of an R setting that Ark asks for, under
 * either namespace.
 *
 * @param section The section of a `workspace/configuration` item, for example
 *   `positron.r.diagnostics.enabled`.
 * @returns The name, for example `diagnostics.enabled`, or undefined if the
 *   section is not one of `R_LSP_SETTINGS`.
 */
export function rLspSettingName(section: string | undefined): string | undefined {
	for (const prefix of [`${LEGACY_R_CONFIG_SECTION}.`, `${R_CONFIG_SECTION}.`]) {
		if (section?.startsWith(prefix)) {
			const name = section.slice(prefix.length);
			return R_LSP_SETTINGS.includes(name) ? name : undefined;
		}
	}
	return undefined;
}
