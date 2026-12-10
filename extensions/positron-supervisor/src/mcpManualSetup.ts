/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as os from 'os';

import { MCP_SERVER_NAME, MCP_TOKEN_ENV_VAR, MCP_URL_ENV_VAR, McpConnection } from './mcpConnection';
import { McpLaunch } from './McpAgents';

/**
 * Configuration for an agent Positron does not configure itself, in the
 * `mcpServers` shape most agents accept, starting the stdio bridge. Carries no
 * token, and finds the workspace by the agent's working directory.
 *
 * @param launch The command line that starts the bridge.
 * @returns The configuration, as JSON.
 */
export function stdioServerConfig(launch: McpLaunch): string {
	return serversJson({ command: launch.command, args: [...launch.args] });
}

/**
 * Configuration for an agent that connects to the HTTP endpoint directly,
 * presenting the token as a bearer credential.
 *
 * @param connection The live registration.
 * @returns The configuration, as JSON.
 */
export function httpServerConfig(connection: Pick<McpConnection, 'url' | 'token'>): string {
	return serversJson({
		type: 'http',
		url: connection.url,
		headers: { Authorization: `Bearer ${connection.token}` },
	});
}

/**
 * Configuration for an agent that connects to the HTTP endpoint and reads the URL and token from
 * the environment variables Positron sets in its terminals, so the configuration holds no
 * credential.
 *
 * @returns The configuration, as JSON.
 */
export function httpServerConfigFromEnvironment(): string {
	return httpServerConfig({ url: `\${${MCP_URL_ENV_VAR}}`, token: `\${${MCP_TOKEN_ENV_VAR}}` });
}

/**
 * The endpoint and token as shell commands that set them, the same pair Positron publishes to its
 * terminals: PowerShell on Windows, where it is the default terminal, and POSIX shell elsewhere.
 *
 * @param connection The live registration.
 * @param platform The platform the commands are for.
 * @returns The commands.
 */
export function connectionExports(
	connection: Pick<McpConnection, 'url' | 'token'>,
	platform: NodeJS.Platform = os.platform(),
): string {
	const set = platform === 'win32'
		? (name: string, value: string) => `$env:${name} = '${value}'\n`
		: (name: string, value: string) => `export ${name}=${value}\n`;
	return set(MCP_URL_ENV_VAR, connection.url) + set(MCP_TOKEN_ENV_VAR, connection.token);
}

/**
 * The language {@link connectionExports} writes for a platform, for highlighting.
 *
 * @param platform The platform the commands are for.
 */
export function connectionExportsLanguage(platform: NodeJS.Platform = os.platform()): string {
	return platform === 'win32' ? 'powershell' : 'shellscript';
}

function serversJson(entry: Record<string, unknown>): string {
	return JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: entry } }, null, 2);
}
