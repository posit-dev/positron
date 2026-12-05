/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ILocalizedString, localize2 } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { AI_ENABLED_KEY } from '../../../contrib/positronAssistant/common/positronAIConfigurationKeys.js';
import { CONFIGURE_PROVIDERS_ACTION_ID } from '../../../contrib/positronAssistant/common/positronAssistantCommands.js';
import { POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID, POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID } from '../../positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID, POSITRON_EXTENSIONS_PAGE_TYPE_ID } from '../../../contrib/positronExtensionsPage/common/extensionsPageIds.js';
import { POSITRON_DATA_CONNECTIONS_ENABLED_KEY } from '../../positronDataConnections/common/positronDataConnectionsConfiguration.js';

/** The rows of the Setup list at the bottom of the left column. */
export type SetupRowId = 'dataConnections' | 'aiProviders' | 'extensions';

/** One row of the Setup list. */
export interface SetupRowDefinition {
	readonly id: SetupRowId;
	readonly label: ILocalizedString;
	readonly icon: ThemeIcon;
	/**
	 * The command the row runs. Data Connections and Extensions open their
	 * setup pages. AI Providers opens the existing providers dialog.
	 */
	readonly commandId: string;
	/**
	 * The type id of the editor that holds this item's setup page. The row
	 * shows as selected while that editor is active.
	 */
	readonly pageTypeId?: string;
}

/** The Setup rows, in the order the list shows them. */
export const SETUP_ROWS: readonly SetupRowDefinition[] = [
	{
		id: 'dataConnections',
		label: localize2('positron.workModes.setup.dataConnections', "Data Connections"),
		icon: Codicon.database,
		commandId: POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID,
		pageTypeId: POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID,
	},
	{
		id: 'aiProviders',
		label: localize2('positron.workModes.setup.aiProviders', "AI Providers"),
		icon: Codicon.sparkle,
		// Opens the existing providers dialog (decision Q7).
		commandId: CONFIGURE_PROVIDERS_ACTION_ID,
	},
	{
		id: 'extensions',
		label: localize2('positron.workModes.setup.extensions', "Extensions"),
		icon: Codicon.extensions,
		commandId: POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID,
		pageTypeId: POSITRON_EXTENSIONS_PAGE_TYPE_ID,
	},
];

/**
 * Whether the Data Connections feature is on. Read once at startup, like the
 * feature itself: turning it on or off takes a reload.
 */
export function isDataConnectionsEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(POSITRON_DATA_CONNECTIONS_ENABLED_KEY) === true;
}

/** Whether Positron's AI features are on. Read live: the setting changes without a reload. */
export function isAIEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(AI_ENABLED_KEY) === true;
}

/** The Setup rows to show, given which features are on. */
export function visibleSetupRows(options: { dataConnectionsEnabled: boolean; aiEnabled: boolean }): readonly SetupRowDefinition[] {
	return SETUP_ROWS.filter(row => {
		switch (row.id) {
			case 'dataConnections': return options.dataConnectionsEnabled;
			case 'aiProviders': return options.aiEnabled;
			case 'extensions': return true;
		}
	});
}

export { AI_ENABLED_KEY };
