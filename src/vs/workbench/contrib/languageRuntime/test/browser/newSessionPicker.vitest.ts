/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionService, RuntimeStartMode, SessionStartReasonId } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { showNewSessionPicker } from '../../browser/newSessionPicker.js';

// The real picker needs the runtime services and a quick input; these tests
// only need what it returns.
const { selectNewLanguageRuntime } = vi.hoisted(() => ({ selectNewLanguageRuntime: vi.fn() }));
vi.mock('../../browser/languageRuntimeActions.js', () => ({ selectNewLanguageRuntime }));

const PYTHON = stubInterface<ILanguageRuntimeMetadata>({ runtimeId: 'python-1', runtimeName: 'Python 3.12' });
const FOLDER_A = URI.file('/work/a');
const FOLDER_B = URI.file('/work/b');

describe('New Session picker', () => {
	let folders: URI[];
	let order: string[];
	const startNewRuntimeSession = vi.fn(async (..._args: unknown[]) => {
		order.push('start');
		return 'new-session';
	});
	const executeCommand = vi.fn(async (_id: string) => undefined);
	const notifyError = vi.fn();
	const withQuickInputAnchor = vi.fn(async <T>(_anchor: unknown, _position: unknown, operation: () => Promise<T>) => {
		order.push('anchor on');
		const result = await operation();
		order.push('anchor off');
		return result;
	});

	const ctx = createLightTestContainer()
		.stub(IQuickInputService, stubInterface<IQuickInputService>({ withQuickInputAnchor: withQuickInputAnchor as IQuickInputService['withQuickInputAnchor'] }))
		.stub(IWorkspaceContextService, stubInterface<IWorkspaceContextService>({
			getWorkspace: () => stubInterface<IWorkspace>({ folders: folders.map((uri, index) => stubInterface<IWorkspaceFolder>({ uri, name: uri.path, index })) }),
		}))
		.stub(IRuntimeSessionService, stubInterface<IRuntimeSessionService>({ startNewRuntimeSession }))
		.stub(ICommandService, stubInterface<ICommandService>({ executeCommand }))
		.stub(INotificationService, stubInterface<INotificationService>({ error: notifyError }))
		.build();

	const anchor = document.createElement('div');

	beforeEach(() => {
		folders = [FOLDER_A, FOLDER_B];
		order = [];
		selectNewLanguageRuntime.mockImplementation(async () => {
			order.push('pick');
			return PYTHON;
		});
	});

	function run(folderKey: string | undefined) {
		return ctx.instantiationService.invokeFunction(accessor => showNewSessionPicker(accessor, folderKey, anchor));
	}

	it('opens the picker next to the row, with no title and a search placeholder, then starts a console in the row\'s folder and focuses the Console', async () => {
		await run(FOLDER_B.toString());

		expect({
			anchor: withQuickInputAnchor.mock.calls.map(call => [call[0] === anchor, call[1]]),
			pickerOptions: selectNewLanguageRuntime.mock.calls.map(call => call[1]),
			start: startNewRuntimeSession.mock.calls,
			commands: executeCommand.mock.calls,
		}).toEqual({
			anchor: [[true, 'below']],
			pickerOptions: [{ title: '', placeholder: 'Search interpreters' }],
			start: [[
				'python-1', 'Python 3.12', LanguageRuntimeSessionMode.Console, undefined,
				{ id: SessionStartReasonId.UserSelectedRuntime }, RuntimeStartMode.Starting, true,
				{ userSelected: true, owner: 'user', workingDirectory: '/work/b', requireNewSession: true },
			]],
			commands: [['workbench.panel.positronConsole.focus']],
		});
	});

	it('starts the session after the picker closes, so a slow start does not hold up the next picker', async () => {
		await run(FOLDER_A.toString());

		expect(order).toEqual(['anchor on', 'pick', 'anchor off', 'start']);
	});

	it('starts nothing when the picker is cancelled', async () => {
		selectNewLanguageRuntime.mockImplementation(async () => undefined);

		await run(FOLDER_A.toString());

		expect({ start: startNewRuntimeSession.mock.calls.length, commands: executeCommand.mock.calls.length }).toEqual({ start: 0, commands: 0 });
	});

	it('starts with no working directory, so in the first folder, when the row\'s folder closed while the picker was open or no folder is open', async () => {
		selectNewLanguageRuntime.mockImplementation(async () => {
			folders = [FOLDER_A];
			return PYTHON;
		});
		await run(FOLDER_B.toString());
		await run('');

		expect(startNewRuntimeSession.mock.calls.map(call => (call[7] as { workingDirectory?: string }).workingDirectory)).toEqual([undefined, undefined]);
	});

	it('a failed start shows the error and does not focus the Console', async () => {
		startNewRuntimeSession.mockRejectedValueOnce(new Error('Could not start a new Python session because the workspace is not trusted.'));

		await run(FOLDER_A.toString());

		expect({ errors: notifyError.mock.calls, commands: executeCommand.mock.calls.length }).toEqual({
			errors: [['The session did not start: Could not start a new Python session because the workspace is not trusted.']],
			commands: 0,
		});
	});
});
