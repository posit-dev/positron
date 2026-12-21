/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { EnvironmentModulesApi } from './api.js';
import {
	CapturedEnvironmentVariable,
	DiscoveredRuntimeInfo,
	ModuleEnvironmentConfig,
	ModuleResolvedInterpreter,
	ModuleSystemInfo,
	ResolveInterpreterOptions
} from './types.js';
import { detectModuleSystem, buildModuleLoadCommand, captureModuleEnvironment, getModuleSystemVersion, supportsPurge } from './module-system.js';
import { resolveModuleInterpreter } from './environment-resolver.js';
import { manageEnvironmentsCommand } from './manage-environments-command.js';
import { listAvailableModules } from './module-listing.js';
import { log, getOutputChannel, getLogBuffer } from './logger.js';
import { MAX_SHELL_INTEGRATION_BYTES, largestShellIntegrationPayload } from './env-capture.js';

class EnvironmentModulesApiImpl implements EnvironmentModulesApi {
	private _onDidChangeConfiguration = new vscode.EventEmitter<void>();
	readonly onDidChangeConfiguration = this._onDidChangeConfiguration.event;

	private _moduleSystemInfo: ModuleSystemInfo | undefined;
	private _resolverCache = new Map<string, ModuleResolvedInterpreter>();
	private _discoveredRuntimes = new Map<string, DiscoveredRuntimeInfo[]>();

	constructor(private readonly context: vscode.ExtensionContext) {
		// Watch for configuration changes
		context.subscriptions.push(
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('positron.environmentModules')) {
					this._resolverCache.clear();
					this._moduleSystemInfo = undefined;
					this._discoveredRuntimes.clear();
					this._onDidChangeConfiguration.fire();
				}
			})
		);
	}

	/**
	 * Check if environment modules support is enabled and available.
	 *
	 * @returns A promise that resolves to true if environment modules are enabled and available, false otherwise.
	 */
	async isAvailable(): Promise<boolean> {
		const config = vscode.workspace.getConfiguration('positron.environmentModules');
		if (!config.get<boolean>('enabled', true)) {
			return false;
		}

		const systemInfo = await this.getModuleSystemInfo();
		return systemInfo.available;
	}

	/**
	 * Get information about the module system on this machine.
	 *
	 * @returns  A promise that resolves to module system information.
	 */
	async getModuleSystemInfo(): Promise<ModuleSystemInfo> {
		if (!this._moduleSystemInfo) {
			const config = vscode.workspace.getConfiguration('positron.environmentModules');
			const customInitScript = config.get<string>('initScript');
			this._moduleSystemInfo = await detectModuleSystem(customInitScript || undefined);
			log.info(`Module system detected: ${JSON.stringify(this._moduleSystemInfo)}`);
		}
		return this._moduleSystemInfo;
	}

	/**
	 * Get all configured environments that target a specific language.
	 *
	 * @param language The language to filter by (e.g., 'r', 'python', 'julia')
	 * @returns Map of environment names to their configurations
	 */
	async getEnvironmentsForLanguage(language: string): Promise<Map<string, ModuleEnvironmentConfig>> {
		const config = vscode.workspace.getConfiguration('positron.environmentModules');
		const environments = config.get<Record<string, ModuleEnvironmentConfig>>('environments', {});

		const result = new Map<string, ModuleEnvironmentConfig>();
		for (const [name, envConfig] of Object.entries(environments)) {
			if (envConfig.languages.includes(language)) {
				result.set(name, envConfig);
			}
		}
		return result;
	}

	/**
	 * Resolve an interpreter path and version for a module environment.
	 *
	 * @param options Options specifying how to find and parse the interpreter
	 * @returns The resolved interpreter info, or undefined if resolution failed.
	 */
	async resolveInterpreter(
		options: ResolveInterpreterOptions
	): Promise<ModuleResolvedInterpreter | undefined> {
		// Check cache first
		const cacheKey = `${options.environmentName}:${options.language}`;
		if (this._resolverCache.has(cacheKey)) {
			return this._resolverCache.get(cacheKey);
		}

		// Get the environment configuration
		const environments = await this.getEnvironmentsForLanguage(options.language);
		const envConfig = environments.get(options.environmentName);
		if (!envConfig) {
			log.warn(`Environment "${options.environmentName}" not found for language "${options.language}"`);
			return undefined;
		}

		// Get init script path
		const systemInfo = await this.getModuleSystemInfo();
		const initScript = systemInfo.initPath;

		// Purge before loading unless the environment opts out
		const purge = envConfig.purge !== false && supportsPurge(systemInfo.type);

		// Resolve the interpreter
		const resolved = await resolveModuleInterpreter(
			envConfig,
			options,
			initScript,
			purge
		);

		if (resolved) {
			this._resolverCache.set(cacheKey, resolved);
		}
		return resolved;
	}

	/**
	 * Resolve an interpreter by directly specifying modules to load.
	 *
	 * Unlike resolveInterpreter(), this does not look up environment configuration
	 * from settings. Use this when the module names come from an external source
	 * (e.g., r-versions file) rather than from user settings.
	 */
	async resolveInterpreterFromModules(
		modules: string[],
		options: Omit<ResolveInterpreterOptions, 'environmentName'> & { environmentName?: string }
	): Promise<ModuleResolvedInterpreter | undefined> {
		// Build a synthetic config from the modules array
		const syntheticConfig: ModuleEnvironmentConfig = {
			languages: [options.language],
			modules: modules
		};

		// Get init script path
		const systemInfo = await this.getModuleSystemInfo();
		const initScript = systemInfo.initPath;

		// Resolve the interpreter
		const fullOptions: ResolveInterpreterOptions = {
			...options,
			environmentName: options.environmentName || modules.join(',')
		};

		return resolveModuleInterpreter(syntheticConfig, fullOptions, initScript);
	}

	/**
	 * Build the startup command string for loading modules.
	 * @param modules Array of module names to load
	 * @returns Shell command string
	 */
	buildStartupCommand(modules: string[]): string {
		const initScript = this._moduleSystemInfo?.initPath;
		return buildModuleLoadCommand(modules, initScript);
	}

	/**
	 * Capture the environment variables contributed by loading a set of modules.
	 *
	 * @param modules Array of module names to load
	 * @returns The captured environment variable actions
	 */
	async captureEnvironmentVariables(modules: string[]): Promise<CapturedEnvironmentVariable[]> {
		// Ensure the module system (and its init script path) has been detected.
		const systemInfo = await this.getModuleSystemInfo();
		const captured = await captureModuleEnvironment(modules, systemInfo.initPath);
		const payload = largestShellIntegrationPayload(captured);
		if (payload > MAX_SHELL_INTEGRATION_BYTES) {
			log.warn(
				`The environment from modules [${modules.join(', ')}] is too large to apply to ` +
				`terminals (${payload} bytes for one shell integration variable, limit ` +
				`${MAX_SHELL_INTEGRATION_BYTES}). Run 'module load' in the terminal instead.`
			);
			return [];
		}
		log.info(
			`Captured ${captured.length} environment variable(s) from modules [${modules.join(', ')}]: ` +
			captured.map(v => `${v.name} (${v.action})`).join(', ')
		);
		return captured;
	}

	/**
	 * Register a runtime that was discovered in a module environment.
	 */
	registerDiscoveredRuntime(
		environmentName: string,
		language: string,
		interpreterPath: string
	): void {
		const existing = this._discoveredRuntimes.get(environmentName) || [];
		existing.push({
			language,
			interpreterPath
		});
		this._discoveredRuntimes.set(environmentName, existing);
		log.info(`Registered runtime ${interpreterPath} for environment "${environmentName}"`);
	}

	/**
	 * Get all runtimes discovered in a specific environment.
	 */
	getDiscoveredRuntimes(environmentName: string): DiscoveredRuntimeInfo[] {
		return this._discoveredRuntimes.get(environmentName) || [];
	}

	/**
	 * Get all environments and their discovered runtimes.
	 */
	getAllDiscoveredRuntimes(): Map<string, DiscoveredRuntimeInfo[]> {
		return new Map(this._discoveredRuntimes);
	}
}

/**
 * Main activation function for the extension.
 *
 * @param context The extension context
 * @returns The public API for the extension
 */
export async function activate(
	context: vscode.ExtensionContext
): Promise<EnvironmentModulesApi> {
	// Environment modules are only supported on Linux
	if (process.platform === 'win32' || process.platform === 'darwin') {
		// Return a stub API that reports as unavailable
		return {
			onDidChangeConfiguration: new vscode.EventEmitter<void>().event,
			async isAvailable() {
				return false;
			},
			async getModuleSystemInfo(): Promise<ModuleSystemInfo> {
				return {
					available: false,
					command: '',
					type: 'unknown'
				};
			},
			async getEnvironmentsForLanguage(): Promise<Map<string, ModuleEnvironmentConfig>> {
				return new Map();
			},
			async resolveInterpreter(): Promise<ModuleResolvedInterpreter | undefined> {
				return undefined;
			},
			async resolveInterpreterFromModules(): Promise<ModuleResolvedInterpreter | undefined> {
				return undefined;
			},
			buildStartupCommand() {
				return '';
			},
			async captureEnvironmentVariables(): Promise<CapturedEnvironmentVariable[]> {
				return [];
			},
			registerDiscoveredRuntime() {
				// No-op on Windows
			},
			getDiscoveredRuntimes(): DiscoveredRuntimeInfo[] {
				return [];
			},
			getAllDiscoveredRuntimes(): Map<string, DiscoveredRuntimeInfo[]> {
				return new Map();
			}
		};
	}

	log.info('Activating positron-environment-modules extension');
	context.subscriptions.push(getOutputChannel());

	const api = new EnvironmentModulesApiImpl(context);

	// Register commands
	context.subscriptions.push(
		vscode.commands.registerCommand(
			'positron.environmentModules.refreshEnvironments',
			async () => {
				// Clear cache and re-detect
				// Access private fields through type assertion for refresh
				(api as unknown as { _moduleSystemInfo: ModuleSystemInfo | undefined })._moduleSystemInfo = undefined;
				(api as unknown as { _resolverCache: Map<string, ModuleResolvedInterpreter> })._resolverCache.clear();
				const info = await api.getModuleSystemInfo();
				if (info.available) {
					vscode.window.showInformationMessage(
						`Module system detected: ${info.type}`
					);
				} else {
					vscode.window.showWarningMessage(
						'No module system detected on this machine'
					);
				}
			}
		)
	);

	context.subscriptions.push(
		vscode.commands.registerCommand(
			'positron.environmentModules.diagnosticsReport',
			async () => {
				const report = await generateDiagnosticsReport(api);
				const doc = await vscode.workspace.openTextDocument({
					content: report,
					language: 'markdown'
				});
				await vscode.window.showTextDocument(doc);
			}
		)
	);

	context.subscriptions.push(
		vscode.commands.registerCommand(
			'positron.environmentModules.manageEnvironments',
			() => manageEnvironmentsCommand(api)
		)
	);

	return api;
}

/**
 * Generate a diagnostic report about the environment modules system.
 */
async function generateDiagnosticsReport(api: EnvironmentModulesApiImpl): Promise<string> {
	const lines: string[] = [];

	lines.push('# Environment Modules Diagnostic Report');
	lines.push('');
	lines.push(`Generated: ${new Date().toISOString()}`);
	lines.push('');

	// Module System Detection
	lines.push('## Module System');
	lines.push('');

	const systemInfo = await api.getModuleSystemInfo();
	if (!systemInfo.available) {
		lines.push('**Status:** Not available');
		lines.push('');
		lines.push('No environment module system was detected on this machine.');
		lines.push('');
	} else {
		lines.push(`**Status:** Available`);
		lines.push(`**Type:** ${systemInfo.type}`);
		lines.push(`**Command:** ${systemInfo.command}`);
		if (systemInfo.initPath) {
			lines.push(`**Init Script:** ${systemInfo.initPath}`);
		}

		// Get version information
		const version = await getModuleSystemVersion(systemInfo);
		if (version) {
			lines.push(`**Version:** ${version}`);
		}
		lines.push('');
	}

	// Configuration Settings
	lines.push('## Configuration');
	lines.push('');
	const config = vscode.workspace.getConfiguration('positron.environmentModules');
	const applyToTerminals = config.get<boolean>('applyToTerminals', true);
	lines.push(`**Enabled:** ${config.get<boolean>('enabled', true)}`);
	lines.push(`**Apply to Terminals:** ${applyToTerminals}`);
	const customInitScript = config.get<string>('initScript');
	if (customInitScript) {
		lines.push(`**Custom Init Script:** ${customInitScript}`);
	}
	lines.push('');

	// Configured Environments
	lines.push('## Configured Environments');
	lines.push('');

	const environments = config.get<Record<string, ModuleEnvironmentConfig>>('environments', {});
	const envNames = Object.keys(environments);

	if (envNames.length === 0) {
		lines.push('No environments configured.');
		lines.push('');
		lines.push('Use the "Manage Module Environments" command to configure environments.');
		lines.push('');
	} else {
		for (const envName of envNames) {
			const envConfig = environments[envName];
			lines.push(`### ${envName}`);
			lines.push('');
			lines.push(`**Languages:** ${envConfig.languages.join(', ')}`);
			lines.push(`**Modules:** ${envConfig.modules.join(', ')}`);
			lines.push(`**Purge Before Load:** ${envConfig.purge !== false}`);
			lines.push('');

			// Show discovered interpreters for this environment
			const discoveredRuntimes = api.getDiscoveredRuntimes(envName);
			if (discoveredRuntimes.length > 0) {
				lines.push('**Discovered Interpreters:**');
				lines.push('');
				for (const runtime of discoveredRuntimes) {
					lines.push(`- ${runtime.language}: \`${runtime.interpreterPath}\``);
				}
				lines.push('');
			} else {
				lines.push('**Discovered Interpreters:** None discovered yet');
				lines.push('');
			}

			// When terminal application is enabled, show the environment
			// variables that would be captured from this environment's modules
			// and applied to terminals.
			if (applyToTerminals && systemInfo.available && envConfig.modules.length > 0) {
				lines.push('**Captured Terminal Environment Variables:**');
				lines.push('');
				lines.push('These are applied to integrated terminals only. Kernels for this ' +
					'environment load their modules directly via the startup command, so ' +
					'these variables are not applied to kernel processes.');
				lines.push('');
				try {
					const captured = await api.captureEnvironmentVariables(envConfig.modules);
					if (captured.length === 0) {
						lines.push('No environment variables captured.');
					} else {
						lines.push('| Variable | Action | Value |');
						lines.push('| --- | --- | --- |');
						for (const v of captured) {
							// Escape pipe characters so table rows render correctly.
							const value = v.value.replace(/\|/g, '\\|');
							lines.push(`| \`${v.name}\` | ${v.action} | \`${value}\` |`);
						}
					}
				} catch (error) {
					lines.push(`Error capturing environment variables: ${error}`);
				}
				lines.push('');
			}
		}
	}

	// Available Modules
	if (systemInfo.available) {
		lines.push('## Available Modules');
		lines.push('');

		try {
			const modules = await listAvailableModules(systemInfo);
			if (modules.length === 0) {
				lines.push('No modules found or unable to list modules.');
			} else {
				lines.push(`Found ${modules.length} available modules:`);
				lines.push('');
				lines.push('```');
				for (const mod of modules) {
					lines.push(mod);
				}
				lines.push('```');
			}
		} catch (error) {
			lines.push(`Error listing modules: ${error}`);
		}
		lines.push('');
	}

	// Extension Logs
	lines.push('## Extension Logs');
	lines.push('');

	const logEntries = getLogBuffer();
	if (logEntries.length === 0) {
		lines.push('No log entries captured.');
	} else {
		lines.push(`Last ${logEntries.length} log entries:`);
		lines.push('');
		lines.push('```');
		for (const entry of logEntries) {
			const timestamp = entry.timestamp.toISOString();
			const level = entry.level.toUpperCase().padEnd(5);
			lines.push(`[${timestamp}] ${level} ${entry.message}`);
		}
		lines.push('```');
	}
	lines.push('');

	return lines.join('\n');
}

export function deactivate() {
	log.info('Deactivating positron-environment-modules extension');
}
