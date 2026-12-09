/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { INotebookEditorService } from '../../../../contrib/notebook/browser/services/notebookEditorService.js';
import { INotebookKernelService } from '../../../../contrib/notebook/common/notebookKernelService.js';
import { IRuntimeSessionService } from '../../../runtimeSession/common/runtimeSessionService.js';
import { FolderTemplate, NewFolderConfiguration } from '../../common/positronNewFolder.js';
import { PositronNewFolderService } from '../../common/positronNewFolderService.js';

const FOLDER = URI.file('/home/astrid/sales');

const CONFIG: NewFolderConfiguration = {
	folderScheme: FOLDER.scheme,
	folderAuthority: FOLDER.authority,
	runtimeMetadata: undefined,
	folderTemplate: FolderTemplate.EmptyProject,
	folderPath: FOLDER.path,
	folderName: 'sales',
	initGitRepo: false,
	createPyprojectToml: undefined,
	pythonEnvProviderId: undefined,
	pythonEnvProviderName: undefined,
	pythonEnvName: undefined,
	installIpykernel: undefined,
	condaPythonVersion: undefined,
	uvPythonVersion: undefined,
	useRenv: undefined,
	openInNewWindow: true,
	generateWithAIPrompt: 'a dashboard of sales data',
};

describe('PositronNewFolderService', () => {
	let storedConfig = CONFIG;

	beforeEach(() => {
		storedConfig = CONFIG;
	});

	const executeCommand = vi.fn(async () => undefined);
	const ctx = createLightTestContainer()
		.stub(ICommandService, { executeCommand })
		.stub(IConfigurationService, new TestConfigurationService({ ai: { enabled: true }, assistant: { enabled: true } }))
		.stub(IFileService, {})
		.stub(ILogService, new NullLogService())
		.stub(INotebookEditorService, {})
		.stub(INotebookKernelService, {})
		.stub(INotificationService, new TestNotificationService())
		.stub(IRuntimeSessionService, { onDidStartRuntime: Event.None })
		.stub(IStorageService, { get: () => JSON.stringify(storedConfig), remove: vi.fn() })
		.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [{ uri: FOLDER }] }) })
		.stub(IWorkspaceTrustManagementService, { isWorkspaceTrusted: () => true })
		.build();

	it('gives the Generate with AI prompt to the new folder window', async () => {
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronNewFolderService));
		expect(service.newFolderGenerateWithAIPrompt).toBeUndefined();

		await service.initNewFolder();

		expect(service.newFolderGenerateWithAIPrompt).toBe('a dashboard of sales data');
	});

	it.each([true, false])('applies the Agent Layout when the user asked Posit Assistant to set up the new folder (new window: %s)', async openInNewWindow => {
		storedConfig = { ...CONFIG, openInNewWindow };
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronNewFolderService));

		await service.initNewFolder();

		expect(executeCommand).toHaveBeenCalledWith('workbench.action.positronAgentLayout');
	});
});
