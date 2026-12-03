/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect } from '@playwright/test';
import { Code } from '../../infra/code.js';
import { installPasskey, readPositronServiceAccountCredentials, selectPasskeyFactor } from '../../utils/oktaSignIn.js';
import { expectSecretValue, fillSecretValue } from '../../utils/secretInput.js';

/** The Linux user that Workbench makes for the OpenID sign-in of the Positron service account. */
export const WORKBENCH_OPENID_USER = 'positron.service';

export class AuthPage {
	get username() { return this.code.driver.currentPage.getByRole('textbox', { name: 'username' }); }
	get password() { return this.code.driver.currentPage.getByRole('textbox', { name: 'password' }); }
	get signInButton() { return this.code.driver.currentPage.getByRole('button', { name: 'Sign In' }); }

	constructor(private code: Code) { }

	async goTo(): Promise<void> {
		await this.code.driver.currentPage.goto('http://localhost:8787/auth-sign-in');
	}

	async signIn(username = 'user1', password = process.env.POSIT_WORKBENCH_PASSWORD || ''): Promise<void> {
		await this.username.clear();
		await this.username.fill(username);
		await this.password.clear();
		await fillSecretValue(this.password, password);
		await this.signInButton.click();
	}

	/**
	 * Sign in via Azure OIDC. Requires Workbench to be configured with auth-openid=1 against the
	 * Azure AD tenant. Clicks the OIDC Sign In button, navigates the Microsoft -> Okta flow as the
	 * Positron service account (password, then its passkey, answered by a virtual authenticator;
	 * see oktaSignIn.ts), then handles the "Stay signed in?" prompt and lands back on the PWB
	 * homepage. The session runs as the JIT user WORKBENCH_OPENID_USER.
	 */
	async signInWithAzure(): Promise<void> {
		const page = this.code.driver.currentPage;
		const account = readPositronServiceAccountCredentials();

		// 1. Click the OIDC Sign In button on the PWB landing page (redirects to Microsoft).
		await expect(this.signInButton).toBeVisible({ timeout: 15000 });
		await this.signInButton.click();

		// 2. Microsoft sign-in page: enter the service account UPN and click Next.
		const msUsername = page.locator('input[type="email"], input[name="loginfmt"]').first();
		await this.typeIntoField(msUsername, account.email);
		await page.getByRole('button', { name: /^Next$/ }).click();

		// 3. Microsoft federates to posit.okta.com for the password.
		await page.waitForURL(/okta\.com/, { timeout: 60000 });
		await installPasskey(page, account.passkeyCredential);
		//    Wait for the Okta page to settle so Angular has bound the form before we type.
		await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => { /* not all browsers honor networkidle, fall through */ });
		const oktaPassword = page.locator('input[type="password"]').first();
		await this.typeIntoField(oktaPassword, account.password, { secret: true });
		await page.getByRole('button', { name: /^Verify$/ }).click();

		// 4. Passkey challenge. Nothing is shared between parallel shards, so there is no retry.
		const staySignedInYes = page.getByRole('button', { name: /^Yes$/ });
		await selectPasskeyFactor(page, this.code.logger, 'Workbench Azure', staySignedInYes);

		// 5. "Stay signed in?" -> Yes. Lands back on the PWB homepage.
		await expect(staySignedInYes).toBeVisible({ timeout: 45000 });
		await staySignedInYes.click();
	}

	/**
	 * Robust text entry for Okta/Angular forms: wait for the field to be editable, focus it,
	 * clear any stale value, type one keystroke at a time so the framework's input bindings fire,
	 * then assert the value committed before the caller submits. A secret is set via evaluate +
	 * input event instead (Angular's value accessor listens to input), keeping it out of step titles.
	 */
	private async typeIntoField(
		locator: ReturnType<typeof this.code.driver.currentPage.locator>,
		value: string,
		{ secret = false }: { secret?: boolean } = {}
	): Promise<void> {
		await expect(locator).toBeEditable({ timeout: 30000 });
		await locator.click();
		await locator.fill('');
		if (secret) {
			await fillSecretValue(locator, value);
			await expectSecretValue(locator, value);
		} else {
			await locator.pressSequentially(value, { delay: 30 });
			await expect(locator).toHaveValue(value, { timeout: 5000 });
		}
	}
}
