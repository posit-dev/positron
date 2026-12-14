/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { fireEvent, screen } from '@testing-library/react';
import { Event } from '../../../../../base/common/event.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createWheelEvent } from '../../../../../test/vitest/vitestUtils.js';
import { ILanguageRuntimeSession, RESUME_SESSION_COMMAND_ID } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import userEvent from '@testing-library/user-event';
import { IPositronVariablesService } from '../../../../services/positronVariables/common/interfaces/positronVariablesService.js';
import { TestPositronVariablesInstance } from '../../../../services/positronVariables/test/common/testPositronVariablesInstance.js';
import { PositronVariablesContextProvider } from '../../browser/positronVariablesContext.js';
import { VariablesInstance } from '../../browser/components/variablesInstance.js';
import { IRuntimeSuspendStoreService, IRuntimeSuspendedSessionInfo } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';

describe('VariablesInstance', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IPositronVariablesService, {
			positronVariablesInstances: [],
			activePositronVariablesInstance: undefined,
			onDidStartPositronVariablesInstance: Event.None,
			onDidStopPositronVariablesInstance: Event.None,
			onDidChangeActivePositronVariablesInstance: Event.None,
		})
		.stub(IRuntimeSuspendStoreService, {
			onDidChangeStore: Event.None,
			listSuspendedSessions: async () => [
				stubInterface<IRuntimeSuspendedSessionInfo>({ sessionId: 'r', objectCount: 5, diskBytes: 409 * 1024 * 1024 }),
			],
		})
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	/**
	 * Renders one instance per session, stacked the way VariablesCore does, with only one active.
	 * @param sessionIds The session of each instance.
	 * @param activeSessionId The session whose instance is active.
	 */
	function renderInstances(sessionIds: string[], activeSessionId: string, state = RuntimeState.Idle, session: Partial<ILanguageRuntimeSession> = {}) {
		const reactComponentContainer = stubInterface<IReactComponentContainer>({
			onSaveScrollPosition: Event.None,
			onRestoreScrollPosition: Event.None,
		});
		const instances = sessionIds.map(sessionId => ctx.disposables.add(new TestPositronVariablesInstance(
			stubInterface<ILanguageRuntimeSession>({
				sessionId,
				getRuntimeState: () => state,
				onDidChangeRuntimeState: Event.None,
				restoreProgress: undefined,
				onDidChangeRestoreProgress: undefined,
				...session,
			}))));
		rtl.render(
			<PositronVariablesContextProvider reactComponentContainer={reactComponentContainer}>
				{instances.map(instance =>
					<VariablesInstance
						key={instance.session.sessionId}
						active={instance.session.sessionId === activeSessionId}
						height={200}
						positronVariablesInstance={instance}
						reactComponentContainer={reactComponentContainer}
						width={400}
					/>
				)}
			</PositronVariablesContextProvider>
		);
	}

	it('keeps wheel events from reaching the workbench, except ctrl + wheel', () => {
		renderInstances(['python'], 'python');
		const element = screen.getByTestId('variables-python');
		const ancestorListener = vi.fn();
		document.body.addEventListener('wheel', ancestorListener);
		try {
			fireEvent(element, createWheelEvent({ deltaY: 100 }));
			fireEvent(element, createWheelEvent({ deltaY: 100, ctrlKey: true }));
		} finally {
			document.body.removeEventListener('wheel', ancestorListener);
		}

		expect(ancestorListener.mock.calls.map(([e]) => (e as WheelEvent).ctrlKey)).toEqual([true]);
	});

	it('takes inactive instances out of the accessibility tree and tab order', () => {
		renderInstances(['python', 'r'], 'r');

		expect(screen.getByTestId('variables-python')).toHaveAttribute('inert');
		expect(screen.getByTestId('variables-r')).not.toHaveAttribute('inert');
	});

	it('offers to resume a suspended session', async () => {
		const executeCommand = vi.spyOn(ctx.instantiationService.get(ICommandService), 'executeCommand').mockResolvedValue(undefined);
		renderInstances(['r'], 'r', RuntimeState.Suspended);

		await userEvent.setup().click(screen.getByRole('button', { name: 'Resume' }));

		expect(executeCommand).toHaveBeenCalledWith(RESUME_SESSION_COMMAND_ID, 'r');
	});

	it('describes the saved objects instead of loading while suspended', async () => {
		renderInstances(['r'], 'r', RuntimeState.Suspended);

		expect(await screen.findByText('5 suspended objects (409MB)')).toBeInTheDocument();
		expect(screen.queryByText('...')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'View documentation for the Variables pane' })).not.toBeInTheDocument();
	});

	it('offers to discard objects that failed to restore', async () => {
		const restore = vi.fn(async () => { });
		renderInstances(['r'], 'r', RuntimeState.Idle, {
			restore,
			restoreProgress: { state: 'complete', total_bytes: 30, loaded_bytes: 10, total_objects: 3, loaded_objects: 1, failed_objects: 2 },
		});

		expect(screen.getByText('2 objects could not be restored. Their saved data is kept until you discard them.')).toBeInTheDocument();
		await userEvent.setup().click(screen.getByRole('button', { name: 'Discard' }));

		expect(restore).toHaveBeenCalledWith('discard');
	});
});
