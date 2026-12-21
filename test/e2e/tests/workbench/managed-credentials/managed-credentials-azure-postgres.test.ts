/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test, expect, tags } from '../../_test.setup';
import { WORKBENCH_OPENID_USER } from '../../../pages/workbench/auth.page';

test.use({
	suiteId: __filename,
	managedCredentials: 'azure',
});

const entraMechanism = 'Entra ID (Workbench Managed Credentials)';

// An always-on server in the "Positron" Azure subscription (positron-builds dev/workbench/docs/configuration.md).
const host = 'pg-positron-demo.postgres.database.azure.com';
const database = 'appdb';
const table = 'orders';
const tableColumns = ['id', 'customer', 'amount', 'placed_on'];
const entraUser = `${WORKBENCH_OPENID_USER}@posit.co`;
const tokenResource = 'https://ossrdbms-aad.database.windows.net';
// The start of every JWT, so a literal token in the code would match.
const jwt = /eyJ[\w-]{10,}/;

test.describe('Managed Credentials - Azure PostgreSQL', {
	tag: [tags.WORKBENCH_AZURE, tags.CONNECTIONS]
}, () => {
	test.beforeEach(async function ({ app }) {
		await app.workbench.dataConnections.openDataConnectionsView();
	});

	test('Entra ID mechanism refuses a host that is not an Azure Database for PostgreSQL server', async function ({ app }) {
		const { dataConnections } = app.workbench;

		await dataConnections.clickAddConnection();
		await dataConnections.selectProvider('PostgreSQL');
		await dataConnections.selectConnectionMechanism(entraMechanism);
		await dataConnections.fillConnectionInputs({
			'Connection Name': 'not-azure',
			'Host': 'db.example.com',
		});
		// Start-up toasts cover the Save button.
		await app.workbench.toasts.closeAll();
		await dataConnections.saveAndExpectFieldError(
			'Host', 'only sent to Azure Database for PostgreSQL servers'
		);

		await dataConnections.cancel();
		await dataConnections.expectConnectionAbsent('not-azure');
	});

	test.describe('Azure server', () => {
		const connectionName = 'azure-postgres-entra';

		// The app is worker-scoped, so the connection made here stays for both tests.
		test.beforeAll(async function ({ app }) {
			const { dataConnections } = app.workbench;

			await dataConnections.openDataConnectionsView();
			await dataConnections.clickAddConnection();
			await dataConnections.selectProvider('PostgreSQL');
			await dataConnections.selectConnectionMechanism(entraMechanism);
			// User stays empty, so the driver takes the user name from the token.
			await dataConnections.fillConnectionInputs([
				['Connection Name', connectionName],
				['Host', host],
				[/^Database/, database],
			]);
			await app.workbench.toasts.closeAll();
			await dataConnections.save();
			await dataConnections.expectConnectionInTree(connectionName);
		});

		test.afterEach(async function ({ app }) {
			await app.workbench.hotKeys.closeAllEditors();
		});

		test('Entra ID connection with an empty User opens a table', {
			tag: [tags.DATA_EXPLORER]
		}, async function ({ app }) {
			const { dataConnections, dataExplorer } = app.workbench;

			await dataConnections.expandConnection(connectionName);
			await dataConnections.expandNode('Tables');
			await dataConnections.doubleClickNode(table, 'table');

			await dataExplorer.waitForIdle();
			await dataExplorer.grid.expectColumnHeadersToBe(tableColumns);
		});

		test('Connection code fetches the token and verifies the server certificate', async function ({ app }) {
			const { dataConnections, clipboard } = app.workbench;

			// The editor in the dialog wraps and virtualizes long lines, so read the code from Copy.
			const variants = [
				{ language: 'Python', variant: 'psycopg2', connectCall: 'psycopg2.connect(', tokenCall: `get_delegated_azure_token("${tokenResource}")` },
				{ language: 'Python', variant: 'SQLAlchemy', connectCall: 'sa.create_engine(', tokenCall: `get_delegated_azure_token("${tokenResource}")` },
				{ language: 'R', variant: undefined, connectCall: 'dbConnect(', tokenCall: `getDelegatedAzureToken("${tokenResource}")` },
			];
			for (const { language, variant, connectCall, tokenCall } of variants) {
				await test.step(`${language}: ${variant ?? 'DBI'}`, async () => {
					await dataConnections.openConnectWith(connectionName, language);
					if (variant) {
						await dataConnections.selectConnectionCodeVariant(variant);
						await dataConnections.expectConnectionCodeVariantSelected(variant);
					}
					await dataConnections.copyConnectionCode();

					await expect.poll(() => clipboard.getClipboardText()).toContain(tokenCall);
					const code = await clipboard.getClipboardText() ?? '';
					expect(code).toContain(connectCall);
					expect(code, 'The user name comes from the delegated token, so a failed token fetch leaves it out').toContain(entraUser);
					expect(code).toContain('verify-full');
					expect(code).not.toMatch(jwt);
				});
			}
		});
	});
});
