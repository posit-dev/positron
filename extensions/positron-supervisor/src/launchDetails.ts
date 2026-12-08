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
	requestedEnv: RequestedEnvAction[];

	/**
	 * The full environment the supervisor resolved for the kernel, if known.
	 * Undefined or empty when the supervisor could not be asked, or failed
	 * before resolving it.
	 */
	resolvedEnv?: Record<string, string>;
}

/** An environment change Positron asked the supervisor to make. */
export interface RequestedEnvAction {
	/** 'replace', 'prepend', or 'append'. */
	action: string;
	name: string;
	value: string;

	/**
	 * What asked for the change, e.g. `extension ms-python.python`. Undefined
	 * when the change only restates the inherited value, so the variable
	 * counts as inherited.
	 */
	source?: string;
}

/** The width at which lists of variable names are wrapped. */
const NAME_LIST_WIDTH = 100;

/**
 * Formats launch details as text for a log. Environment values are hidden
 * unless known to be safe, and the command line is redacted.
 *
 * The environment is grouped by what set each variable (Positron, an
 * extension, the kernel spec, the interpreter definition), then the
 * variables inherited from Positron's own environment: those whose values
 * are shown, then the names of those that are set but hidden, then the
 * names of those that are empty.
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

	// Find the last change to each variable; later changes win, as they do
	// in the supervisor. Names are compared ignoring case, for Windows.
	const lastChange = new Map<string, RequestedEnvAction>();
	for (const action of details.requestedEnv) {
		lastChange.set(action.name.toUpperCase(), action);
	}

	const resolved = details.resolvedEnv ?? {};
	const names = Object.keys(resolved).sort();
	if (names.length > 0) {
		lines.push(`Environment (${names.length} variables):`);
		const bySource = new Map<string, string[]>();
		const inherited: string[] = [];
		for (const name of names) {
			const change = lastChange.get(name.toUpperCase());
			if (change?.source) {
				const entries = bySource.get(change.source) ?? [];
				entries.push(formatVariable(name, resolved[name], change.action));
				bySource.set(change.source, entries);
			} else {
				inherited.push(name);
			}
		}
		for (const source of sourceOrder(details.requestedEnv)) {
			const entries = bySource.get(source);
			if (entries) {
				lines.push(`  Set by ${source} (${entries.length}):`);
				lines.push(...entries.map(entry => `    ${entry}`));
			}
		}
		if (inherited.length > 0) {
			lines.push(`  Inherited (${inherited.length}):`);
			lines.push(...formatInherited(inherited, resolved));
		}
	} else {
		lines.push('Environment: not available from the supervisor; it may have failed before resolving it.');
		lines.push(`Changes Positron asked for (${details.requestedEnv.length}):`);
		for (const source of sourceOrder(details.requestedEnv)) {
			const actions = details.requestedEnv.filter(action => action.source === source);
			lines.push(`  From ${source} (${actions.length}):`);
			lines.push(...actions.map(action =>
				`    ${formatVariable(action.name, action.value, action.action)}`));
		}
		const unsourced = details.requestedEnv.filter(action => !action.source);
		if (unsourced.length > 0) {
			lines.push(`  Restating inherited values (${unsourced.length}):`);
			lines.push(...wrapNames(unsourced.map(action => action.name)));
		}
	}

	return lines.join('\n');
}

/**
 * Lists the sources of the changes, in the order they were applied.
 */
function sourceOrder(actions: RequestedEnvAction[]): string[] {
	const sources: string[] = [];
	for (const action of actions) {
		if (action.source && !sources.includes(action.source)) {
			sources.push(action.source);
		}
	}
	return sources;
}

/**
 * Formats one variable as `NAME=value`, noting how a change was applied
 * when it was added to the start or end of the variable.
 */
function formatVariable(name: string, value: string, action: string): string {
	const how = action === 'prepend' || action === 'append' ? ` (${action})` : '';
	return `${name}=${redactEnvValue(name, value)}${how}`;
}

/**
 * Formats the inherited variables: shown values one per line, then the
 * names of hidden and empty ones, packed.
 */
function formatInherited(names: string[], env: Record<string, string>): string[] {
	const shown: string[] = [];
	const hidden: string[] = [];
	const empty: string[] = [];
	for (const name of names) {
		const value = redactEnvValue(name, env[name]);
		if (value === '<empty>') {
			empty.push(name);
		} else if (value === '<set>') {
			hidden.push(name);
		} else {
			shown.push(`${name}=${value}`);
		}
	}
	const lines: string[] = [];
	if (shown.length > 0) {
		lines.push(`    Shown (${shown.length}):`);
		lines.push(...shown.map(entry => `      ${entry}`));
	}
	if (hidden.length > 0) {
		lines.push(`    Set, value hidden (${hidden.length}):`);
		lines.push(...wrapNames(hidden, '      '));
	}
	if (empty.length > 0) {
		lines.push(`    Empty (${empty.length}):`);
		lines.push(...wrapNames(empty, '      '));
	}
	return lines;
}

/**
 * Packs names into comma-separated lines of about {@link NAME_LIST_WIDTH}
 * characters.
 */
function wrapNames(names: string[], indent = '    '): string[] {
	const lines: string[] = [];
	let line = '';
	for (const name of names) {
		const next = line ? `${line}, ${name}` : name;
		if (line && indent.length + next.length > NAME_LIST_WIDTH) {
			lines.push(`${indent}${line},`);
			line = name;
		} else {
			line = next;
		}
	}
	if (line) {
		lines.push(`${indent}${line}`);
	}
	return lines;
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
