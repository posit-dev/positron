/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IExtensionsWorkbenchService } from '../../extensions/common/extensions.js';
import { isWorkModesEnabled } from '../../../services/positronWorkModes/common/workModesStartup.js';
import { ASSISTANT_EXTENSION_ID } from '../common/legacyCredentialCopy.js';

/**
 * Shows Posit Assistant, so the user can install or enable it. While work modes are on, this opens
 * the extension's details editor in the center, which has its Install button: the left column has
 * no Extensions view to show. When the Marketplace does not have it, a message says so. Otherwise
 * it shows the extension in the Extensions view in the side bar.
 * @param commandService The command service.
 * @param extensionsWorkbenchService The extensions workbench service.
 * @param notificationService The notification service.
 */
export async function showPositAssistantExtension(
	commandService: ICommandService,
	extensionsWorkbenchService: IExtensionsWorkbenchService,
	notificationService: INotificationService,
): Promise<void> {
	if (!isWorkModesEnabled()) {
		await commandService.executeCommand('workbench.extensions.action.showExtensionsWithIds', [ASSISTANT_EXTENSION_ID]);
		return;
	}

	// The extension.open command would fall back to the side bar Extensions view, which the left
	// column does not show, so look the extension up here.
	const [extension] = await extensionsWorkbenchService.getExtensions([{ id: ASSISTANT_EXTENSION_ID }], CancellationToken.None);
	if (extension) {
		await extensionsWorkbenchService.open(extension);
	} else {
		notificationService.info(localize('positron.configureProviders.assistantNotFound', "Posit Assistant was not found in the Marketplace."));
	}
}
