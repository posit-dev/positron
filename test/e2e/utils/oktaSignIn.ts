/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, Locator, Page } from '@playwright/test';
import type { Protocol } from 'playwright-core/types/protocol';
import { Logger } from '../infra/logger.js';
import { fillSecretValue } from './secretInput.js';

// The Okta sign-in for a service account, driven on a page the caller has already pointed at a
// provider's login (or at Okta directly).
//
// Several providers federate to the same Okta tenant, and everything between "we are on the login
// page" and "Okta accepted the second factor" is identical for all of them. What differs is only
// what happens *after* that -- Databricks walks through OAuth consent screens before redirecting
// to its loopback server, while Snowflake posts a SAML assertion back and redirects to the SDK's.
// That tail is supplied by the caller as `afterOtp`.
//
// The account is the Positron service account (POSITRON_SERVICE_ACCOUNT_*), which enrols a
// WebAuthn passkey. The credential is installed into a virtual authenticator over CDP, so any
// number of jobs can sign in at once with nothing to collide on. Chromium only, since it relies
// on CDP.

export interface OktaPasskeyCredentials {
	email: string;
	password: string;
	/**
	 * JSON list of Chromium `WebAuthn.Credential` records (credentialId, rpId, privateKey,
	 * userHandle, signCount, ...), as exported from a virtual authenticator.
	 */
	passkeyCredential: string;
}

export interface OktaSignInOptions {
	/**
	 * Runs once Okta has accepted the second factor, and must reject (or throw) until the flow has
	 * demonstrably completed -- typically by waiting for the provider's callback URL.
	 */
	afterOtp: (page: Page) => Promise<void>;
	/** Where to report progress; callers pass `code.logger`. */
	logger: Logger;
	/** Prefix for log lines, so interleaved shards stay readable (e.g. 'Workbench'). */
	label: string;
	/** Which account to sign in as. Defaults to the Positron service account. */
	credentials?: OktaPasskeyCredentials;
}

function readRequiredEnv(purpose: string, names: string[]): string[] {
	const missing = names.filter(name => !process.env[name]);
	if (missing.length > 0) {
		throw new Error(`Okta sign-in requires the ${purpose} credentials. Missing: ${missing.join(', ')}`);
	}
	return names.map(name => process.env[name]!);
}

/**
 * Reads the Positron service account credentials (passkey second factor), failing with the missing
 * variable names rather than letting an undefined value reach a form field (where it surfaces much
 * later as an opaque Okta error).
 */
export function readPositronServiceAccountCredentials(): OktaPasskeyCredentials {
	const [email, password, passkeyCredential] = readRequiredEnv('Positron service account', [
		'POSITRON_SERVICE_ACCOUNT_EMAIL',
		'POSITRON_SERVICE_ACCOUNT_PASSWORD',
		'POSITRON_SERVICE_ACCOUNT_PASSKEY_CREDENTIAL',
	]);
	return { email, password, passkeyCredential };
}

/**
 * Installs the account's passkey into a virtual authenticator attached to `page`, so Okta's
 * WebAuthn challenge is answered without any user presence or verification prompt.
 */
export async function installPasskey(page: Page, passkeyCredential: string): Promise<void> {
	const records = JSON.parse(passkeyCredential) as Protocol.WebAuthn.Credential[];
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	for (const credential of records) {
		await cdp.send('WebAuthn.addCredential', { authenticatorId, credential });
	}
}

/**
 * Gets Okta onto the passkey challenge. After the password, Okta shows one of: the challenge
 * itself (passkey is the default factor), the factor picker, or another factor's challenge with a
 * "Verify with something else" link back to the picker. Once the challenge is showing, the virtual
 * authenticator answers it with no further input.
 *
 * @param pastChallenge Shows only after Okta accepted the passkey. The authenticator can answer a
 * default-factor challenge before this function sees it, so this also counts as done.
 */
export async function selectPasskeyFactor(page: Page, logger: Logger, label: string, pastChallenge?: Locator): Promise<void> {
	// The picker lists each factor under a heading of its own name, so the challenge is matched on
	// its full title; the picker's control is the "Select" link, named after the factor by aria-label.
	const challenge = page.getByRole('heading', { name: 'Verify with Security Key or Biometric Authenticator' });
	const passkeyFactor = page.getByRole('link', { name: /Select Security Key or Biometric Authenticator/ });
	const somethingElse = page.getByRole('link', { name: /Verify with something else/ });

	const oktaStep = challenge.or(passkeyFactor).or(somethingElse);
	await expect((pastChallenge ? oktaStep.or(pastChallenge) : oktaStep).first()).toBeVisible({ timeout: 15000 });

	if (pastChallenge && await pastChallenge.isVisible()) {
		logger.log(`[${label}] Passkey challenge already answered`);
		return;
	}
	if (await passkeyFactor.isVisible()) {
		await passkeyFactor.click();
		logger.log(`[${label}] Selected the passkey factor from the picker`);
		return;
	}
	if (await challenge.isVisible()) {
		logger.log(`[${label}] Passkey challenge shown as the default factor`);
		return;
	}
	logger.log(`[${label}] Another factor is the default; opening the factor picker`);
	await somethingElse.click();
	await expect(passkeyFactor).toBeVisible({ timeout: 15000 });
	await passkeyFactor.click();
	logger.log(`[${label}] Selected the passkey factor from the picker`);
}

/**
 * Completes the Okta sign-in on `page`, then hands off to `afterOtp`.
 *
 * Callers verify success through their own signed-in state rather than this return value: the
 * sign-in tab sometimes closes itself on completion, so "we never saw the callback" is not the same
 * as "sign-in failed".
 *
 * @returns true if `afterOtp` completed without throwing.
 */
export async function completeOktaSignIn(page: Page, options: OktaSignInOptions): Promise<boolean> {
	const { afterOtp, logger, label } = options;
	const credentials = options.credentials ?? readPositronServiceAccountCredentials();
	const { email, password } = credentials;

	// Some providers show their own login page first, offering an SSO hop; others (or an authorize
	// endpoint that redirects straight to the IdP) land on Okta directly. A missing button is not a
	// failure -- the waitForURL below is what actually gates progress.
	const ssoButton = page.locator('a:has-text("Continue with SSO")');
	try {
		await expect(ssoButton).toBeVisible({ timeout: 15000 });
		await ssoButton.click();
	} catch {
		logger.log(`[${label}] No "Continue with SSO" button; assuming the login page redirected to the IdP directly`);
	}
	await page.waitForURL(/okta\.com/, { timeout: 15000 });

	await installPasskey(page, credentials.passkeyCredential);

	// Enter Okta credentials
	const usernameField = page.locator('#input28');
	const passwordField = page.locator('input[type="password"]');
	const nextButton = page.locator('input[value="Next"]');
	const verifyButton = page.locator('input[value="Verify"]');

	await expect(usernameField).toBeVisible({ timeout: 10000 });
	await usernameField.fill(email);
	await expect(nextButton).toBeVisible({ timeout: 10000 });
	await nextButton.click();
	await expect(passwordField).toBeVisible({ timeout: 5000 });
	await fillSecretValue(passwordField, password);
	await expect(verifyButton).toBeVisible({ timeout: 10000 });
	await verifyButton.click();
	await page.waitForLoadState('networkidle', { timeout: 10000 });

	await selectPasskeyFactor(page, logger, label);
	try {
		await afterOtp(page);
		return true;
	} catch {
		if (page.isClosed()) {
			logger.log(`[${label}] Sign-in page closed before completion; treating as completed and deferring to the caller's state check`);
		} else {
			logger.log(`[${label}] Passkey sign-in did not reach completion; falling through to the caller's state check`);
		}
		return false;
	}
}
