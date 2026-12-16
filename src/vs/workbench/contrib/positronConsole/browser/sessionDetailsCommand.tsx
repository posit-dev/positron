/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { PositronModalReactRenderer } from '../../../../base/browser/positronModalReactRenderer.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { SHOW_SESSION_DETAILS_COMMAND_ID } from '../../../services/positronNewUI/common/newUISessionList.js';
import { isNewUIEnabled } from '../../../services/positronNewUI/common/newUIStartup.js';
import { IRuntimeSessionService } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { ConsoleInstanceInfoModalPopup } from './components/consoleInstanceInfoButton.js';

/**
 * Opens the details card of a session, pointing at an element. The New UI
 * side bar runs it from a session row. Does nothing if the session is gone.
 */
CommandsRegistry.registerCommand(SHOW_SESSION_DETAILS_COMMAND_ID, (accessor, sessionId: unknown, anchor: unknown) => {
	if (!isNewUIEnabled() || typeof sessionId !== 'string' || !isHTMLElement(anchor)) {
		return;
	}
	const session = accessor.get(IRuntimeSessionService).getSession(sessionId);
	if (!session) {
		return;
	}

	// No parent: the anchor can be a list row, which must not be marked as expanded.
	const renderer = new PositronModalReactRenderer({
		container: accessor.get(IWorkbenchLayoutService).getContainer(getWindow(anchor)),
	});
	renderer.render(
		<ConsoleInstanceInfoModalPopup
			showSessionDetails
			anchorElement={anchor}
			renderer={renderer}
			session={session}
		/>
	);
});
