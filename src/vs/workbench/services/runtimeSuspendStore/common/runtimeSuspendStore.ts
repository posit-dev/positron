/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { LanguageRuntimeSessionMode } from '../../languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionMetadata } from '../../runtimeSession/common/runtimeSessionService.js';
import { IRestorableSuspendedSessionInfo, IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreInfo, IRuntimeSuspendStoreProvider, IRuntimeSuspendStoreService } from './runtimeSuspendStoreService.js';

/**
 * Prefix of the storage keys of sessions that were deleted or adopted. The value
 * is the ID of the workspace that adopted the session, or empty if it was
 * deleted. Each session has its own key because a window's application storage
 * can briefly revert to an older value, which would lose entries in a list.
 */
const REMOVED_SESSION_KEY_PREFIX = 'positron.suspendStore.removedSession.';

export class RuntimeSuspendStoreService extends Disposable implements IRuntimeSuspendStoreService {
	declare readonly _serviceBrand: undefined;

	private _provider: IRuntimeSuspendStoreProvider | undefined;
	private readonly _providerListener = this._register(new MutableDisposable());

	private readonly _onDidChangeStore = this._register(new Emitter<void>());
	readonly onDidChangeStore = this._onDidChangeStore.event;

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) {
		super();
	}

	get hasProvider(): boolean {
		return !!this._provider;
	}

	registerProvider(provider: IRuntimeSuspendStoreProvider): IDisposable {
		this._provider = provider;
		this._providerListener.value = provider.onDidChangeStore(() => this._onDidChangeStore.fire());
		this._onDidChangeStore.fire();
		return toDisposable(() => {
			if (this._provider === provider) {
				this._provider = undefined;
				this._providerListener.clear();
				this._onDidChangeStore.fire();
			}
		});
	}

	async getStoreInfo(): Promise<IRuntimeSuspendStoreInfo | undefined> {
		return this._provider?.getStoreInfo();
	}

	async listSuspendedSessions(): Promise<IRuntimeSuspendedSessionInfo[]> {
		return await this._provider?.listSuspendedSessions() ?? [];
	}

	async deleteSuspendedSession(sessionId: string): Promise<void> {
		await this.provider().deleteSuspendedSession(sessionId);
		this.recordRemoval(sessionId, '');
	}

	async adoptSuspendedSession(sessionId: string): Promise<IRestorableSuspendedSessionInfo> {
		const provider = this.provider();
		const record = (await provider.listSuspendedSessions()).find(s => s.sessionId === sessionId);
		if (!record?.runtimeMetadata || !record.sessionMetadata ||
			record.sessionMetadata.sessionMode !== LanguageRuntimeSessionMode.Console) {
			throw new Error(localize('positron.suspendStore.cannotAdopt',
				"{0} can't be opened in this window.", record?.sessionName ?? sessionId));
		}
		await provider.adoptSuspendedSession(sessionId);
		this.recordRemoval(sessionId, this._workspaceContextService.getWorkspace().id);
		return { ...record, runtimeMetadata: record.runtimeMetadata, sessionMetadata: record.sessionMetadata };
	}

	wasRemovedFromWorkspace(sessionId: string): boolean {
		const workspaceId = this._storageService.get(REMOVED_SESSION_KEY_PREFIX + sessionId, StorageScope.APPLICATION);
		return workspaceId !== undefined && workspaceId !== this._workspaceContextService.getWorkspace().id;
	}

	async updateSessionMetadata(sessionId: string, sessionMetadata: IRuntimeSessionMetadata): Promise<void> {
		await this.provider().updateSessionMetadata(sessionId, sessionMetadata);
	}

	private recordRemoval(sessionId: string, workspaceId: string) {
		this._storageService.store(REMOVED_SESSION_KEY_PREFIX + sessionId, workspaceId, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private provider(): IRuntimeSuspendStoreProvider {
		if (!this._provider) {
			throw new Error(localize('positron.suspendStore.noProvider', "Suspended sessions are not available."));
		}
		return this._provider;
	}
}

registerSingleton(IRuntimeSuspendStoreService, RuntimeSuspendStoreService, InstantiationType.Delayed);
