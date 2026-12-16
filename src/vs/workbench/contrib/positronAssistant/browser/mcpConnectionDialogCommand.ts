/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { McpConnectionDialogOptions, mcpEnabled, showMcpConnectionDialog } from './mcpConnectionDialog.js';

export const SHOW_MCP_CONNECTION_DIALOG_COMMAND_ID = 'positron.mcp.showConnectionDialog';

// Called by the positron-supervisor extension, which owns the connection details.
CommandsRegistry.registerCommand({
	id: SHOW_MCP_CONNECTION_DIALOG_COMMAND_ID,
	handler: (accessor, options: unknown) => {
		if (!mcpEnabled(accessor.get(IConfigurationService))) {
			return;
		}
		if (!isDialogOptions(options)) {
			throw new Error(`${SHOW_MCP_CONNECTION_DIALOG_COMMAND_ID} needs a non-empty list of connection methods`);
		}
		showMcpConnectionDialog(options);
	},
	metadata: {
		description: localize(
			'positron.mcpConnection.command.description',
			"Show how to connect a coding agent to Positron's MCP server."
		),
	},
});

function isDialogOptions(value: unknown): value is McpConnectionDialogOptions {
	const options = value as Partial<McpConnectionDialogOptions> | undefined;
	return Array.isArray(options?.methods) && options.methods.length > 0 &&
		options.methods.every(method =>
			typeof method?.label === 'string' &&
			typeof method.description === 'string' &&
			typeof method.languageId === 'string' &&
			typeof method.code === 'string' &&
			(method.warning === undefined || typeof method.warning === 'string')) &&
		(options.learnMoreUrl === undefined || typeof options.learnMoreUrl === 'string');
}
