/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { OpenExtensionsPageAction } from '../../browser/extensionsPage.js';

describe('OpenExtensionsPageAction', () => {
	it('is in the Command Palette only while work modes are on', () => {
		const { desc } = new OpenExtensionsPageAction();

		expect({ id: desc.id, f1: desc.f1, precondition: desc.precondition?.serialize() }).toMatchInlineSnapshot(`
			{
			  "f1": true,
			  "id": "positron.extensions.openPage",
			  "precondition": "positronWorkModes.enabled",
			}
		`);
	});
});
