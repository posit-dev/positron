/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILocalizedString } from '../../../../../nls.js';
import { MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import '../../browser/workModes.contribution.js';

function text(value: string | ILocalizedString | undefined): string | undefined {
	return typeof value === 'string' ? value : value?.value;
}

describe('work modes command names', () => {
	it('shows each mode command as "category: title" in the palette', () => {
		const names = [...MenuRegistry.getCommands().values()]
			.filter(command => command.id.startsWith('positron.workModes.'))
			.map(command => `${text(command.category)}: ${text(command.title)}`)
			.sort();
		expect(names).toEqual([
			'Mode: Chat with Agent',
			'Mode: Create App',
			'Mode: Explore Data',
			'Mode: Review Changes',
			'Mode: Switch To...',
		]);
	});
});
