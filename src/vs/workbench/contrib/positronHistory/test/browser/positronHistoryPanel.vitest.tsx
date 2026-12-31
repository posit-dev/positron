/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { fireEvent, screen } from '@testing-library/react';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { Event } from '../../../../../base/common/event.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { FontInfo } from '../../../../../editor/common/config/fontInfo.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createWheelEvent } from '../../../../../test/vitest/vitestUtils.js';
import { IExecutionHistoryService } from '../../../../services/positronHistory/common/executionHistoryService.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeStartupService } from '../../../../services/runtimeStartup/common/runtimeStartupService.js';
import { PositronHistoryPanel } from '../../browser/components/positronHistoryPanel.js';

describe('PositronHistoryPanel', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(ILanguageService, { getLanguageName: (id: string) => id === 'sas' ? 'SAS' : null })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	beforeEach(() => {
		// jsdom has no IntersectionObserver; the panel only uses it to redraw when it becomes visible.
		vi.stubGlobal('IntersectionObserver', class {
			observe() { }
			unobserve() { }
			disconnect() { }
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function renderPanel(availableLanguages: string[] = []) {
		rtl.render(
			<PositronHistoryPanel
				executionHistoryService={stubInterface<IExecutionHistoryService>({
					getInputEntries: () => [],
					getAvailableLanguages: () => availableLanguages,
				})}
				fontInfo={stubInterface<FontInfo>({ lineHeight: 18 })}
				instantiationService={stubInterface<IInstantiationService>({})}
				positronModalDialogsService={stubInterface<IPositronModalDialogsService>({})}
				reactComponentContainer={stubInterface<IReactComponentContainer>({
					width: 400,
					height: 300,
					onSizeChanged: Event.None,
				})}
				runtimeSessionService={stubInterface<IRuntimeSessionService>({
					activeSessions: [],
					foregroundSession: undefined,
					onDidChangeForegroundSession: Event.None,
					onWillStartSession: Event.None,
				})}
				runtimeStartupService={stubInterface<IRuntimeStartupService>({
					getRestoredSessions: () => Promise.resolve([]),
				})}
			/>
		);
	}

	it.each([
		['sas', 'SAS'],
		// No extension contributes this language, so its ID is capitalized.
		['fortran', 'Fortran'],
	])('shows the language %s as %s', async (languageId, displayName) => {
		renderPanel([languageId]);

		// The action bar re-renders while it settles, so query again on each try.
		await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Filter history by language' }))
			.toHaveTextContent(displayName));
	});

	it('keeps wheel events from reaching the workbench, except ctrl + wheel', () => {
		renderPanel();
		const element = screen.getByTestId('history-list-container');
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
