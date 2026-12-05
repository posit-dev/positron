/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { Extensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPositronNewFolderService } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { isStartupPageEnabled } from '../../../welcomeGettingStarted/browser/startupPage.js';
import { PositronWorkModesStartupEditorContribution } from '../../browser/positronEmptyStates.contribution.js';
import { registerWorkModesStartupEditorDefault, STARTUP_EDITOR_KEY } from '../../browser/startupEditorDefault.js';

const OLD_WELCOME_KEY = 'workbench.welcome.enabled';

describe('work modes startup editor', () => {
	afterEach(() => setWorkModesEnabled(false));

	const defaultOverride = () => Registry.as<IConfigurationRegistry>(Extensions.Configuration)
		.getConfigurationDefaultsOverrides().get(STARTUP_EDITOR_KEY)?.value;

	describe('PositronWorkModesStartupEditorContribution', () => {
		const ctx = createLightTestContainer().build();

		it('leaves the default alone with work modes off', () => {
			ctx.disposables.add(ctx.instantiationService.createInstance(PositronWorkModesStartupEditorContribution));

			expect(defaultOverride()).toBeUndefined();
		});
	});

	describe('registerWorkModesStartupEditorDefault', () => {

		it('does not cache the default, so turning work modes off takes effect at the next launch', () => {
			const register = vi.spyOn(Registry.as<IConfigurationRegistry>(Extensions.Configuration), 'registerDefaultConfigurations');
			registerWorkModesStartupEditorDefault().dispose();

			expect(register.mock.calls[0][0][0].donotCache).toBe(true);
		});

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
		 * at the given default and no user value, and the old key set as given.
		 */
		function startupPageEnabled(oldWelcomeValue: boolean | undefined, startupEditor = 'none'): unknown {
			const configurationService = stubInterface<IConfigurationService>({
				inspect: <T>(key: string) => {
					if (key === STARTUP_EDITOR_KEY) {
						const value: IConfigurationValue<string> = { value: startupEditor, defaultValue: startupEditor };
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

		it('opens with work modes off, the upstream default, and no old key', () => {
			expect(startupPageEnabled(undefined, 'welcomePage')).toBe(true);
		});
	});
});
