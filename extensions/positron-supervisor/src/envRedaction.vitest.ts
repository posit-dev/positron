/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DEFINITION_ENV_RECORD_VAR, isSafeName, redactEnv, redactEnvValue, redactText } from './envRedaction';

describe('redactEnvValue', () => {
	test('shows values of variables known to be safe', () => {
		expect(redactEnv({
			PATH: '/usr/bin:/bin',
			Path: 'C:\\Windows',
			R_LIBS_USER: '/home/u/R',
			PYTHONHOME: '/opt/does-not-exist',
			LC_ALL: 'C',
			VIRTUAL_ENV: '/home/u/.venv',
			POSITRON_VERSION: '2026.12.0',
		})).toEqual({
			PATH: '/usr/bin:/bin',
			Path: 'C:\\Windows',
			R_LIBS_USER: '/home/u/R',
			PYTHONHOME: '/opt/does-not-exist',
			LC_ALL: 'C',
			VIRTUAL_ENV: '/home/u/.venv',
			POSITRON_VERSION: '2026.12.0',
		});
	});

	test('hides values of other variables', () => {
		expect(redactEnvValue('DATABASE_URL', 'postgres://a:b@h/db')).toBe('<set>');
		expect(redactEnvValue('EDITOR', 'vi')).toBe('<set>');
	});

	test('marks an empty value, whether or not the variable is safe', () => {
		expect(redactEnvValue('GIT_TEMPLATE_DIR', '')).toBe('<empty>');
		expect(redactEnvValue('PYTHONPATH', '')).toBe('<empty>');
	});

	// Variables that leaked under the earlier name-denylist rules, plus the
	// token Positron itself hands to kernels.
	test.each([
		'POSITRON_MCP_TOKEN',
		'POSITRON_MCP_URL',
		'SNOWSQL_PWD',
		'MYSQL_PWD',
		'AZURE_STORAGE_CONNECTION_STRING',
		'SENTRY_DSN',
		'BW_SESSION',
		'GCLOUD_KEYFILE_JSON',
		'RSTUDIO_LICENSE',
		'SSH_KEY_PASSPHRASE',
		'UV_INDEX_URL',
		'PIP_EXTRA_INDEX_URL',
		'CONDA_CHANNELS',
		'HTTPS_PROXY',
		'SLACK_WEBHOOK',
		'DEPLOY_KEY_B64',
	])('hides %s', name => {
		expect(isSafeName(name)).toBe(false);
		expect(redactEnvValue(name, 'canary-value')).toBe('<set>');
	});

	test('hides sensitive-looking names in a safe family', () => {
		expect(redactEnvValue('R_GITHUB_TOKEN', 'abc')).toBe('<set>');
		expect(redactEnvValue('PYTHON_KEYRING_PASSWORD', 'abc')).toBe('<set>');
	});

	test.each([
		'R_ACCESSKEY',
		'R_PRIVKEY',
		'PYTHON_SIGNINGKEY',
		'PYTHONACCESSKEY',
	])('hides %s, whose name ends in KEY', name => {
		expect(redactEnvValue(name, 'canary-value')).toBe('<set>');
	});

	test('masks URL credentials in a safe variable', () => {
		expect(redactEnvValue('PYTHONPATH', 'https://ghp_abc@host/x')).toBe('https://***@host/x');
	});

	test('redacts the interpreter definition record entry by entry', () => {
		const record = JSON.stringify({
			PATH: { type: 'prepend', value: '/opt/bin:' },
			API_SECRET: { type: 'replace', value: 'canary-secret' },
			ODD: 'canary-odd',
		});
		expect(JSON.parse(redactEnvValue(DEFINITION_ENV_RECORD_VAR, record))).toEqual({
			PATH: { type: 'prepend', value: '/opt/bin:' },
			API_SECRET: { type: 'replace', value: '<set>' },
			ODD: '<set>',
		});
	});

	test('hides an unparsable definition record', () => {
		expect(redactEnvValue(DEFINITION_ENV_RECORD_VAR, 'canary{')).toBe('<set>');
	});
});

describe('redactText', () => {
	test.each([
		['user and password in a URL', 'postgres://ann:hunter2@db/x', 'postgres://***@db/x'],
		['token-only user info', 'https://ghp_abc123@pypi.corp/simple', 'https://***@pypi.corp/simple'],
		['password containing @', 'http://u:p@ss@proxy:8080', 'http://***@proxy:8080'],
		['query-string token', 'https://h/x?a=1&token=abc&b=2', 'https://h/x?a=1&token=***&b=2'],
		['Azure SAS signature', 'https://acct.blob/c?sv=1&sig=abc%3D', 'https://acct.blob/c?sv=1&sig=***'],
		['connection string password', 'Server=db;Uid=u;Pwd=hunter2;', 'Server=db;Uid=u;Pwd=***;'],
		['Azure account key', 'AccountName=a;AccountKey=abc==;', 'AccountName=a;AccountKey=***;'],
		['option with a space', 'kernel --token abc123 -f x', 'kernel --token *** -f x'],
		['option with =', 'kernel --api-key=sk-abc', 'kernel --api-key=***'],
		['dotted option', 'jupyter --NotebookApp.token=dead', 'jupyter --NotebookApp.token=***'],
		['option followed by another option', 'kernel --token --debug', 'kernel --token --debug'],
		['assignment in a script', 'export API_TOKEN=abc && run', 'export API_TOKEN=*** && run'],
		['quoted assignment', `DB_PASSWORD='a b' run`, 'DB_PASSWORD=*** run'],
		['bearer header', `-H 'Authorization: Bearer abc.def'`, `-H 'Authorization: Bearer ***'`],
		['JWT after an underscore', 'id_eyJhbGc.eyJzdWI.sig', 'id_<redacted token>'],
		['five-part JWE', 'eyJa.b.c.d.e', '<redacted token>'],
		['PEM block', 'x -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY----- y', 'x <redacted PEM block> y'],
	])('masks %s', (_label, input, expected) => {
		expect(redactText(input)).toBe(expected);
	});

	test('leaves ordinary command lines alone', () => {
		const argv = '/usr/bin/python -m ipykernel -f {connection_file} --logfile /tmp/k.log --session-mode=console';
		expect(redactText(argv)).toBe(argv);
	});

	test('scans a long value without a separator in linear time', () => {
		const start = Date.now();
		redactText('a'.repeat(200_000));
		expect(Date.now() - start).toBeLessThan(500);
	});
});
