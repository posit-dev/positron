/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// An identical copy lives in each extension that has a per-language `enabled`
// setting (next-edit-suggestions, positron-copilot-completions), since
// extensions can't import from each other. extensions/languageEnablement-copies.vitest.ts
// keeps them in step. It imports nothing from `vscode` so it can be unit tested.

/**
 * A per-language enablement map: keys are language IDs, filename globs such as
 * `*.qmd`, or `*` for everything else. Values are read as settings.json holds
 * them, so they may not be booleans; only `true` turns suggestions on.
 */
type LanguageEnablement = Readonly<Record<string, unknown>>;

/**
 * Read the setting as settings.json holds it, which can be any value. Not set
 * means every document is on, a bare boolean applies to every document, and
 * any other value that is not a map counts as off, so a mistyped setting never
 * leaves suggestions on.
 */
function toEnablement(setting: unknown): LanguageEnablement | boolean {
	if (setting === undefined) {
		return true;
	}
	if (typeof setting === 'boolean') {
		return setting;
	}
	if (typeof setting !== 'object' || setting === null || Array.isArray(setting)) {
		return false;
	}
	return setting as LanguageEnablement;
}

function matchesGlobPattern(baseName: string, pattern: string): boolean {
	if (pattern.startsWith('*.')) {
		const extension = pattern.substring(1);
		return baseName.toLowerCase().endsWith(extension.toLowerCase());
	}

	return baseName === pattern;
}

/**
 * Whether suggestions are enabled for a document, checked in order: its
 * language ID, then a filename glob matching `baseName`, then `*`. A missing
 * setting, or a map without `*`, enables unlisted documents. A listed value
 * other than `true` turns the document off.
 *
 * @param setting The setting's value, unchecked.
 * @param baseName The document's file name, from the URI path (not
 * `document.fileName`, which uses backslashes on Windows).
 */
export function isEnabledForLanguage(setting: unknown, languageId: string, baseName: string): boolean {
	const config = toEnablement(setting);
	if (typeof config === 'boolean') {
		return config;
	}

	if (Object.hasOwn(config, languageId)) {
		return config[languageId] === true;
	}

	for (const key of Object.keys(config)) {
		if (key !== '*' && matchesGlobPattern(baseName, key)) {
			return config[key] === true;
		}
	}

	return !Object.hasOwn(config, '*') || config['*'] === true;
}

/**
 * Whether suggestions could be enabled for any document at all. False when
 * the setting turns everything off (`false`, or a value that is not a map), or
 * when `*` is off and no language or glob is turned on (e.g. `{ "*": false }`),
 * so there is no reason to run a language server.
 *
 * @param setting The setting's value, unchecked.
 */
export function isEnabledForAnyLanguage(setting: unknown): boolean {
	const config = toEnablement(setting);
	if (typeof config === 'boolean') {
		return config;
	}

	// No `*`, or `*` on, means unlisted documents are enabled.
	if (!Object.hasOwn(config, '*') || config['*'] === true) {
		return true;
	}

	// `*` is off; still on if any language or glob is explicitly enabled.
	return Object.values(config).some(enabled => enabled === true);
}
