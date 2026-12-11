/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Imports nothing from `vscode` so the gate's decision can be unit tested;
// gate.ts reads the settings and calls it.

import { isEnabledForAnyLanguage } from './languageEnablement.js';

/** What the gate decides from, as read at the moment of the check. */
export interface GateInputs {
	/** The `ai.enabled` setting. */
	readonly aiEnabled: boolean | undefined;
	/**
	 * Whether the provider catalog enables the 'copilot' provider; undefined
	 * while the first read is pending or after it failed.
	 */
	readonly providerEnabled: boolean | undefined;
	/** The `copilotCompletions.enabled` setting, unchecked: settings.json can hold any value. */
	readonly languageConfig: unknown;
}

/**
 * Whether Copilot suggestions may be served at all: `ai.enabled` is on, the
 * provider catalog enables Copilot, and `copilotCompletions.enabled` leaves
 * at least one language on. An unknown provider enablement counts as off
 * (fail closed).
 */
export function isSuggestionsAllowed({ aiEnabled, providerEnabled, languageConfig }: GateInputs): boolean {
	return aiEnabled === true && providerEnabled === true && isEnabledForAnyLanguage(languageConfig);
}
