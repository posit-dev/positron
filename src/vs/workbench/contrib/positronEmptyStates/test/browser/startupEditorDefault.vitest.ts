/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { Extensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPositronNewFolderService } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { isStartupPageEnabled } from '../../../welcomeGettingStarted/browser/startupPage.js';
import { registerWorkModesStartupEditorDefault, STARTUP_EDITOR_KEY } from '../../browser/startupEditorDefault.js';

const OLD_WELCOME_KEY = 'workbench.welcome.enabled';

describe('work modes startup editor', () => {
	afterEach(() => setWorkModesEnabled(false));

	describe('registerWorkModesStartupEditorDefault', () => {
		const defaultOverride = () => Registry.as<IConfigurationRegistry>(Extensions.Configuration)
			.getConfigurationDefaultsOverrides().get(STARTUP_EDITOR_KEY)?.value;

		it('makes the default none, and puts it back on dispose', () => {
			const registration = registerWorkModesStartupEditorDefault();
			expect(defaultOverride()).toBe('none');

			registration.dispose();
			expect(defaultOverride()).toBeUndefined();
		});
	});

	describe('isStartupPageEnabled', () => {
		/**
		 * Checks whether the startup page opens, with `workbench.startupEditor`
		 * at the work modes default of `none` and no user value, and the old
		 * key set as given.
		 */
		function startupPageEnabled(oldWelcomeValue: boolean | undefined): unknown {
			const configurationService = stubInterface<IConfigurationService>({
				inspect: <T>(key: string) => {
					if (key === STARTUP_EDITOR_KEY) {
						const value: IConfigurationValue<string> = { value: 'none', defaultValue: 'none' };
						return value as IConfigurationValue<T>;
					}
					if (key === OLD_WELCOME_KEY) {
						const value: IConfigurationValue<boolean | undefined> = { value: oldWelcomeValue, userValue: oldWelcomeValue };
						return value as IConfigurationValue<T>;
					}
					throw new Error(`Unexpected key ${key}`);
				},
			});
			return isStartupPageEnabled(
				configurationService,
				stubInterface<IWorkspaceContextService>({ getWorkbenchState: () => WorkbenchState.EMPTY }),
				stubInterface<IWorkbenchEnvironmentService>({ skipWelcome: false }),
				stubInterface<IPositronNewFolderService>({ isCurrentWindowNewFolder: () => false }),
			);
		}

		it('does not open with work modes on and no setting', () => {
			setWorkModesEnabled(true);
			expect(startupPageEnabled(undefined)).toBe(false);
		});

		it('skips the old welcome key with work modes on', () => {
			setWorkModesEnabled(true);
			expect(startupPageEnabled(true)).toBe(false);
		});

		it('still reads the old welcome key with work modes off', () => {
			expect(startupPageEnabled(true)).toBe(true);
		});
	});
});
