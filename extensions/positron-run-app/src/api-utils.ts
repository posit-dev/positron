/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as positron from 'positron';
import * as vscode from 'vscode';
import { log } from './extension.js';
import { IS_POSITRON_WEB, IS_RUNNING_ON_PWB, APP_URL_PLACEHOLDER, URL_LIKE_REGEX, HTTP_URL_REGEX } from './constants.js';
import { Config } from './types.js';

export async function showEnableShellIntegrationMessage(rerunApplicationCallback: () => any): Promise<void> {
	// Don't show if the user disabled this message.
	if (!vscode.workspace.getConfiguration().get<boolean>(Config.ShowEnableShellIntegrationMessage)) {
		return;
	}

	// Prompt the user to enable shell integration.
	const enableShellIntegration = vscode.l10n.t('Enable Shell Integration');
	const notNow = vscode.l10n.t('Not Now');
	const dontAskAgain = vscode.l10n.t('Don\'t Ask Again');
	const selection = await vscode.window.showInformationMessage(
		vscode.l10n.t(
			'Shell integration is disabled. Would you like to enable shell integration for this ' +
			'workspace to automatically preview your application in the Viewer pane?',
		),
		enableShellIntegration,
		notNow,
		dontAskAgain,
	);

	if (selection === enableShellIntegration) {
		// Enable shell integration.
		const shellIntegrationConfig = vscode.workspace.getConfiguration('terminal.integrated.shellIntegration');
		await shellIntegrationConfig.update('enabled', true, vscode.ConfigurationTarget.Workspace);

		// Prompt the user to rerun the application.
		const rerunApplication = vscode.l10n.t('Rerun Application');
		const notNow = vscode.l10n.t('Not Now');
		const selection = await vscode.window.showInformationMessage(
			vscode.l10n.t('Shell integration is now enabled. Would you like to rerun the application?'),
			rerunApplication,
			notNow,
		);

		if (selection === rerunApplication) {
			// Rerun the application.
			rerunApplicationCallback();
		}
	} else if (selection === dontAskAgain) {
		// Disable the prompt for future runs.
		const runAppConfig = vscode.workspace.getConfiguration('positron.appLauncher');
		await runAppConfig.update('showShellIntegrationPrompt', false, vscode.ConfigurationTarget.Global);
	}
}

export async function showShellIntegrationNotSupportedMessage(): Promise<void> {
	// Don't show if the user disabled this message.
	if (!vscode.workspace.getConfiguration().get<boolean>(Config.ShowShellIntegrationNotSupportedMessage)) {
		return;
	}

	const learnMore = vscode.l10n.t('Learn More');
	const dismiss = vscode.l10n.t('Dismiss');
	const dontShowAgain = vscode.l10n.t('Don\'t Show Again');
	const selection = await vscode.window.showWarningMessage(
		vscode.l10n.t(
			'Shell integration isn\'t supported in this terminal, ' +
			'so automatic preview in the Viewer pane isn\'t available. ' +
			'To use this feature, please switch to a terminal that supports shell integration.'
		),
		learnMore,
		dismiss,
		dontShowAgain,
	);

	if (selection === learnMore) {
		await vscode.env.openExternal(vscode.Uri.parse('https://code.visualstudio.com/docs/terminal/shell-integration'));
	} else if (selection === dontShowAgain) {
		// Disable the prompt for future runs.
		const runAppConfig = vscode.workspace.getConfiguration('positron.appLauncher');
		await runAppConfig.update('showShellIntegrationNotSupportedMessage', false, vscode.ConfigurationTarget.Global);
	}
}

/**
 * Show a message explaining that the app's URL has not appeared in its output
 * yet.
 *
 * The app itself is left running and we keep watching for its URL, so this is a
 * warning rather than an error: the app may simply be slower to start than the
 * URL detection timeout allows.
 * @param appName The name of the app e.g. `'Shiny'`.
 * @param options.sessionId The console session running the app, if known. Used
 *  to offer to focus the session, which is where the app's own output is.
 * @param options.terminal The terminal running the app, if any. Used to offer
 *  to show the terminal, which is where the app's own output is.
 * @param options.timeoutSetting The setting that governed the timeout, if it was
 *  one of ours. Omit when the caller passed an explicit timeout, since we can't
 *  know which of the caller's settings (if any) produced it, and pointing at our
 *  own setting would be wrong: an explicit timeout takes precedence over it.
 */
export async function showUrlDetectionTimedOutMessage(
	appName: string,
	options?: { sessionId?: string; terminal?: vscode.Terminal; timeoutSetting?: string },
): Promise<void> {
	const showConsole = vscode.l10n.t('Show Console');
	const showTerminal = vscode.l10n.t('Show Terminal');
	const changeTimeout = vscode.l10n.t('Change Timeout');
	const showLog = vscode.l10n.t('Show Log');
	const actions = [
		...(options?.sessionId ? [showConsole] : []),
		...(options?.terminal ? [showTerminal] : []),
		...(options?.timeoutSetting ? [changeTimeout] : []),
		showLog,
	];

	const message = options?.terminal
		? vscode.l10n.t(
			'Could not find the {0} app URL in the terminal output yet, so the app has not been previewed. ' +
			'The app is still running, and Positron will preview it as soon as its URL appears.',
			appName,
		)
		: vscode.l10n.t(
			'Could not find the {0} app URL in the console output yet, so the app has not been previewed. ' +
			'The app is still running, and Positron will preview it as soon as its URL appears.',
			appName,
		);
	const selection = await vscode.window.showWarningMessage(message, ...actions);

	if (selection === showConsole && options?.sessionId) {
		await showConsoleSession(options.sessionId);
	} else if (selection === showTerminal && options?.terminal) {
		options.terminal.show();
	} else if (selection === changeTimeout && options?.timeoutSetting) {
		await vscode.commands.executeCommand('workbench.action.openSettings', `@id:${options.timeoutSetting}`);
	} else if (selection === showLog) {
		log.show();
	}
}

/**
 * Show a message explaining that the app stopped before its URL appeared in
 * its output, which usually means it failed to start, e.g. due to an import
 * error or a port that is already in use.
 * @param appName The name of the app e.g. `'Shiny'`.
 * @param options.sessionId The console session that ran the app, if any. Used
 *  to offer to focus the session, which is where the app's own output is.
 * @param options.terminal The terminal that ran the app, if any. Used to offer
 *  to show the terminal, which is where the app's own output is.
 */
export async function showAppFailedToStartMessage(
	appName: string,
	options: { sessionId?: string; terminal?: vscode.Terminal },
): Promise<void> {
	const showConsole = vscode.l10n.t('Show Console');
	const showTerminal = vscode.l10n.t('Show Terminal');
	const showLog = vscode.l10n.t('Show Log');
	const actions = [
		...(options.sessionId ? [showConsole] : []),
		...(options.terminal ? [showTerminal] : []),
		showLog,
	];

	const message = options.terminal
		? vscode.l10n.t('The {0} app failed to start. Check the terminal output for details.', appName)
		: vscode.l10n.t('The {0} app failed to start. Check the console output for details.', appName);
	const selection = await vscode.window.showErrorMessage(message, ...actions);

	if (selection === showConsole && options.sessionId) {
		await showConsoleSession(options.sessionId);
	} else if (selection === showTerminal && options.terminal) {
		options.terminal.show();
	} else if (selection === showLog) {
		log.show();
	}
}

/**
 * Make a console session the foreground session and reveal the Console view.
 * Focusing the session alone does not reveal the view, so the user would see
 * nothing if the panel is minimized or another tab is active.
 * @param sessionId The console session to show.
 */
async function showConsoleSession(sessionId: string): Promise<void> {
	// Focus the session first, so that the Console view shows it when revealed.
	positron.runtime.focusSession(sessionId);
	await vscode.commands.executeCommand('workbench.panel.positronConsole.focus');
}

/** The origin of a URI, e.g. `https://example.com:8443`. */
export function originOf(uri: vscode.Uri): string {
	return `${uri.scheme}://${uri.authority}`;
}

/**
 * Check if the Positron proxy should be used for the given app.
 * Generally, we should avoid skipping the proxy unless there is a good reason to do so, as the
 * proxy gives us the ability to intercept requests and responses to the app, which is useful for
 * things like debugging, applying styling or fixing up urls.
 * @param appName The name of the app; indicated in extensions/positron-python/src/client/positron/webAppCommands.ts
 * @returns Whether to use the Positron proxy for the app.
 */
export function shouldUsePositronProxy(appName: string) {
	// If we're running on Positron Desktop, don't use the proxy.
	if (!IS_POSITRON_WEB) {
		return false;
	}

	// Otherwise, check if the app is one of the known apps that don't work with the proxy.
	switch (appName.trim().toLowerCase()) {
		// Streamlit apps don't work in Positron on Workbench with SSL enabled when run through the proxy.
		case 'streamlit':
		// FastAPI apps don't work in Positron on Workbench when run through the proxy.
		case 'fastapi':
			if (IS_RUNNING_ON_PWB) {
				return false;
			}
			return true;
		default:
			// By default, proxy the app.
			return true;
	}
}

/**
 * Extracts a URL from a string using the provided appUrlStrings.
 * @param str The string to match the URL in.
 * @param appUrlStrings An array of app url strings to match and extract the URL from.
 * @returns The matched URL, or undefined if no URL is found.
 */
export function extractAppUrlFromString(str: string, appUrlStrings?: string[]) {
	if (appUrlStrings && appUrlStrings.length > 0) {
		// Try to match any of the provided appUrlStrings.
		log.debug('Attempting to match URL with:', appUrlStrings);
		for (const appUrlString of appUrlStrings) {
			if (!appUrlString.includes(APP_URL_PLACEHOLDER)) {
				log.warn(`Skipping '${appUrlString}' since it doesn't contain an ${APP_URL_PLACEHOLDER} placeholder.`);
				continue;
			}

			const pattern = appUrlString.replace(APP_URL_PLACEHOLDER, URL_LIKE_REGEX.source);
			const appUrlRegex = new RegExp(pattern);

			const match = str.match(appUrlRegex);
			if (match) {
				const endsWithAppUrl = appUrlString.endsWith(APP_URL_PLACEHOLDER);
				// Placeholder is at the end of the string. This is the most common case.
				// Example: 'The app is running at {{APP_URL}}'
				// [0] = 'The app is running at ', [1] = '{{APP_URL}}'
				// Also covers the case where the placeholder is the entire string.
				if (endsWithAppUrl) {
					return match[1];
				}

				const startsWithAppUrl = appUrlString.startsWith(APP_URL_PLACEHOLDER);
				// Placeholder is at the start of the string.
				// Example: '{{APP_URL}} is where the app is running'
				// [0] = '{{APP_URL}}', [1] = ' is where the app is running'
				if (startsWithAppUrl) {
					return match[0];
				}

				// Placeholder is in the middle of the string.
				// Example: 'Open {{APP_URL}} to view the app'
				// [0] = 'Open ', [1] = '{{APP_URL}}', [2] = ' to view the app'
				return match[1];
			}
		}

		return undefined;
	}

	// Fall back to the default URL regex only when no appUrlStrings were provided.
	log.debug('No appUrlStrings provided. Falling back to default URL regex to match URL.');
	return str.match(HTTP_URL_REGEX)?.[0];
}

export function getTerminalAppUrlOpenLocationConfig() {
	return vscode.workspace.getConfiguration('positron.appLauncher').get<string>('terminalAppUrlOpenLocation');
}
