/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationValue } from '../../../../platform/configuration/common/configuration.js';

/**
 * Whether the R extension reads a deprecated `positron.r.*` setting rather than
 * its `r.*` setting. This follows `chooseRConfigSource` in
 * extensions/positron-r/src/r-config-source.ts: an enforced value comes first,
 * then, at each level from the most specific to the least, the `r.*` value
 * comes before the deprecated one.
 */
export function deprecatedRSettingWins(current: IConfigurationValue<unknown>, deprecated: IConfigurationValue<unknown>): boolean {
	if (current.policyValue !== undefined) {
		return false;
	}
	if (deprecated.policyValue !== undefined) {
		return true;
	}
	for (const level of ['workspaceFolderValue', 'workspaceValue', 'userValue'] as const) {
		if (current[level] !== undefined) {
			return false;
		}
		if (deprecated[level] !== undefined) {
			return true;
		}
	}
	return false;
}
