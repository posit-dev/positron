/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { ASSISTANT_EXTENSION_ID } from '../common/legacyCredentialCopy.js';

/**
 * Shows Posit Assistant, so the user can install or enable it. While work modes are on, this opens
 * the extension's details editor in the center, which has its Install button: the left column has
 * no Extensions view to show. Otherwise it shows the extension in the Extensions view in the side
 * bar.
 * @param commandService The command service.
 */
export async function showPositAssistantExtension(commandService: ICommandService): Promise<void> {
	if (isWorkModesEnabled()) {
		await commandService.executeCommand('extension.open', ASSISTANT_EXTENSION_ID);
	} else {
		await commandService.executeCommand('workbench.extensions.action.showExtensionsWithIds', [ASSISTANT_EXTENSION_ID]);
	}
}
