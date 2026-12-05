/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { LanguageStartupBehavior } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { FolderTemplate, LanguageIds } from '../../../services/positronNewFolder/common/positronNewFolder.js';

/** The setting that turns interpreter startup off, per language or for all. */
export const INTERPRETER_STARTUP_BEHAVIOR_KEY = 'interpreters.startupBehavior';

/**
 * Returns the folder templates the New Folder Flow can create. A template
 * whose language has interpreter startup turned off is left out, because its
 * flow could not start an interpreter.
 * @param configurationService The configuration service.
 * @returns The available folder templates.
 */
export function getAvailableFolderTemplates(configurationService: IConfigurationService): FolderTemplate[] {
	const generalStartupBehavior = configurationService.getValue(INTERPRETER_STARTUP_BEHAVIOR_KEY);
	const pythonStartupBehavior = configurationService.getValue(INTERPRETER_STARTUP_BEHAVIOR_KEY, { overrideIdentifier: LanguageIds.Python });
	const rStartupBehavior = configurationService.getValue(INTERPRETER_STARTUP_BEHAVIOR_KEY, { overrideIdentifier: LanguageIds.R });

	return Object.values(FolderTemplate).filter((template) => {
		// Always include the Empty Project template, as it does not require any interpreter startup.
		if (template === FolderTemplate.EmptyProject) {
			return true;
		}

		// If interpreter startup is disabled altogether, do not include any templates that require interpreter startup.
		if (generalStartupBehavior === LanguageStartupBehavior.Disabled) {
			return false;
		}

		// Include the Python and Jupyter templates only if the Python startup behavior is not disabled.
		if (template === FolderTemplate.PythonProject || template === FolderTemplate.JupyterNotebook) {
			return pythonStartupBehavior !== LanguageStartupBehavior.Disabled;
		}

		// Include the R template only if the R startup behavior is not disabled.
		if (template === FolderTemplate.RProject) {
			return rStartupBehavior !== LanguageStartupBehavior.Disabled;
		}

		// Otherwise, include the template!
		return true;
	});
}

/** Whether a value is one of the folder templates. */
export function isFolderTemplate(value: unknown): value is FolderTemplate {
	return Object.values(FolderTemplate).some(template => template === value);
}
