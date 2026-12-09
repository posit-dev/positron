/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ConfigurationScope, IConfigurationRegistry, Extensions as ConfigurationExtensions } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { workbenchConfigurationNodeBase } from '../../../common/configuration.js';

/**
 * The setting that turns on the New UI. Read once at startup, so a change
 * applies after a reload.
 */
export const NEW_UI_ENABLED_KEY = 'workbench.experimental.newUI';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		[NEW_UI_ENABLED_KEY]: {
			type: 'boolean',
			default: false,
			// APPLICATION scope: on Positron Web, workspace settings load after
			// the layout reads its values.
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			// Hidden from the Settings editor. It still works from settings.json.
			included: false,
			description: localize('positron.newUI.enabled', "Use the experimental New UI, which rearranges the workbench layout. Applies after a reload."),
		}
	}
});
