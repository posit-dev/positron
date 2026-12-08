/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { AI_ENABLED_KEY as REAL_AI_ENABLED_KEY } from '../../../../contrib/positronAssistant/common/positronAIConfigurationKeys.js';
import { CONFIGURE_PROVIDERS_ACTION_ID } from '../../../../contrib/positronAssistant/common/positronAssistantCommands.js';
import { POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID, POSITRON_EXTENSIONS_PAGE_TYPE_ID } from '../../../../contrib/positronExtensionsPage/common/extensionsPageIds.js';
import { AI_ENABLED_KEY, SETUP_COLLAPSED_STORAGE_KEY, SETUP_ROWS, visibleSetupRows } from '../../common/newUISetup.js';

describe('New UI Setup rows', () => {
	it('uses the real setting key and command ids', () => {
		const byId = Object.fromEntries(SETUP_ROWS.map(row => [row.id, row]));
		expect({
			aiEnabled: AI_ENABLED_KEY,
			aiProviders: byId.aiProviders.commandId,
			extensions: byId.extensions.commandId,
			extensionsPage: byId.extensions.pageTypeId,
		}).toEqual({
			aiEnabled: REAL_AI_ENABLED_KEY,
			aiProviders: CONFIGURE_PROVIDERS_ACTION_ID,
			extensions: POSITRON_EXTENSIONS_OPEN_PAGE_COMMAND_ID,
			extensionsPage: POSITRON_EXTENSIONS_PAGE_TYPE_ID,
		});
	});

	it('opens the setup pages, the providers dialog, and the Remote Explorer view group', () => {
		expect(SETUP_ROWS.map(({ id, commandId, containerId, pageTypeId }) => ({ id, commandId, containerId, pageTypeId }))).toEqual([
			{ id: 'dataConnections', commandId: 'positron.dataConnections.openPage', containerId: undefined, pageTypeId: 'workbench.input.positronDataConnectionsPage' },
			{ id: 'aiProviders', commandId: 'workbench.action.positronAssistant.configureProvidersFromAccounts', containerId: undefined, pageTypeId: undefined },
			// Remote Explorer registers no command under its view group id, so its row opens the group.
			{ id: 'remoteExplorer', commandId: undefined, containerId: 'workbench.view.remote', pageTypeId: undefined },
			{ id: 'extensions', commandId: 'positron.extensions.openPage', containerId: undefined, pageTypeId: 'workbench.input.positronExtensionsPage' },
		]);
	});

	it('shows each row only while its feature is on', () => {
		const ids = (dataConnectionsEnabled: boolean, aiEnabled: boolean, remoteExplorerHasViews: boolean) =>
			visibleSetupRows({ dataConnectionsEnabled, aiEnabled, remoteExplorerHasViews }).map(row => row.id);

		expect({
			allOn: ids(true, true, true),
			allOff: ids(false, false, false),
		}).toEqual({
			allOn: ['dataConnections', 'aiProviders', 'remoteExplorer', 'extensions'],
			allOff: ['extensions'],
		});
	});

	it('keeps the fold state under a New UI key', () => {
		expect(SETUP_COLLAPSED_STORAGE_KEY).toBe('workbench.positronNewUI.sidebar.setupCollapsed');
	});
});
