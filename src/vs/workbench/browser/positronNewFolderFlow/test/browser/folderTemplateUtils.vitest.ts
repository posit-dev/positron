/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationOverrides, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
// vs/test/vitest/** is allow-listed for test files (eslint.config.js), but the rule does not
// recognize src/vs/workbench/browser/<feature>/test/ as a test path, so it flags the import.
// eslint-disable-next-line local/code-import-patterns
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { LanguageStartupBehavior } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { FolderTemplate } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { getAvailableFolderTemplates, isFolderTemplate } from '../../utilities/folderTemplateUtils.js';

/** Returns a configuration service with startup behavior set for all languages and per language. */
function configuration(behavior: { all?: string; python?: string; r?: string }): IConfigurationService {
	return stubInterface<IConfigurationService>({
		getValue: ((_key: string, overrides?: IConfigurationOverrides) => {
			switch (overrides?.overrideIdentifier) {
				case 'python': return behavior.python ?? behavior.all;
				case 'r': return behavior.r ?? behavior.all;
				default: return behavior.all;
			}
		}) as IConfigurationService['getValue'],
	});
}

describe('getAvailableFolderTemplates', () => {
	it('includes every template by default', () => {
		expect(getAvailableFolderTemplates(configuration({}))).toEqual(Object.values(FolderTemplate));
	});

	it('leaves out Python and Jupyter when Python startup is off', () => {
		expect(getAvailableFolderTemplates(configuration({ python: LanguageStartupBehavior.Disabled })))
			.toEqual([FolderTemplate.RProject, FolderTemplate.EmptyProject]);
	});

	it('leaves out R when R startup is off', () => {
		expect(getAvailableFolderTemplates(configuration({ r: LanguageStartupBehavior.Disabled })))
			.toEqual([FolderTemplate.PythonProject, FolderTemplate.JupyterNotebook, FolderTemplate.EmptyProject]);
	});

	it('keeps only Empty Project when all startup is off', () => {
		expect(getAvailableFolderTemplates(configuration({ all: LanguageStartupBehavior.Disabled })))
			.toEqual([FolderTemplate.EmptyProject]);
	});
});

describe('isFolderTemplate', () => {
	it('accepts template names and rejects anything else', () => {
		expect(isFolderTemplate('Python Project')).toBe(true);
		expect(isFolderTemplate('Rust Project')).toBe(false);
		expect(isFolderTemplate(undefined)).toBe(false);
	});
});
