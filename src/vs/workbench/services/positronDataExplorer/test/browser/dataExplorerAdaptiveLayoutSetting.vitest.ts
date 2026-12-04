/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Extensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY } from '../../browser/positronDataExplorerSummary.js';

describe('dataExplorer.adaptiveLayout', () => {
	it('is off by default and marked experimental', () => {
		const property = Registry.as<IConfigurationRegistry>(Extensions.Configuration)
			.getConfigurationProperties()[DATA_EXPLORER_ADAPTIVE_LAYOUT_KEY];
		expect({ default: property?.default, experimental: property?.tags?.includes('experimental') })
			.toEqual({ default: false, experimental: true });
	});
});
