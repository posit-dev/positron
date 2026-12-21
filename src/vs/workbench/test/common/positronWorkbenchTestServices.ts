/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { posix } from '../../../base/common/path.js';
import { IProcessEnvironment, OperatingSystem } from '../../../base/common/platform.js';
import { URI } from '../../../base/common/uri.js';
import { ICommandService, ICommandEvent, CommandsRegistry } from '../../../platform/commands/common/commands.js';
import { FileOperation, FileOperationEvent, IFileService, IFileStatWithMetadata } from '../../../platform/files/common/files.js';
import { createFileStat } from './workbenchTestServices.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IOpenerService, IOpener, IValidator, IExternalUriResolver, IExternalOpener, OpenInternalOptions, OpenExternalOptions, ResolveExternalUriOptions, IResolvedExternalUri } from '../../../platform/opener/common/opener.js';
import { IWorkspaceFolder, IWorkspaceFolderData } from '../../../platform/workspace/common/workspace.js';
import { NotebookCellTextModel } from '../../contrib/notebook/common/model/notebookCellTextModel.js';
import { INotebookTextModel } from '../../contrib/notebook/common/notebookCommon.js';
import { ICellExecutionParticipant, IDidEndNotebookCellsExecutionEvent, IDidStartNotebookCellsExecutionEvent, INotebookExecutionService } from '../../contrib/notebook/common/notebookExecutionService.js';
import { IConfigurationResolverService } from '../../services/configurationResolver/common/configurationResolver.js';
import { ILanguageRuntimeMetadata } from '../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronModalDialogsService, ShowConfirmationModalDialogOptions, IModalDialogPromptInstance, IThreeButtonModalDialogPromptOptions, IThreeButtonModalDialogPromptWithCheckboxOptions, IThreeButtonModalDialogPromptWithCheckboxResult } from '../../services/positronModalDialogs/common/positronModalDialogs.js';
import { ILanguageRuntimeSessionManager, IRuntimeSessionMetadata, ILanguageRuntimeSession } from '../../services/runtimeSession/common/runtimeSessionService.js';
import { TestLanguageRuntimeSession } from '../../services/runtimeSession/test/common/testLanguageRuntimeSession.js';
import { IPathService } from '../../services/path/common/pathService.js';
import { IPositronAssistantConfigurationService } from '../../contrib/positronAssistant/common/interfaces/positronAssistantService.js';

export class TestNotebookExecutionService implements INotebookExecutionService {
	declare readonly _serviceBrand: undefined;
	public readonly onDidStartNotebookCellsExecutionEmitter = new Emitter<IDidStartNotebookCellsExecutionEvent>();
	public readonly onDidEndNotebookCellsExecutionEmitter = new Emitter<IDidEndNotebookCellsExecutionEvent>();
	public readonly onDidStartNotebookCellsExecution = this.onDidStartNotebookCellsExecutionEmitter.event;
	public readonly onDidEndNotebookCellsExecution = this.onDidEndNotebookCellsExecutionEmitter.event;

	async executeNotebookCells(notebook: INotebookTextModel, cells: Iterable<NotebookCellTextModel>, contextKeyService: IContextKeyService): Promise<void> {
		throw new Error('cancelNotebookCellHandles not implemented.');
	}

	async cancelNotebookCellHandles(notebook: INotebookTextModel, cells: Iterable<number>): Promise<void> {
		throw new Error('cancelNotebookCellHandles not implemented.');
	}

	async cancelNotebookCells(notebook: INotebookTextModel, cells: Iterable<NotebookCellTextModel>): Promise<void> {
		throw new Error('cancelNotebookCells not implemented.');
	}

	registerExecutionParticipant(participant: ICellExecutionParticipant): IDisposable {
		throw new Error('registerExecutionParticipant not implemented.');
	}
}

export class TestOpenerService implements IOpenerService {
	_serviceBrand: undefined;
	registerOpener(opener: IOpener): IDisposable {
		return { dispose() { } };
	}
	registerValidator(validator: IValidator): IDisposable {
		throw new Error('Method not implemented.');
	}
	registerExternalUriResolver(resolver: IExternalUriResolver): IDisposable {
		throw new Error('Method not implemented.');
	}
	setDefaultExternalOpener(opener: IExternalOpener): void {
		throw new Error('Method not implemented.');
	}
	registerExternalOpener(opener: IExternalOpener): IDisposable {
		throw new Error('Method not implemented.');
	}
	open(resource: URI | string, options?: OpenInternalOptions | OpenExternalOptions): Promise<boolean> {
		throw new Error('Method not implemented.');
	}
	resolveExternalUri(resource: URI, options?: ResolveExternalUriOptions): Promise<IResolvedExternalUri> {
		throw new Error('Method not implemented.');
	}
}

// Copied from src/vs/editor/test/browser/editorTestServices.ts for access outside of the browser context.
export class TestCommandService implements ICommandService {
	declare readonly _serviceBrand: undefined;

	private readonly _instantiationService: IInstantiationService;

	private readonly _onWillExecuteCommand = new Emitter<ICommandEvent>();
	public readonly onWillExecuteCommand: Event<ICommandEvent> = this._onWillExecuteCommand.event;

	private readonly _onDidExecuteCommand = new Emitter<ICommandEvent>();
	public readonly onDidExecuteCommand: Event<ICommandEvent> = this._onDidExecuteCommand.event;

	constructor(instantiationService: IInstantiationService) {
		this._instantiationService = instantiationService;
	}

	public executeCommand<T>(id: string, ...args: any[]): Promise<T> {
		const command = CommandsRegistry.getCommand(id);
		if (!command) {
			return Promise.reject(new Error(`command '${id}' not found`));
		}

		try {
			this._onWillExecuteCommand.fire({ commandId: id, args });
			const result = this._instantiationService.invokeFunction.apply(this._instantiationService, [command.handler, ...args]) as T;
			this._onDidExecuteCommand.fire({ commandId: id, args });
			return Promise.resolve(result);
		} catch (err) {
			return Promise.reject(err);
		}
	}
}

export class TestPositronModalDialogService implements IPositronModalDialogsService {
	_serviceBrand: undefined;
	showConfirmationModalDialog(options: ShowConfirmationModalDialogOptions): void {
		throw new Error('Method not implemented.');
	}
	showModalDialogPrompt(title: string, message: string, okButtonTitle?: string, cancelButtonTitle?: string): IModalDialogPromptInstance {
		throw new Error('Method not implemented.');
	}
	showSimpleModalDialogPrompt(title: string, message: string, okButtonTitle?: string, cancelButtonTitle?: string): Promise<boolean> {
		// implement this one for runtimeSession tests
		return Promise.resolve(true);
	}
	showThreeButtonModalDialogPrompt(options: IThreeButtonModalDialogPromptOptions): Promise<string | undefined> {
		throw new Error('Method not implemented.');
	}
	showThreeButtonModalDialogPromptWithCheckbox(options: IThreeButtonModalDialogPromptWithCheckboxOptions): Promise<IThreeButtonModalDialogPromptWithCheckboxResult | undefined> {
		throw new Error('Method not implemented.');
	}
	showSimpleModalDialogMessage(title: string, message: string, okButtonTitle?: string): Promise<null> {
		throw new Error('Method not implemented.');
	}
	showSimpleModalDialogInput(title: string, message: string, defaultValue?: string, placeholder?: string): Promise<string | null> {
		throw new Error('Method not implemented.');
	}
}

export class TestRuntimeSessionManager implements ILanguageRuntimeSessionManager {
	public static readonly instance = new TestRuntimeSessionManager();

	private _validateMetadata?: (metadata: ILanguageRuntimeMetadata) => Promise<ILanguageRuntimeMetadata>;

	async managesRuntime(runtime: ILanguageRuntimeMetadata): Promise<boolean> {
		return true;
	}

	async createSession(runtimeMetadata: ILanguageRuntimeMetadata, sessionMetadata: IRuntimeSessionMetadata): Promise<ILanguageRuntimeSession> {
		return new TestLanguageRuntimeSession(sessionMetadata, runtimeMetadata);
	}

	async restoreSession(runtimeMetadata: ILanguageRuntimeMetadata, sessionMetadata: IRuntimeSessionMetadata, _sessionName: string, existingSession?: ILanguageRuntimeSession): Promise<ILanguageRuntimeSession> {
		return existingSession ?? new TestLanguageRuntimeSession(sessionMetadata, runtimeMetadata);
	}

	async validateMetadata(metadata: ILanguageRuntimeMetadata): Promise<ILanguageRuntimeMetadata> {
		if (this._validateMetadata) {
			return this._validateMetadata(metadata);
		}
		return metadata;
	}

	async validateSession(runtimeMetadata: ILanguageRuntimeMetadata, sessionId: string): Promise<boolean> {
		return true;
	}

	setValidateMetadata(handler: (metadata: ILanguageRuntimeMetadata) => Promise<ILanguageRuntimeMetadata>): void {
		this._validateMetadata = handler;
	}
}

export class TestConfigurationResolverService implements IConfigurationResolverService {
	_serviceBrand: undefined;

	get resolvableVariables(): ReadonlySet<string> {
		return new Set();
	}

	resolveAny(_folder: IWorkspaceFolder | undefined, value: any): any {
		return value;
	}

	async resolveAsync(_folder: IWorkspaceFolder | undefined, value: any): Promise<any> {
		return value;
	}

	resolveWithInteraction(_folder: IWorkspaceFolder | undefined, config: any): Promise<any> {
		return Promise.resolve(config);
	}

	resolveWithEnvironment(_environment: IProcessEnvironment, _folder: IWorkspaceFolderData | undefined, value: string): Promise<string> {
		return Promise.resolve(value);
	}

	resolveWithInteractionReplace(_folder: IWorkspaceFolder | undefined, config: any): Promise<any> {
		return Promise.resolve(config);
	}

	contributeVariable(_variable: string, _resolver: () => Promise<string | undefined>): void {
		// Mock implementation - does nothing
	}
}

export class TestDirectoryFileService implements IFileService {
	_serviceBrand: undefined;

	readonly onDidChangeFileSystemProviderRegistrations = Event.None;
	readonly onDidChangeFileSystemProviderCapabilities = Event.None;
	readonly onWillActivateFileSystemProvider = Event.None;
	readonly onDidFilesChange = Event.None;
	private readonly _onDidRunOperation = new Emitter<FileOperationEvent>();
	readonly onDidRunOperation = this._onDidRunOperation.event;
	readonly onError = Event.None;

	/** Reports that a resource moved, as `move()` would. */
	fireMove(source: URI, target: URI): void {
		this._onDidRunOperation.fire(new FileOperationEvent(source, FileOperation.MOVE, createFileStat(target, false, true, false, false)));
	}

	async stat(resource: URI): Promise<IFileStatWithMetadata> {
		// Compare the URI path, not fsPath, so the rule holds on Windows too.
		if (resource.path === '/non/existent/directory') {
			// Simulate a non-existent directory by throwing an error
			throw new Error('File not found');
		}
		// Make all other paths appear as directories
		return createFileStat(resource, false, false, true, false);
	}

	// Minimal stubs for other required methods
	canHandleResource(_resource: URI): Promise<boolean> { return Promise.resolve(true); }
	hasProvider(_resource: URI): boolean { return true; }
	hasCapability(_resource: URI, _capability: any): boolean { return true; }
	listCapabilities(): any[] { return []; }
	registerProvider(): IDisposable { return { dispose: () => { } }; }
	getProvider(): any { return undefined; }
	activateProvider(_scheme: string): Promise<void> { return Promise.resolve(); }
	canCreateFile(): Promise<true | Error> { return Promise.resolve(true); }
	canMove(): Promise<true | Error> { return Promise.resolve(true); }
	canCopy(): Promise<true | Error> { return Promise.resolve(true); }
	canDelete(): Promise<true | Error> { return Promise.resolve(true); }
	exists(): Promise<boolean> { return Promise.resolve(true); }
	resolve(): Promise<IFileStatWithMetadata> { return this.stat(URI.file('/')); }
	realpath(resource: URI): Promise<URI> { return Promise.resolve(resource); }
	resolveAll(): Promise<any[]> { return Promise.resolve([]); }
	readFile(): Promise<any> { throw new Error('Not implemented'); }
	readFileStream(): Promise<any> { throw new Error('Not implemented'); }
	writeFile(): Promise<IFileStatWithMetadata> { throw new Error('Not implemented'); }
	move(): Promise<IFileStatWithMetadata> { throw new Error('Not implemented'); }
	copy(): Promise<IFileStatWithMetadata> { throw new Error('Not implemented'); }
	cloneFile(): Promise<void> { throw new Error('Not implemented'); }
	createFile(): Promise<IFileStatWithMetadata> { throw new Error('Not implemented'); }
	createFolder(): Promise<IFileStatWithMetadata> { throw new Error('Not implemented'); }
	delete(): Promise<void> { throw new Error('Not implemented'); }
	del(): Promise<void> { throw new Error('Not implemented'); }
	onDidWatchError = Event.None;
	createWatcher(): any { return { onDidChange: Event.None, dispose: () => { } }; }
	watch(): IDisposable { return { dispose: () => { } }; }
	getWriteEncoding(): any { throw new Error('Not implemented'); }
	dispose(): void { this._onDidRunOperation.dispose(); }
}

export class TestPathService implements IPathService {
	declare readonly _serviceBrand: undefined;

	get path(): Promise<any> {
		// For tests, return posix path since most tests expect Unix-like behavior
		return Promise.resolve(posix);
	}

	get defaultUriScheme(): string {
		return 'file';
	}

	get resolvedUserHome(): URI | undefined {
		return URI.file('/home/test');
	}

	userHome(options: { preferLocal: true }): URI;
	userHome(options?: { preferLocal: boolean }): Promise<URI>;
	userHome(options?: { preferLocal: boolean }): URI | Promise<URI> {
		if (options?.preferLocal === true) {
			return URI.file('/home/test');
		}
		return Promise.resolve(URI.file('/home/test'));
	}

	hasValidBasename(resource: URI, basename?: string): Promise<boolean>;
	hasValidBasename(resource: URI, os: any, basename?: string): boolean;
	hasValidBasename(_resource: URI, _osOrBasename?: string | any, _basename?: string): boolean | Promise<boolean> {
		throw new Error('Method not implemented.');
	}

	fileURI(_path: string): Promise<URI> {
		throw new Error('Method not implemented.');
	}

	async getOperatingSystem(_resource: URI): Promise<OperatingSystem | undefined> {
		// Matches the posix path library returned by `path`.
		return OperatingSystem.Linux;
	}

	getPath(_resource: URI): Promise<any> {
		return this.path;
	}

	registerPathProvider(): IDisposable {
		return { dispose: () => { } };
	}
}

/**
 * Re-export the TestPositronConsoleService and TestPositronConsoleInstance.
 * This allows test files to import from positronWorkbenchTestServices.ts
 * rather than directly from the test implementation.
 */
export { TestPositronConsoleService, TestPositronConsoleInstance } from '../../services/positronConsole/test/browser/testPositronConsoleService.js';

/**
 * Test implementation of IPositronAssistantConfigurationService.
 * By default, all providers are enabled.
 */
export class TestPositronAssistantConfigurationService implements IPositronAssistantConfigurationService {
	_serviceBrand: undefined;

	copilotEnabled = true;
	onChangeCopilotEnabled = Event.None;
	onChangeEnabledProviders = Event.None;
	onChangeProviderConfig = Event.None;
	onChangeProviderRegistrations = Event.None;

	registerProvider(): void { }
	unregisterProvider(): void { }
	updateProvider(): void { }
	getRegisteredSources() { return []; }
	getProviderRegistrations() { return []; }

	getEnabledProviders(): string[] {
		return [];
	}

	isProviderEnabled(): boolean {
		return true;
	}
}
