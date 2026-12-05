/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyChangeEvent, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFoldersChangeEvent, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IRecentFolder, IRecentlyOpened, IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { LanguageStartupBehavior } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { FolderTemplate } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { ExploreDataModel } from '../../browser/exploreDataModel.js';

describe('ExploreDataModel', () => {
	const onDidChangeWorkbenchState = new Emitter<WorkbenchState>();
	const onDidChangeWorkspaceFolders = new Emitter<IWorkspaceFoldersChangeEvent>();
	const onDidChangeRecentlyOpened = new Emitter<void>();
	const onDidChangeContext = new Emitter<IContextKeyChangeEvent>();
	const configurationService = new TestConfigurationService();
	const executeCommand = vi.fn(async () => undefined);
	const openWindow = vi.fn(async () => undefined);
	let workbenchState: WorkbenchState;
	let folderCount: number;
	let canCreateFolders: boolean;
	let recents: IRecentlyOpened['workspaces'];

	const ctx = createLightTestContainer()
		.stub(IWorkspaceContextService, stubInterface<IWorkspaceContextService>({
			onDidChangeWorkbenchState: onDidChangeWorkbenchState.event,
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			getWorkbenchState: () => workbenchState,
			getWorkspace: () => stubInterface<IWorkspace>({ folders: Array.from({ length: folderCount }) as IWorkspace['folders'] }),
		}))
		.stub(IWorkspacesService, stubInterface<IWorkspacesService>({
			onDidChangeRecentlyOpened: onDidChangeRecentlyOpened.event,
			getRecentlyOpened: async (): Promise<IRecentlyOpened> => ({ workspaces: recents, files: [] }),
		}))
		.stub(IConfigurationService, configurationService)
		.stub(IContextKeyService, stubInterface<IContextKeyService>({
			onDidChangeContext: onDidChangeContext.event,
			contextMatchesRules: () => canCreateFolders,
		}))
		.stub(ICommandService, stubInterface<ICommandService>({ executeCommand }))
		.stub(IHostService, stubInterface<IHostService>({ openWindow }))
		.stub(ILabelService, stubInterface<ILabelService>({
			getWorkspaceLabel: (uri: unknown) => (uri as URI).path.split('/').pop() ?? '',
			getUriLabel: (uri: URI) => uri.path,
		}))
		.build();

	beforeEach(() => {
		workbenchState = WorkbenchState.EMPTY;
		folderCount = 0;
		canCreateFolders = true;
		recents = [];
		configurationService.setUserConfiguration('interpreters.startupBehavior', undefined);
	});

	function createModel() {
		return ctx.disposables.add(ctx.instantiationService.createInstance(ExploreDataModel));
	}

	describe('hasEmptyState', () => {
		it('shows in an empty window', () => {
			expect(createModel().hasEmptyState).toBe(true);
		});

		it('shows in a workspace with no folders', () => {
			workbenchState = WorkbenchState.WORKSPACE;
			expect(createModel().hasEmptyState).toBe(true);
		});

		it('hides once a folder opens in place', () => {
			const model = createModel();
			const onDidChange = vi.fn();
			ctx.disposables.add(model.onDidChange(onDidChange));

			workbenchState = WorkbenchState.FOLDER;
			folderCount = 1;
			onDidChangeWorkbenchState.fire(WorkbenchState.FOLDER);

			expect(onDidChange).toHaveBeenCalled();
			expect(model.hasEmptyState).toBe(false);
		});
	});

	describe('templates', () => {
		it('offers Python, R, and Jupyter cards', () => {
			expect(createModel().templates).toEqual([FolderTemplate.PythonProject, FolderTemplate.RProject, FolderTemplate.JupyterNotebook]);
		});

		it('leaves out cards whose language startup is off, as the flow does', () => {
			const model = createModel();
			const onDidChange = vi.fn();
			ctx.disposables.add(model.onDidChange(onDidChange));

			configurationService.setUserConfiguration('interpreters.startupBehavior', LanguageStartupBehavior.Disabled);
			configurationService.onDidChangeConfigurationEmitter.fire(
				stubInterface<IConfigurationChangeEvent>({ affectsConfiguration: (key: string) => key === 'interpreters.startupBehavior' }));

			expect(onDidChange).toHaveBeenCalled();
			expect(model.templates).toEqual([]);
		});

		it('hides the cards and Clone when New Folder cannot run', () => {
			canCreateFolders = false;
			const model = createModel();

			expect(model.templates).toEqual([]);
			expect(model.canClone).toBe(false);
		});

		it('starts the New Folder flow with the template selected', async () => {
			await createModel().newFolderFromTemplate(FolderTemplate.RProject);

			expect(executeCommand).toHaveBeenCalledWith('positron.workbench.action.newFolderFromTemplate', FolderTemplate.RProject);
		});
	});

	describe('recent folders', () => {
		const folder = (name: string): IRecentFolder => ({ folderUri: URI.file(`/projects/${name}`) });

		it('lists up to five folders and skips workspace files', async () => {
			recents = [
				folder('a'),
				{ workspace: { id: 'w', configPath: URI.file('/projects/all.code-workspace') } },
				folder('b'), folder('c'), folder('d'), folder('e'), folder('f'),
			];
			const model = createModel();

			await vi.waitFor(() => expect(model.recentFolders).toHaveLength(5));
			expect(model.recentFolders.map(item => item.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
		});

		it('follows changes to the recent list', async () => {
			const model = createModel();
			await Event.toPromise(model.onDidChange);
			expect(model.recentFolders).toEqual([]);

			recents = [folder('a')];
			onDidChangeRecentlyOpened.fire();

			await vi.waitFor(() => expect(model.recentFolders).toHaveLength(1));
		});

		it('opens a recent folder through the host', async () => {
			const uri = URI.file('/projects/a');
			await createModel().openRecentFolder(uri);

			expect(openWindow).toHaveBeenCalledWith([{ folderUri: uri }]);
		});
	});
});
