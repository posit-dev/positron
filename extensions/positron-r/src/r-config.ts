/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { chooseRConfigSource, InspectedValues, LEGACY_R_CONFIG_SECTION, mergeRConfigValues, R_CONFIG_SECTION } from './r-config-source';

// The R settings live in the `r.*` namespace. The `positron.r.*` keys are
// deprecated aliases that keep working: these functions read both. When the
// aliases are retired, also update Ark, which asks for some settings by their
// `positron.r.*` names (see `R_LSP_SETTINGS`).

/**
 * The defaults of the `r.*` settings in the manifest, by name without the
 * namespace. Read from the extension host's copy of the manifest, which has the
 * localized strings, such as the default of `r.pipe`, in place.
 */
let manifestDefaults: Map<string, unknown> | undefined;

/**
 * The default of an R setting in the manifest.
 *
 * @param name The name of the setting without the namespace, for example `kernel.path`.
 */
export function manifestDefault(name: string): unknown {
	if (!manifestDefaults) {
		manifestDefaults = new Map();
		const prefix = `${R_CONFIG_SECTION}.`;
		const manifest = vscode.extensions.getExtension('positron.positron-r')?.packageJSON;
		for (const block of manifest?.contributes?.configuration ?? []) {
			for (const [key, schema] of Object.entries<{ default?: unknown }>(block.properties ?? {})) {
				if (key.startsWith(prefix)) {
					manifestDefaults.set(key.slice(prefix.length), schema.default);
				}
			}
		}
	}
	return manifestDefaults.get(name);
}

/**
 * The full key of an R setting, for example `r.kernel.path`.
 *
 * @param name The name of the setting without the namespace, for example `kernel.path`.
 */
export function rConfigKey(name: string): string {
	return `${R_CONFIG_SECTION}.${name}`;
}

function inspectBoth<T>(name: string, scope?: vscode.ConfigurationScope | null) {
	const config = vscode.workspace.getConfiguration(undefined, scope);
	return {
		config,
		current: config.inspect<T>(rConfigKey(name)),
		legacy: config.inspect<T>(`${LEGACY_R_CONFIG_SECTION}.${name}`),
	};
}

/**
 * Reads an R setting from its `r.*` key, or from the deprecated `positron.r.*`
 * key when only that one is set.
 *
 * @param name The name of the setting without the namespace, for example `kernel.path`.
 * @param scope The scope to read the setting for.
 * @returns The value of the setting.
 */
export function getRConfig<T>(name: string, scope?: vscode.ConfigurationScope | null): T | undefined {
	const { config, current, legacy } = inspectBoth<T>(name, scope);
	const source = chooseRConfigSource(current, legacy, manifestDefault(name));
	const key = source === 'legacy' ? `${LEGACY_R_CONFIG_SECTION}.${name}` : rConfigKey(name);
	return config.get<T>(key);
}

/**
 * Inspects an R setting, with the values of the `r.*` key and the deprecated
 * `positron.r.*` key combined scope by scope.
 *
 * @param name The name of the setting without the namespace, for example `customBinaries`.
 * @param scope The scope to read the setting for.
 * @returns The combined values. An enforced value is in `defaultValue`.
 */
export function inspectRConfig<T>(name: string, scope?: vscode.ConfigurationScope | null): InspectedValues<T> {
	const { current, legacy } = inspectBoth<T>(name, scope);
	return mergeRConfigValues(current, legacy, manifestDefault(name));
}

/**
 * Writes an R setting to its `r.*` key.
 *
 * @param name The name of the setting without the namespace, for example `customBinaries`.
 * @param value The value to write.
 * @param target Where to write the value.
 */
export async function updateRConfig(name: string, value: unknown, target: vscode.ConfigurationTarget): Promise<void> {
	await vscode.workspace.getConfiguration(R_CONFIG_SECTION).update(name, value, target);
}

/**
 * Whether a configuration change affects an R setting, through its `r.*` key
 * or its deprecated `positron.r.*` key.
 *
 * @param event The configuration change.
 * @param name The name of the setting without the namespace, for example `testing`.
 */
export function affectsRConfig(event: vscode.ConfigurationChangeEvent, name: string): boolean {
	return event.affectsConfiguration(rConfigKey(name)) ||
		event.affectsConfiguration(`${LEGACY_R_CONFIG_SECTION}.${name}`);
}
