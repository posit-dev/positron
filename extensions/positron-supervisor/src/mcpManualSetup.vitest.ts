/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { connectionExports, httpServerConfig, stdioServerConfig } from './mcpManualSetup';

const connection = {
	url: 'http://127.0.0.1:63087/mcp/w/my-project-h7k2qa',
	token: 'secret-token',
};

describe('stdioServerConfig', () => {
	it('starts the launcher, with no token', () => {
		const config = stdioServerConfig({ command: '/bin/sh', args: ['/home/me/Positron MCP/positron-mcp'] });
		expect(JSON.parse(config)).toEqual({
			mcpServers: {
				positron: { command: '/bin/sh', args: ['/home/me/Positron MCP/positron-mcp'] },
			},
		});
		expect(config).not.toContain(connection.token);
	});

	it('keeps the Windows launch line intact', () => {
		const launcher = 'C:\\Users\\me\\Positron MCP\\positron-mcp.cmd';
		const config = stdioServerConfig({ command: 'cmd.exe', args: ['/d', '/c', '@', launcher] });
		expect(JSON.parse(config).mcpServers.positron).toEqual({
			command: 'cmd.exe',
			args: ['/d', '/c', '@', launcher],
		});
	});
});

describe('httpServerConfig', () => {
	it('sends the token as a bearer header', () => {
		expect(JSON.parse(httpServerConfig(connection))).toEqual({
			mcpServers: {
				positron: {
					type: 'http',
					url: connection.url,
					headers: { Authorization: 'Bearer secret-token' },
				},
			},
		});
	});
});

describe('connectionExports', () => {
	it('exports the endpoint and token for a POSIX shell', () => {
		expect(connectionExports(connection, 'darwin')).toBe(
			`export POSITRON_MCP_URL=${connection.url}\n` +
			'export POSITRON_MCP_TOKEN=secret-token\n');
	});

	it('sets the endpoint and token in PowerShell on Windows', () => {
		expect(connectionExports(connection, 'win32')).toBe(
			`$env:POSITRON_MCP_URL = '${connection.url}'\n` +
			'$env:POSITRON_MCP_TOKEN = \'secret-token\'\n');
	});
});
