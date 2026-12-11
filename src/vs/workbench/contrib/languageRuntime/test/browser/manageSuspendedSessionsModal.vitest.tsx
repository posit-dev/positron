/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IMemoryUsageSnapshot, IPositronMemoryUsageService } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { showManageSuspendedSessionsModal } from '../../browser/suspendedSessions/manageSuspendedSessionsModal.js';

describe('Manage Suspended Sessions dialog', () => {
	const ctx = createTestContainer().withReactServices().build();
	setupRTLRenderer(() => ctx.reactServices);

	beforeEach(() => {
		// The modal's renderer finds its container through the services singleton.
		PositronReactServices.services = ctx.reactServices;
	});

	afterEach(async () => {
		await userEvent.keyboard('{Escape}');
	});

	const record: IRuntimeSuspendedSessionInfo = {
		sessionId: 'other',
		sessionName: 'Python 3.12',
		languageId: 'python',
		state: 'suspended',
		reason: 'user',
		inCurrentWorkspace: false,
		workspaceUri: 'file:///projects/churn',
		skipped: [],
		diskBytes: 2048,
		sessionMetadata: { sessionMode: LanguageRuntimeSessionMode.Console } as IRuntimeSessionMetadata,
	};

	function show(options: { confirmed?: boolean; adoptError?: Error; snapshot?: IMemoryUsageSnapshot } = {}) {
		const live = stubInterface<ILanguageRuntimeSession>({
			sessionId: 'live',
			getRuntimeState: () => RuntimeState.Idle,
			dynState: { sessionName: 'R 4.5' } as ILanguageRuntimeSession['dynState'],
			runtimeMetadata: { languageId: 'r' } as ILanguageRuntimeMetadata,
			checkSuspend: vi.fn(),
			lastUsed: 0,
			restoreProgress: undefined,
		});
		const services = {
			commandService: stubInterface<ICommandService>({ executeCommand: vi.fn(async () => undefined) }),
			memoryUsageService: stubInterface<IPositronMemoryUsageService>({ currentSnapshot: options.snapshot, onDidUpdateMemoryUsage: Event.None }),
			modalDialogsService: stubInterface<IPositronModalDialogsService>({ showSimpleModalDialogPrompt: vi.fn(async () => options.confirmed ?? true) }),
			notificationService: stubInterface<INotificationService>({ error: vi.fn() }),
			runtimeSessionService: stubInterface<IRuntimeSessionService>({
				activeSessions: [live],
				onWillStartSession: Event.None,
				onDidChangeRuntimeState: Event.None,
				onDidDeleteRuntimeSession: Event.None,
			}),
			suspendStoreService: stubInterface<IRuntimeSuspendStoreService>({
				onDidChangeStore: Event.None,
				listSuspendedSessions: async () => [record],
				getStoreInfo: async () => ({ usedBytes: 2048, maxBytes: 4096, freeDiskBytes: 1 << 30 }),
				deleteSuspendedSession: vi.fn(async () => { }),
				adoptSuspendedSession: vi.fn(async () => {
					if (options.adoptError) {
						throw options.adoptError;
					}
				}),
			}),
		};
		showManageSuspendedSessionsModal(services);
		return services;
	}

	it('lists sessions by workspace with their actions', async () => {
		show();

		const other = await screen.findByRole('region', { name: 'Suspended in churn' });
		const active = screen.getByRole('region', { name: 'Active in This Workspace' });

		expect({
			active: within(active).getAllByRole('button').map(b => b.getAttribute('aria-label')),
			other: within(other).getAllByRole('button').map(b => b.getAttribute('aria-label')),
			disk: [screen.getByText('2KB'), screen.getByText('of 4KB'), screen.getByText('used by 1 suspended session')].length,
		}).toEqual({
			active: ['Suspend R 4.5', 'Quit R 4.5'],
			other: ['Open Workspace Python 3.12', 'Open Here Python 3.12', 'Delete Python 3.12'],
			disk: 3,
		});
	});

	it('counts only active sessions toward memory', async () => {
		show({
			snapshot: {
				totalSystemMemory: 16 * 1024 ** 3, freeSystemMemory: 1024 ** 3,
				kernelSessions: [{ sessionId: 'live', memoryBytes: 3 * 1024 ** 3 }],
			} as IMemoryUsageSnapshot,
		});

		expect(await screen.findByText('3GB')).toBeInTheDocument();
		expect(screen.getByText('used by 1 active session')).toBeInTheDocument();
	});

	it('runs a footer action on the selected sessions that offer it', async () => {
		const services = show();
		await userEvent.click(await screen.findByRole('checkbox', { name: 'Select R 4.5' }));
		await userEvent.click(screen.getByRole('checkbox', { name: 'Select Python 3.12' }));

		const footer = screen.getByText('2 selected').parentElement!;
		expect(within(footer).getAllByRole('button').map(b => b.textContent)).toEqual(['Suspend', 'Quit', 'Delete', 'Close']);

		await userEvent.click(within(footer).getByRole('button', { name: 'Delete' }));

		await waitFor(() => expect(services.suspendStoreService.deleteSuspendedSession).toHaveBeenCalledWith('other'));
		expect(services.commandService.executeCommand).not.toHaveBeenCalled();
		expect(screen.getByText('1 selected')).toBeInTheDocument();
	});

	it('suspends a live session through the suspend command', async () => {
		const services = show();

		await userEvent.click(await screen.findByRole('button', { name: 'Suspend R 4.5' }));

		expect(services.commandService.executeCommand).toHaveBeenCalledWith('workbench.action.language.runtime.suspendSession', 'live');
	});

	it('deletes a stored session only after confirmation', async () => {
		const services = show({ confirmed: false });
		await userEvent.click(await screen.findByRole('button', { name: 'Delete Python 3.12' }));
		expect(services.suspendStoreService.deleteSuspendedSession).not.toHaveBeenCalled();

		(services.modalDialogsService.showSimpleModalDialogPrompt as ReturnType<typeof vi.fn>).mockResolvedValue(true);
		await userEvent.click(screen.getByRole('button', { name: 'Delete Python 3.12' }));

		await waitFor(() => expect(services.suspendStoreService.deleteSuspendedSession).toHaveBeenCalledWith('other'));
	});

	it('adopts a session from another workspace and reports a failure', async () => {
		const services = show({ adoptError: new Error('Held by another window') });

		await userEvent.click(await screen.findByRole('button', { name: 'Open Here Python 3.12' }));

		await waitFor(() => expect(services.notificationService.error).toHaveBeenCalledWith('Held by another window'));
		expect(services.suspendStoreService.adoptSuspendedSession).toHaveBeenCalledWith('other');
	});
});
