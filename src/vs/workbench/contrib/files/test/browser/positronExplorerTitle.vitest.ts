/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isWorkModesEnabled, setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { workModesExplorerMnemonic, workModesExplorerTitle } from '../../browser/positronExplorerTitle.js';

describe('Explorer title with work modes', () => {
	const explorer = { value: 'Explorer', original: 'Explorer' };
	const files = { value: 'Files', original: 'Files' };

	afterEach(() => setWorkModesEnabled(false));

	function read() {
		const title = workModesExplorerTitle(explorer, files);
		return { value: title.value, original: title.original, mnemonic: workModesExplorerMnemonic('&&Explorer', '&&Files') };
	}

	it('keeps the Explorer name when work modes are off', () => {
		expect(isWorkModesEnabled()).toBe(false);
		expect(read()).toEqual({ value: 'Explorer', original: 'Explorer', mnemonic: '&&Explorer' });
	});

	it('calls it Files when work modes are on', () => {
		setWorkModesEnabled(true);
		expect(read()).toEqual({ value: 'Files', original: 'Files', mnemonic: '&&Files' });
	});
});
