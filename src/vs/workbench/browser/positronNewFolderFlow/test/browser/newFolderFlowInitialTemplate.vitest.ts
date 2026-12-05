/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { Event } from '../../../../../base/common/event.js';
// vs/test/vitest/** is allow-listed for test files (eslint.config.js), but the rule does not
// recognize src/vs/workbench/browser/<feature>/test/ as a test path, so it flags the import.
// eslint-disable-next-line local/code-import-patterns
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
// eslint-disable-next-line local/code-import-patterns -- see the comment above
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ILanguageRuntimeService, LanguageStartupBehavior, RuntimeStartupPhase } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { FolderTemplate } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { NewFolderFlowStateManager } from '../../newFolderFlowState.js';
import { NewFolderFlowStep } from '../../interfaces/newFolderFlowEnums.js';

describe('NewFolderFlowStateManager initial template', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(ICommandService, { executeCommand: vi.fn(async () => undefined) })
		.stub(ILanguageRuntimeService, {
			startupPhase: RuntimeStartupPhase.Complete,
			onDidChangeRuntimeStartupPhase: Event.None,
			onDidRegisterRuntime: Event.None,
			registeredRuntimes: [],
		})
		.build();

	function createState(initialFolderTemplate: FolderTemplate | undefined) {
		// The state reads its services from the singleton.
		PositronReactServices.services = ctx.reactServices;
		return ctx.disposables.add(new NewFolderFlowStateManager({
			parentFolder: URI.file('/Users/astrid/projects'),
			initialStep: NewFolderFlowStep.FolderTemplateSelection,
			initialFolderTemplate,
		}));
	}

	it('preselects the template without choosing it', () => {
		const state = createState(FolderTemplate.RProject);

		expect(state.initialFolderTemplate).toBe(FolderTemplate.RProject);
		// The first step still runs its folder name setup on Next.
		expect(state.folderTemplate).toBeUndefined();
	});

	it('starts with no template when none is given', () => {
		const state = createState(undefined);

		expect(state.initialFolderTemplate).toBeUndefined();
		expect(state.folderTemplate).toBeUndefined();
	});

	it('ignores a template that is not available', async () => {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration('interpreters.startupBehavior', LanguageStartupBehavior.Disabled);

		const state = createState(FolderTemplate.PythonProject);

		expect(state.initialFolderTemplate).toBeUndefined();
	});
});
