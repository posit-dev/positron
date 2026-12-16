/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, tags } from '../../_test.setup';

// Its own suite, and so its own session: only the first activation in a session moved the
// credential files the session started with.
test.use({
	suiteId: __filename,
	managedCredentials: 'snowflake'
});

const account = 'POSIT_SOFTWARE_PBC_DEV';
const database = 'FINANCIAL__ECONOMIC_ESSENTIALS';

test.describe('Managed Credentials - Snowflake activation in a session', {
	tag: [tags.WORKBENCH_SNOWFLAKE, tags.CONNECTIONS]
}, () => {
	test.afterEach(async function ({ app }) {
		// The page object is shared by later suites in this worker.
		app.workbench.dataConnections.actionTimeout = undefined;
	});

	test('Data Connections lists the account databases after a credential is activated in the session', async function ({ app }) {
		// Expanding the entry connects, and a Snowflake connect over OAuth can take a while.
		test.setTimeout(300_000);
		const { dataConnections } = app.workbench;
		const { credentials } = app.positWorkbench;
		const connectionName = 'snowflake-after-activation';

		await credentials.openView();
		await credentials.activateSnowflakeRole(account, 'Default Role');

		dataConnections.actionTimeout = 120_000;
		await dataConnections.openDataConnectionsView();
		await dataConnections.clickAddConnection();
		await dataConnections.selectProvider('Snowflake');
		await dataConnections.selectConnectionMechanism('Workbench Managed Credentials');
		await dataConnections.fillConnectionInputs({ 'Connection Name': connectionName });
		await dataConnections.save();
		await dataConnections.expectConnectionInTree(connectionName);

		await dataConnections.expandConnection(connectionName);
		await dataConnections.expandNode('Databases');
		await dataConnections.expectNodeVisible(database, 'database');
	});
});
