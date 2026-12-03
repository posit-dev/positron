/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { fireEvent, screen } from '@testing-library/react';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createWheelEvent } from '../../../../../test/vitest/vitestUtils.js';
import { ILanguageRuntimeSession, IRuntimeSessionMetadata } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { SessionsCore } from '../../browser/components/sessionsCore.js';

// The action bars and session rows need many services and are not under test here.
vi.mock('../../browser/components/actionBars.js', () => ({ ActionBars: () => null }));
vi.mock('../../browser/components/runtimeSession.js', () => ({ RuntimeSession: () => null }));
vi.mock('../../browser/positronRuntimeSessionsContext.js', () => ({
	usePositronRuntimeSessionsContext: () => ({
		positronSessions: new Map([['python-1', stubInterface<ILanguageRuntimeSession>({
			sessionId: 'python-1',
			metadata: stubInterface<IRuntimeSessionMetadata>({ createdTimestamp: 0 }),
		})]]),
	}),
}));

describe('SessionsCore', () => {
	const rtl = setupRTLRenderer();

	it('keeps wheel events from reaching the workbench, except ctrl + wheel', () => {
		rtl.render(<SessionsCore height={300} reactComponentContainer={stubInterface<IReactComponentContainer>({})} width={400} />);
		const element = screen.getByTestId('sessions-container');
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
});
