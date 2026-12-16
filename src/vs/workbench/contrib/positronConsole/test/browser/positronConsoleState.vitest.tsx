/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { CONSOLE_TABS_ENABLED_SETTING_ID, IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { TestPositronConsoleInstance, TestPositronConsoleService } from '../../../../services/positronConsole/test/browser/testPositronConsoleService.js';
import { IRuntimeSessionMetadata } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { PositronConsoleContextProvider, usePositronConsoleContext } from '../../browser/positronConsoleContext.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';

/**
 * Shows whether the console state says the tab list is visible.
 */
const TabListVisibleProbe = () => {
	const { consoleTabListVisible } = usePositronConsoleContext();
	return <output>{consoleTabListVisible ? 'visible' : 'hidden'}</output>;
};

describe('usePositronConsoleState consoleTabListVisible', () => {
	const ctx = createTestContainer().withReactServices().build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	function addConsoles(count: number): void {
		const consoleService = ctx.get(IPositronConsoleService) as TestPositronConsoleService;
		for (let i = 0; i < count; i++) {
			const sessionMetadata: IRuntimeSessionMetadata = {
				sessionId: `session-${i}`,
				sessionMode: LanguageRuntimeSessionMode.Console,
				notebookUri: undefined,
				createdTimestamp: i,
				startReason: 'test',
				owner: 'user',
			};
			consoleService.addTestConsoleInstance(new TestPositronConsoleInstance(
				`session-${i}`,
				'Python',
				sessionMetadata,
				stubInterface<ILanguageRuntimeMetadata>({ languageId: 'python' })
			));
		}
	}

	it.each([
		{ tabsEnabled: true, consoles: 1, expected: 'hidden' },
		{ tabsEnabled: true, consoles: 2, expected: 'visible' },
		{ tabsEnabled: false, consoles: 1, expected: 'hidden' },
		{ tabsEnabled: false, consoles: 2, expected: 'hidden' },
	])('is $expected with tabs enabled $tabsEnabled and $consoles console(s)', async ({ tabsEnabled, consoles, expected }) => {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(CONSOLE_TABS_ENABLED_SETTING_ID, tabsEnabled);
		addConsoles(consoles);

		rtl.render(
			<PositronConsoleContextProvider>
				<TabListVisibleProbe />
			</PositronConsoleContextProvider>
		);

		expect(screen.getByRole('status')).toHaveTextContent(expected);
	});
	it('is hidden with the New UI on, because the side bar lists the sessions', async () => {
		setNewUIEnabled(true);
		try {
			const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
			await configurationService.setUserConfiguration(CONSOLE_TABS_ENABLED_SETTING_ID, true);
			addConsoles(2);

			rtl.render(
				<PositronConsoleContextProvider>
					<TabListVisibleProbe />
				</PositronConsoleContextProvider>
			);

			expect(screen.getByRole('status')).toHaveTextContent('hidden');
		} finally {
			setNewUIEnabled(false);
		}
	});
});
