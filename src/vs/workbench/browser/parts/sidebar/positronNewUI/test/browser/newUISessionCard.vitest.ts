/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { within } from '@testing-library/dom';
import { URI } from '../../../../../../../base/common/uri.js';
import { ILabelService } from '../../../../../../../platform/label/common/label.js';
import { ILanguageRuntimeResourceUsage, LanguageRuntimeSessionMode, RuntimeState } from '../../../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IResourceUsageHistoryService } from '../../../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { ILanguageRuntimeSession } from '../../../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../../platform/workspace/common/workspace.js';
import { stubInterface } from '../../../../../../../test/vitest/stubInterface.js';
import { buildSessionCard, SessionCardServices } from '../../newUISessionCard.js';

const NOW = Date.UTC(2026, 11, 16, 12);
const MB = 1024 * 1024;

function fakeSession(options: { state?: RuntimeState; notebookUri?: URI; workingDirectory?: string } = {}): ILanguageRuntimeSession {
	return stubInterface<ILanguageRuntimeSession>({
		sessionId: 'session-1',
		dynState: stubInterface<ILanguageRuntimeSession['dynState']>({ sessionName: 'Python 3.12.4' }),
		metadata: stubInterface<ILanguageRuntimeSession['metadata']>({
			sessionMode: options.notebookUri ? LanguageRuntimeSessionMode.Notebook : LanguageRuntimeSessionMode.Console,
			notebookUri: options.notebookUri,
			workingDirectory: options.workingDirectory,
			createdTimestamp: NOW - 5 * 60 * 1000,
		}),
		getRuntimeState: () => options.state ?? RuntimeState.Idle,
	});
}

function services(history: Partial<ILanguageRuntimeResourceUsage>[], folders: URI[] = [URI.file('/work/a')]) {
	const getHistory = vi.fn(async (_sessionId: string) => history as ILanguageRuntimeResourceUsage[]);
	const cardServices: SessionCardServices = {
		labelService: stubInterface<ILabelService>({ getUriLabel: (uri: URI) => uri.fsPath }),
		workspaceContextService: stubInterface<IWorkspaceContextService>({
			getWorkspace: () => stubInterface<IWorkspace>({ folders: folders.map(uri => stubInterface<IWorkspaceFolder>({ uri })) }),
		}),
		resourceUsageHistoryService: stubInterface<IResourceUsageHistoryService>({ getHistory }),
	};
	return { ...cardServices, getHistory };
}

const LINE_IDS = ['session-card-name', 'session-card-state', 'session-card-notebook', 'session-card-folder', 'session-card-memory', 'session-card-started'];

/** The visible text of each line in the card, by its test id. */
function lines(card: HTMLElement): Record<string, string> {
	const result: Record<string, string> = {};
	for (const id of LINE_IDS) {
		const element = within(card).queryByTestId(id);
		if (element && !element.hidden) {
			result[id] = element.textContent ?? '';
		}
	}
	return result;
}

function settle(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}

describe('buildSessionCard', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
	});

	afterEach(() => vi.useRealTimers());

	it('shows the interpreter, state, start folder, latest memory and start time', async () => {
		const card = buildSessionCard(fakeSession({ workingDirectory: '/work/b' }), services([{ memory_bytes: 100 * MB }, { memory_bytes: 250 * MB }]), NOW);
		const beforeMemoryLoads = lines(card);
		await settle();

		expect({ beforeMemoryLoads, after: lines(card) }).toEqual({
			beforeMemoryLoads: {
				'session-card-name': 'Python 3.12.4',
				'session-card-state': 'Idle',
				'session-card-folder': '/work/b',
				'session-card-started': 'Started 5 mins ago',
			},
			after: {
				'session-card-name': 'Python 3.12.4',
				'session-card-state': 'Idle',
				'session-card-folder': '/work/b',
				'session-card-memory': 'Memory: 250MB',
				'session-card-started': 'Started 5 mins ago',
			},
		});
	});

	it('shows a notebook session\'s file, and falls back to the first folder when the session has no start folder', async () => {
		const card = buildSessionCard(fakeSession({ notebookUri: URI.file('/work/a/analysis.ipynb') }), services([]), NOW);
		await settle();

		expect(lines(card)).toEqual({
			'session-card-name': 'Python 3.12.4',
			'session-card-state': 'Idle',
			'session-card-notebook': 'analysis.ipynb',
			'session-card-folder': '/work/a',
			'session-card-started': 'Started 5 mins ago',
		});
	});

	it('leaves out memory once the session has exited, and the folder when no folder is open', async () => {
		const cardServices = services([{ memory_bytes: 250 * MB }], []);
		const card = buildSessionCard(fakeSession({ state: RuntimeState.Exited }), cardServices, NOW);
		await settle();

		expect({ lines: lines(card), historyRead: cardServices.getHistory.mock.calls.length }).toEqual({
			lines: {
				'session-card-name': 'Python 3.12.4',
				'session-card-state': 'Exited',
				'session-card-started': 'Started 5 mins ago',
			},
			historyRead: 0,
		});
	});
});
