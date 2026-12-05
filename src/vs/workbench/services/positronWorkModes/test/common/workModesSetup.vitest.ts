/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { SETUP_ROWS } from '../../common/workModesSetup.js';

describe('SETUP_ROWS', () => {
	it('opens the Data Connections and Extensions pages, and the existing providers dialog', () => {
		expect(SETUP_ROWS.map(({ id, commandId, pageTypeId }) => ({ id, commandId, pageTypeId }))).toMatchInlineSnapshot(`
			[
			  {
			    "commandId": "positron.dataConnections.openPage",
			    "id": "dataConnections",
			    "pageTypeId": "workbench.input.positronDataConnectionsPage",
			  },
			  {
			    "commandId": "workbench.action.positronAssistant.configureProvidersFromAccounts",
			    "id": "aiProviders",
			    "pageTypeId": undefined,
			  },
			  {
			    "commandId": "positron.extensions.openPage",
			    "id": "extensions",
			    "pageTypeId": "workbench.input.positronExtensionsPage",
			  },
			]
		`);
	});
});
