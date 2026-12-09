/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ILocalizedString, localize2 } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID, POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID } from '../../positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { POSITRON_DATA_CONNECTIONS_ENABLED_KEY } from '../../positronDataConnections/common/positronDataConnectionsConfiguration.js';
import { REMOTE_CONTAINER_ID } from './newUIViewRows.js';
import { newUIStorageKey } from './newUIStorageKeys.js';

// The keys and ids below are exported from contrib files, which this layer
// cannot import. The tests check them against the real constants.

/** The main switch for Positron's AI features. */
export const AI_ENABLED_KEY = 'ai.enabled';

/** Opens the existing Configure Providers dialog. */
const CONFIGURE_PROVIDERS_ACTION_ID = 'workbench.action.positronAssistant.configureProvidersFromAccounts';

/** Opens the Extensions setup page. */
const POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID = 'positron.extensions.openPage';

/** The editor type id of the Extensions setup page. */
const POSITRON_EXTENSIONS_PAGE_TYPE_ID = 'workbench.input.positronExtensionsPage';

/** The rows of the Setup list at the bottom of the left column. */
export type SetupRowId = 'dataConnections' | 'aiProviders' | 'remoteExplorer' | 'extensions';

/**
 * What a Setup row opens. Data Connections and Extensions run a command that
 * opens their setup pages, and AI Providers runs one that opens the existing
 * providers dialog. Remote Explorer opens its view group in the side bar.
 */
export type SetupRowTarget =
	| { readonly commandId: string; readonly containerId?: undefined }
	| { readonly containerId: string; readonly commandId?: undefined };

/** One row of the Setup list. */
export type SetupRowDefinition = SetupRowTarget & {
	readonly id: SetupRowId;
	readonly label: ILocalizedString;
	readonly icon: ThemeIcon;
	/**
	 * The type id of the editor that holds this item's setup page. The row
	 * shows as selected while that editor is active.
	 */
	readonly pageTypeId?: string;
};

/** The Setup rows, in the order the list shows them. */
export const SETUP_ROWS: readonly SetupRowDefinition[] = [
	{
		id: 'dataConnections',
		label: localize2('positron.newUI.setup.dataConnections', "Data Connections"),
		icon: Codicon.database,
		commandId: POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID,
		pageTypeId: POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID,
	},
	{
		id: 'aiProviders',
		label: localize2('positron.newUI.setup.aiProviders', "AI Providers"),
		icon: Codicon.sparkle,
		commandId: CONFIGURE_PROVIDERS_ACTION_ID,
	},
	{
		id: 'remoteExplorer',
		label: localize2('positron.newUI.setup.remoteExplorer', "Remote Explorer"),
		icon: Codicon.remoteExplorer,
		containerId: REMOTE_CONTAINER_ID,
	},
	{
		id: 'extensions',
		label: localize2('positron.newUI.setup.extensions', "Extensions"),
		icon: Codicon.extensions,
		commandId: POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID,
		pageTypeId: POSITRON_EXTENSIONS_PAGE_TYPE_ID,
	},
];

/** Whether the Setup list is folded down to its heading. A New UI key, in the profile. */
export const SETUP_COLLAPSED_STORAGE_KEY = newUIStorageKey('sidebar.setupCollapsed');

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

/** Which features the Setup rows depend on are on. */
export interface SetupRowConditions {
	readonly dataConnectionsEnabled: boolean;
	readonly aiEnabled: boolean;
	/** Whether the Remote Explorer view group has views to show. */
	readonly remoteExplorerHasViews: boolean;
}

/** The Setup rows to show, given which features are on. */
export function visibleSetupRows(conditions: SetupRowConditions): readonly SetupRowDefinition[] {
	return SETUP_ROWS.filter(row => {
		switch (row.id) {
			case 'dataConnections': return conditions.dataConnectionsEnabled;
			case 'aiProviders': return conditions.aiEnabled;
			case 'remoteExplorer': return conditions.remoteExplorerHasViews;
			case 'extensions': return true;
		}
	});
}

