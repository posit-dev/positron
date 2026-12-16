/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILanguageRuntimeService, RuntimeStartupPhase } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronNewUINotebooksService, NewUINotebook, NewUINotebookStatus } from '../../../services/positronNewUI/common/newUINotebooks.js';
import { CHANGE_NOTEBOOK_KERNEL_COMMAND_ID } from '../../../services/positronNewUI/common/newUISessionList.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { POSITRON_NOTEBOOK_EDITOR_ID, SELECT_KERNEL_ID_POSITRON } from '../common/positronNotebookCommon.js';
import { IPositronNotebookInstance, NotebookKernelStatus } from './IPositronNotebookInstance.js';
import { IPositronNotebookService } from './positronNotebookService.js';

/**
 * Where a notebook's kernel stands, in the order its kernel badge picks its words.
 * @param awaitingTrust Whether sessions wait for the workspace to be trusted.
 */
export function newUINotebookStatus(kernelStatus: NotebookKernelStatus, kernelSelected: boolean, awaitingTrust: boolean): NewUINotebookStatus {
	if (awaitingTrust) {
		return 'awaitingTrust';
	}
	switch (kernelStatus) {
		case NotebookKernelStatus.Discovering:
			return 'discovering';
		case NotebookKernelStatus.Switching:
			return 'switching';
		case NotebookKernelStatus.Exited:
			return 'exited';
		default:
			return kernelSelected ? 'notStarted' : 'unselected';
	}
}

/** Lists the notebooks open in the Positron notebook editor for the New UI side bar. */
export class PositronNewUINotebooksService extends Disposable implements IPositronNewUINotebooksService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	/** Watches each open notebook's kernel status and selected kernel. */
	private readonly _watchers = this._register(new DisposableMap<IPositronNotebookInstance>());

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@ILanguageRuntimeService private readonly _languageRuntimeService: ILanguageRuntimeService,
		@IPositronNotebookService private readonly _notebookService: IPositronNotebookService,
	) {
		super();
		for (const instance of this._notebookService.listInstances()) {
			this.watch(instance);
		}
		this._register(this._notebookService.onDidAddNotebookInstance(instance => {
			this.watch(instance);
			this._onDidChange.fire();
		}));
		this._register(this._notebookService.onDidRemoveNotebookInstance(instance => {
			this._watchers.deleteAndDispose(instance);
			this._onDidChange.fire();
		}));
		this._register(this._languageRuntimeService.onDidChangeRuntimeStartupPhase(() => this._onDidChange.fire()));
	}

	getOpenNotebooks(): readonly NewUINotebook[] {
		const awaitingTrust = this._languageRuntimeService.startupPhase === RuntimeStartupPhase.AwaitingTrust;
		const seen = new ResourceSet();
		const notebooks: NewUINotebook[] = [];
		for (const instance of this._notebookService.listInstances()) {
			if (seen.has(instance.uri) || this._fileService.hasCapability(instance.uri, FileSystemProviderCapabilities.Readonly)) {
				continue;
			}
			seen.add(instance.uri);
			const kernel = instance.kernel.get();
			notebooks.push({
				uri: instance.uri,
				status: newUINotebookStatus(instance.kernelStatus.get(), !!kernel, awaitingTrust),
				kernelName: kernel?.runtime.runtimeName,
			});
		}
		return notebooks;
	}

	private watch(instance: IPositronNotebookInstance): void {
		let first = true;
		this._watchers.set(instance, autorun(reader => {
			instance.kernelStatus.read(reader);
			instance.kernel.read(reader);
			if (first) {
				first = false;
				return;
			}
			this._onDidChange.fire();
		}));
	}
}

registerSingleton(IPositronNewUINotebooksService, PositronNewUINotebooksService, InstantiationType.Delayed);

/**
 * Opens a notebook in the Positron notebook editor and shows its kernel
 * picker. The New UI side bar runs it from a notebook row's menu. The notebook
 * is not pinned, as with the kernel badge: a kernel picked in a preview tab
 * starts when the tab is pinned.
 */
CommandsRegistry.registerCommand(CHANGE_NOTEBOOK_KERNEL_COMMAND_ID, async (accessor, uri: unknown) => {
	if (!isNewUIEnabled() || !URI.isUri(uri)) {
		return;
	}
	const editorService = accessor.get(IEditorService);
	const commandService = accessor.get(ICommandService);
	const pane = await editorService.openEditor({ resource: uri, options: { override: POSITRON_NOTEBOOK_EDITOR_ID, revealIfOpened: true } });
	if (!pane) {
		return;
	}
	await commandService.executeCommand(SELECT_KERNEL_ID_POSITRON);
});
