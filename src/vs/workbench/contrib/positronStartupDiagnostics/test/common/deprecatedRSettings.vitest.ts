/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { deprecatedRSettingWins } from '../../common/deprecatedRSettings.js';

const unset: IConfigurationValue<unknown> = {};

describe('deprecatedRSettingWins', () => {
	test('the r.* value wins when neither key is set', () => {
		expect(deprecatedRSettingWins(unset, unset)).toBe(false);
	});

	test('the deprecated value wins when only it is set', () => {
		expect(deprecatedRSettingWins(unset, { userValue: '/opt/R/4.4.2/bin/R' })).toBe(true);
	});

	test('the r.* value wins at the same level', () => {
		expect(deprecatedRSettingWins({ userValue: '/opt/R/4.6.1/bin/R' }, { userValue: '/opt/R/4.4.2/bin/R' })).toBe(false);
	});

	test('a deprecated value at a more specific level wins over an r.* user value', () => {
		expect(deprecatedRSettingWins({ userValue: '/opt/R/4.6.1/bin/R' }, { workspaceValue: '/opt/R/4.4.2/bin/R' })).toBe(true);
		expect(deprecatedRSettingWins({ workspaceValue: '/opt/R/4.6.1/bin/R' }, { workspaceFolderValue: '/opt/R/4.4.2/bin/R' })).toBe(true);
	});

	test('an enforced value wins, with an enforced r.* value first', () => {
		expect(deprecatedRSettingWins({ workspaceValue: '/opt/R/4.6.1/bin/R' }, { policyValue: '/opt/R/4.4.2/bin/R' })).toBe(true);
		expect(deprecatedRSettingWins({ policyValue: '/opt/R/4.6.1/bin/R' }, { policyValue: '/opt/R/4.4.2/bin/R' })).toBe(false);
	});
});
