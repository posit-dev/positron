/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, fireEvent, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createWheelEvent } from '../../../../../test/vitest/vitestUtils.js';
import { ILanguageRuntimeSession, RESUME_SESSION_COMMAND_ID } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IPositronVariablesService } from '../../../../services/positronVariables/common/interfaces/positronVariablesService.js';
import { IVariableItem } from '../../../../services/positronVariables/common/interfaces/variableItem.js';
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
	 * @returns The instances, in the order of `sessionIds`.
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
				restore: undefined,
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
		return instances;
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

	it('follows the instance to a new session object', () => {
		const [instance] = renderInstances(['r'], 'r', RuntimeState.Suspended);

		act(() => instance.setRuntimeSession(stubInterface<ILanguageRuntimeSession>({
			sessionId: 'r',
			getRuntimeState: () => RuntimeState.Idle,
			onDidChangeRuntimeState: Event.None,
			restore: undefined,
			restoreProgress: undefined,
			onDidChangeRestoreProgress: undefined,
		})));

		expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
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

	it('draws the list focus ring only while no variable is selected', async () => {
		const user = userEvent.setup();
		const [instance] = renderInstances(['r'], 'r');
		act(() => instance.setEntries([stubInterface<IVariableItem>({
			id: 'x',
			path: ['x'],
			hasChildren: false,
			hasViewer: false,
			indentLevel: 0,
			displayName: 'x',
			displayValue: '1',
			displayType: 'dbl',
			kind: 'number',
			size: 0,
			expanded: false,
			updatedTime: 0,
			isRecent: observableValue('isRecent', false),
			isViewLoading: observableValue('isViewLoading', false),
			loadState: undefined,
		})]));
		const element = screen.getByTestId('variables-r');
		const before = element.classList.contains('positron-focus-ring-no-item');

		// The first arrow key press selects the first variable
		element.focus();
		await user.keyboard('{ArrowDown}');

		expect({ before, after: element.classList.contains('positron-focus-ring-no-item') }).toEqual({ before: true, after: false });
	});
});
