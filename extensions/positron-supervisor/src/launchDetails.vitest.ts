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
		expect(text).toMatch(/Set, value hidden \(12\):[^]*GITHUB_TOKEN/);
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
			'  Inherited (1):',
			'    Shown (1):',
			'      PATH=/usr/bin',
		].join('\n'));
	});

	test('groups variables by what set them, then inherited ones by visibility', () => {
		const definition = 'interpreter definition "Broken"';
		const text = formatLaunchDetails(details({
			requestedEnv: [
				{ action: 'replace', name: 'POSITRON', value: '1', source: 'Positron' },
				{ action: 'prepend', name: 'PATH', value: '/ext/bin:', source: 'extension ms-python.python' },
				// Restates the inherited value, so HOME counts as inherited
				{ action: 'replace', name: 'HOME', value: '/home/u' },
				{ action: 'replace', name: 'PYTHONHOME', value: '/opt/missing', source: definition },
				{ action: 'replace', name: 'GITHUB_TOKEN', value: 'canaryToken', source: definition },
			],
			resolvedEnv: {
				POSITRON: '1',
				Path: '/ext/bin:/usr/bin',
				HOME: '/home/u',
				PYTHONHOME: '/opt/missing',
				GITHUB_TOKEN: 'canaryToken',
				LANG: 'C',
				EDITOR: 'canaryEditor',
				DATABASE_URL: 'canaryDb',
				GIT_TEMPLATE_DIR: '',
			},
		}));
		expect(text.split('\n').slice(4)).toEqual([
			'Environment (9 variables):',
			'  Set by Positron (1):',
			'    POSITRON=1',
			'  Set by extension ms-python.python (1):',
			'    Path=/ext/bin:/usr/bin (prepend)',
			'  Set by interpreter definition "Broken" (2):',
			'    GITHUB_TOKEN=<set>',
			'    PYTHONHOME=/opt/missing',
			'  Inherited (5):',
			'    Shown (2):',
			'      HOME=/home/u',
			'      LANG=C',
			'    Set, value hidden (2):',
			'      DATABASE_URL, EDITOR',
			'    Empty (1):',
			'      GIT_TEMPLATE_DIR',
		]);
	});

	test('groups the requested changes by source when the supervisor did not resolve them', () => {
		const text = formatLaunchDetails(details({
			requestedEnv: [
				{ action: 'replace', name: 'POSITRON', value: '1', source: 'Positron' },
				{ action: 'append', name: 'PATH', value: ':/opt/bin', source: 'kernel spec' },
				{ action: 'replace', name: 'HOME', value: 'canaryHome' },
			],
		}));
		expect(text.split('\n').slice(4)).toEqual([
			'Environment: not available from the supervisor; it may have failed before resolving it.',
			'Changes Positron asked for (3):',
			'  From Positron (1):',
			'    POSITRON=1',
			'  From kernel spec (1):',
			'    PATH=:/opt/bin (append)',
			'  Restating inherited values (1):',
			'    HOME',
		]);
	});

	test('wraps long lists of hidden names', () => {
		const resolvedEnv: Record<string, string> = {};
		for (let i = 0; i < 30; i++) {
			resolvedEnv[`SOME_HIDDEN_VARIABLE_${String(i).padStart(2, '0')}`] = 'x';
		}
		const lines = formatLaunchDetails(details({ resolvedEnv })).split('\n');
		const nameLines = lines.filter(line => line.includes('SOME_HIDDEN_VARIABLE_'));
		expect(nameLines.length).toBeGreaterThan(1);
		for (const line of nameLines) {
			expect(line.length).toBeLessThanOrEqual(101);
		}
		expect(nameLines.join(' ').match(/SOME_HIDDEN_VARIABLE_/g)).toHaveLength(30);
	});
});
