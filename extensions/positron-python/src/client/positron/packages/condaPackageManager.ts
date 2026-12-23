/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as positron from 'positron';
import * as vscode from 'vscode';
import { raceCancellationError } from '../../chat/utils';
import { IProcessServiceFactory } from '../../common/process/types';
import { ITerminalServiceFactory } from '../../common/terminal/types';
import { IComponentAdapter, ICondaService } from '../../interpreter/contracts';
import { IServiceContainer } from '../../ioc/types';
import { traceWarn } from '../../logging';
import { IPackageManager, MessageEmitter, PackageSession } from './types';
import { classifyPackages, KernelPackageEntry } from './bundledPackages';
import { CondaChannels, condaPackageExists, parseCondaChannels } from './condaPackageLookup';
import { IMPORT_TO_CONDA_PACKAGE } from '../pythonImportAliases';

/**
 * How long the configured channels stay fresh. Short, because users add a
 * channel when they are about to install something from it.
 */
const CHANNELS_TTL_MS = 5 * 60 * 1000;

/** Package info returned by `conda search --json` */
interface CondaPackageInfo {
    version: string;
    timestamp: number;
}

type CondaSearchResult = Record<string, CondaPackageInfo[]>;

/** Errors that `conda search` reports when no packages match. The second name is from conda 26.3.0 and later. */
const NO_MATCH_EXCEPTIONS = ['PackagesNotFoundError', 'PackagesNotFoundInChannelsError'];

/**
 * Parse and validate conda search JSON output.
 * TODO: Replace with an alternative like Zod at some point.
 */
function parseCondaSearchResult(jsonString: string): CondaSearchResult {
    const parsed: unknown = JSON.parse(jsonString);

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('Expected conda search result to be an object');
    }

    // On failure, conda prints an error object instead of the search result.
    const { exception_name: exceptionName, error } = parsed as Record<string, unknown>;
    if (typeof exceptionName === 'string') {
        if (NO_MATCH_EXCEPTIONS.includes(exceptionName)) {
            return {};
        }
        throw new Error(`conda search failed: ${typeof error === 'string' ? error : exceptionName}`);
    }

    const result: CondaSearchResult = {};
    for (const [name, packages] of Object.entries(parsed)) {
        if (!Array.isArray(packages)) {
            throw new Error(`Expected packages for "${name}" to be an array`);
        }
        result[name] = packages.map((pkg, index) => {
            if (typeof pkg !== 'object' || pkg === null) {
                throw new Error(`Expected package at ${name}[${index}] to be an object`);
            }
            const { version, timestamp } = pkg as Record<string, unknown>;
            if (typeof version !== 'string') {
                throw new Error(`Expected version at ${name}[${index}] to be a string`);
            }
            // Some old builds (for example on conda-forge) have no timestamp.
            // Use 0 so that they sort as the oldest builds.
            if (timestamp === undefined) {
                return { version, timestamp: 0 };
            }
            if (typeof timestamp !== 'number') {
                throw new Error(`Expected timestamp at ${name}[${index}] to be a number`);
            }
            return { version, timestamp };
        });
    }

    return result;
}

/**
 * Conda Package Manager
 *
 * Provides package management functionality for Python sessions using conda.
 * Runs conda commands in the terminal and streams output to the user.
 */
export class CondaPackageManager implements IPackageManager {
    readonly importAliases = IMPORT_TO_CONDA_PACKAGE;

    /** The configured channels, kept so that package lookups rarely run conda. */
    private _channels?: { value: Promise<CondaChannels>; readAt: number };

    /** Whether a failed package lookup was logged. Lookups run as the user types, so one log line is enough. */
    private _loggedLookupFailure = false;

    constructor(
        private readonly _pythonPath: string,
        _messageEmitter: MessageEmitter,
        private readonly _serviceContainer: IServiceContainer,
        private readonly _session: PackageSession,
    ) {}

    async getPackages(token?: vscode.CancellationToken): Promise<positron.LanguageRuntimePackage[]> {
        const entries = await this._callMethod<KernelPackageEntry[]>('getPackagesInstalled', token);
        return classifyPackages(entries, this._session.bundledIpykernelPaths);
    }

    async getPackageDetail(
        name: string,
        token?: vscode.CancellationToken,
    ): Promise<Partial<positron.LanguageRuntimePackage> | undefined> {
        return this._callMethod<Partial<positron.LanguageRuntimePackage> | undefined>('getPackageDetail', token, name);
    }

    /**
     * Check if conda is available.
     */
    async isCondaAvailable(): Promise<boolean> {
        try {
            const condaService = this._serviceContainer.get<ICondaService>(ICondaService);
            return await condaService.isCondaAvailable();
        } catch {
            return false;
        }
    }

    async installPackages(packages: positron.PackageSpec[], token?: vscode.CancellationToken): Promise<void> {
        if (packages.length === 0) {
            return;
        }

        if (token?.isCancellationRequested) {
            throw new vscode.CancellationError();
        }

        await this._ensureConda();

        const packageSpecs = this._formatPackageSpecs(packages);
        const envPrefix = await this._getEnvironmentPrefix();
        const args = ['install', '--prefix', envPrefix, '-y', ...packageSpecs];

        await this._executeCondaInTerminal(args, token);
    }

    async uninstallPackages(packages: string[], token?: vscode.CancellationToken): Promise<void> {
        if (packages.length === 0) {
            return;
        }

        if (token?.isCancellationRequested) {
            throw new vscode.CancellationError();
        }

        await this._ensureConda();

        const envPrefix = await this._getEnvironmentPrefix();
        const args = ['remove', '--prefix', envPrefix, '-y', ...packages];

        await this._executeCondaInTerminal(args, token);
    }

    async updatePackages(packages: positron.PackageSpec[], token?: vscode.CancellationToken): Promise<void> {
        // Use installPackages() because conda update doesn't support version specs.
        // conda install will update (or downgrade) to the specified version.
        return this.installPackages(packages, token);
    }

    async updateAllPackages(token?: vscode.CancellationToken): Promise<void> {
        if (token?.isCancellationRequested) {
            throw new vscode.CancellationError();
        }

        await this._ensureConda();

        const envPrefix = await this._getEnvironmentPrefix();
        const args = ['update', '--prefix', envPrefix, '--all', '-y'];

        await this._executeCondaInTerminal(args, token);
    }

    async searchPackages(query: string, token?: vscode.CancellationToken): Promise<positron.LanguageRuntimePackage[]> {
        if (token?.isCancellationRequested) {
            throw new vscode.CancellationError();
        }

        // Use wildcard pattern for partial matching
        const json = await this._searchConda(`*${query}*`, token);

        // Return unique package names with the latest version (sorted by timestamp)
        return Object.keys(json).map((name) => {
            const versions = json[name];
            const latest = versions.reduce((a, b) => (a.timestamp > b.timestamp ? a : b));
            return {
                id: name,
                name: name,
                displayName: name,
                version: latest.version,
            };
        });
    }

    async searchPackageVersions(name: string, token?: vscode.CancellationToken): Promise<string[]> {
        if (token?.isCancellationRequested) {
            throw new vscode.CancellationError();
        }

        const json = await this._searchConda(name, token);

        // Get all unique versions for this package
        const packageInfo = json[name];
        if (!packageInfo) {
            return [];
        }

        // Sort by timestamp descending and extract unique versions
        const sorted = [...packageInfo].sort((a, b) => b.timestamp - a.timestamp);
        const versions = [...new Set(sorted.map((p) => p.version))];
        return versions;
    }

    async resolvePackageName(name: string, token?: vscode.CancellationToken): Promise<string | undefined> {
        if (token?.isCancellationRequested) {
            throw new vscode.CancellationError();
        }
        const lookup = this._lookUpPackageName(name);
        // Cancelling stops the wait, not the requests: other callers share them,
        // and the answers are cached for the next check.
        return token ? raceCancellationError(lookup, token) : lookup;
    }

    // =========================================================================
    // Private helper methods
    // =========================================================================

    private async _lookUpPackageName(name: string): Promise<string | undefined> {
        // Conda treats `-` and `_` as different, and callers pass the `-` spelling.
        const lowercase = name.toLowerCase();
        const spellings = [...new Set([lowercase, lowercase.replace(/-/g, '_')])];
        try {
            const channels = await this._getChannels();
            const lookups = await Promise.allSettled(
                spellings.map((spelling) => condaPackageExists(spelling, channels)),
            );
            const found = lookups.findIndex((lookup) => lookup.status === 'fulfilled' && lookup.value);
            if (found >= 0) {
                return spellings[found];
            }
            // Without a match, one failed lookup makes the answer unknown.
            const failed = lookups.find((lookup): lookup is PromiseRejectedResult => lookup.status === 'rejected');
            if (failed) {
                throw failed.reason;
            }
            return undefined;
        } catch (e) {
            if (!this._loggedLookupFailure) {
                this._loggedLookupFailure = true;
                traceWarn(
                    'Could not look up a conda package, so Positron may not offer to install missing packages.',
                    e,
                );
            }
            throw e;
        }
    }

    /**
     * Get the configured channels. Reading them runs `conda info`, so the result
     * is kept for a few minutes. A failure is not kept.
     */
    private _getChannels(): Promise<CondaChannels> {
        if (this._channels && Date.now() - this._channels.readAt < CHANNELS_TTL_MS) {
            return this._channels.value;
        }
        const value = this._readChannels();
        const entry = { value, readAt: Date.now() };
        this._channels = entry;
        value.catch(() => {
            if (this._channels === entry) {
                this._channels = undefined;
            }
        });
        return value;
    }

    private async _readChannels(): Promise<CondaChannels> {
        const info = await this._serviceContainer.get<ICondaService>(ICondaService).getCondaInfo();
        if (!info?.channels) {
            throw new Error('Could not determine the configured conda channels.');
        }
        return parseCondaChannels(info.channels);
    }

    /**
     * Ensure conda is available, throwing an error if not.
     */
    private async _ensureConda(): Promise<void> {
        const hasConda = await this.isCondaAvailable();
        if (!hasConda) {
            throw new Error('conda is not available. ' + 'Please install conda to use package management features.');
        }
    }

    /**
     * Get the conda environment prefix path for the current Python interpreter.
     */
    private async _getEnvironmentPrefix(): Promise<string> {
        const componentAdapter = this._serviceContainer.get<IComponentAdapter>(IComponentAdapter);
        const condaEnvInfo = await componentAdapter.getCondaEnvironment(this._pythonPath);

        if (!condaEnvInfo?.path) {
            throw new Error(
                'Could not determine conda environment path. ' +
                    'Ensure this Python interpreter is part of a conda environment.',
            );
        }

        return condaEnvInfo.path;
    }

    /**
     * Get the conda executable path.
     * Uses shell execution on Windows to work around HTTP issues with conda.exe.
     */
    private async _getCondaFile(): Promise<string> {
        const condaService = this._serviceContainer.get<ICondaService>(ICondaService);
        // Use shell execution which uses conda.bat on Windows, avoiding HTTP issues
        // https://github.com/conda/conda/issues/11399
        return condaService.getCondaFile(true);
    }

    /**
     * Format package install requests into conda package specifiers.
     * e.g., { name: "requests", version: "2.28.0" } becomes "requests==2.28.0"
     */
    private _formatPackageSpecs(packages: positron.PackageSpec[]): string[] {
        return packages.map((pkg) => (pkg.version ? `${pkg.name}==${pkg.version}` : pkg.name));
    }

    /**
     * Execute a conda command in the terminal (visible to user).
     * @param args The conda arguments to execute
     * @param token Optional cancellation token
     */
    private async _executeCondaInTerminal(args: string[], token?: vscode.CancellationToken): Promise<void> {
        const condaFile = await this._getCondaFile();
        const terminalService = this._serviceContainer
            .get<ITerminalServiceFactory>(ITerminalServiceFactory)
            .getTerminalService({});
        // Ensure terminal is created and ready before sending command
        await terminalService.show();

        const disposable = token?.onCancellationRequested(async () => {
            // Send Ctrl+C to interrupt the running command
            await terminalService.sendText('\x03');
        });

        try {
            await terminalService.sendCommand(condaFile, args, token);
        } finally {
            disposable?.dispose();
        }
    }

    /**
     * Run `conda search` and parse its output. A search with no matches gives an
     * empty result. Any other failure (such as a connection error, or conda not being
     * available) is logged and thrown.
     */
    private async _searchConda(pattern: string, token?: vscode.CancellationToken): Promise<CondaSearchResult> {
        try {
            await this._ensureConda();
            const output = await this._executeCondaWithOutput(['search', pattern, '--json'], token);
            return parseCondaSearchResult(output);
        } catch (e) {
            // Cancellation kills conda, which leaves empty or partial output that does not parse.
            if (token?.isCancellationRequested) {
                throw new vscode.CancellationError();
            }
            traceWarn(`conda search for "${pattern}" failed: ${e}`);
            throw e;
        }
    }

    /**
     * Execute a conda command and capture stdout.
     */
    private async _executeCondaWithOutput(args: string[], token?: vscode.CancellationToken): Promise<string> {
        const condaFile = await this._getCondaFile();
        const processServiceFactory = this._serviceContainer.get<IProcessServiceFactory>(IProcessServiceFactory);
        const processService = await processServiceFactory.create();

        const result = await processService.exec(condaFile, args, { token });
        return result.stdout;
    }

    /**
     * Call a kernel method with cancellation support.
     * If the token is cancelled, interrupts the kernel (if supported).
     */
    private async _callMethod<T>(method: string, token?: vscode.CancellationToken, ...args: unknown[]): Promise<T> {
        if (token?.isCancellationRequested) {
            throw new vscode.CancellationError();
        }

        const resultPromise = this._session.callMethod(method, ...args) as Promise<T>;

        // If no token provided, just return the method result
        if (!token) {
            return resultPromise;
        }

        // Wrap callMethod promise with cancellation handling
        return new Promise<T>((resolve, reject) => {
            const cancelDisp = token.onCancellationRequested(async () => {
                // Interrupt the session via the runtime service
                await positron.runtime.interruptSession(this._session.metadata.sessionId);
                reject(new vscode.CancellationError());
            });

            resultPromise
                .then((result) => {
                    cancelDisp.dispose();
                    resolve(result);
                })
                .catch((err) => {
                    cancelDisp.dispose();
                    reject(err);
                });
        });
    }
}
