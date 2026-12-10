/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from '@playwright/test';
import { Code } from '../infra/code';
import { Toasts } from './dialog-toasts.js';
import { DynamicModals } from './dialog-dynamic-modals.js';
import {
	ModelProvider,
	LoginModelProviderOptions,
	getProviderAuthType,
	providerRequiresBaseUrl,
	getProviderBaseUrlEnvVarName,
	getOAuthConfig,
	getProviderEnvKey,
	getProviderEnvVarName,
	completeOAuthDeviceCodeLoginWithCode,
	completeDatabricksLoopbackOAuth,
} from './modelProviderShared.js';
import { fillSecretValue } from '../utils/secretInput.js';

// The testid sits on a zero-size layout wrapper -- its child dialog container is
// position:absolute, so the wrapper collapses and Playwright reports it hidden -- so
// DynamicModals is scoped to the wrapper and finds the visible dialog box inside it.
const MODAL_SCOPE = '[data-testid="configure-llm-providers-modal"]';
const CONNECT_VIEW = '[data-testid="provider-connect-view"]';
const CONNECTED_VIEW = '[data-testid="provider-connected-view"]';
const APIKEY_INPUT = '#connect-provider-apikey-input';
const BASEURL_INPUT = '#connect-provider-baseurl-input';
// The auth-method radios, rendered only when a provider advertises more than one method
// (Databricks on desktop: OAuth or API Key). They carry no testid or id, so they are
// addressed by name and value, which come from the AuthMethod enum.
const AUTH_METHOD_RADIO = (method: 'oauth' | 'apiKey') =>
	`input[name="connect-provider-auth-method"][value="${method}"]`;
// The Connect view's error banner. Scoped to the Connect view on purpose: the
// Connected view renders the same banner component, so an unscoped selector would
// match both and trip strict mode.
const CONNECT_ERROR_MESSAGE = `${CONNECT_VIEW} .connect-provider-banner.error .connect-provider-banner-message`;
// Connect failures worth another click rather than a report. See expectConnectedView.
const TRANSIENT_CONNECT_ERROR = /(EPERM|EACCES|EBUSY)[\s\S]*providers\.json/i;
// Extra Connect clicks to spend on a transient failure, and the shorter window each
// one gets. A retry settles in well under a second either way -- the write either
// lands or fails again -- so the first attempt keeps the caller's full timeout while
// the retries stay cheap enough to fit inside the 2 minute test budget.
const CONNECT_RETRIES = 2;
const CONNECT_RETRY_TIMEOUT = 8000;
// The dialog that shows the device code during a Posit AI sign-in.
const DEVICE_CODE_DIALOG = '.positron-modal-dialog-box:has-text("You will need this code to sign in")';

// These releases know some providers by an older id than the tests use.
const CORE_PROVIDER_IDS: Partial<Record<ModelProvider, string>> = {
	'anthropic': 'anthropic-api',
	'bedrock': 'amazon-bedrock',
	'openai': 'openai-api',
	'positai': 'posit-ai',
};

/**
 * Page object for Positron's own "Configure LLM Providers" modal, the provider sign-in
 * screen of Positron 2026.09 and 2026.10. On those releases Posit Assistant's configure
 * providers command opens this modal, not Assistant's provider manager panel. Current
 * Positron no longer has it (posit-dev/positron#16354), so this is only reached when the
 * tests run against one of those installed releases; `ProviderManager` picks it by
 * seeing it open.
 *
 * The modal's markup is frozen in those releases (the selectors here match
 * `release/2026.09` and `release/2026.10`), so it won't drift the way a current page
 * object does. The shared sign-in helpers it calls still change on main. Every method
 * expects the modal to be open already and leaves it closed.
 */
export class CoreProviderModal {
	private modal: DynamicModals;

	constructor(private code: Code, private toasts: Toasts) {
		this.modal = new DynamicModals(code, MODAL_SCOPE);
	}

	/** Whether the modal is on screen. */
	async isOpen(): Promise<boolean> {
		return await this.modal.dialogBox.count() > 0;
	}

	/**
	 * A footer button by its exact label. A substring match is not enough: the Connect
	 * view of a provider in the error state has a "Disconnect" button beside "Connect".
	 */
	private footerButton(label: string) {
		return this.modal.dialogBox.getByRole('button', { name: label, exact: true });
	}

	private row(provider: ModelProvider) {
		return this.code.driver.currentPage.locator(`[data-testid="provider-row-${CORE_PROVIDER_IDS[provider] ?? provider}"]`);
	}

	private action(provider: ModelProvider) {
		return this.code.driver.currentPage.locator(`[data-testid="provider-action-${CORE_PROVIDER_IDS[provider] ?? provider}"]`);
	}

	/** The section the provider row is currently rendered in, or undefined if not present. */
	private async providerSection(provider: ModelProvider): Promise<string | undefined> {
		const row = this.row(provider);
		if (!(await row.isVisible())) {
			return undefined;
		}
		return (await row.getAttribute('data-provider-section')) ?? undefined;
	}

	/**
	 * Runs `body` against the open modal, and closes the modal on the way out of a
	 * failure. Leaving it open would break every later test in the file, not just this
	 * one: the app is shared across a suite, and the configure providers command renders
	 * a fresh dialog every time it runs without checking for one that is already open. A
	 * second dialog carries the same testid, so the modal locator then matches two
	 * elements and Playwright fails on strict mode instead of on whatever the test was
	 * actually doing.
	 */
	private async withModal(timeout: number, body: () => Promise<void>) {
		try {
			await this.modal.expectToBeVisible(undefined, { timeout });
			await body();
		} catch (e) {
			await this.close().catch(() => { });
			throw e;
		}
	}

	/**
	 * Waits for the Connected view, re-clicking Connect when the connect handler
	 * failed on a known-transient Windows filesystem error.
	 *
	 * `providers.json` is persisted by ai-config's `atomicWrite`: a temp file plus a
	 * single unretried `fs.rename`. On Windows that rename returns EPERM whenever any
	 * other handle is open on the destination, and the competing reads are largely
	 * self-inflicted -- `refreshProviderCatalog` runs after every write, and the config
	 * watcher schedules a 300ms-debounced re-read. The connect handler then rejects, the
	 * modal stays on the Connect view rendering the raw error, and the Connected view
	 * never mounts. The releases with this modal shipped with that bug, so the retry
	 * stays for as long as they are tested.
	 *
	 * A Playwright-level retry does not help: the condition persists across app
	 * relaunches within a run, so each attempt fails the same way. The retry has to
	 * happen here, in place, once startup churn has settled.
	 *
	 * Every retry is recorded as a test annotation, so the real rate of the underlying
	 * product failure stays visible in the report instead of being silently absorbed.
	 */
	private async expectConnectedView(provider: ModelProvider, timeout: number, canRetry: boolean) {
		const connectedView = this.code.driver.currentPage.locator(CONNECTED_VIEW);
		const errorMessage = this.code.driver.currentPage.locator(CONNECT_ERROR_MESSAGE);

		for (let attempt = 0; ; attempt++) {
			try {
				// The first attempt keeps the caller's timeout, so a healthy connect is not cut short.
				await expect(connectedView).toBeVisible({
					timeout: attempt === 0 ? timeout : CONNECT_RETRY_TIMEOUT,
				});
				return;
			} catch (assertionError) {
				// The banner is cleared synchronously when Connect is clicked and set again
				// only on rejection, so by the time the assertion above has given up this
				// text is settled rather than left over from the previous attempt.
				// Read without waiting: with no banner, the default wait would hold the failure back.
				const message = (await errorMessage.textContent({ timeout: 1000 }).catch(() => null))?.trim() ?? '';

				// The connect can land between the assertion giving up and here.
				if (await connectedView.isVisible()) {
					return;
				}

				if (canRetry && attempt < CONNECT_RETRIES && TRANSIENT_CONNECT_ERROR.test(message)) {
					annotateTransientConnect(provider, attempt + 1, message);
					await this.clickConnectButton();
					continue;
				}

				// Report what the modal actually said. The bare assertion failure only says
				// the Connected view was not found, which hides the reason it was not.
				if (message) {
					throw new Error(
						`Connecting to ${provider} failed: the Connect view reported "${message}" and the Connected view never appeared.`
					);
				}
				throw assertionError;
			}
		}
	}

	async login(provider: ModelProvider, options: LoginModelProviderOptions = {}) {
		const { timeout = 15000 } = options;

		await test.step(`Connect to ${provider} in Positron's provider modal`, async () => {
			await this.withModal(timeout, async () => {
				// Positron's device-code dialog shows the code but not where to enter it, so the
				// login URL is built from the auth host. Assistant's panel supplies the URL itself.
				// The skip sits inside withModal because the modal is already open here, and
				// withModal closes it on the way out.
				if (getProviderAuthType(provider) === 'oauth') {
					const { verificationUrl, authHostEnvVar } = getOAuthConfig(provider);
					const missingAuthHost = !verificationUrl && authHostEnvVar !== undefined && !process.env[authHostEnvVar];
					test.skip(missingAuthHost, `${provider} sign-in through Positron's modal needs ${authHostEnvVar} in the environment`);
				}

				// Already connected (e.g. a provider autoconfigured from the environment,
				// such as AWS Bedrock via the credential chain): nothing to do. This is
				// read from the modal's live state, not a guess from process.env, so it
				// stays correct whether or not the launched app scrubbed auth env vars.
				if ((await this.providerSection(provider)) === 'connected') {
					await this.close();
					return;
				}

				// Click the row's action to route to the Connect view.
				await this.action(provider).click();
				await expect(this.code.driver.currentPage.locator(CONNECT_VIEW)).toBeVisible({ timeout });

				// Providers that offer a choice preselect their default (OAuth for
				// Databricks); only touch the radios when a test asked for the other one.
				// On web and remote the group is not rendered at all, since those builds
				// advertise a single method.
				let authType = getProviderAuthType(provider);
				if (options.authMethod) {
					// A missing radio group means the provider advertises a single method here
					// (Databricks on web and remote offers only the API key), so there is
					// nothing to select -- honour the requested method and carry on.
					const radio = this.code.driver.currentPage.locator(AUTH_METHOD_RADIO(options.authMethod));
					if (await radio.isVisible()) {
						await radio.check();
					}
					authType = options.authMethod === 'apiKey' ? 'apiKey' : authType;
				}

				switch (authType) {
					case 'apiKey': {
						const apiKey = options.apiKey ?? getProviderEnvKey(provider);
						if (!apiKey) {
							throw new Error(
								`No API key provided for ${provider}. Set the ${getProviderEnvVarName(provider)} environment variable or pass apiKey in options.`
							);
						}
						await fillSecretValue(this.code.driver.currentPage.locator(APIKEY_INPUT), apiKey);

						if (providerRequiresBaseUrl(provider)) {
							await fillSecretValue(this.code.driver.currentPage.locator(BASEURL_INPUT), this.baseUrl(provider, options, 'base URL'));
						}
						await this.clickConnectButton();
						break;
					}
					case 'aws':
					case 'none':
						await this.clickConnectButton();
						break;
					case 'oauth': {
						// The OAuth "Connect" button carries the same label; click, then drive the device flow.
						await this.clickConnectButton();
						const verificationCode = await this.readDeviceCode();
						await completeOAuthDeviceCodeLoginWithCode(getOAuthConfig(provider), verificationCode, options);
						break;
					}
					case 'oauthLoopback': {
						// Databricks needs the workspace URL before Connect: it discovers the
						// workspace's OIDC endpoints from it. Unlike the API key path, the
						// Connect button is enabled whether or not the field is filled, so an
						// empty value here fails later and less legibly.
						await fillSecretValue(this.code.driver.currentPage.locator(BASEURL_INPUT), this.baseUrl(provider, options, 'workspace URL'));
						// Interception has to be armed before the click, so the click is passed in
						// rather than made here.
						await completeDatabricksLoopbackOAuth(this.code, () => this.clickConnectButton(), options);
						break;
					}
					default:
						throw new Error(`Unknown authentication type for provider: ${provider}`);
				}

				// A successful connect auto-transitions to the Connected view. Re-clicking
				// Connect is only safe for the non-OAuth methods, where the form still holds
				// the entered values; the OAuth flows would need their device or loopback
				// dance driven again, so they keep the plain assertion.
				const canRetryConnect = authType === 'apiKey' || authType === 'aws' || authType === 'none';
				await this.expectConnectedView(provider, timeout, canRetryConnect);
				await this.close();
			});
		});
	}

	async logout(provider: ModelProvider, options: { timeout?: number } = {}) {
		const { timeout = 15000 } = options;

		await test.step(`Disconnect ${provider} in Positron's provider modal`, async () => {
			await this.withModal(timeout, async () => {
				// Not connected (already signed out, or never connected): nothing to do.
				// A provider under "needs attention" is left as it is too, credential included;
				// Assistant's panel clears those, and this does not.
				if ((await this.providerSection(provider)) !== 'connected') {
					await this.close();
					return;
				}

				// Route to the Connected view via the row's Edit action.
				await this.action(provider).click();
				await expect(this.code.driver.currentPage.locator(CONNECTED_VIEW)).toBeVisible({ timeout });

				// Env / credential-chain authenticated providers cannot be signed out from
				// the modal (no Sign out / Disconnect button); treat that as a no-op close.
				const signOut = this.footerButton('Sign out');
				const disconnectButton = this.footerButton('Disconnect');
				const disconnect = (await signOut.isVisible()) ? signOut : (await disconnectButton.isVisible()) ? disconnectButton : undefined;
				if (!disconnect) {
					await this.close();
					return;
				}

				await disconnect.click();
				// Disconnecting returns to the list; the row drops back to Model Providers.
				await expect(this.row(provider)).toHaveAttribute('data-provider-section', 'model-providers', { timeout });
				await this.close();
			});
		});
	}

	/** Dismisses the modal through the title bar's X; the footer has no Close button. */
	async close() {
		// Sign-in/out can surface toasts overlapping the title bar; dismiss them first.
		await this.toasts.closeAll();
		await this.modal.clickCloseButton();
		await this.modal.expectNotToBeVisible({ timeout: 15000 });
	}

	private async clickConnectButton() {
		await this.footerButton('Connect').click();
	}

	private baseUrl(provider: ModelProvider, options: LoginModelProviderOptions, label: string): string {
		const envVar = getProviderBaseUrlEnvVarName(provider);
		const baseUrl = options.baseUrl ?? process.env[envVar];
		if (!baseUrl) {
			throw new Error(`No ${label} provided for ${provider}. Set the ${envVar} environment variable or pass baseUrl in options.`);
		}
		return baseUrl;
	}

	/** Reads the device code from the dialog Positron shows for it, and dismisses that dialog. */
	private async readDeviceCode(): Promise<string> {
		const dialog = this.code.driver.currentPage.locator(DEVICE_CODE_DIALOG);
		await expect(dialog).toBeVisible({ timeout: 30000 });

		const verificationCode = (await dialog.innerHTML()).match(/<code>(?<code>[A-Z0-9-]+)<\/code>/i)?.groups?.code;
		if (!verificationCode) {
			// Keep the dialog's HTML out of the error: it holds the device code.
			throw new Error('Could not read the verification code from the device code dialog (no <code> element found)');
		}

		await dialog.locator('button:has-text("OK"), button:has-text("Ok")').click();
		return verificationCode;
	}
}

/**
 * Records a transient-connect retry on the current test so the report still shows that
 * the underlying product failure happened. Falls back to a log line when there is no
 * active test to annotate, such as a call from a suite-level hook.
 */
function annotateTransientConnect(provider: ModelProvider, attempt: number, message: string) {
	const description = `${provider}: retrying Connect (attempt ${attempt}) after a transient config-write failure -- ${message}`;
	try {
		test.info().annotations.push({ type: 'transient-connect-retry', description });
	} catch {
		// No active test to annotate; the log line is the only record available.
		console.log(`[coreProviderModal] ${description}`);
	}
}
