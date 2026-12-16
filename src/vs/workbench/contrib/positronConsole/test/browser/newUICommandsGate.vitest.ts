/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { SHOW_NEW_SESSION_FORM_COMMAND_ID, SHOW_SESSION_DETAILS_COMMAND_ID } from '../../../../services/positronNewUI/common/newUISessionList.js';
import { setNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import '../../browser/sessionDetailsCommand.js';
import '../../../languageRuntime/browser/newSessionForm.js';

describe('New UI side bar commands', () => {
	afterEach(() => setNewUIEnabled(false));

	it('do nothing while the New UI is off, even when called with an element', () => {
		setNewUIEnabled(false);
		const get = vi.fn();
		const accessor: ServicesAccessor = { get };
		const anchor = document.createElement('div');

		for (const id of [SHOW_NEW_SESSION_FORM_COMMAND_ID, SHOW_SESSION_DETAILS_COMMAND_ID]) {
			CommandsRegistry.getCommand(id)?.handler(accessor, 'session-or-folder', anchor);
		}

		expect(get).not.toHaveBeenCalled();
	});
});
