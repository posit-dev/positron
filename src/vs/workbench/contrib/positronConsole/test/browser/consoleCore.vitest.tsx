/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeService, RuntimeStartupPhase } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronConsoleInstance } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { ConsoleCore } from '../../browser/components/consoleCore.js';

/**
 * The consoles the mocked console context reports, and how many times a console instance has
 * mounted.
 */
const consoleContext = vi.hoisted(() => ({ positronConsoleInstances: [] as IPositronConsoleInstance[], consoleInstanceMounts: 0 }));

/**
 * Mock the console context, whose real provider needs the console service.
 */
vi.mock('../../browser/positronConsoleContext.js', () => ({
	usePositronConsoleContext: () => ({
		positronConsoleInstances: consoleContext.positronConsoleInstances,
		consoleTabListVisible: consoleContext.positronConsoleInstances.length > 1,
		activePositronConsoleInstance: consoleContext.positronConsoleInstances[0],
	}),
}));

/**
 * Mock the console's parts. These tests observe only when console instances mount and how wide
 * the tab list is.
 */
vi.mock('../../browser/components/actionBar.js', () => ({ ActionBar: () => null }));
vi.mock('../../browser/components/consoleTabList.js', () => ({
	ConsoleTabList: ({ width }: { width: number }) => <div data-testid='console-tab-list' style={{ width }} />,
}));
vi.mock('../../browser/components/consoleInstance.js', async () => {
	const { useEffect } = await import('react');
	return {
		ConsoleInstance: () => {
			useEffect(() => {
				consoleContext.consoleInstanceMounts++;
			}, []);
			return null;
		},
	};
});

describe('ConsoleCore', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(ILanguageRuntimeService, {
			startupPhase: RuntimeStartupPhase.Complete,
			onDidChangeRuntimeStartupPhase: Event.None,
		})
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	const reactComponentContainer = stubInterface<IReactComponentContainer>({});

	beforeEach(() => {
		consoleContext.consoleInstanceMounts = 0;
	});

	/**
	 * Renders ConsoleCore with the consoles in the mocked console context.
	 */
	function renderConsoleCore(width = 600) {
		return rtl.render(<ConsoleCore height={400} reactComponentContainer={reactComponentContainer} width={width} />);
	}

	/**
	 * Drags the splitter between the console and the tab list from one x position to another.
	 */
	async function dragSplitter(fromX: number, toX: number) {
		const sash = screen.getByTestId('vertical-splitter-sash');
		// jsdom has no pointer capture, and the splitter ends a drag only on lostpointercapture,
		// which user-event cannot send. So the capture is stubbed and the end event fired directly.
		sash.setPointerCapture = () => { };
		await userEvent.setup().pointer({ keys: '[MouseLeft>]', target: sash, coords: { clientX: fromX } });
		fireEvent.lostPointerCapture(sash, { clientX: toX });
	}

	it('keeps the first console mounted when a second console appears and the tab list shows', () => {
		const first = stubInterface<IPositronConsoleInstance>({ sessionId: 'r' });
		consoleContext.positronConsoleInstances = [first];
		const { rerender } = renderConsoleCore();
		const mountsWithOneConsole = consoleContext.consoleInstanceMounts;

		consoleContext.positronConsoleInstances = [first, stubInterface<IPositronConsoleInstance>({ sessionId: 'python' })];
		rerender(<ConsoleCore height={400} reactComponentContainer={reactComponentContainer} width={600} />);

		// One more mount, for the second console. The first console stays mounted.
		expect({ mountsWithOneConsole, mountsWithTwoConsoles: consoleContext.consoleInstanceMounts })
			.toEqual({ mountsWithOneConsole: 1, mountsWithTwoConsoles: 2 });
	});

	it('restores the tab list width the user chose when the console is created again', async () => {
		consoleContext.positronConsoleInstances = [
			stubInterface<IPositronConsoleInstance>({ sessionId: 'r' }),
			stubInterface<IPositronConsoleInstance>({ sessionId: 'python' }),
		];
		const { unmount } = renderConsoleCore();

		// Drag the splitter 40px to the right, narrowing the 120px tab list to 80px.
		await dragSplitter(480, 520);
		unmount();
		renderConsoleCore();

		expect(screen.getByTestId('console-tab-list')).toHaveStyle({ width: '80px' });
	});

	it('shrinks a restored tab list width that would leave the console under its minimum width', async () => {
		consoleContext.positronConsoleInstances = [
			stubInterface<IPositronConsoleInstance>({ sessionId: 'r' }),
			stubInterface<IPositronConsoleInstance>({ sessionId: 'python' }),
		];
		const { unmount } = renderConsoleCore();

		// Drag the splitter 280px to the left, widening the 120px tab list to 400px.
		await dragSplitter(480, 200);
		unmount();

		// At 300px, a 400px tab list doesn't fit. The console keeps its 120px minimum.
		renderConsoleCore(300);

		expect(screen.getByTestId('console-tab-list')).toHaveStyle({ width: '180px' });
	});
});
