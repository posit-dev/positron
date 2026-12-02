/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test, tags } from '../../_test.setup';
import { WORKBENCH_OPENID_USER } from '../../../pages/workbench/auth.page';

test.use({
	suiteId: __filename,
	managedCredentials: 'azure'
});

test.describe('Managed Credentials - Azure', {
	tag: [tags.WORKBENCH_AZURE]
}, () => {
	test('Verify Azure JIT user home directory is provisioned', async function ({ runDockerCommand }) {
		// The Workbench fixture has signed in via Azure OIDC as the Positron service account and
		// launched a Positron Pro session, which triggers PAM session start and home directory creation.
		const result = await runDockerCommand(
			`docker exec test stat -c '%U' /home/${WORKBENCH_OPENID_USER}`,
			`Check ${WORKBENCH_OPENID_USER} home directory exists and is owned by the service account`
		);
		expect(result.stdout.trim()).toBe(WORKBENCH_OPENID_USER);
	});
});
