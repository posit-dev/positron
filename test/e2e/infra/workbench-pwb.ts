/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Code } from './code';
import { Workbench } from './workbench';
import { DashboardPage } from '../pages/workbench/dashboard.page.js';
import { AuthPage } from '../pages/workbench/auth.page.js';
import { JobsPage } from '../pages/workbench/jobs.page.js';
import { CredentialsPage } from '../pages/workbench/credentials.page.js';

export class PositWorkbench extends Workbench {

	readonly auth: AuthPage;
	readonly credentials: CredentialsPage;
	readonly dashboard: DashboardPage;
	readonly jobs: JobsPage;


	constructor(code: Code) {
		// Initialize the base workbench with all standard Positron pages
		super(code);

		// Add workbench specific pages
		this.auth = new AuthPage(code);
		this.dashboard = new DashboardPage(code, this.quickInput);
		this.jobs = new JobsPage(code, this.quickaccess);
		this.credentials = new CredentialsPage(code, this.quickaccess, this.toasts);
	}
}
