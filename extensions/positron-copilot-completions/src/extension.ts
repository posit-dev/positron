/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import * as vscode from 'vscode';
import { Command } from 'vscode-languageclient/node';
import {
	CONFIG_DIRECTORY_KEY,
	findGitHubSession,
	getConfigDirectory,
	getSignInMethod,
	isGitHubProvider,
	SIGN_IN_METHOD_KEY,
	signInToGitHub,
	signInWithDeviceFlow,
} from './auth.js';
import { AuthStatus, COPILOT_DOCUMENT_SELECTOR, CopilotLanguageClient, CopilotQuota, CopilotServerAuth, DidChangeStatusParams, StatusKind } from './client.js';
import { errorMessage, isCancellation } from './errors.js';
import { formatTimeLeft } from './formatTimeLeft.js';
import { AIExclusions, CopilotSuggestionsGate, ENABLED_KEY, isEnabledForDocument } from './gate.js';
import { CopilotInlineCompletionProvider } from './provider.js';
import { createStatusLabel, createStatusTooltip, mergeQuota } from './quota.js';
import { DEFAULT_SNOOZE_MS, Snooze } from './snooze.js';

/** Opens the status bar item's menu. */
const SHOW_MENU_COMMAND = 'copilotCompletions.showMenu';

/**
 * Global state key set when the user signs in to use completions and cleared
 * when they sign out. While unset the status bar item stays hidden, so users
 * who haven't chosen Copilot completions aren't shown a sign-in warning.
 */
const HAS_SIGNED_IN_KEY = 'copilotCompletions.hasSignedIn';

/** Context key that is true while suggestions are allowed; shows the commands in the Command Palette. */
const ALLOWED_CONTEXT_KEY = 'copilotCompletions.allowed';

/** Opens the Accounts menu's account list, where the user signs out of GitHub. */
const MANAGE_ACCOUNTS_COMMAND = 'workbench.action.manageAccounts';

/** An entry in the status bar item's menu. */
interface MenuItem extends vscode.QuickPickItem {
	run?: () => unknown;
}

/**
 * How long a fetched quota stays fresh. Refocusing the window after this
 * fetches it again, since the server pushes quota changes only on token
 * refresh and after chat requests, not after completions.
 */
const QUOTA_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Starts the Copilot language server only while suggestions are allowed.
 *
 * With the `accounts` sign-in method the server needs a GitHub session from
 * the Accounts menu, and restarts when the session changes. With
 * `languageServer` it runs signed out until the user completes the server's
 * device flow.
 *
 * The status bar item appears only while the user is signed in to use
 * completions, and warns when that sign-in has a problem (no Copilot access,
 * a failed sign-in check, server errors). Signing out hides it again: Sign
 * Out with `languageServer`, or signing out of GitHub with `accounts`.
 */
class CopilotCompletionsController implements vscode.Disposable {
	private readonly _disposables: vscode.Disposable[] = [];
	private readonly _gate: CopilotSuggestionsGate;
	private readonly _exclusions: AIExclusions;
	private readonly _snooze: Snooze;
	private readonly _statusItem: vscode.StatusBarItem;

	/** The running client; set only once it has started successfully. */
	private _client: CopilotLanguageClient | undefined;
	/**
	 * Identifies the auth the running client was started with (sign-in
	 * method plus session and token, or config directory); a change means a
	 * restart.
	 */
	private _authKey: string | undefined;
	/**
	 * Set while the user has to sign in before suggestions work (no Accounts
	 * session, or the language server reports it is signed out): the message
	 * the status bar shows, with Sign In first in its menu. Server status
	 * updates don't replace it; only a new auth status does.
	 */
	private _signInPrompt: string | undefined;
	/**
	 * The GitHub user the running server is signed in as, once known. Empty
	 * when the server reports signed in without naming the user.
	 */
	private _signedInUser: string | undefined;
	/**
	 * Set while the language server's sign-in state couldn't be checked (for
	 * example while offline). Checked again when the window regains focus.
	 */
	private _authStatusUnknown = false;
	/** The last server status shown, kept to redraw the status bar when the quota changes. */
	private _status: DidChangeStatusParams | undefined;
	/** The signed-in user's plan and quotas, once known. */
	private _quota: CopilotQuota | undefined;
	/** When the quota was last fetched, in ms since the epoch. */
	private _quotaFetchedAt = 0;
	/** Serializes start/stop so overlapping events can't race. */
	private _updating = Promise.resolve();
	/** Set once shutting down; no update may start a server after this. */
	private _disposed = false;

	constructor(
		private readonly _context: vscode.ExtensionContext,
		private readonly _log: vscode.LogOutputChannel,
	) {
		this._gate = new CopilotSuggestionsGate(_log);
		this._exclusions = new AIExclusions(_log);
		this._snooze = new Snooze(_context);
		this._statusItem = vscode.window.createStatusBarItem('copilotCompletions.status', vscode.StatusBarAlignment.Right, 100);
		this._statusItem.name = vscode.l10n.t('GitHub Copilot Completions');
		this._disposables.push(this._gate, this._exclusions, this._snooze, this._statusItem);

		this._disposables.push(
			this._gate.onDidChange(() => {
				void vscode.commands.executeCommand('setContext', ALLOWED_CONTEXT_KEY, this._gate.allowed);
				this.update();
			}),
			this._snooze.onDidChange(() => this.renderStatus()),
			vscode.window.onDidChangeActiveTextEditor(() => this.renderStatus()),
			vscode.authentication.onDidChangeSessions(e => {
				if (isGitHubProvider(e.provider.id)) {
					this.update();
				}
			}),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(SIGN_IN_METHOD_KEY) || e.affectsConfiguration(CONFIG_DIRECTORY_KEY)) {
					this.update();
				}
				if (e.affectsConfiguration(ENABLED_KEY)) {
					this.renderStatus();
				}
			}),
			vscode.commands.registerCommand('copilotCompletions.signIn', () => this.signIn()),
			vscode.commands.registerCommand('copilotCompletions.signOut', () => this.signOut()),
			vscode.commands.registerCommand('copilotCompletions.restart', () => this.update(true)),
			vscode.commands.registerCommand('copilotCompletions.showLog', () => this._log.show()),
			vscode.commands.registerCommand('copilotCompletions.snooze', (minutes?: unknown) => this._snooze.pickAndSnooze(minutes)),
			vscode.commands.registerCommand('copilotCompletions.cancelSnooze', () => this._snooze.cancel()),
			vscode.commands.registerCommand(SHOW_MENU_COMMAND, () => this.showMenu()),
			vscode.window.onDidChangeWindowState(state => {
				if (!state.focused) {
					return;
				}
				if (this._authStatusUnknown && this._client) {
					void this.checkAuthStatus(this._client);
				} else if (Date.now() - this._quotaFetchedAt > QUOTA_REFRESH_INTERVAL_MS) {
					void this.refreshQuota();
				}
			}),
		);

		const provider = new CopilotInlineCompletionProvider(() => this._client, this._gate, this._exclusions, this._snooze, this._log);
		this._disposables.push(
			provider,
			vscode.languages.registerInlineCompletionItemProvider(
				COPILOT_DOCUMENT_SELECTOR,
				provider,
				{ displayName: vscode.l10n.t('GitHub Copilot Completions') },
			),
		);
	}

	/** Reconcile the running server with the gate and the configured auth. */
	update(forceRestart = false): Promise<void> {
		if (this._disposed) {
			return this._updating;
		}
		this._updating = this._updating.then(() => this.doUpdate(forceRestart)).catch(err => {
			this._log.error(`Failed to update the Copilot language server: ${err}`);
			this.showStatus({ busy: false, kind: StatusKind.Error, message: vscode.l10n.t('GitHub Copilot Completions failed to start. Select to show the log.') });
		});
		return this._updating;
	}

	/**
	 * Stop the server for good. Waits for an in-flight update first, so a
	 * server it is starting is stopped too rather than left running.
	 */
	shutdown(): Promise<void> {
		if (!this._disposed) {
			this._disposed = true;
			this._updating = this._updating.then(() => this.stop());
		}
		return this._updating;
	}

	private async signIn(): Promise<void> {
		if (getSignInMethod() === 'accounts') {
			try {
				await signInToGitHub();
			} catch (err) {
				if (isCancellation(err)) {
					this._log.info(`GitHub sign-in was cancelled: ${errorMessage(err)}`);
				} else {
					this._log.error(`GitHub sign-in failed: ${err}`);
					vscode.window.showErrorMessage(vscode.l10n.t('Signing in to GitHub failed: {0}', errorMessage(err)));
				}
				return;
			}
			await this.update();
			return;
		}

		await this.update();
		const client = this._client;
		if (!client) {
			if (this._gate.allowed) {
				// The status bar item may be hidden (never signed in), so say
				// so here rather than relying on it.
				vscode.window.showErrorMessage(vscode.l10n.t('The GitHub Copilot language server is not running, so it cannot sign in. Check the log for details.'));
			} else {
				vscode.window.showWarningMessage(vscode.l10n.t('GitHub Copilot Completions is turned off, so there is nothing to sign in to.'));
			}
			return;
		}
		try {
			const status = await signInWithDeviceFlow(client, this._log);
			if (status && this._client === client) {
				this.applyAuthStatus(status);
			}
		} catch (err) {
			this._log.error(`Device flow sign-in failed: ${err}`);
			vscode.window.showErrorMessage(vscode.l10n.t('GitHub Copilot Completions sign-in failed: {0}', errorMessage(err)));
		}
	}

	private async signOut(): Promise<void> {
		if (getSignInMethod() === 'accounts') {
			vscode.window.showInformationMessage(vscode.l10n.t('GitHub Copilot Completions uses your GitHub account from the Accounts menu. Sign out of GitHub there.'));
			return;
		}

		await this.update();
		const client = this._client;
		if (!client) {
			return;
		}
		let status: AuthStatus;
		try {
			status = await client.signOut();
		} catch (err) {
			this._log.error(`Signing out of the language server failed: ${err}`);
			vscode.window.showErrorMessage(vscode.l10n.t('GitHub Copilot Completions sign-out failed: {0}', errorMessage(err)));
			return;
		}
		this._log.info(`Signed out of the language server: ${JSON.stringify(status)}`);
		// Signing out on purpose isn't an auth problem to warn about: hide the
		// status bar item again until the next sign-in.
		await this.setHasSignedIn(false);
		if (this._client === client) {
			this.applyAuthStatus(status);
		}
	}

	/**
	 * Show what the status bar item can do in the current state: snooze or
	 * cancel a snooze, sign in or out, run the server's suggested action,
	 * restart, or show the log. While snoozed, the time left counts down.
	 */
	private async showMenu(): Promise<void> {
		const quickPick = vscode.window.createQuickPick<MenuItem>();
		quickPick.title = vscode.l10n.t('GitHub Copilot Completions');
		quickPick.placeholder = this.describeState();
		const render = () => {
			// Keep the focused entry in place as the countdown redraws the items.
			const active = quickPick.activeItems[0]?.label;
			quickPick.items = this.menuItems();
			if (active !== undefined) {
				quickPick.activeItems = quickPick.items.filter(item => item.label === active);
			}
		};
		render();
		const timer = setInterval(() => {
			if (this._snooze.active) {
				render();
			}
		}, 1000);
		const snoozeListener = this._snooze.onDidChange(render);
		const picked = await new Promise<MenuItem | undefined>(resolve => {
			quickPick.onDidAccept(() => resolve(quickPick.selectedItems[0]));
			quickPick.onDidHide(() => resolve(undefined));
			quickPick.show();
		});
		clearInterval(timer);
		snoozeListener.dispose();
		quickPick.dispose();
		await picked?.run?.();
	}

	private menuItems(): MenuItem[] {
		const items: MenuItem[] = [];
		if (this._snooze.active) {
			items.push(
				{
					label: `$(bell) ${vscode.l10n.t('Cancel Snooze')}`,
					description: vscode.l10n.t('{0} left', formatTimeLeft(this._snooze.timeLeft)),
					run: () => this._snooze.cancel(),
				},
				{ label: `$(add) ${vscode.l10n.t('Snooze 5 More Minutes')}`, run: () => this._snooze.snooze(this._snooze.timeLeft + DEFAULT_SNOOZE_MS) },
			);
		} else if (this._client) {
			items.push({
				label: `$(bell-slash) ${vscode.l10n.t('Snooze')}`,
				description: vscode.l10n.t('Hide suggestions for 5 minutes'),
				run: () => this._snooze.snooze(DEFAULT_SNOOZE_MS),
			});
		}
		if (items.length > 0) {
			items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
		}
		const status = this._status;
		const accountSectionStart = items.length;
		if (this._signInPrompt || this._authStatusUnknown) {
			items.push({ label: `$(sign-in) ${vscode.l10n.t('Sign In')}`, run: () => this.signIn() });
		} else if (status?.command) {
			// The server's own action, such as "Learn More" on a quota error.
			const command = status.command;
			items.push({ label: command.title, run: () => this.runServerCommand(command) });
		}
		if (this._client && this._signedInUser !== undefined) {
			if (getSignInMethod() === 'accounts') {
				items.push({
					label: `$(account) ${vscode.l10n.t('Manage GitHub Account...')}`,
					detail: vscode.l10n.t('Sign out of GitHub from the Accounts menu'),
					run: () => vscode.commands.executeCommand(MANAGE_ACCOUNTS_COMMAND),
				});
			} else {
				items.push({ label: `$(sign-out) ${vscode.l10n.t('Sign Out')}`, run: () => this.signOut() });
			}
		}
		if (items.length > accountSectionStart) {
			items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
		}
		items.push(
			{ label: `$(debug-restart) ${vscode.l10n.t('Restart Language Server')}`, run: () => this.update(true) },
			{ label: `$(output) ${vscode.l10n.t('Show Log')}`, run: () => this._log.show() },
		);
		return items;
	}

	/** One line on the current state, for the menu's placeholder. */
	private describeState(): string | undefined {
		if (this._signInPrompt) {
			return this._signInPrompt;
		}
		const status = this._status;
		// A warning or error from the server matters more than who is signed in.
		if (status?.message && status.kind !== StatusKind.Normal) {
			return status.message;
		}
		if (this._signedInUser) {
			return vscode.l10n.t('Signed in to GitHub as {0}', this._signedInUser);
		}
		return status?.message || undefined;
	}

	private async runServerCommand(command: Command): Promise<void> {
		const client = this._client;
		if (!client) {
			return;
		}
		try {
			await client.executeCommand(command);
		} catch (err) {
			this._log.error(`Server command ${command.command} failed: ${err}`);
		}
	}

	/** Fetch the quota for the status bar tooltip, if signed in. */
	private async refreshQuota(): Promise<void> {
		const client = this._client;
		if (!client || this._signInPrompt) {
			return;
		}
		this._quotaFetchedAt = Date.now();
		try {
			const quota = await client.checkQuota();
			if (this._client === client) {
				this._quota = quota;
				this.renderStatus();
			}
		} catch (err) {
			this._log.warn(`Failed to fetch the Copilot quota: ${err}`);
		}
	}

	private async doUpdate(forceRestart: boolean): Promise<void> {
		if (this._disposed) {
			return;
		}
		if (!this._gate.allowed) {
			// Before the gate's first read finishes it says "not allowed" even
			// when everything is on; it fires again once it knows.
			if (this._gate.ready) {
				this._log.info('Copilot suggestions are not allowed (ai.enabled off, Copilot provider disabled, or copilotCompletions.enabled off for every language).');
			}
			await this.stop();
			this._statusItem.hide();
			return;
		}

		let auth: CopilotServerAuth;
		let authKey: string;
		if (getSignInMethod() === 'accounts') {
			const session = await findGitHubSession();
			if (!session) {
				this._log.info('No GitHub session from the Accounts menu; Copilot suggestions are off.');
				await this.stop();
				// No session means the user signed out of GitHub (or never
				// signed in), not an auth problem: hide the status bar item
				// until a session appears again.
				await this.setHasSignedIn(false);
				this.promptSignIn(vscode.l10n.t('Sign in to GitHub to use GitHub Copilot Completions'));
				return;
			}
			auth = { kind: 'accounts', credentials: { token: session.accessToken, user: session.account.label } };
			// A refreshed token can keep the session id, and the server reads
			// the token only at startup, so the token itself is part of the
			// key. Hash it so the raw token isn't kept around twice.
			const tokenHash = createHash('sha256').update(session.accessToken).digest('hex');
			authKey = `accounts:${session.id}:${tokenHash}`;
		} else {
			const configDirectory = getConfigDirectory(this._log);
			auth = { kind: 'languageServer', configDirectory };
			authKey = `languageServer:${configDirectory ?? ''}`;
		}

		if (this._client && this._authKey === authKey && !forceRestart) {
			return;
		}

		await this.stop();
		this._log.info(auth.kind === 'accounts'
			? `Starting the Copilot language server as GitHub user ${auth.credentials.user}.`
			: `Starting the Copilot language server with its own sign-in (config directory: ${auth.configDirectory ?? 'default'}).`);
		const client = new CopilotLanguageClient(this._context, auth, this._exclusions, this._log);
		client.onDidChangeStatus(status => {
			if (this._client === client) {
				this.showStatus(status);
			}
		});
		client.onDidChangeQuota(quota => {
			if (this._client === client) {
				this._quota = mergeQuota(this._quota, quota);
				this.renderStatus();
			}
		});
		client.onDidStop(() => this.onServerStopped(client));
		const started = Date.now();
		try {
			await client.start();
		} catch (err) {
			// Leave _client and _authKey unset so the next update retries.
			await CopilotCompletionsController.stopClient(client);
			throw err;
		}
		this._log.info(`Copilot language server started in ${Date.now() - started}ms.`);
		this._client = client;
		this._authKey = authKey;
		if (auth.kind === 'accounts') {
			this._signedInUser = auth.credentials.user;
			await this.setHasSignedIn(true);
			this.showStatus({ busy: false, kind: StatusKind.Normal, message: vscode.l10n.t('GitHub Copilot Completions: signed in as {0}', auth.credentials.user) });
			void this.refreshQuota();
		} else {
			await this.checkAuthStatus(client);
		}
	}

	/**
	 * Ask the language server whether it is signed in. This goes to GitHub, so
	 * it can fail while the server itself is fine (for example while offline).
	 * A failure keeps the server running and is retried when the window
	 * regains focus.
	 */
	private async checkAuthStatus(client: CopilotLanguageClient): Promise<void> {
		let status: AuthStatus;
		try {
			status = await client.checkStatus();
		} catch (err) {
			if (this._client === client) {
				this._log.warn(`Failed to check the language server's sign-in status: ${err}`);
				this._authStatusUnknown = true;
				this.showStatus({
					busy: false,
					kind: StatusKind.Warning,
					message: vscode.l10n.t('GitHub Copilot Completions could not check your GitHub sign-in. It will try again when the window regains focus.'),
				});
			}
			return;
		}
		if (this._client === client) {
			this.applyAuthStatus(status);
		}
	}

	/**
	 * The running server stopped and vscode-languageclient won't restart it.
	 * Drop the client so the status bar says so and the next update, or
	 * Restart Language Server, starts a new one.
	 */
	private onServerStopped(client: CopilotLanguageClient): void {
		if (this._disposed) {
			return;
		}
		this._updating = this._updating.then(async () => {
			if (this._client !== client) {
				return;
			}
			this._log.error('The Copilot language server stopped and will not be restarted automatically.');
			await this.stop();
			this.showStatus({
				busy: false,
				kind: StatusKind.Error,
				message: vscode.l10n.t('The GitHub Copilot language server stopped. Select to restart it or show the log.'),
			});
		}).catch(err => {
			this._log.error(`Failed to clean up after the Copilot language server stopped: ${err}`);
		});
	}

	/** Reflect the language server's own sign-in state in the status bar. */
	private applyAuthStatus(status: AuthStatus): void {
		this._log.info(`Language server auth status: ${JSON.stringify(status)}`);
		this._authStatusUnknown = false;
		if (status.status === 'OK') {
			this._signInPrompt = undefined;
			this._signedInUser = status.user ?? '';
			void this.setHasSignedIn(true);
			this.showStatus({ busy: false, kind: StatusKind.Normal, message: vscode.l10n.t('GitHub Copilot Completions: signed in as {0}', status.user ?? '') });
			void this.refreshQuota();
			return;
		}
		this._quota = undefined;
		this._signedInUser = undefined;
		if (status.status === 'NotAuthorized') {
			this.promptSignIn(vscode.l10n.t('GitHub account {0} does not have access to GitHub Copilot', status.user ?? ''));
		} else {
			this.promptSignIn(vscode.l10n.t('Sign in to GitHub to use GitHub Copilot Completions'));
		}
	}

	private promptSignIn(message: string): void {
		this._signInPrompt = message;
		this.showStatus({ busy: false, kind: StatusKind.Error });
	}

	private async stop(): Promise<void> {
		const client = this._client;
		this._client = undefined;
		this._authKey = undefined;
		this._signInPrompt = undefined;
		this._signedInUser = undefined;
		this._authStatusUnknown = false;
		this._status = undefined;
		this._quota = undefined;
		if (client) {
			await CopilotCompletionsController.stopClient(client);
		}
	}

	private static async stopClient(client: CopilotLanguageClient): Promise<void> {
		await client.stop().catch(() => undefined);
		client.dispose();
	}

	/** Whether the user has ever signed in to use completions. */
	private get hasSignedIn(): boolean {
		return this._context.globalState.get<boolean>(HAS_SIGNED_IN_KEY) === true;
	}

	/**
	 * Record whether the user has signed in to use completions. The value is
	 * readable as soon as this is called; the returned promise is the write
	 * to disk.
	 */
	private async setHasSignedIn(value: boolean): Promise<void> {
		if (this.hasSignedIn === value) {
			return;
		}
		this._log.info(value ? 'Sign-in recorded; showing the status bar item.' : 'Signed out; hiding the status bar item.');
		try {
			await this._context.globalState.update(HAS_SIGNED_IN_KEY, value || undefined);
		} catch (err) {
			this._log.warn(`Failed to save ${HAS_SIGNED_IN_KEY}: ${err}`);
		}
	}

	private showStatus(status: DidChangeStatusParams): void {
		this._status = status;
		this.renderStatus();
	}

	private renderStatus(): void {
		const status = this._status;
		if (!status) {
			return;
		}
		if (!this.hasSignedIn) {
			// Users who never signed in to use completions haven't chosen
			// Copilot, so a sign-in warning would only be noise. The Sign In
			// command still works from the Command Palette.
			this._statusItem.hide();
			return;
		}
		let label: string;
		if (this._signInPrompt) {
			// Server updates may still show progress, but must not hide the
			// way to sign in.
			this._statusItem.text = status.busy ? '$(loading~spin)' : '$(copilot-warning)';
			this._statusItem.tooltip = this._signInPrompt;
			label = this._signInPrompt;
		} else {
			const name = vscode.l10n.t('GitHub Copilot Completions');
			let message = status.message;
			let icon = status.kind === StatusKind.Normal ? '$(copilot)' : '$(copilot-warning)';
			// A server warning matters more than a snooze or a disabled file.
			if (status.kind === StatusKind.Normal) {
				const document = vscode.window.activeTextEditor?.document;
				if (this._snooze.active) {
					icon = '$(copilot-snooze)';
					message = vscode.l10n.t('Snoozed. Select to cancel the snooze.');
				} else if (document && !isEnabledForDocument(document)) {
					icon = '$(copilot-unavailable)';
					message = vscode.l10n.t('Turned off for {0} files', document.languageId);
				}
			}
			this._statusItem.text = status.busy ? '$(loading~spin)' : icon;
			this._statusItem.tooltip = createStatusTooltip(message || name, this._quota);
			// A server message may not say what it is about, so the label
			// names the item first.
			label = createStatusLabel(message ? vscode.l10n.t('{0}: {1}', name, message) : name, this._quota);
		}
		// The icons carry the busy and warning states, so say them in words.
		if (status.busy) {
			label = vscode.l10n.t('{0} (working)', label);
		} else if (this._signInPrompt || status.kind !== StatusKind.Normal) {
			label = vscode.l10n.t('Warning: {0}', label);
		}
		this._statusItem.accessibilityInformation = { label };
		// The menu offers sign-in, the server's own action, and sign-out.
		this._statusItem.command = SHOW_MENU_COMMAND;
		this._statusItem.show();
	}

	dispose(): void {
		void this.shutdown();
		this._disposables.forEach(d => d.dispose());
	}
}

let controller: CopilotCompletionsController | undefined;

export function activate(context: vscode.ExtensionContext): void {
	const log = vscode.window.createOutputChannel('GitHub Copilot Completions', { log: true });
	controller = new CopilotCompletionsController(context, log);
	context.subscriptions.push(log, controller);
	void controller.update();
}

export function deactivate(): Promise<void> | undefined {
	// Return the stop so the extension host waits for the server to exit.
	return controller?.shutdown();
}
