/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// An identical copy lives in each extension that has a per-language `enabled`
// setting (next-edit-suggestions, positron-copilot-completions), since
// extensions can't import from each other. extensions/languageEnablement-copies.vitest.ts
// keeps them in step. It imports nothing from `vscode` so it can be unit tested.

/**
 * A per-language enablement setting: keys are language IDs, filename globs
 * such as `*.qmd`, or `*` for everything else.
 */
export type LanguageEnablement = Readonly<Record<string, boolean>>;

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
 * setting, or one without `*`, enables unlisted documents.
 *
 * @param baseName The document's file name, from the URI path (not
 * `document.fileName`, which uses backslashes on Windows).
 */
export function isEnabledForLanguage(config: LanguageEnablement | undefined, languageId: string, baseName: string): boolean {
	if (!config) {
		return true;
	}

	if (Object.hasOwn(config, languageId)) {
		return config[languageId];
	}

	for (const key of Object.keys(config)) {
		if (key !== '*' && matchesGlobPattern(baseName, key)) {
			return config[key];
		}
	}

	return config['*'] ?? true;
}

/**
 * Whether suggestions could be enabled for any document at all. False only
 * when `*` is off and no language or glob is turned on (e.g. `{ "*": false }`),
 * so there is no reason to run a language server.
 */
export function isEnabledForAnyLanguage(config: LanguageEnablement | undefined): boolean {
	// No config, or `*` not turned off, means unlisted documents are enabled.
	if (!config || config['*'] !== false) {
		return true;
	}

	// `*` is off; still on if any language or glob is explicitly enabled.
	return Object.values(config).some(enabled => enabled === true);
}
