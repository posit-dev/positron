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
import { CoreProviderModal } from './coreProviderModal.js';
import { driverCanExecuteCommands } from '../utils/driverCommand.js';

const CONFIGURE_PROVIDERS_COMMAND = 'posit-assistant.configureProviders';

const MODAL_EDITOR = '.monaco-modal-editor-block';
const MODAL_CLOSE_BUTTON = `${MODAL_EDITOR} .modal-editor-action-container .codicon-close`;

const PROVIDER_LIST = '[data-testid="provider-list"]';
// The list holds only providers that are set up, being checked, or need attention; the rest are items in the Add menu.
const PROVIDER_ROW = (provider: ModelProvider) => `[data-testid="provider-list-connected"] [data-testid="provider-card-${provider}"]`;
// Posit Assistant states for a row whose credential works: `connected` for a key, `signed-in` for OAuth.
const CONNECTED_ROW_STATE = '[data-row-state="connected"], [data-row-state="signed-in"]';
// An Assistant build without `data-row-state` shows a row that needs attention only by its tint.
const ATTENTION_ROW = '.bg-error, .bg-warning';
const CHECKING_TEXT = 'Checking';
const CONNECT_ROW_ACTION = '[data-row-action="connect"], [data-row-action="sign-in"]';
const PROVIDER_ACTION = (kind: string, provider: ModelProvider) => `[data-testid="provider-action-${kind}-${provider}"]`;
const ROW_MENU = (provider: ModelProvider) => `[data-testid="provider-menu-${provider}"]`;
const ADD_MENU = '[data-testid="provider-add-menu"]';
const ADD_MENU_ITEM = (provider: ModelProvider) => `[data-testid="provider-add-item-${provider}"]`;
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

/** What Assistant's configure providers command opened: its own panel's frame, or Positron's own modal. */
type ProviderSurface = FrameLocator | 'coreModal';

/**
 * Page object for Posit Assistant's "AI Providers" panel, a webview the extension opens in a modal editor.
 * Keeps the `loginModelProvider` / `logoutModelProvider` signatures of the old core provider modal.
 *
 * Signing in and out also work against Positron 2026.09 and 2026.10, where Positron still owns sign-in and
 * the same command opens Positron's own modal. Which one is driven follows what opens, as Assistant decides
 * it, not the Positron version.
 */
export class ProviderManager {
	private coreModal: CoreProviderModal;

	constructor(private code: Code, private toasts: Toasts, private quickaccess: QuickAccess) {
		this.coreModal = new CoreProviderModal(code, toasts);
	}

	/**
	 * Opens the panel and returns its frame. Editor webviews are overlays that sit outside the editor DOM,
	 * so the panel can't be told apart from the chat sidebar by position; find the one holding the provider list.
	 */
	async open(timeout = 45000): Promise<FrameLocator> {
		const surface = await this.openSurface(timeout);
		if (surface === 'coreModal') {
			await this.coreModal.close();
			throw new Error('This Positron configures providers in its own modal, which has no Posit Assistant provider manager panel');
		}
		return surface;
	}

	/** Runs the configure providers command and returns whichever provider screen it opened. */
	private async openSurface(timeout = 45000): Promise<ProviderSurface> {
		// The palette hides the command until Assistant sees AI turn on, so retry until it's registered and shown.
		let surface: ProviderSurface | undefined;
		// The command is not awaited to its end: it can stay pending for as long as Positron's own modal
		// is open. It is also never started again while a run is still going. A second palette run would
		// type into the first one's quick input, and a second run on a Positron that is still setting up
		// its providers opens a second copy of its modal.
		let running: Promise<void> | undefined;
		await expect(async () => {
			if (!running) {
				const run = this.runConfigureProvidersCommand();
				const settled = () => {
					if (running === run) {
						running = undefined;
					}
				};
				run.then(settled, settled);
				running = run;
			}
			surface = await Promise.race([
				this.surface(10000),
				// A run that fails (the command isn't registered yet) ends the attempt; one that finishes leaves it to the wait.
				running.then(() => new Promise<never>(() => { })),
			]);
		}).toPass({ timeout });
		return surface!;
	}

	private async surface(timeout: number): Promise<ProviderSurface> {
		let found: ProviderSurface | undefined;
		await expect.poll(async () => {
			found = await this.findFrame() ?? (await this.coreModal.isOpen() ? 'coreModal' : undefined);
			return found !== undefined;
		}, { message: 'No provider screen opened', timeout }).toBe(true);
		return found!;
	}

	/**
	 * Runs the configure providers command by id when the test driver can do that, and through the
	 * command palette otherwise.
	 */
	private async runConfigureProvidersCommand(): Promise<void> {
		if (await driverCanExecuteCommands(this.code.driver.currentPage)) {
			await this.code.driver.executeCommand(CONFIGURE_PROVIDERS_COMMAND);
		} else {
			await this.quickaccess.runCommand(CONFIGURE_PROVIDERS_COMMAND);
		}
	}

	async frame(timeout = 15000): Promise<FrameLocator> {
		let found: FrameLocator | undefined;
		await expect.poll(async () => {
			found = await this.findFrame();
			return found !== undefined;
		}, { message: 'Provider manager webview did not load', timeout }).toBe(true);
		return found!;
	}

	/** The panel's frame if it is loaded now. */
	private async findFrame(): Promise<FrameLocator | undefined> {
		const webviews = this.code.driver.currentPage.locator('iframe.webview');
		const count = await webviews.count();
		for (let i = 0; i < count; i++) {
			const candidate = webviews.nth(i).contentFrame().locator('#active-frame').contentFrame();
			if (await candidate.locator(PROVIDER_LIST).count() > 0) {
				return candidate;
			}
		}
		return undefined;
	}

	async loginModelProvider(provider: ModelProvider, options: LoginModelProviderOptions = {}) {
		const { timeout = 15000 } = options;

		// PR lanes run without the vault; in a beforeAll this skips the whole suite.
		const missing = getMissingProviderEnv(provider, options);
		test.skip(missing.length > 0, `${provider} sign-in needs ${missing.join(' and ')} in the environment`);

		await test.step(`Connect to ${provider} in the provider manager`, async () => {
			const frame = await this.openSurface();
			if (frame === 'coreModal') {
				await this.coreModal.login(provider, options);
				return;
			}
			try {
				if (await this.isConnected(frame, provider, timeout)) {
					return;
				}

				if (getProviderAuthType(provider) === 'aws') {
					// Positron's authentication extension signs Bedrock in from the AWS credential chain, which can finish after the panel renders.
					await this.expectConnected(frame, provider, timeout,
						`${provider} isn't connected. It needs valid AWS credentials in the environment (keys or an active profile).`);
					return;
				}

				if (!await this.startConnect(frame, provider, timeout)) {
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
			const frame = await this.openSurface();
			if (frame === 'coreModal') {
				await this.coreModal.logout(provider, options);
				return;
			}
			try {
				await this.waitForStatus(frame, provider, timeout);

				const rowMenu = frame.locator(PROVIDER_ROW(provider)).locator(ROW_MENU(provider));
				if (await rowMenu.count() === 0) {
					// Not in the list, or a row with no secondary actions (e.g. host-managed); nothing to disconnect here.
					return;
				}
				await rowMenu.click();

				// OAuth rows use sign-out; API key rows use disconnect or clear, depending on whether a key source remains.
				// Rows that need attention keep these actions too, so their credential is cleared as well.
				const action = frame.locator(['sign-out', 'disconnect', 'clear'].map(kind => PROVIDER_ACTION(kind, provider)).join(', '));
				await expect(frame.getByRole('menu')).toBeVisible();
				if (await action.count() === 0) {
					// Connected from the environment (e.g. an env var key): the menu only offers Edit.
					await this.code.driver.currentPage.keyboard.press('Escape');
					return;
				}
				await action.first().click();
				const confirmView = frame.locator(CONFIRM_VIEW);
				await confirmView.getByRole('button').last().click();

				// The confirmation stays up, hiding the list, until the clear succeeds; on failure it never goes away.
				await expect(confirmView, `Disconnecting ${provider} didn't finish`).toHaveCount(0, { timeout });
				await expect(frame.locator(PROVIDER_LIST)).toBeVisible({ timeout });
				await expect(this.connectedRow(frame, provider), `${provider} is still connected`).toHaveCount(0, { timeout });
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
				const card = frame.locator(PROVIDER_ROW(provider));
				// Posit Assistant names the button "Managed, <provider>" and describes it with the host note.
				const managed = card.getByRole('button', { name: /^Managed\b/ });
				await expect(managed).toBeDisabled();
				await expect(managed).toHaveAccessibleDescription(new RegExp(`Managed by ${managedBy}`));
				await expect(card.locator(`[data-testid^="provider-action-"], ${ROW_MENU(provider)}`)).toHaveCount(0);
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

		const apiKeyInput = frame.locator(API_KEY_INPUT);
		const manualToggle = frame.getByRole('checkbox', { name: SNOWFLAKE_MANUAL_TOGGLE });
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

		await frame.getByLabel('Authentication method').selectOption('api-key');
		await fillSecretValue(frame.getByLabel('Workspace URL'), workspace);
		await fillSecretValue(frame.getByLabel('Personal access token'), token);
		await frame.getByRole('button', { name: 'Continue', exact: true }).click();
	}

	/**
	 * Starts the provider's connect flow: its form for a key, or the device code for OAuth.
	 * Returns false when the provider turned out to be connected already.
	 */
	private async startConnect(frame: FrameLocator, provider: ModelProvider, timeout: number): Promise<boolean> {
		// A provider with leftovers (a rejected key, a saved base URL) keeps a row, with Connect on it.
		const rowConnect = frame.locator(PROVIDER_ROW(provider)).locator(CONNECT_ROW_ACTION);
		if (await rowConnect.count() > 0) {
			await rowConnect.first().click();
			return true;
		}

		await frame.locator(ADD_MENU).click();
		const item = frame.locator(ADD_MENU_ITEM(provider));
		const connected = this.connectedRow(frame, provider);
		// A credential check that ends after the list was read moves the provider from the menu to the list.
		await expect(item.or(connected), `${provider} is neither in the Add menu nor connected`).toBeVisible({ timeout });
		if (!await item.isVisible()) {
			await this.code.driver.currentPage.keyboard.press('Escape');
			return false;
		}
		await item.click();
		return true;
	}

	/** Closes the modal editor through its header, which disposes the panel. Escape goes to the focused webview instead. */
	async close() {
		const page = this.code.driver.currentPage;
		await this.toasts.closeAll();
		await page.locator(MODAL_CLOSE_BUTTON).click();
		await expect(page.locator(MODAL_EDITOR)).toHaveCount(0, { timeout: 15000 });
	}

	/** The provider's row while it is connected: in the list, checked, healthy, and with no Connect left to do. */
	private connectedRow(frame: FrameLocator, provider: ModelProvider): Locator {
		const row = PROVIDER_ROW(provider);
		// The Assistant release pinned in product.json can be older than the attribute; remove this once it has it.
		const withoutState = frame.locator(`${row}:not([data-row-state]):not(${ATTENTION_ROW})`)
			.filter({ hasNotText: CHECKING_TEXT })
			.filter({ hasNot: frame.locator(CONNECT_ROW_ACTION) });
		return frame.locator(`${row}:is(${CONNECTED_ROW_STATE})`).or(withoutState);
	}

	/** Fails with `message` unless the provider's row shows as connected within `timeout`. */
	private async expectConnected(frame: FrameLocator, provider: ModelProvider, timeout: number, message = `${provider} isn't connected`) {
		await expect(this.connectedRow(frame, provider), message).toBeVisible({ timeout });
	}

	/** Waits for the dialog to be usable and for the provider's credential check, if one is running, to settle. */
	private async waitForStatus(frame: FrameLocator, provider: ModelProvider, timeout: number) {
		await expect(frame.locator(ADD_MENU)).toBeEnabled({ timeout });
		const checking = frame.locator(PROVIDER_ROW(provider)).filter({ hasText: CHECKING_TEXT });
		await expect(checking, `${provider} is still being checked`).toHaveCount(0, { timeout });
	}

	private async isConnected(frame: FrameLocator, provider: ModelProvider, timeout: number): Promise<boolean> {
		await this.waitForStatus(frame, provider, timeout);
		return await this.connectedRow(frame, provider).count() > 0;
	}
}
