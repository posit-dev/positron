/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Browser, BrowserContext, chromium, expect, Page } from '@playwright/test';
import { Logger } from '../infra/logger.js';
import { BrowserLaunchShim } from './browserLaunchShim.js';
import { completeOktaSignIn, OktaPasskeyCredentials, readPositronServiceAccountCredentials } from './oktaSignIn.js';

// The data connections Snowflake driver's External Browser sign-in.
//
// Despite the name, this is not Snowflake's own login form. The account federates to Okta, so the
// SSO URL the SDK requests redirects to an Okta SAML endpoint and the credentials entered are an
// Okta service account's. The Okta steps themselves live in oktaSignIn.ts; what is
// Snowflake-specific is only which URL is captured and what "done" looks like.
//
// (Posit Workbench reaches Snowflake by a different route -- an OAuth client against Snowflake,
// which does show Snowflake's native username/password form. That flow is
// completeWorkbenchSnowflakeSignIn at the end of this file and shares nothing with this one.)

/**
 * Completes the sign-in for the data connections driver's External Browser mechanism, which
 * snowflake-sdk runs itself rather than Positron running it.
 *
 * The driver only hands connection options to snowflake-sdk; `auth_web.js` then stands up a
 * loopback server on an ephemeral port, asks Snowflake for an SSO URL bound to that port, and
 * launches the browser through the `open` npm package. Nothing reaches Positron's opener service,
 * so the URL is captured with a PATH shim (browserLaunchShim.ts) and replayed in a browser
 * Playwright controls. The SDK's own server receives the token and finishes the handshake.
 *
 * Note which URL that is: `auth_web.js` has two branches, and `disableConsoleLogin` defaults to
 * true, so the live one is `ssoUrlProvider.getSSOURL(...)` -- an opaque, account-specific SSO URL.
 * The `/console/login` URL built by `getLoginUrl` is the *other* branch and is not what ships. So
 * match any launched URL rather than a shape, and let the awaited connect below be the verdict on
 * whether sign-in actually worked.
 *
 * (snowflake-sdk does expose an `openExternalBrowserCallback` connection option, but it is not
 * surfaced by the driver, and adding a test-only hook to production code would be the wrong trade.)
 *
 * `trigger` must be the action that establishes the connection, and note that it does *not*
 * resolve until sign-in completes: the driver connects eagerly, and Positron only calls it lazily
 * on the first expand of the connection entry. So the trigger is started and deliberately left
 * pending while the browser leg runs, then awaited at the end. Awaiting it up front would deadlock.
 *
 * @param shim The PATH shim capturing the SDK's browser launch.
 * @param trigger Starts the connect (expands the connection entry). Started, not awaited.
 * @param options.logger Where to report progress; callers pass `code.logger`.
 * @param options.credentials Which Okta account signs in. Defaults to the Positron service account.
 * @param options.headless Whether to run the sign-in browser headless. Defaults to false, matching
 * the other IdP flows: these pages are not reliably renderable headless.
 */
export async function completeSnowflakeSdkOAuth(
	shim: BrowserLaunchShim,
	trigger: () => Promise<void>,
	options: { logger: Logger; credentials?: OktaPasskeyCredentials; headless?: boolean }
): Promise<void> {
	const { logger, credentials, headless = false } = options;

	shim.arm();

	// Start the connect and leave it pending. Attach a no-op catch now so that a failure while we
	// are busy with the browser does not surface as an unhandled rejection; the awaited `pending`
	// below is what actually reports it.
	const pending = trigger();
	pending.catch(() => { /* reported by the race and the await below */ });

	// Race the capture against the connect *failing*. Without this, a connect that fails before ever
	// reaching the browser (a bad account, an unreachable host) is reported as "no browser launch was
	// captured" -- a timeout that describes the symptom and hides the cause.
	//
	// Only a rejection is meaningful here. `expandConnection` resolves as soon as the row's twisty
	// flips from `collapsed` to `loading` (see positronTreeInstance.tsx), which happens the instant
	// expansion begins and long before the connect finishes -- so treating a fulfilment as "already
	// connected" bails out before the browser is ever launched. Map it to a promise that never
	// settles and let the capture decide.
	const loginUrl = await Promise.race([
		shim.waitForUrl(/^https?:\/\//),
		pending.then(() => new Promise<string>(() => { /* never settles; see above */ })),
	]);

	let browser: Browser | undefined;
	let context: BrowserContext | undefined;
	try {
		browser = await chromium.launch({ headless });
		context = await browser.newContext();
		const page = await context.newPage();
		await page.goto(loginUrl);
		await completeOktaSignIn(page, {
			logger,
			credentials,
			label: 'DataConnections/Snowflake',
			// Okta posts the SAML assertion back to Snowflake, which redirects to the SDK's loopback
			// server on an ephemeral port. Landing on localhost is what tells us the handoff completed;
			// the port is not in the SSO URL, so match the host and let the port be whatever it is.
			afterOtp: signInPage => signInPage.waitForURL(/localhost:\d+/, { timeout: 30000 }),
		});
	} finally {
		if (context) { await context.close(); }
		if (browser) { await browser.close(); }
	}

	// Surface a trigger failure if there was one. Note this does not wait for the connection: the
	// trigger resolved back when the twisty began loading. What actually proves the connect
	// succeeded is the caller's next expand, which cannot render until the metadata query returns.
	await pending;
}

/**
 * Completes the Snowflake sign-in that Workbench starts for a managed credential, on a page the
 * caller already put in front of Snowflake's authorize endpoint, then closes that page.
 */
export async function completeWorkbenchSnowflakeSignIn(oauthPage: Page, logger: Logger, label: string): Promise<void> {
	// Snowflake shows its native username/password form first, but the account federates to
	// Okta and the Positron service account has no Snowflake password, so take the SSO hop.
	// From there the flow is the same Okta sign-in the other providers drive and lives in the
	// shared helper. What is Snowflake-specific is the tail: an "Allow" consent screen that may
	// appear the first time a client is authorized, then the redirect to Workbench's callback.
	const oktaButton = oauthPage.getByRole('button', { name: /sign in using okta/i })
		.or(oauthPage.getByText(/sign in using okta/i));
	await expect(oktaButton.first()).toBeVisible({ timeout: 15000 });
	await oktaButton.first().click();

	// Match on the path: Snowflake's own authorize URL carries the callback in its query string.
	const atWorkbenchCallback = (url: URL) => url.pathname.includes('oauth_redirect_callback');
	const finishAtSnowflake = async (signInPage: Page) => {
		const allowButton = signInPage.getByRole('button', { name: 'Allow' });
		try {
			await expect(allowButton).toBeVisible({ timeout: 8000 });
			await allowButton.click();
			logger.log('Clicked Snowflake "Allow" authorization button');
		} catch {
			logger.log('No Snowflake "Allow" button shown, proceeding...');
		}
		await signInPage.waitForURL(atWorkbenchCallback, { timeout: 20000 });
	};

	// A second sign-in in the same browser context finds the Okta session still open, and Okta
	// sends the page back to Snowflake without showing its form.
	const oktaForm = oauthPage.locator('#input28');
	const pastOkta = oauthPage.getByRole('button', { name: 'Allow' });
	// The tab can close itself between two checks; a rejected isVisible() must not fail the poll.
	try {
		await expect.poll(async () => oauthPage.isClosed()
			|| atWorkbenchCallback(new URL(oauthPage.url()))
			|| await oktaForm.or(pastOkta).first().isVisible().catch(() => false), { timeout: 30000 }).toBe(true);
	} catch {
		logger.log(`[${label}] Sign-in page reached no expected state; the caller's check decides`);
	}

	let reachedCallback = false;
	if (!oauthPage.isClosed() && await oktaForm.isVisible().catch(() => false)) {
		reachedCallback = await completeOktaSignIn(oauthPage, {
			logger,
			label,
			credentials: readPositronServiceAccountCredentials(),
			afterOtp: finishAtSnowflake,
		});
	} else if (!oauthPage.isClosed()) {
		logger.log(`[${label}] Okta session still open; no Okta sign-in needed`);
		reachedCallback = await finishAtSnowflake(oauthPage).then(() => true, () => false);
	}

	try {
		if (reachedCallback) {
			await oauthPage.waitForTimeout(2000);
		}
		if (!oauthPage.isClosed()) {
			await oauthPage.close();
		}
	} catch {
		logger.log('Snowflake OAuth page closed or timed out (may be expected)');
	}
}
