/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { SHOW_NEW_SESSION_PICKER_COMMAND_ID } from '../../../../services/positronNewUI/common/newUISessionList.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import '../../../languageRuntime/browser/newSessionPicker.js';

describe('New Session picker command', () => {
	afterEach(() => setNewUIEnabled(false));

	it('does nothing while the New UI is off, even when called with an element', () => {
		setNewUIEnabled(false);
		const get = vi.fn();
		const accessor: ServicesAccessor = { get };
		const anchor = document.createElement('div');

		CommandsRegistry.getCommand(SHOW_NEW_SESSION_PICKER_COMMAND_ID)?.handler(accessor, 'folder', anchor);

		expect(get).not.toHaveBeenCalled();
	});
});
