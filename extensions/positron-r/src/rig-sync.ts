/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as positron from 'positron';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { LOGGER } from './extension';
import { RRuntimeManager } from './runtime-manager';
import { arePathsSameFile } from './path-utils.js';
import { RIG_INSTALL_URL, parseRigMode, parseRigSyncError, readRigProject, rigEnvironment, rigProjectState, rigSyncArgs } from './rig-project.js';
import { RSessionManager } from './session-manager';
import { RSession } from './session';
import { rigWorkspaceFolder, rigWorkspaceRoot } from './workspace-root.js';
import { R_CONFIG_SECTION } from './r-config-source';

const execFileAsync = promisify(execFile);

/** The setting that turns the prompt to sync a rig project on or off. */
const SYNC_PROMPT_SETTING = 'rigProject.syncPrompt';

/**
 * The places rig installs itself, for when it isn't on the PATH Positron
 * sees, e.g. when Positron was started from the Dock.
 */
function rigFallbackPaths(): string[] {
	if (process.platform === 'win32') {
		const programFiles = process.env['ProgramFiles'] ?? 'C:\\Program Files';
		return [
			path.join(os.homedir(), '.local', 'bin', 'rig.exe'),
			path.join(programFiles, 'rig', 'rig.exe'),
		];
	}
	return [
		path.join(os.homedir(), '.local', 'bin', 'rig'),
		'/usr/local/bin/rig',
	];
}

/**
 * The rig executables in the PATH's folders, as absolute paths, in PATH
 * order. Relative folders are left out: they would resolve against the
 * current folder, which may be a repo that ships its own rig.
 */
async function rigOnPath(): Promise<string[]> {
	const name = process.platform === 'win32' ? 'rig.exe' : 'rig';
	const found: string[] = [];
	for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
		if (!path.isAbsolute(dir)) {
			continue;
		}
		const candidate = path.join(dir, name);
		try {
			await fs.promises.access(candidate, fs.constants.X_OK);
			found.push(candidate);
		} catch {
			// Not in this folder.
		}
	}
	return found;
}

/**
 * Finds the rig command: rig on the PATH, or else rig where it installs
 * itself.
 *
 * Returns an absolute path, never a bare `rig`. On Windows, a bare command
 * resolves against the current folder before the PATH, so running it with
 * the project folder as `cwd` could run a `rig.exe` from the repo.
 *
 * @returns The absolute path of rig, or undefined if rig isn't installed.
 */
export async function findRig(): Promise<string | undefined> {
	for (const candidate of [...await rigOnPath(), ...rigFallbackPaths()]) {
		try {
			await execFileAsync(candidate, ['--version']);
			return candidate;
		} catch {
			// Not here; try the next place.
		}
	}
	return undefined;
}

/**
 * The installation mode rig uses by default, from `rig system dirs --json`:
 * `user` when it installs R under the home folder.
 *
 * @returns The mode, or undefined if rig can't tell, as an older rig can't.
 */
async function rigMode(rig: string): Promise<string | undefined> {
	try {
		const { stdout } = await execFileAsync(rig, ['system', 'dirs', '--json']);
		return parseRigMode(stdout);
	} catch (err) {
		LOGGER.info(`[rigSync] \`rig system dirs --json\` failed, so rig won't install R during the sync: ${err}`);
		return undefined;
	}
}

/**
 * Offers to set up a rig project's environment, and offers to start the
 * project's R with that environment when it is ready.
 */
export class RigProjectSync implements vscode.Disposable {
	private readonly _disposables: vscode.Disposable[] = [];

	/** Whether the prompt has run in this session. */
	private _prompted = false;

	/** Whether Positron is running `rig proj sync`, so the watcher stays quiet. */
	private _syncing = false;

	/**
	 * The modification time of the `.rvenv/rvenv.cfg` that a sync Positron
	 * ran wrote. That sync offers the project's R itself, so the watcher's
	 * event for this file, which can arrive after the sync is done, is
	 * ignored.
	 */
	private _syncedCfgMtime: number | undefined;

	/**
	 * Whether an offer to start the project's R, after a sync, is open. The
	 * watcher can report one sync as several events, so only one offer shows.
	 */
	private _offering = false;

	constructor(private readonly _manager: RRuntimeManager) {
		const folder = rigWorkspaceFolder();
		if (folder) {
			const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '.rvenv/rvenv.cfg'));
			const manifestWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, 'rproj.toml'), false, true, false);
			this._disposables.push(
				watcher,
				watcher.onDidCreate(() => this.onDidSync()),
				watcher.onDidChange(() => this.onDidSync()),
				watcher.onDidCreate(() => this.updateContext()),
				watcher.onDidDelete(() => this.updateContext()),
				manifestWatcher,
				manifestWatcher.onDidCreate(() => this.updateContext()),
				manifestWatcher.onDidDelete(() => this.updateContext()),
			);
		}
		this.updateContext();
		// The prompt doesn't run in Restricted Mode, so offer it when the user
		// trusts the folder later in the session.
		this._disposables.push(vscode.workspace.onDidGrantWorkspaceTrust(() => this.promptToSync()));
	}

	dispose(): void {
		this._disposables.forEach(d => d.dispose());
	}

	/**
	 * Sets the `r.rigProject` context key, which enables the rig commands,
	 * from whether the first workspace folder is a rig project now.
	 */
	private async updateContext(): Promise<void> {
		const root = rigWorkspaceRoot();
		const state = root ? await rigProjectState(root) : 'none';
		await vscode.commands.executeCommand('setContext', 'r.rigProject', state !== 'none');
	}

	/**
	 * Offers to set up the environment of a rig project that hasn't been
	 * synced, once per session.
	 */
	async promptToSync(): Promise<void> {
		const root = rigWorkspaceRoot();
		if (this._prompted || !root || !vscode.workspace.isTrusted) {
			return;
		}
		const config = vscode.workspace.getConfiguration(R_CONFIG_SECTION);
		if (config.get<boolean>(SYNC_PROMPT_SETTING) === false) {
			return;
		}
		if (await rigProjectState(root) !== 'unsynced') {
			return;
		}
		this._prompted = true;

		const rig = await findRig();
		const yes = vscode.l10n.t('Yes');
		const installRig = vscode.l10n.t('Install rig');
		const notNow = vscode.l10n.t('Not Now');
		const dontShowAgain = vscode.l10n.t("Don't Show Again");
		const choice = rig ?
			await vscode.window.showInformationMessage(
				vscode.l10n.t("This project has an rproj.toml file but its R environment is not set up. Run 'rig proj sync' to install its packages?"),
				yes, notNow, dontShowAgain) :
			await vscode.window.showInformationMessage(
				vscode.l10n.t('This project has an rproj.toml file but its R environment is not set up. Install rig to set it up.'),
				installRig, notNow, dontShowAgain);
		if (choice === yes) {
			await this.sync();
		} else if (choice === installRig) {
			await vscode.env.openExternal(vscode.Uri.parse(RIG_INSTALL_URL));
		} else if (choice === dontShowAgain) {
			await config.update(SYNC_PROMPT_SETTING, false, vscode.ConfigurationTarget.Global);
		}
	}

	/**
	 * Runs `rig proj sync` in the workspace with a progress notification, and
	 * offers to start the project's R when it succeeds.
	 */
	async sync(): Promise<void> {
		const root = rigWorkspaceRoot();
		if (!root || this._syncing) {
			return;
		}
		// The sync installs the packages the repo's lock file names, so it must
		// not run in Restricted Mode. The command's enablement doesn't cover
		// this: executeCommand, as the Welcome page's fix uses, ignores it.
		if (!vscode.workspace.isTrusted) {
			LOGGER.info('[rigSync] Not running `rig proj sync`: the workspace is not trusted');
			return;
		}
		// Set before the first await, so a second call can't start another sync.
		this._syncing = true;
		let synced: boolean;
		try {
			synced = await this.runSync(root);
		} finally {
			this._syncing = false;
		}
		if (synced) {
			await this.offerProjectR(false);
		}
	}

	/**
	 * Runs `rig proj sync`, and reports a failure. Call it only from `sync()`.
	 *
	 * @returns Whether the sync succeeded.
	 */
	private async runSync(root: string): Promise<boolean> {
		const rig = await findRig();
		if (!rig) {
			const installRig = vscode.l10n.t('Install rig');
			const choice = await vscode.window.showErrorMessage(vscode.l10n.t('rig is needed to set up the rig project environment.'), installRig);
			if (choice === installRig) {
				await vscode.env.openExternal(vscode.Uri.parse(RIG_INSTALL_URL));
			}
			return false;
		}
		const args = rigSyncArgs(await rigMode(rig));
		const result = await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t('Setting up the rig project environment'),
			cancellable: true,
		}, (_progress, token) => runRig(rig, args, root, token));
		if (result.cancelled) {
			LOGGER.info('[rigSync] `rig proj sync` was cancelled');
			return false;
		}
		if (result.code !== 0) {
			await this.reportSyncFailure(result.stderr, rig, args.includes('--no-install-r'));
			return false;
		}
		// Saved while the watcher still ignores events, so its event for this
		// file is ignored even when it arrives after the sync.
		this._syncedCfgMtime = await rvenvCfgMtime(root);
		return true;
	}

	/**
	 * Tells the user that `rig proj sync` failed, with rig's message. When
	 * rig wasn't allowed to install R, offers to run the sync in a terminal,
	 * where rig can ask for a password and install it.
	 *
	 * @param stderr What rig wrote to stderr.
	 * @param rig The rig command that ran.
	 * @param noInstallR Whether rig ran with `--no-install-r`.
	 */
	private async reportSyncFailure(stderr: string, rig: string, noInstallR: boolean): Promise<void> {
		const message = parseRigSyncError(stderr) ?? vscode.l10n.t('rig gave no reason.');
		const showLog = vscode.l10n.t('Show Log');
		const openTerminal = vscode.l10n.t('Open Terminal');
		const actions = noInstallR ? [openTerminal, showLog] : [showLog];
		const choice = await vscode.window.showErrorMessage(
			vscode.l10n.t('Could not set up the rig project environment: {0}', message), ...actions);
		if (choice === showLog) {
			LOGGER.show();
		} else if (choice === openTerminal) {
			await runSyncInTerminal(rig, rigWorkspaceRoot());
		}
	}

	/**
	 * Called when `.rvenv/rvenv.cfg` appears or changes. A sync Positron runs
	 * offers the project's R itself, so this only handles a sync run
	 * elsewhere, e.g. in a terminal.
	 */
	private async onDidSync(): Promise<void> {
		// In Restricted Mode, R can't start until the user trusts the folder,
		// so offering to start it would do nothing visible.
		if (this._syncing || !vscode.workspace.isTrusted) {
			return;
		}
		const root = rigWorkspaceRoot();
		await this.offerProjectR(true, async () =>
			!root || this._syncedCfgMtime === undefined || await rvenvCfgMtime(root) !== this._syncedCfgMtime);
	}

	/**
	 * Offers to start the project's R after a sync, unless an offer is open.
	 *
	 * @param ask See `switchToProjectR()`.
	 * @param shouldOffer Decides, after the offer is marked open, whether to
	 *   make it.
	 */
	private async offerProjectR(ask: boolean, shouldOffer?: () => Promise<boolean>): Promise<void> {
		if (this._offering) {
			return;
		}
		this._offering = true;
		try {
			if (!shouldOffer || await shouldOffer()) {
				await this.switchToProjectR(ask);
			}
		} finally {
			this._offering = false;
		}
	}

	/**
	 * Offers to start the R the rig project needs, with the project's
	 * environment, unless the R console already runs it.
	 *
	 * An R console started before the sync lacks the project's environment
	 * even when it runs the right R: ark gets rig's variables only when a
	 * session is created (see `RRuntimeManager.createSession`). A restart
	 * keeps the session's original environment, so "Restart R" replaces the
	 * console with a new one.
	 *
	 * @param ask Whether to ask before starting R when no R console is
	 *   running. With a console, Positron always asks, since replacing it
	 *   loses its state.
	 */
	async switchToProjectR(ask: boolean): Promise<void> {
		const root = rigWorkspaceRoot();
		if (!root) {
			return;
		}
		const runtime = await this._manager.rigProjectRuntime();
		if (!runtime) {
			await this.reportProjectRUnavailable(root);
			return;
		}
		const session = await RSessionManager.instance.getConsoleSession();
		const runsProjectR = session !== undefined && arePathsSameFile(session.runtimeMetadata.runtimePath, runtime.runtimePath);
		if (session && runsProjectR) {
			const rvenv = await sessionRvenv(session);
			if (rvenv === undefined) {
				// Without knowing, don't offer to replace a console that may
				// already be right: that would lose its state for nothing.
				return;
			}
			// R can spell the folder with another drive-letter case and with
			// backslashes, so compare them as paths.
			if (rvenv !== '' && arePathsSameFile(rvenv, rigEnvironment(root).RVENV)) {
				return;
			}
		}

		if (!session) {
			if (ask) {
				const start = vscode.l10n.t('Start Console');
				const choice = await vscode.window.showInformationMessage(
					vscode.l10n.t("The rig project's R environment is set up. Start a console with R {0} for this project?", runtime.languageVersion),
					start, vscode.l10n.t('Not Now'));
				if (choice !== start) {
					return;
				}
			}
			LOGGER.info(`[rigSync] Starting R ${runtime.languageVersion} at ${runtime.runtimePath} for the rig project`);
			await positron.runtime.selectLanguageRuntime(runtime.runtimeId);
			return;
		}

		const restart = vscode.l10n.t('Restart R');
		const newConsole = vscode.l10n.t('New Console');
		const message = runsProjectR ?
			vscode.l10n.t("The rig project's R environment is set up, but the R console started without it. Restart R to use the project's packages?") :
			vscode.l10n.t("The rig project's R environment is set up. The project needs R {0}, but the R console runs R {1}. Restart with R {0}?", runtime.languageVersion, session.runtimeMetadata.languageVersion);
		const choice = await vscode.window.showInformationMessage(message, restart, newConsole, vscode.l10n.t('Not Now'));
		if (choice === restart) {
			LOGGER.info(`[rigSync] Replacing the R console with R ${runtime.languageVersion} at ${runtime.runtimePath} for the rig project`);
			// Start the new console first, so a failed start keeps the old one.
			await positron.runtime.startLanguageRuntime(runtime.runtimeId, runtime.runtimeName);
			if (!await positron.runtime.deleteSession(session.metadata.sessionId)) {
				LOGGER.info(`[rigSync] Kept the old R console, since the user didn't interrupt it`);
			}
		} else if (choice === newConsole) {
			LOGGER.info(`[rigSync] Starting a new console with R ${runtime.languageVersion} at ${runtime.runtimePath} for the rig project`);
			await positron.runtime.startLanguageRuntime(runtime.runtimeId, runtime.runtimeName);
		}
	}

	/**
	 * Tells the user that the synced project's R can't start here, e.g.
	 * because `interpreters.definitions` doesn't list it while discovery is
	 * limited to it. The R log says why that R was rejected.
	 */
	private async reportProjectRUnavailable(root: string): Promise<void> {
		const project = await readRigProject(root);
		if (!project) {
			return;
		}
		const showLog = vscode.l10n.t('Show Log');
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t("The rig project's R environment is set up, but Positron can't start the R it needs, R {0} at {1}.", project.rMinor, project.rBinary),
			showLog);
		if (choice === showLog) {
			LOGGER.show();
		}
	}
}

/**
 * The `RVENV` a console's R runs with: from its kernel spec when the session
 * was created in this window, or else from R itself. A session restored
 * after a window reload has no kernel spec.
 *
 * @returns The value, '' if it isn't set, or undefined if R can't say.
 */
async function sessionRvenv(session: RSession): Promise<string | undefined> {
	if (session.kernelSpec) {
		return session.kernelSpec.env?.RVENV ?? '';
	}
	try {
		return (await session.getEnvVars(['RVENV'])).RVENV ?? '';
	} catch (err) {
		LOGGER.warn(`[rigSync] Could not get RVENV from the R console: ${err}`);
		return undefined;
	}
}

/** How long to wait for a new terminal's shell integration. */
const SHELL_INTEGRATION_TIMEOUT = 5_000;

/**
 * Runs `rig proj sync` in a new terminal, where rig can ask for a password.
 *
 * The command line quotes rig's path for the shell the terminal reports:
 * PowerShell needs the call operator before a quoted path. `executeCommand`
 * quotes only the arguments, so the line is built here either way.
 *
 * @param rig The absolute path of rig.
 * @param cwd The folder to run the sync in.
 */
async function runSyncInTerminal(rig: string, cwd: string | undefined): Promise<void> {
	const terminal = vscode.window.createTerminal({ name: 'rig', cwd });
	terminal.show();
	const shellIntegration = terminal.shellIntegration ?? await waitForShellIntegration(terminal);
	const commandLine = `${quoteCommand(rig, terminal.state.shell)} proj sync`;
	if (shellIntegration) {
		shellIntegration.executeCommand(commandLine);
		return;
	}
	LOGGER.info('[rigSync] The terminal has no shell integration, so the sync command is typed in');
	terminal.sendText(commandLine);
}

/**
 * The terminal's shell integration once it is ready, or undefined if it
 * isn't ready in time, e.g. because it is turned off.
 */
function waitForShellIntegration(terminal: vscode.Terminal): Promise<vscode.TerminalShellIntegration | undefined> {
	return new Promise(resolve => {
		const timer = setTimeout(() => {
			listener.dispose();
			resolve(undefined);
		}, SHELL_INTEGRATION_TIMEOUT);
		const listener = vscode.window.onDidChangeTerminalShellIntegration(e => {
			if (e.terminal === terminal) {
				clearTimeout(timer);
				listener.dispose();
				resolve(e.shellIntegration);
			}
		});
	});
}

/**
 * A command's path as the shell needs it at the start of a command line:
 * quoted if it has a space, and in PowerShell, the default shell on Windows,
 * after the call operator, since PowerShell reads a quoted string as a value,
 * not a command.
 *
 * @param command The command's path.
 * @param shell The shell, from `Terminal.state.shell`, if known.
 */
function quoteCommand(command: string, shell: string | undefined): string {
	if (!command.includes(' ')) {
		return command;
	}
	const isPowerShell = shell === 'pwsh' || (shell === undefined && process.platform === 'win32');
	return isPowerShell ? `& "${command}"` : `"${command}"`;
}

/**
 * The modification time of a rig project's `.rvenv/rvenv.cfg`, or undefined
 * if it can't be read.
 */
async function rvenvCfgMtime(root: string): Promise<number | undefined> {
	try {
		return (await fs.promises.stat(path.join(root, '.rvenv', 'rvenv.cfg'))).mtimeMs;
	} catch {
		return undefined;
	}
}

/**
 * Runs rig, sending its output to the R log. Cancelling kills it.
 *
 * @returns rig's exit code (null if it was killed), its stderr, and whether
 *   it was cancelled.
 */
function runRig(rig: string, args: string[], cwd: string, token: vscode.CancellationToken): Promise<{ code: number | null; stderr: string; cancelled: boolean }> {
	return new Promise(resolve => {
		LOGGER.info(`[rigSync] Running ${rig} ${args.join(' ')} in ${cwd}`);
		const child = spawn(rig, args, { cwd });
		let stderr = '';
		let cancelled = false;
		const cancel = token.onCancellationRequested(() => {
			cancelled = true;
			child.kill();
		});
		child.stdout.on('data', (data: Buffer) => LOGGER.info(`[rig] ${data.toString().trimEnd()}`));
		child.stderr.on('data', (data: Buffer) => {
			stderr += data.toString();
			LOGGER.info(`[rig] ${data.toString().trimEnd()}`);
		});
		let done = false;
		const finish = (code: number | null) => {
			if (!done) {
				done = true;
				cancel.dispose();
				resolve({ code, stderr, cancelled });
			}
		};
		// A process that can't start emits 'error' and may never emit 'close'.
		child.on('error', err => {
			stderr += `${err.message}\n`;
			finish(null);
		});
		child.on('close', code => finish(code));
	});
}
