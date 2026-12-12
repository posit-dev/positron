/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { CommandCenter } from '../../../../../../platform/commandCenter/common/commandCenter.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID } from '../../../../../contrib/languageRuntime/browser/languageRuntimeActions.js';
import { IRuntimeSessionDisplayInfo, IRuntimeSessionService } from '../../../../../services/runtimeSession/common/runtimeSessionService.js';
import { NavigateBackwardsAction, NavigateForwardAction } from '../../../editor/editorActions.js';
import { positronCreateTitleBarControls, TitleBarNavigation, TitleBarSessionPicker } from '../../positronNewUITitleBar.js';

describe('New UI title bar controls', () => {
	beforeAll(() => {
		CommandCenter.addCommandInfo({ id: NavigateBackwardsAction.ID, title: 'Go Back' });
		CommandCenter.addCommandInfo({ id: NavigateForwardAction.ID, title: 'Go Forward' });
		CommandCenter.addCommandInfo({ id: LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID, title: 'Start New Console Session' });
	});

	const executeCommand = vi.fn();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(ICommandService, { executeCommand })
		.stub(IRuntimeSessionService, {
			foregroundSessionDisplayInfo: undefined,
			activeSessions: [],
			onDidChangeForegroundSessionDisplayInfo: new Emitter<IRuntimeSessionDisplayInfo | undefined>().event,
		})
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	beforeEach(() => executeCommand.mockClear());

	it('the title bar has Back and Forward', () => {
		rtl.render(<TitleBarNavigation />);

		expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Go Back', 'Go Forward']);
	});

	it('the title bar picker runs the session command', async () => {
		const user = userEvent.setup();
		rtl.render(<TitleBarSessionPicker />);

		await user.click(screen.getByRole('button', { name: 'Start New Console Session' }));

		expect(executeCommand.mock.calls.map(call => call[0])).toEqual([LANGUAGE_RUNTIME_START_NEW_CONSOLE_SESSION_ID]);
	});

	it('setting off: nothing is added to the title bar', () => {
		const left = document.createElement('div');
		const right = document.createElement('div');

		const controls = positronCreateTitleBarControls(left, right, false, false);

		expect({ none: controls === Disposable.None, left: left.childElementCount, right: right.childElementCount }).toEqual({ none: true, left: 0, right: 0 });
	});

	it('a floating window gets no controls', () => {
		const left = document.createElement('div');
		const right = document.createElement('div');

		const controls = positronCreateTitleBarControls(left, right, true, true);

		expect({ none: controls === Disposable.None, left: left.childElementCount, right: right.childElementCount }).toEqual({ none: true, left: 0, right: 0 });
	});
});
