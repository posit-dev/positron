/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { redactEnvValue, redactText } from './envRedaction';

/**
 * Describes how a kernel was launched, for logging when it fails to start.
 *
 * This module must not import `vscode`; it is unit tested with Vitest.
 */
export interface LaunchDetails {
	/** The kernel's command line as sent to the supervisor. */
	argv: string[];

	/** The working directory requested for the kernel. */
	workingDirectory: string;

	/** How the kernel is started: 'none', 'shell', 'command', or 'script'. */
	startupEnvironment: string;

	/** The startup command or script, if any. */
	startupCommand?: string;

	/** The environment changes Positron asked the supervisor to make. */
	requestedEnv: Array<{ action: string; name: string; value: string }>;

	/**
	 * The full environment the supervisor resolved for the kernel, if known.
	 * Undefined or empty when the supervisor could not be asked, or failed
	 * before resolving it.
	 */
	resolvedEnv?: Record<string, string>;
}

/**
 * Formats launch details as text for a log. Environment values are hidden
 * unless known to be safe, and the command line is redacted.
 *
 * @param details The launch details.
 * @returns The text, one item per line.
 */
export function formatLaunchDetails(details: LaunchDetails): string {
	const lines: string[] = [];

	lines.push(`Command: ${redactText(details.argv.map(quoteArg).join(' '))}`);
	if (details.argv.some(arg => arg.includes('{connection_file}'))) {
		lines.push('  ({connection_file} is replaced with a path by the supervisor)');
	}
	lines.push(`Working directory: ${details.workingDirectory}`);
	lines.push(`Startup: ${describeStartup(details)}`);

	const resolved = details.resolvedEnv ?? {};
	const names = Object.keys(resolved).sort();
	if (names.length > 0) {
		lines.push(`Environment (${names.length} variables):`);
		for (const name of names) {
			lines.push(`  ${name}=${redactEnvValue(name, resolved[name])}`);
		}
	} else {
		lines.push('Environment: not available from the supervisor; it may have failed before resolving it.');
		lines.push(`Changes Positron asked for (${details.requestedEnv.length}):`);
		for (const action of details.requestedEnv) {
			lines.push(`  ${action.name} (${action.action})=${redactEnvValue(action.name, action.value)}`);
		}
	}

	return lines.join('\n');
}

/**
 * Describes how the kernel is started.
 */
function describeStartup(details: LaunchDetails): string {
	const command = details.startupCommand ? redactText(details.startupCommand) : '';
	switch (details.startupEnvironment) {
		case 'shell':
			return 'in a login shell';
		case 'command':
			return `in a login shell, after the command: ${command}`;
		case 'script':
			return `in a login shell, after sourcing: ${command}`;
		default:
			return 'directly (no shell)';
	}
}

/**
 * Quotes a command-line argument for display, if it needs it, in the style
 * of a POSIX shell.
 */
function quoteArg(arg: string): string {
	if (arg.length > 0 && /^[A-Za-z0-9_@%+=:,./{}-]+$/.test(arg)) {
		return arg;
	}
	return `'${arg.replace(/'/g, `'\\''`)}'`;
}
