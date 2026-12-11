/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

import { McpLaunch } from './McpAgents';
import { mcpConnectionsDirectory } from './mcpConnection';
import { summarizeError } from './util';

const execFileAsync = promisify(execFile);

/**
 * Where the launcher is kept: the connections directory, which does not move
 * when Positron is updated, so an agent configured to start it never has to be
 * reconfigured. The directory's name has a space in it so that every agent
 * quotes the path when it starts cmd.exe; see {@link mcpLauncherLaunch}.
 *
 * @param storageUri The extension's global storage directory.
 * @returns The path to the launcher.
 */
export function mcpLauncherPath(storageUri: vscode.Uri): string {
	const name = os.platform() === 'win32' ? 'positron-mcp.cmd' : 'positron-mcp';
	return path.join(mcpConnectionsDirectory(storageUri), 'Positron MCP', name);
}

/**
 * The command line agents start the launcher with. The script is handed to its
 * shell rather than run directly: on macOS and Linux so it works from a home
 * directory mounted `noexec`, and on Windows because Node refuses to spawn a
 * batch file without a shell. `/d` skips the user's AutoRun commands, whose
 * output would corrupt the MCP stream. The `@` keeps the command line from
 * starting with a quote, which cmd would otherwise strip along with the last
 * one, leaving characters such as `&` and `^` in the path unquoted.
 *
 * @param storageUri The extension's global storage directory.
 * @returns The launch to write into an agent's configuration.
 */
export function mcpLauncherLaunch(storageUri: vscode.Uri): McpLaunch {
	const launcher = mcpLauncherPath(storageUri);
	return os.platform() === 'win32'
		? { command: 'cmd.exe', args: ['/d', '/c', '@', launcher] }
		: { command: '/bin/sh', args: [launcher] };
}

/**
 * The binary the launcher runs as the stdio bridge. On Windows this is a copy
 * of the supervisor kept beside the launcher, because the bridges agents start
 * outlive Positron, and a running bridge would hold the install folder open
 * and fail the next update. The copy is named by its contents, since Windows
 * will not replace an executable while it runs; copies of other versions are
 * removed once no bridge is running them. Where the copy cannot be made, or
 * policy forbids running programs from the user's profile, as AppLocker can,
 * the bridge runs from the install folder instead.
 *
 * @param storageUri The extension's global storage directory.
 * @param supervisorPath The supervisor binary.
 * @param log Writes a line to the Kernel Supervisor output channel.
 * @returns The binary to run as the bridge.
 */
export async function installMcpBridge(
	storageUri: vscode.Uri,
	supervisorPath: string,
	log: (message: string) => void,
): Promise<string> {
	if (os.platform() !== 'win32') {
		return supervisorPath;
	}
	const directory = path.dirname(mcpLauncherPath(storageUri));
	let name: string;
	let target: string;
	try {
		const contents = await fs.readFile(supervisorPath);
		const hash = createHash('sha256')
			.update(new Uint8Array(contents.buffer, contents.byteOffset, contents.byteLength))
			.digest('hex');
		name = `kcserver-${hash.substring(0, 16)}${path.extname(supervisorPath)}`;
		target = path.join(directory, name);
		if (!await exists(target)) {
			log(`Copying ${supervisorPath} to ${target} to run as the MCP bridge`);
			await fs.mkdir(directory, { recursive: true, mode: 0o700 });
			const temporary = `${target}.${randomUUID()}.tmp`;
			try {
				await fs.copyFile(supervisorPath, temporary);
				await rename(temporary, target);
			} catch (error) {
				// Another window may have put the same copy in place first.
				if (!await exists(target)) {
					throw error;
				}
			} finally {
				await fs.rm(temporary, { force: true });
			}
		}
		// Started as the launcher starts it.
		await execFileAsync('cmd.exe', ['/d', '/c', '@', target, '--version'], { timeout: 10000 });
	} catch (error) {
		log(`Could not copy or run the MCP bridge in ${directory}, so it will run from ${supervisorPath}: ${summarizeError(error)}`);
		return supervisorPath;
	}
	for (const entry of await fs.readdir(directory)) {
		if (/^kcserver-[0-9a-f]{16}\.\w+$/.test(entry) && entry !== name) {
			// Fails while an agent's bridge is still running it.
			await fs.rm(path.join(directory, entry)).catch(() => { });
		}
	}
	return target;
}

/**
 * Write the launcher script, which runs the given supervisor binary's stdio
 * bridge, unless it already does.
 *
 * @param storageUri The extension's global storage directory.
 * @param supervisorPath The supervisor binary.
 * @param log Writes a line to the Kernel Supervisor output channel.
 * @returns The launch to write into an agent's configuration.
 */
export async function installMcpLauncher(
	storageUri: vscode.Uri,
	supervisorPath: string,
	log: (message: string) => void,
): Promise<McpLaunch> {
	const target = mcpLauncherPath(storageUri);
	const connections = mcpConnectionsDirectory(storageUri);
	const script = os.platform() === 'win32'
		// One line, which cmd parses whole before running it, so a script
		// rewritten while an agent's bridge is running cannot have the rest
		// of the new one read in after the bridge exits.
		? `@${batchQuote(supervisorPath)} mcp-stdio --connections ${batchQuote(connections)} %* & exit /b\r\n`
		: '#!/bin/sh\n' +
		`exec ${shellQuote(supervisorPath)} mcp-stdio --connections ${shellQuote(connections)} "$@"\n`;
	if (await fs.readFile(target, 'utf8').catch(() => undefined) === script) {
		return mcpLauncherLaunch(storageUri);
	}

	log(`Writing ${target}, which coding agents start as Positron's MCP server, to run ${supervisorPath}`);
	await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
	// Written beside the launcher and renamed over it, so an agent starting it
	// never finds half a file.
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, script, { mode: 0o755 });
		await rename(temporary, target);
	} finally {
		await fs.rm(temporary, { force: true });
	}
	return mcpLauncherLaunch(storageUri);
}

/**
 * Rename a file over another, retrying for a few seconds while Windows reports
 * one of them in use, as it does while antivirus or the indexer has it open.
 */
async function rename(from: string, to: string): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await fs.rename(from, to);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (attempt === 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
				throw error;
			}
			await new Promise(resolve => setTimeout(resolve, attempt * 100));
		}
	}
}

async function exists(file: string): Promise<boolean> {
	return fs.access(file).then(() => true, () => false);
}

/** Quote a string for a POSIX shell. */
function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Quote a path for a batch file, which expands `%` even inside quotes. */
function batchQuote(value: string): string {
	return `"${value.replace(/%/g, '%%')}"`;
}
