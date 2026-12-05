/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';

/** The id of the Posit Assistant extension. */
export const POSIT_ASSISTANT_EXTENSION_ID = 'posit.assistant';

/** The setting that turns Posit Assistant's chat on and off. Owned by the extension. */
export const ASSISTANT_ENABLED_KEY = 'assistant.enabled';

/** Reveals an existing Assistant editor panel, or opens one if none exists. */
const SHOW_EDITOR_PANEL_COMMAND = 'posit-assistant.showEditorPanel';

/**
 * Always opens another Assistant editor panel. Posit Assistant versions
 * before 1.6.0 do not have SHOW_EDITOR_PANEL_COMMAND, so fall back to this.
 */
const MOVE_TO_EDITOR_PANEL_COMMAND = 'posit-assistant.moveToEditorPanel';

/**
 * Opens the Posit Assistant tab in the editor area, or reveals the one that is
 * already open. Running the command activates the extension if needed.
 *
 * The manifest is checked rather than catching a failure, so that a real error
 * from the newer command does not also open a second panel.
 */
export async function openPositAssistantEditorPanel(
	extensionService: IExtensionService,
	commandService: ICommandService,
): Promise<void> {
	const extension = await extensionService.getExtension(POSIT_ASSISTANT_EXTENSION_ID);
	const hasShowEditorPanel = extension?.contributes?.commands?.some(
		command => command.command === SHOW_EDITOR_PANEL_COMMAND
	) === true;
	await commandService.executeCommand(
		hasShowEditorPanel ? SHOW_EDITOR_PANEL_COMMAND : MOVE_TO_EDITOR_PANEL_COMMAND
	);
}
