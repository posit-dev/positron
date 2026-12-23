/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen, waitFor, within } from '@testing-library/react';
import { userEvent, UserEvent } from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IMemoryUsageSnapshot, IPositronMemoryUsageService } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { stubGridLayoutWithSize } from '../../../../../test/vitest/stubGridLayout.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService, LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata, IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreInfo, IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { showManageSuspendedSessionsModal } from '../../browser/suspendedSessions/manageSuspendedSessionsModal.js';

describe('Manage Suspended Sessions dialog', () => {
	const ctx = createTestContainer().withReactServices().build();
	setupRTLRenderer(() => ctx.reactServices);

	let restoreLayout: () => void;
	beforeEach(() => {
		// The modal's renderer finds its container through the services singleton.
		PositronReactServices.services = ctx.reactServices;
		// The session list is a data grid, which paints only the rows that fit its measured size.
		restoreLayout = stubGridLayoutWithSize(600, 400);
	});

	afterEach(async () => {
		for (const close of screen.queryAllByRole('button', { name: 'Close' })) {
			await userEvent.click(close);
		}
		vi.unstubAllGlobals();
		restoreLayout();
	});

	const addKey = isMacintosh ? 'Meta' : 'Control';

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
		memoryBytes: 32 * 1024 ** 2,
		sessionMetadata: stubInterface<IRuntimeSessionMetadata>({ sessionMode: LanguageRuntimeSessionMode.Console, notebookUri: undefined }),
	};

	const notebookRecord: IRuntimeSuspendedSessionInfo = {
		...record,
		sessionId: 'notebook',
		sessionName: 'analysis.qmd',
		inCurrentWorkspace: true,
		workspaceUri: undefined,
		runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'py-1' }),
		sessionMetadata: stubInterface<IRuntimeSessionMetadata>({ sessionMode: LanguageRuntimeSessionMode.Notebook, notebookUri: URI.file('/projects/here/analysis.qmd') }),
	};

	const snapshot: IMemoryUsageSnapshot = {
		timestamp: 0,
		totalSystemMemory: 16 * 1024 ** 3,
		freeSystemMemory: 1024 ** 3,
		kernelSessions: [{ sessionId: 'live', sessionName: 'R 4.5', languageId: 'r', memoryBytes: 3 * 1024 ** 3 }],
		kernelTotalBytes: 3 * 1024 ** 3,
		positronOverheadBytes: 0,
		extensionHostOverheadBytes: 0,
		otherProcessesBytes: 12 * 1024 ** 3,
	};

	function show(options: { confirmed?: boolean; adoptError?: Error; snapshot?: IMemoryUsageSnapshot; storeInfo?: IRuntimeSuspendStoreInfo; records?: IRuntimeSuspendedSessionInfo[] } = {}) {
		const live = stubInterface<ILanguageRuntimeSession>({
			sessionId: 'live',
			getRuntimeState: () => RuntimeState.Idle,
			dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'R 4.5' }),
			runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ languageId: 'r' }),
			checkSuspend: vi.fn(),
			lastUsed: 0,
			suspendProgress: undefined,
			restoreProgress: undefined,
			onDidChangeSuspendProgress: Event.None,
			onDidChangeRestoreProgress: Event.None,
		});
		const services = {
			commandService: stubInterface<ICommandService>({ executeCommand: vi.fn(async () => undefined) }),
			dialogService: stubInterface<IDialogService>({}),
			editorService: stubInterface<IEditorService>({ openEditor: vi.fn(async () => undefined) }),
			languageRuntimeService: stubInterface<ILanguageRuntimeService>({}),
			memoryUsageService: stubInterface<IPositronMemoryUsageService>({ currentSnapshot: options.snapshot, onDidUpdateMemoryUsage: Event.None }),
			modalDialogsService: stubInterface<IPositronModalDialogsService>({ showSimpleModalDialogPrompt: vi.fn(async () => options.confirmed ?? true) }),
			notificationService: stubInterface<INotificationService>({ error: vi.fn() }),
			preferencesService: stubInterface<IPreferencesService>({}),
			runtimeSessionService: stubInterface<IRuntimeSessionService>({
				activeSessions: [live],
				onWillStartSession: Event.None,
				onDidChangeRuntimeState: Event.None,
				onDidDeleteRuntimeSession: Event.None,
				pruneSuspendedSessions: vi.fn(async () => { }),
				resumeNotebookSession: vi.fn(async () => 'notebook'),
				restoreRuntimeSession: vi.fn(async () => { }),
				resumeSession: vi.fn(async () => { }),
				isInterpreterMissing: async () => false,
			}),
			suspendStoreService: stubInterface<IRuntimeSuspendStoreService>({
				onDidChangeStore: Event.None,
				listSuspendedSessions: async () => [...options.records ?? [record]],
				getStoreInfo: async () => options.storeInfo ?? { usedBytes: 2048, maxBytes: 4096, freeDiskBytes: 1 << 30 },
				deleteSuspendedSession: vi.fn(async () => { }),
				adoptSuspendedSession: vi.fn(async () => {
					if (options.adoptError) {
						throw options.adoptError;
					}
					return { ...record, runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'py-1' }), sessionMetadata: record.sessionMetadata! };
				}),
			}),
		};
		showManageSuspendedSessionsModal(services);
		return services;
	}

	/** Opens the fold over other workspaces' sessions. */
	async function expandOthers(user: Pick<UserEvent, 'click'> = userEvent) {
		await user.click(await screen.findByRole('button', { name: 'Suspended in Other Workspaces (2KB)' }));
	}

	/** The headings, and the names of the row buttons, in the list. */
	function listContents() {
		return {
			sections: screen.getAllByRole('heading').map(h => h.textContent),
			rows: screen.getAllByRole('button').filter(b => b.tabIndex === -1).map(b => b.getAttribute('aria-label')),
		};
	}

	it.each([
		{
			when: 'the disk has less room than the limit',
			storeInfo: { usedBytes: 2048, maxBytes: 4096, freeDiskBytes: 1024, diskSource: '/dev/sda1' },
			limit: 'of 3KB', note: 'Only 1KB free on /dev/sda1, less than the 4KB limit',
		},
		{
			when: 'the quota has less room than the limit',
			storeInfo: { usedBytes: 2048, maxBytes: 4096, freeDiskBytes: 1024, diskSource: '/dev/sda1', diskQuota: true },
			limit: 'of 3KB', note: 'Only 1KB left in your disk quota on /dev/sda1, less than the 4KB limit',
		},
		{
			when: 'the cache has no limit',
			storeInfo: { usedBytes: 2048, maxBytes: 0, freeDiskBytes: 2048, diskSource: '/dev/sda1' },
			limit: 'of 4KB', note: '2KB free on /dev/sda1',
		},
	])('measures disk use against the space left when $when', async ({ storeInfo, limit, note }) => {
		show({ storeInfo });

		expect(await screen.findByText(limit)).toBeInTheDocument();
		expect(screen.getByText(note)).toBeInTheDocument();
	});

	it('shows no limit when the cache has none and the disk space is unknown', async () => {
		show({ storeInfo: { usedBytes: 2048, maxBytes: 0 } });

		expect(await screen.findByText('no limit')).toBeInTheDocument();
	});

	it('lists sessions in foldable sections, with other workspaces folded', async () => {
		show();
		const fold = await screen.findByRole('button', { name: 'Suspended in Other Workspaces (2KB)' });
		const collapsed = { ...listContents(), expanded: fold.getAttribute('aria-expanded') };

		await expandOthers();

		expect({ collapsed, expanded: listContents() }).toEqual({
			collapsed: {
				sections: ['Active in This Workspace', 'Suspended in Other Workspaces (2KB)'],
				rows: ['Suspend R 4.5', 'Quit R 4.5'],
				expanded: 'false',
			},
			expanded: {
				sections: ['Active in This Workspace', 'Suspended in Other Workspaces (2KB)', 'churn (2KB)'],
				rows: ['Suspend R 4.5', 'Quit R 4.5', 'Open Workspace Python 3.12', 'Open Here Python 3.12', 'Delete Python 3.12'],
			},
		});
		expect(screen.getByText('of 4KB')).toBeInTheDocument();
		expect(screen.getByText('used by 1 suspended session')).toBeInTheDocument();

		// Enter on the focused fold toggles it, rather than reaching the list.
		screen.getByRole('button', { name: 'Suspended in Other Workspaces (2KB)' }).focus();
		await userEvent.keyboard('{Enter}');
		expect(screen.queryByRole('heading', { name: 'churn (2KB)' })).not.toBeInTheDocument();

		// The sections of this workspace fold the same way, and start open.
		const active = screen.getByRole('button', { name: 'Active in This Workspace' });
		expect(active).toHaveAttribute('aria-expanded', 'true');
		await userEvent.click(active);
		expect(screen.queryByRole('button', { name: 'Suspend R 4.5' })).not.toBeInTheDocument();
	});

	it('counts only active sessions toward memory', async () => {
		show({ snapshot });

		expect(await screen.findByText('3GB')).toBeInTheDocument();
		expect(screen.getByText('used by 1 active session')).toBeInTheDocument();
	});

	it('runs a footer action on the selected sessions that offer it', async () => {
		const services = show();
		// One user-event instance, so the held modifier applies to the click.
		const user = userEvent.setup();
		await expandOthers(user);
		await user.click(screen.getByText('R 4.5'));
		await user.keyboard(`{${addKey}>}`);
		await user.click(screen.getByText('Python 3.12'));
		await user.keyboard(`{/${addKey}}`);

		const footer = screen.getByText('2 selected (32MB)').parentElement!;
		expect(within(footer).getAllByRole('button').map(b => b.textContent)).toEqual(['Suspend', 'Quit', 'Delete', 'Close']);

		await userEvent.click(within(footer).getByRole('button', { name: 'Delete' }));

		await waitFor(() => expect(services.suspendStoreService.deleteSuspendedSession).toHaveBeenCalledWith('other'));
		expect(services.commandService.executeCommand).not.toHaveBeenCalled();
		expect(services.modalDialogsService.showSimpleModalDialogPrompt).toHaveBeenCalledWith(
			'Delete Session',
			'Permanently delete Python 3.12 from churn to free 2KB of disk space?\n\nYou can\'t undo this action.',
			'Delete',
		);
	});

	it('opens the memory details popup from the memory card', async () => {
		show({ snapshot });

		await userEvent.click(await screen.findByRole('button', { name: 'Details...' }));

		expect(await screen.findByRole('table', { name: 'Memory usage breakdown' })).toBeInTheDocument();
	});

	it('suspends a live session through the suspend command', async () => {
		const services = show();

		await userEvent.click(await screen.findByRole('button', { name: 'Suspend R 4.5' }));

		expect(services.commandService.executeCommand).toHaveBeenCalledWith('workbench.action.language.runtime.suspendSession', 'live');
	});

	it('deletes a stored session only after confirmation', async () => {
		const services = show({ confirmed: false });
		await expandOthers();
		await userEvent.click(screen.getByRole('button', { name: 'Delete Python 3.12' }));
		expect(services.suspendStoreService.deleteSuspendedSession).not.toHaveBeenCalled();

		(services.modalDialogsService.showSimpleModalDialogPrompt as ReturnType<typeof vi.fn>).mockResolvedValue(true);
		await userEvent.click(screen.getByRole('button', { name: 'Delete Python 3.12' }));

		await waitFor(() => expect(services.suspendStoreService.deleteSuspendedSession).toHaveBeenCalledWith('other'));
	});

	it('adopts a session from another workspace and reports a failure', async () => {
		const services = show({ adoptError: new Error('Held by another window') });

		await expandOthers();
		await userEvent.click(screen.getByRole('button', { name: 'Open Here Python 3.12' }));

		await waitFor(() => expect(services.notificationService.error).toHaveBeenCalledWith('Held by another window'));
		expect(services.suspendStoreService.adoptSuspendedSession).toHaveBeenCalledWith('other');
		expect(services.runtimeSessionService.restoreRuntimeSession).not.toHaveBeenCalled();
	});

	it('restores and resumes a session it adopts', async () => {
		const services = show();

		await expandOthers();
		await userEvent.click(screen.getByRole('button', { name: 'Open Here Python 3.12' }));

		await waitFor(() => expect(services.runtimeSessionService.resumeSession).toHaveBeenCalledWith('other', undefined));
		expect(services.runtimeSessionService.restoreRuntimeSession).toHaveBeenCalledWith(
			expect.objectContaining({ runtimeId: 'py-1' }), record.sessionMetadata, 'Python 3.12', true, true);
	});

	it('shows a session another window suspends while the dialog is open', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		try {
			const records: IRuntimeSuspendedSessionInfo[] = [];
			show({ records });
			expect(await screen.findByText('used by 0 suspended sessions')).toBeInTheDocument();

			records.push(record);
			vi.advanceTimersByTime(5000);

			expect(await screen.findByText('used by 1 suspended session')).toBeInTheDocument();
		} finally {
			vi.useRealTimers();
		}
	});

	it('prunes the store when it opens', async () => {
		const services = show();

		expect(await screen.findByRole('button', { name: 'Suspend R 4.5' })).toBeInTheDocument();

		expect(services.runtimeSessionService.pruneSuspendedSessions).toHaveBeenCalledOnce();
	});

	it('resumes a notebook session in its notebook', async () => {
		const services = show({ records: [notebookRecord] });

		await userEvent.click(await screen.findByRole('button', { name: 'Resume analysis.qmd' }));

		await waitFor(() => expect(services.runtimeSessionService.resumeNotebookSession).toHaveBeenCalledWith(
			notebookRecord.sessionMetadata!.notebookUri, 'py-1', notebookRecord.runtimeMetadata));
		expect(services.editorService.openEditor).toHaveBeenCalledWith(
			{ resource: notebookRecord.sessionMetadata!.notebookUri, options: { pinned: true } });
		expect(services.suspendStoreService.adoptSuspendedSession).not.toHaveBeenCalled();
	});
});
