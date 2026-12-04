/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, FrameLocator, Locator, test } from '@playwright/test';
import { Code } from '../infra/code';
import { Toasts } from './dialog-toasts.js';
import { QuickAccess } from './quickaccess.js';
import {
	ModelProvider,
	LoginModelProviderOptions,
	getProviderAuthType,
	providerRequiresBaseUrl,
	getProviderBaseUrlEnvVarName,
	getOAuthConfig,
	getProviderEnvKey,
	getProviderEnvVarName,
	getMissingProviderEnv,
	completeOAuthDeviceCodeLoginWithCode,
} from './modelProviderShared.js';
import { fillSecretValue } from '../utils/secretInput.js';

const CONFIGURE_PROVIDERS_COMMAND = 'posit-assistant.configureProviders';

const MODAL_EDITOR = '.monaco-modal-editor-block';
const MODAL_CLOSE_BUTTON = `${MODAL_EDITOR} .modal-editor-action-container .codicon-close`;

const PROVIDER_LIST = '[data-testid="provider-list"]';
const PROVIDER_CARD = (provider: ModelProvider) => `[data-testid="provider-card-${provider}"]`;
// Assistant groups rows into Connected, Needs attention, Checking, and Not connected sections, and connected rows no longer say "Connected".
const CONNECTED_SECTION_CARD = (provider: ModelProvider) => `[data-testid="provider-section-connected"] ${PROVIDER_CARD(provider)}`;
const CHECKING_CARD = (provider: ModelProvider) => `[data-testid="provider-section-checking"] ${PROVIDER_CARD(provider)}`;
const PROVIDER_ACTION = (kind: string, provider: ModelProvider) => `[data-testid="provider-action-${kind}-${provider}"]`;
const API_KEY_INPUT = '[data-testid="provider-api-key-input"]';
const BASE_URL_INPUT = '[data-testid="provider-base-url-input"]';
const FOUNDRY_AUTH_METHOD = '[data-testid="foundry-auth-method"]';
const SAVE_BUTTON = '[data-testid="provider-config-save"]';
const DEVICE_USER_CODE = '[data-testid="device-user-code"]';
// Hidden span holding the auth server's verification URL, so the test needn't click "Open Browser to Authorize".
const DEVICE_VERIFICATION_URL = '[data-testid="device-verification-url"]';
const SNOWFLAKE_ACCOUNT_INPUT = '[data-testid="provider-custom-account-input"]';
// The Snowflake form offers connections.toml entries first when it finds any; this switches it to a typed token.
const SNOWFLAKE_MANUAL_TOGGLE = 'Enter a Bearer token manually instead';
// The disconnect confirmation replaces the provider list; its buttons are Cancel then the confirm action.
const CONFIRM_VIEW = 'div.space-y-4:has(> div > h2)';

/**
 * Page object for Posit Assistant's "AI Providers" panel, a webview the extension opens in a modal editor.
 * Keeps the `loginModelProvider` / `logoutModelProvider` signatures of the old core provider modal.
 */
export class ProviderManager {
	constructor(private code: Code, private toasts: Toasts, private quickaccess: QuickAccess) { }

	/**
	 * Opens the panel and returns its frame. Editor webviews are overlays that sit outside the editor DOM,
	 * so the panel can't be told apart from the chat sidebar by position; find the one holding the provider list.
	 */
	async open(timeout = 45000): Promise<FrameLocator> {
		// The palette hides the command until Assistant sees AI turn on, so retry until it's registered and shown.
		let frame: FrameLocator | undefined;
		await expect(async () => {
			await this.runConfigureProvidersCommand();
			frame = await this.frame(10000);
		}).toPass({ timeout });
		return frame!;
	}

	/**
	 * Runs the configure providers command by id when the test driver is there, and through the
	 * command palette otherwise: Workbench builds don't include the driver (`window.driver`).
	 */
	private async runConfigureProvidersCommand(): Promise<void> {
		const hasDriver = await this.code.driver.currentPage.evaluate(() => Reflect.has(window, 'driver'));
		if (hasDriver) {
			await this.code.driver.executeCommand(CONFIGURE_PROVIDERS_COMMAND);
		} else {
			await this.quickaccess.runCommand(CONFIGURE_PROVIDERS_COMMAND);
		}
	}

	async frame(timeout = 15000): Promise<FrameLocator> {
		const page = this.code.driver.currentPage;
		const webviews = page.locator('iframe.webview');
		let found: FrameLocator | undefined;
		await expect.poll(async () => {
			const count = await webviews.count();
			for (let i = 0; i < count; i++) {
				const candidate = webviews.nth(i).contentFrame().locator('#active-frame').contentFrame();
				if (await candidate.locator(PROVIDER_LIST).count() > 0) {
					found = candidate;
					return true;
				}
			}
			return false;
		}, { message: 'Provider manager webview did not load', timeout }).toBe(true);
		return found!;
	}

	async loginModelProvider(provider: ModelProvider, options: LoginModelProviderOptions = {}) {
		const { timeout = 15000 } = options;

		// PR lanes run without the vault; in a beforeAll this skips the whole suite.
		const missing = getMissingProviderEnv(provider, options);
		test.skip(missing.length > 0, `${provider} sign-in needs ${missing.join(' and ')} in the environment`);

		await test.step(`Connect to ${provider} in the provider manager`, async () => {
			const frame = await this.open();
			try {
				const card = frame.locator(PROVIDER_CARD(provider));
				if (await this.isConnected(frame, provider, timeout)) {
					return;
				}

				if (provider === 'snowflake-cortex') {
					await this.connectSnowflake(frame, options);
					await this.expectConnected(frame, provider, timeout);
					return;
				}
				if (provider === 'databricks') {
					await this.connectDatabricks(frame, options);
					await this.expectConnected(frame, provider, timeout);
					return;
				}

				switch (getProviderAuthType(provider)) {
					case 'apiKey': {
						const apiKey = options.apiKey ?? getProviderEnvKey(provider);
						if (!apiKey) {
							throw new Error(
								`No API key provided for ${provider}. Set the ${getProviderEnvVarName(provider)} environment variable or pass apiKey in options.`
							);
						}
						await this.clickConnect(frame, provider);

						if (provider === 'ms-foundry') {
							await frame.locator(FOUNDRY_AUTH_METHOD).selectOption('apikey');
						}
						if (providerRequiresBaseUrl(provider)) {
							const baseUrlEnvVar = getProviderBaseUrlEnvVarName(provider);
							const baseUrl = options.baseUrl ?? process.env[baseUrlEnvVar];
							if (!baseUrl) {
								throw new Error(
									`No base URL provided for ${provider}. Set the ${baseUrlEnvVar} environment variable or pass baseUrl in options.`
								);
							}
							await fillSecretValue(frame.locator(BASE_URL_INPUT), baseUrl);
						}
						await fillSecretValue(frame.locator(API_KEY_INPUT), apiKey);
						await frame.locator(SAVE_BUTTON).click();
						break;
					}
					case 'oauth': {
						await card.locator(PROVIDER_ACTION('sign-in', provider)).click();
						const userCode = frame.locator(DEVICE_USER_CODE);
						await expect(userCode).toHaveText(/\S/, { timeout: 30000 });
						const verificationCode = (await userCode.textContent())!.trim();
						const verificationUrl = (await frame.locator(DEVICE_VERIFICATION_URL).textContent())?.trim();
						// An account with setup still pending gets "Close" / "Complete Setup" instead, and fails here.
						await completeOAuthDeviceCodeLoginWithCode(getOAuthConfig(provider), verificationCode, options, verificationUrl,
							() => expect(frame.getByText('Authentication Successful!')).toBeVisible({ timeout: 30000 }));
						await frame.getByRole('button', { name: 'Back', exact: true }).click();
						break;
					}
					case 'aws':
						// Positron's authentication extension signs Bedrock in from the AWS credential chain, which can finish after the panel renders.
						await this.expectConnected(frame, provider, timeout,
							`${provider} isn't connected. It needs valid AWS credentials in the environment (keys or an active profile).`);
						return;
					default:
						throw new Error(`The provider manager page object doesn't support ${provider} yet`);
				}

				await this.expectConnected(frame, provider, timeout);
			} finally {
				await this.close();
			}
		});
	}

	async logoutModelProvider(provider: ModelProvider, options: { timeout?: number } = {}) {
		const { timeout = 15000 } = options;

		await test.step(`Disconnect ${provider} in the provider manager`, async () => {
			const frame = await this.open();
			try {
				await this.waitForStatus(frame, provider, timeout);

				// OAuth rows use sign-out; API key rows use disconnect or clear, depending on whether a key source remains.
				// Rows under Needs attention keep these actions too, so their credential is cleared as well.
				const card = frame.locator(PROVIDER_CARD(provider));
				const action = card.locator(['sign-out', 'disconnect', 'clear'].map(kind => PROVIDER_ACTION(kind, provider)).join(', '));
				if (await action.count() === 0) {
					// Not connected, or connected from the environment (e.g. an env var key); nothing to disconnect here.
					return;
				}
				await action.first().click();
				const confirmView = frame.locator(CONFIRM_VIEW);
				await confirmView.getByRole('button').last().click();

				// The confirmation stays up, hiding the list, until the clear succeeds; on failure it never goes away.
				await expect(confirmView, `Disconnecting ${provider} didn't finish`).toHaveCount(0, { timeout });
				await expect(card).toBeVisible({ timeout });
				await expect(this.connectedCard(frame, provider), `${provider} is still connected`).toHaveCount(0, { timeout });
			} finally {
				await this.close();
			}
		});
	}

	/** Checks that a host-managed provider shows as connected, names its manager, and offers no actions. */
	async expectManagedBy(provider: ModelProvider, managedBy: string, options: { timeout?: number } = {}) {
		const { timeout = 15000 } = options;

		await test.step(`Check ${provider} is managed by ${managedBy}`, async () => {
			const frame = await this.open();
			try {
				await this.expectConnected(frame, provider, timeout);
				const card = frame.locator(PROVIDER_CARD(provider));
				// Posit Assistant names the button "Managed, <provider>" and describes it with the host note.
				const managed = card.getByRole('button', { name: /^Managed\b/ });
				await expect(managed).toBeDisabled();
				await expect(managed).toHaveAccessibleDescription(new RegExp(`Managed by ${managedBy}`));
				await expect(card.locator('[data-testid^="provider-action-"]')).toHaveCount(0);
			} finally {
				await this.close();
			}
		});
	}

	/** Connects Snowflake Cortex with an account identifier and a bearer token (programmatic access token). */
	private async connectSnowflake(frame: FrameLocator, options: LoginModelProviderOptions) {
		const provider = 'snowflake-cortex';
		const apiKey = options.apiKey ?? getProviderEnvKey(provider);
		const account = options.baseUrl ?? process.env[getProviderBaseUrlEnvVarName(provider)];
		if (!apiKey || !account) {
			throw new Error(
				`Snowflake Cortex needs ${getProviderEnvVarName(provider)} and ${getProviderBaseUrlEnvVarName(provider)}, or apiKey and baseUrl in options.`
			);
		}

		await this.clickConnect(frame, provider);
		const apiKeyInput = frame.locator(API_KEY_INPUT);
		const manualToggle = frame.getByLabel(SNOWFLAKE_MANUAL_TOGGLE);
		await expect(apiKeyInput.or(manualToggle)).toBeVisible({ timeout: 15000 });
		if (await manualToggle.isVisible()) {
			await manualToggle.check();
		}
		await fillSecretValue(apiKeyInput, apiKey);
		await fillSecretValue(frame.locator(SNOWFLAKE_ACCOUNT_INPUT), account);
		await frame.getByRole('button', { name: 'Save', exact: true }).click();
	}

	/** Connects Databricks with a workspace URL and a personal access token. The panel has no OAuth sign-in on Positron yet. */
	private async connectDatabricks(frame: FrameLocator, options: LoginModelProviderOptions) {
		const provider = 'databricks';
		if (options.authMethod === 'oauth') {
			throw new Error('The provider manager does not offer Databricks OAuth sign-in on Positron yet');
		}
		const token = options.apiKey ?? getProviderEnvKey(provider);
		const workspace = options.baseUrl ?? process.env[getProviderBaseUrlEnvVarName(provider)];
		if (!token || !workspace) {
			throw new Error(
				`Databricks needs ${getProviderEnvVarName(provider)} and ${getProviderBaseUrlEnvVarName(provider)}, or apiKey and baseUrl in options.`
			);
		}

		await this.clickConnect(frame, provider);
		await frame.getByLabel('Authentication method').selectOption('api-key');
		await fillSecretValue(frame.getByLabel('Workspace URL'), workspace);
		await fillSecretValue(frame.getByLabel('Personal access token'), token);
		await frame.getByRole('button', { name: 'Continue', exact: true }).click();
	}

	/** Not-connected rows offer Connect; rows that need signing in again offer Sign In under the same label. */
	private async clickConnect(frame: FrameLocator, provider: ModelProvider) {
		await frame.locator(PROVIDER_CARD(provider))
			.locator(`${PROVIDER_ACTION('connect', provider)}, ${PROVIDER_ACTION('sign-in', provider)}`)
			.first()
			.click();
	}

	/** Closes the modal editor through its header, which disposes the panel. Escape goes to the focused webview instead. */
	async close() {
		const page = this.code.driver.currentPage;
		await this.toasts.closeAll();
		await page.locator(MODAL_CLOSE_BUTTON).click();
		await expect(page.locator(MODAL_EDITOR)).toHaveCount(0, { timeout: 15000 });
	}

	/**
	 * The provider's row while it is connected. The bootstrapped Assistant (1.13.1) has no status sections and
	 * marks a connected row with "Connected" text instead; drop that fallback once the bootstrap includes them.
	 */
	private connectedCard(frame: FrameLocator, provider: ModelProvider): Locator {
		return frame.locator(CONNECTED_SECTION_CARD(provider))
			.or(frame.locator(PROVIDER_CARD(provider)).filter({ hasText: /Connected/ }));
	}

	/** Fails with `message` unless the provider's row shows as connected within `timeout`. */
	private async expectConnected(frame: FrameLocator, provider: ModelProvider, timeout: number, message = `${provider} isn't connected`) {
		await expect(this.connectedCard(frame, provider), message).toBeVisible({ timeout });
	}

	/** Waits for the row to appear and for any credential check, which parks it under Checking, to settle. */
	private async waitForStatus(frame: FrameLocator, provider: ModelProvider, timeout: number) {
		await expect(frame.locator(PROVIDER_CARD(provider))).toBeVisible({ timeout });
		await expect(frame.locator(CHECKING_CARD(provider)), `${provider} is still being checked`).toHaveCount(0, { timeout });
	}

	private async isConnected(frame: FrameLocator, provider: ModelProvider, timeout: number): Promise<boolean> {
		await this.waitForStatus(frame, provider, timeout);
		return await this.connectedCard(frame, provider).count() > 0;
	}
}
