/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { LanguageRuntimeSessionMode } from '../../languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionService } from '../../runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreInfo, IRuntimeSuspendStoreProvider, IRuntimeSuspendStoreService } from './runtimeSuspendStoreService.js';

export class RuntimeSuspendStoreService extends Disposable implements IRuntimeSuspendStoreService {
	declare readonly _serviceBrand: undefined;

	private _provider: IRuntimeSuspendStoreProvider | undefined;
	private readonly _providerListener = this._register(new MutableDisposable());

	private readonly _onDidChangeStore = this._register(new Emitter<void>());
	readonly onDidChangeStore = this._onDidChangeStore.event;

	constructor(
		@IRuntimeSessionService private readonly _runtimeSessionService: IRuntimeSessionService,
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
	}

	async adoptSuspendedSession(sessionId: string): Promise<void> {
		const provider = this.provider();
		const record = (await provider.listSuspendedSessions()).find(s => s.sessionId === sessionId);
		if (!record?.runtimeMetadata || !record.sessionMetadata ||
			record.sessionMetadata.sessionMode !== LanguageRuntimeSessionMode.Console) {
			throw new Error(localize('positron.suspendStore.cannotAdopt',
				"{0} can't be opened in this window.", record?.sessionName ?? sessionId));
		}
		await provider.adoptSuspendedSession(sessionId);
		await this._runtimeSessionService.restoreRuntimeSession(
			record.runtimeMetadata, record.sessionMetadata, record.sessionName, true, true);
		await this._runtimeSessionService.resumeSession(sessionId);
	}

	private provider(): IRuntimeSuspendStoreProvider {
		if (!this._provider) {
			throw new Error(localize('positron.suspendStore.noProvider', "Suspended sessions are not available."));
		}
		return this._provider;
	}
}

registerSingleton(IRuntimeSuspendStoreService, RuntimeSuspendStoreService, InstantiationType.Delayed);
