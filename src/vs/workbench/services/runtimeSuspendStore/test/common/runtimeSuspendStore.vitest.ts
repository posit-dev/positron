/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionMetadata, IRuntimeSessionService } from '../../../runtimeSession/common/runtimeSessionService.js';
import { RuntimeSuspendStoreService } from '../../common/runtimeSuspendStore.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreProvider } from '../../common/runtimeSuspendStoreService.js';

describe('RuntimeSuspendStoreService', () => {
	const disposables = ensureNoLeakedDisposables();

	function record(sessionMode = LanguageRuntimeSessionMode.Console): IRuntimeSuspendedSessionInfo {
		return {
			sessionId: 's1',
			sessionName: 'R 4.5',
			languageId: 'r',
			state: 'suspended',
			reason: 'user',
			inCurrentWorkspace: false,
			skipped: [],
			runtimeMetadata: { runtimeId: 'r-1' } as ILanguageRuntimeMetadata,
			sessionMetadata: { sessionId: 's1', sessionMode } as IRuntimeSessionMetadata,
		};
	}

	function setup() {
		const calls: string[] = [];
		const runtimeSessionService = stubInterface<IRuntimeSessionService>({
			restoreRuntimeSession: async (_runtime, metadata, name, createConsole, activate) => {
				calls.push(`restore ${metadata.sessionId} ${name} ${createConsole} ${activate}`);
			},
			resumeSession: async id => {
				calls.push(`resume ${id}`);
			},
		});
		const service = disposables.add(new RuntimeSuspendStoreService(runtimeSessionService));
		const onDidChangeStore = disposables.add(new Emitter<void>());
		const provider = stubInterface<IRuntimeSuspendStoreProvider>({
			onDidChangeStore: onDidChangeStore.event,
			listSuspendedSessions: async () => [record()],
			adoptSuspendedSession: async () => {
				calls.push('adopt');
				return record();
			},
		});
		return { service, provider, onDidChangeStore, calls };
	}

	it('works without a provider', async () => {
		const { service } = setup();

		expect({
			hasProvider: service.hasProvider,
			info: await service.getStoreInfo(),
			sessions: await service.listSuspendedSessions(),
		}).toEqual({ hasProvider: false, info: undefined, sessions: [] });
		await expect(service.deleteSuspendedSession('s1')).rejects.toThrow();
	});

	it('fires change events on register, provider change and unregister', async () => {
		const { service, provider, onDidChangeStore } = setup();
		const changed = vi.fn();
		disposables.add(service.onDidChangeStore(changed));

		const registration = service.registerProvider(provider);
		onDidChangeStore.fire();
		const sessions = await service.listSuspendedSessions();
		registration.dispose();
		onDidChangeStore.fire();

		expect({ changes: changed.mock.calls.length, count: sessions.length, hasProvider: service.hasProvider })
			.toEqual({ changes: 3, count: 1, hasProvider: false });
	});

	it('keeps a replacement provider when the old registration is disposed', () => {
		const { service, provider } = setup();
		const old = service.registerProvider(stubInterface<IRuntimeSuspendStoreProvider>({ onDidChangeStore: () => ({ dispose() { } }) }));
		disposables.add(service.registerProvider(provider));

		old.dispose();

		expect(service.hasProvider).toBe(true);
	});

	it('adopts a console session, restores it in this window and resumes it', async () => {
		const { service, provider, calls } = setup();
		disposables.add(service.registerProvider(provider));

		await service.adoptSuspendedSession('s1');

		expect(calls).toEqual(['adopt', 'restore s1 R 4.5 true true', 'resume s1']);
	});

	it('refuses a notebook session without reassigning it', async () => {
		const { service, provider, calls } = setup();
		provider.listSuspendedSessions = async () => [record(LanguageRuntimeSessionMode.Notebook)];
		disposables.add(service.registerProvider(provider));

		await expect(service.adoptSuspendedSession('s1')).rejects.toThrow(/can't be opened/);
		expect(calls).toEqual([]);
	});
});
