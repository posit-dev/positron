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
 * Storage key for the sessions that were deleted or adopted, oldest first:
 * pairs of a session ID and the ID of the workspace that adopted it, or null
 * if it was deleted.
 */
const REMOVED_SESSIONS_KEY = 'positron.suspendStore.removedSessions';

/** The most removed sessions to remember. */
const MAX_REMOVED_SESSIONS = 500;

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
		this.recordRemoval(sessionId, null);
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
		const workspaceId = this.removedSessions().get(sessionId);
		return workspaceId !== undefined && workspaceId !== this._workspaceContextService.getWorkspace().id;
	}

	async updateSessionMetadata(sessionId: string, sessionMetadata: IRuntimeSessionMetadata): Promise<void> {
		await this.provider().updateSessionMetadata(sessionId, sessionMetadata);
	}

	private removedSessions(): Map<string, string | null> {
		return new Map(this._storageService.getObject<[string, string | null][]>(REMOVED_SESSIONS_KEY, StorageScope.APPLICATION, []));
	}

	private recordRemoval(sessionId: string, workspaceId: string | null) {
		const removed = this.removedSessions();
		removed.delete(sessionId);
		removed.set(sessionId, workspaceId);
		this._storageService.store(REMOVED_SESSIONS_KEY, [...removed].slice(-MAX_REMOVED_SESSIONS),
			StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private provider(): IRuntimeSuspendStoreProvider {
		if (!this._provider) {
			throw new Error(localize('positron.suspendStore.noProvider', "Suspended sessions are not available."));
		}
		return this._provider;
	}
}

registerSingleton(IRuntimeSuspendStoreService, RuntimeSuspendStoreService, InstantiationType.Delayed);
