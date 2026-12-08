/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DEFINITION_ENV_RECORD_VAR } from './envRedaction';
import { formatLaunchDetails, LaunchDetails } from './launchDetails';

/**
 * An environment like a kernel inherits: a few safe variables, and many
 * others whose values are unique canaries that must never be printed.
 */
function canaryEnv(): { env: Record<string, string>; canaries: string[] } {
	const names = [
		'POSITRON_MCP_TOKEN', 'POSITRON_MCP_URL', 'GITHUB_TOKEN', 'DATABASE_URL',
		'SNOWSQL_PWD', 'AZURE_STORAGE_CONNECTION_STRING', 'SENTRY_DSN',
		'UV_INDEX_URL', 'CONDA_CHANNELS', 'HTTPS_PROXY', 'EDITOR', 'MY_APP_CONFIG',
	];
	const env: Record<string, string> = {
		PATH: '/usr/bin:/bin',
		PYTHONHOME: '/opt/does-not-exist',
	};
	const canaries: string[] = [];
	names.forEach((name, i) => {
		const canary = `canary${i}x${name.length}`;
		env[name] = canary;
		canaries.push(canary);
	});
	env[DEFINITION_ENV_RECORD_VAR] = JSON.stringify({
		DEF_SECRET: { type: 'replace', value: 'canaryDefinition' },
	});
	canaries.push('canaryDefinition');
	return { env, canaries };
}

function details(overrides: Partial<LaunchDetails>): LaunchDetails {
	return {
		argv: ['/usr/bin/python', '-m', 'ipykernel', '-f', '{connection_file}'],
		workingDirectory: '/home/u/project',
		startupEnvironment: 'none',
		requestedEnv: [],
		...overrides,
	};
}

describe('formatLaunchDetails', () => {
	test('prints no hidden value from the resolved environment', () => {
		const { env, canaries } = canaryEnv();
		const text = formatLaunchDetails(details({ resolvedEnv: env }));
		for (const canary of canaries) {
			expect(text).not.toContain(canary);
		}
		expect(text).toContain('PYTHONHOME=/opt/does-not-exist');
		expect(text).toContain('GITHUB_TOKEN=<set>');
	});

	test('prints no hidden value from the requested changes when the supervisor did not resolve them', () => {
		const { env, canaries } = canaryEnv();
		const requestedEnv = Object.entries(env).map(([name, value]) => ({ action: 'replace', name, value }));
		const text = formatLaunchDetails(details({ requestedEnv }));
		for (const canary of canaries) {
			expect(text).not.toContain(canary);
		}
		expect(text).toContain('Environment: not available from the supervisor');
	});

	test('formats the command, working directory, and startup', () => {
		const text = formatLaunchDetails(details({
			argv: ['/usr/bin/python', '--token', 'canaryArg', '-f', '{connection_file}', 'a b'],
			startupEnvironment: 'command',
			startupCommand: 'export API_KEY=canaryCmd && module load python',
			resolvedEnv: { PATH: '/usr/bin' },
		}));
		expect(text).toBe([
			`Command: /usr/bin/python --token *** -f {connection_file} 'a b'`,
			'  ({connection_file} is replaced with a path by the supervisor)',
			'Working directory: /home/u/project',
			'Startup: in a login shell, after the command: export API_KEY=*** && module load python',
			'Environment (1 variables):',
			'  PATH=/usr/bin',
		].join('\n'));
	});
});
