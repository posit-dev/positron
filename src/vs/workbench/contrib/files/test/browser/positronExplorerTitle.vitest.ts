/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isNewUIEnabled, setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { newUIExplorerMnemonic, newUIExplorerTitle } from '../../browser/positronExplorerTitle.js';

describe('Explorer title with the New UI', () => {
	const explorer = { value: 'Explorer', original: 'Explorer' };
	const files = { value: 'Files', original: 'Files' };

	afterEach(() => setNewUIEnabled(false));

	function read() {
		const title = newUIExplorerTitle(explorer, files);
		return { value: title.value, original: title.original, mnemonic: newUIExplorerMnemonic('&&Explorer', '&&Files') };
	}

	it('keeps the Explorer name when the New UI is off', () => {
		expect(isNewUIEnabled()).toBe(false);
		expect(read()).toEqual({ value: 'Explorer', original: 'Explorer', mnemonic: '&&Explorer' });
	});

	it('calls it Files when the New UI is on', () => {
		setNewUIEnabled(true);
		expect(read()).toEqual({ value: 'Files', original: 'Files', mnemonic: '&&Files' });
	});
});
