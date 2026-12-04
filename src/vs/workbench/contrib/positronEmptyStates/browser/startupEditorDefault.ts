/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Extensions, IConfigurationDefaults, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

/** The setting that picks what opens at startup. */
export const STARTUP_EDITOR_KEY = 'workbench.startupEditor';

/**
 * Changes the default of `workbench.startupEditor` to `none`, so the Welcome
 * tab does not cover the work mode empty states at startup. A user or
 * workspace value still wins. Disposing the result puts the default back.
 */
export function registerWorkModesStartupEditorDefault(): IDisposable {
	const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
	const defaults: IConfigurationDefaults[] = [{ overrides: { [STARTUP_EDITOR_KEY]: 'none' } }];
	registry.registerDefaultConfigurations(defaults);
	return toDisposable(() => registry.deregisterDefaultConfigurations(defaults));
}
