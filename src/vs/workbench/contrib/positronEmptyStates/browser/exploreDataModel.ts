/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { isRecentFolder, IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { PositronNewFolderFromGitAction, PositronNewFolderFromTemplateAction } from '../../../browser/actions/positronActions.js';
import { getAvailableFolderTemplates, INTERPRETER_STARTUP_BEHAVIOR_KEY } from '../../../browser/positronNewFolderFlow/utilities/folderTemplateUtils.js';
import { EnterMultiRootWorkspaceSupportContext } from '../../../common/contextkeys.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { FolderTemplate } from '../../../services/positronNewFolder/common/positronNewFolder.js';

/** The templates Explore Data offers as cards, in order. */
const CARD_TEMPLATES: readonly FolderTemplate[] = [
	FolderTemplate.PythonProject,
	FolderTemplate.RProject,
	FolderTemplate.JupyterNotebook,
];

/** The most recent folders Explore Data lists. */
export const MAX_RECENT_FOLDERS = 5;

/** A recent folder, as Explore Data lists it. */
export interface RecentFolderItem {
	readonly uri: URI;
	/** The folder's name. */
	readonly name: string;
	/** Where the folder is, for display. */
	readonly path: string;
}

/**
 * Follows what the Explore Data empty state needs: whether a folder is open,
 * which template cards can run, and the recent folders.
 */
export class ExploreDataModel extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _recentFolders: readonly RecentFolderItem[] = [];
	private _recentRequest = 0;

	constructor(
		@IWorkspaceContextService private readonly _contextService: IWorkspaceContextService,
		@IWorkspacesService private readonly _workspacesService: IWorkspacesService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@ICommandService private readonly _commandService: ICommandService,
		@IHostService private readonly _hostService: IHostService,
		@ILabelService private readonly _labelService: ILabelService,
	) {
		super();

		const fire = () => this._onDidChange.fire();
		this._register(this._contextService.onDidChangeWorkbenchState(fire));
		this._register(this._contextService.onDidChangeWorkspaceFolders(fire));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(INTERPRETER_STARTUP_BEHAVIOR_KEY)) {
				fire();
			}
		}));
		const preconditionKeys = new Set([EnterMultiRootWorkspaceSupportContext.key]);
		this._register(this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(preconditionKeys)) {
				fire();
			}
		}));
		this._register(this._workspacesService.onDidChangeRecentlyOpened(() => this._loadRecentFolders()));
		this._loadRecentFolders();
	}

	/**
	 * Whether no folder is open. That covers an empty window, and a workspace
	 * file with no folders in it.
	 */
	get hasEmptyState(): boolean {
		const state = this._contextService.getWorkbenchState();
		return state === WorkbenchState.EMPTY
			|| (state === WorkbenchState.WORKSPACE && this._contextService.getWorkspace().folders.length === 0);
	}

	/**
	 * The template cards to show. None when the New Folder command cannot run,
	 * as on Positron Web without a server. A template whose language has
	 * interpreter startup turned off is left out, as the flow leaves it out.
	 */
	get templates(): readonly FolderTemplate[] {
		if (!this._canCreateFolders()) {
			return [];
		}
		const available = getAvailableFolderTemplates(this._configurationService);
		return CARD_TEMPLATES.filter(template => available.includes(template));
	}

	/** Whether the Clone link shows. Its command has the same precondition as New Folder. */
	get canClone(): boolean {
		return this._canCreateFolders();
	}

	/** Up to five recent folders, newest first. */
	get recentFolders(): readonly RecentFolderItem[] {
		return this._recentFolders;
	}

	/** Opens the New Folder flow on its first step, with the template selected. */
	async newFolderFromTemplate(template: FolderTemplate): Promise<void> {
		await this._commandService.executeCommand(PositronNewFolderFromTemplateAction.ID, template);
	}

	/** Shows the Open Folder dialog. Nothing happens on cancel. */
	async openFolder(): Promise<void> {
		await this._commandService.executeCommand('workbench.action.files.openFolder');
	}

	/** Opens the New Folder from Git dialog. */
	async cloneRepository(): Promise<void> {
		await this._commandService.executeCommand(PositronNewFolderFromGitAction.ID);
	}

	/**
	 * Opens a recent folder in this window. If another window has it open,
	 * that window comes to the front. A deleted folder gets main's error.
	 */
	async openRecentFolder(uri: URI): Promise<void> {
		await this._hostService.openWindow([{ folderUri: uri }]);
	}

	private _canCreateFolders(): boolean {
		return this._contextKeyService.contextMatchesRules(EnterMultiRootWorkspaceSupportContext);
	}

	private async _loadRecentFolders(): Promise<void> {
		// Only the newest request sets the list.
		const request = ++this._recentRequest;
		const recentlyOpened = await this._workspacesService.getRecentlyOpened();
		if (request !== this._recentRequest || this._store.isDisposed) {
			return;
		}

		this._recentFolders = recentlyOpened.workspaces
			.filter(isRecentFolder)
			.slice(0, MAX_RECENT_FOLDERS)
			.map(recent => ({
				uri: recent.folderUri,
				name: recent.label ?? this._labelService.getWorkspaceLabel(recent.folderUri),
				path: this._labelService.getUriLabel(recent.folderUri, { noPrefix: true }),
			}));
		this._onDidChange.fire();
	}
}
