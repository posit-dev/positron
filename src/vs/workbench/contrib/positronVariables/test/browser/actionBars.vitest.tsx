/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPositronMemoryUsageService } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { IRuntimeRestoreProgress } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IPositronVariablesService } from '../../../../services/positronVariables/common/interfaces/positronVariablesService.js';
import { TestPositronVariablesInstance } from '../../../../services/positronVariables/test/common/testPositronVariablesInstance.js';
import { PositronVariablesContextProvider } from '../../browser/positronVariablesContext.js';
import { ActionBars } from '../../browser/components/actionBars.js';

describe('ActionBars', () => {
	const createSession = (restoreProgress?: IRuntimeRestoreProgress, restore?: ILanguageRuntimeSession['restore']) =>
		stubInterface<ILanguageRuntimeSession>({
			sessionId: 'r',
			restore,
			restoreProgress,
			onDidChangeRestoreProgress: Event.None,
		});
	const instance = new TestPositronVariablesInstance(createSession());
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IPositronMemoryUsageService, {
			enabled: false,
			currentSnapshot: undefined,
			onDidUpdateMemoryUsage: Event.None,
			onDidChangeEnabled: Event.None,
		})
		.stub(IPositronVariablesService, {
			positronVariablesInstances: [instance],
			activePositronVariablesInstance: instance,
			onDidStartPositronVariablesInstance: Event.None,
			onDidStopPositronVariablesInstance: Event.None,
			onDidChangeActivePositronVariablesInstance: Event.None,
		})
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	afterAll(() => instance.dispose());

	it('loads the saved objects of a session that replaces the active one', async () => {
		// The action bar needs a width and a canvas to lay out its buttons.
		vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
			stubInterface<CanvasRenderingContext2D & GPUCanvasContext>({ font: '' }));
		rtl.render(
			<PositronVariablesContextProvider reactComponentContainer={stubInterface<IReactComponentContainer>()}>
				<ActionBars />
			</PositronVariablesContextProvider>
		);
		expect(screen.getByRole('button', { name: 'Import Data' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Load All Now' })).not.toBeInTheDocument();

		const restore = vi.fn();
		act(() => instance.setRuntimeSession(createSession(
			stubInterface<IRuntimeRestoreProgress>({ state: 'paused' }), restore)));
		await userEvent.click(screen.getByRole('button', { name: 'Load All Now' }));

		expect(restore).toHaveBeenCalledWith('load');
	});
});
