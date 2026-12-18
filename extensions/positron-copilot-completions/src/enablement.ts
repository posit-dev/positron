/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The value of `copilotCompletions.enabled`: language IDs mapped to whether
 * they get completions, with `*` for every language not listed.
 */
export type EnabledConfig = Record<string, boolean> | undefined;

/** Whether completions are enabled for documents in `languageId`. */
export function isEnabledForLanguage(config: EnabledConfig, languageId: string): boolean {
	if (!config) {
		return true;
	}
	if (Object.hasOwn(config, languageId)) {
		return config[languageId] === true;
	}
	return config['*'] !== false;
}

/**
 * Whether completions are enabled for any language at all. When not, there is
 * no reason to run the language server.
 */
export function isEnabledForAnyLanguage(config: EnabledConfig): boolean {
	return !config || config['*'] !== false || Object.values(config).some(enabled => enabled === true);
}
