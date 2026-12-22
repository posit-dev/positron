/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { buildSessionGroups, ISessionGroup } from '../../browser/suspendedSessions/suspendedSessionsModel.js';
import { formatSize } from '../../../../services/runtimeSuspendStore/common/suspendStoreSpace.js';

function session(sessionId: string, state: RuntimeState, canSuspend = true,
	progress: Partial<Pick<ILanguageRuntimeSession, 'suspendProgress' | 'restoreProgress'>> = {}): ILanguageRuntimeSession {
	return stubInterface<ILanguageRuntimeSession>({
		sessionId,
		getRuntimeState: () => state,
		dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: sessionId }),
		runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ languageId: 'r', runtimeId: 'r-1' }),
		metadata: stubInterface<IRuntimeSessionMetadata>({ sessionId, sessionMode: LanguageRuntimeSessionMode.Console, notebookUri: undefined }),
		checkSuspend: canSuspend ? vi.fn() : undefined,
		lastUsed: 0,
		suspendProgress: undefined,
		restoreProgress: undefined,
		...progress,
	});
}

function record(sessionId: string, overrides: Partial<IRuntimeSuspendedSessionInfo> = {}): IRuntimeSuspendedSessionInfo {
	return {
		sessionId,
		sessionName: sessionId,
		languageId: 'python',
		state: 'suspended',
		reason: 'user',
		inCurrentWorkspace: false,
		skipped: [],
		sessionMetadata: stubInterface<IRuntimeSessionMetadata>({ sessionMode: LanguageRuntimeSessionMode.Console, notebookUri: undefined }),
		...overrides,
	};
}

/** Reduces groups to labels and each row's name, status and actions. */
function summarize(groups: ISessionGroup[]) {
	return groups.map(group => ({
		label: group.label,
		...(group.otherWorkspace && { otherWorkspace: group.otherWorkspace }),
		rows: group.rows.map(row => `${row.name}: ${row.status} [${row.actions.join(' ')}]`),
	}));
}

describe('buildSessionGroups', () => {
	it('groups sessions by where they live and offers the actions each allows', () => {
		const groups = buildSessionGroups(
			[
				session('idle', RuntimeState.Idle),
				session('busy', RuntimeState.Busy),
				session('fixed', RuntimeState.Idle, false),
				session('exited', RuntimeState.Exited),
				session('sleeping', RuntimeState.Suspended),
			],
			[
				record('sleeping', { inCurrentWorkspace: true, diskBytes: 10 }),
				record('here', { inCurrentWorkspace: true }),
				record('here-notebook', {
					inCurrentWorkspace: true,
					runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'py-1' }),
					sessionMetadata: stubInterface<IRuntimeSessionMetadata>({
						sessionMode: LanguageRuntimeSessionMode.Notebook,
						notebookUri: URI.file('/projects/here/analysis.qmd'),
					}),
				}),
				record('untitled-notebook', {
					inCurrentWorkspace: true,
					runtimeMetadata: stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'py-1' }),
					sessionMetadata: stubInterface<IRuntimeSessionMetadata>({
						sessionMode: LanguageRuntimeSessionMode.Notebook,
						notebookUri: URI.from({ scheme: 'untitled', path: 'Untitled-1' }),
					}),
				}),
				record('empty-window'),
				record('churn', { workspaceUri: 'file:///projects/churn' }),
				record('labeled', { workspaceUri: 'file:///projects/x', workspaceLabel: 'Alpha' }),
				record('taken', { workspaceUri: 'file:///projects/x', workspaceLabel: 'Alpha', state: 'resuming' }),
			],
			new Map([['idle', 100]]),
		);

		expect(summarize(groups)).toEqual([
			{
				label: 'Active in This Workspace', rows: [
					'idle: Idle [suspend quit]',
					'busy: Busy; can\'t suspend now [quit]',
					'fixed: Can\'t be suspended [quit]',
				]
			},
			{
				label: 'Suspended in This Workspace', rows: [
					'sleeping: Suspended [resume delete]',
					'here: Suspended [resume delete]',
					'here-notebook: Suspended [resume delete]',
					'untitled-notebook: Suspended [delete]',
				]
			},
			{
				label: 'Alpha', otherWorkspace: { hasFolder: true }, rows: [
					'labeled: Suspended [open adopt delete]',
					'taken: In use by another window []',
				]
			},
			{ label: 'churn', otherWorkspace: { hasFolder: true }, rows: ['churn: Suspended [open adopt delete]'] },
			{ label: 'No Folder', otherWorkspace: { hasFolder: false }, rows: ['empty-window: Suspended [adopt delete]'] },
		]);
		expect([groups[0].rows[0].size, groups[1].rows[0].size]).toEqual([
			{ memoryBytes: 100 },
			{ diskBytes: 10, memoryBytes: undefined },
		]);
		// A notebook's row names the notebook that resuming opens.
		expect(groups[1].rows.map(row => [row.notebookUri?.path, row.runtimeId])).toEqual([
			[undefined, 'r-1'],
			[undefined, undefined],
			['/projects/here/analysis.qmd', 'py-1'],
			['Untitled-1', 'py-1'],
		]);
	});

	it('shows the progress of a suspend or resume', () => {
		const MB = 1024 ** 2;
		const groups = buildSessionGroups([
			session('saving', RuntimeState.Suspending, true, { suspendProgress: { objects_done: 1, objects_total: 4, bytes_done: 50 * MB } }),
			session('loading', RuntimeState.Idle, true, {
				restoreProgress: { state: 'loading', total_bytes: 300 * MB, loaded_bytes: 30 * MB, total_objects: 3, loaded_objects: 1, failed_objects: 0 },
			}),
			session('idle', RuntimeState.Idle),
		], [], new Map());
		expect(groups[0].rows.map(row => row.progress)).toEqual(['Suspending (1/4 objects, 50MB)', 'Resuming (30/300MB)', undefined]);
	});

	it('returns no groups when there are no sessions', () => {
		expect(buildSessionGroups([], [], new Map())).toEqual([]);
	});
});

describe('formatSize', () => {
	it('rounds to at most one decimal place, and none from 10 up', () => {
		expect([5 * 1024 ** 3, 2.53 * 1024 ** 3, 12.4 * 1024 ** 2, 512].map(formatSize))
			.toEqual(['5GB', '2.5GB', '12MB', '512B']);
	});
});
