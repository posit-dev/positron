/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./collect-logs.sh', import.meta.url));

function fixture({ logsPath = true, kernels = ['Python 3.12.1 Kernel.log'] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'collect-logs-'));
	const tree = join(dir, 'state/20260924T100000');
	const sup = join(tree, 'window1/exthost/positron.positron-supervisor');
	mkdirSync(sup, { recursive: true });
	writeFileSync(join(tree, 'window1/renderer.log'), '[info] a\n[error] b\n[error] c\n');
	writeFileSync(join(tree, 'window1/exthost/exthost.log'), '[info] ok\n');
	for (const k of kernels) { writeFileSync(join(sup, k), `${k}\n`); }
	const logFile = join(dir, 'code.log');
	writeFileSync(logFile, logsPath ? `[info] start\n  logsPath: '${tree}',\n` : '[info] start\n');
	const cli = join(dir, 'cli');
	writeFileSync(cli, '#!/usr/bin/env bash\necho "[ERROR] uncaught $1"\n');
	chmodSync(cli, 0o755);
	const run = join(dir, 'run');
	const r = spawnSync('bash', [script, logFile, '9222', 's1', run], { env: { ...process.env, PLAYWRIGHT_CLI: cli }, encoding: 'utf8' });
	return { r, logs: join(run, 'logs') };
}

test('copies the tree and each log, and counts errors in each', () => {
	const { r, logs } = fixture();
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(logs, 'all/9222/window1/renderer.log')));
	assert.equal(readFileSync(join(logs, '9222-console.log'), 'utf8'), '[ERROR] uncaught -s=s1\n');
	assert.ok(existsSync(join(logs, '9222-python-kernel.log')));
	assert.match(r.stdout, /^logs\/9222-renderer\.log \| 2 \[error\] lines$/m);
	assert.match(r.stdout, /^logs\/9222-exthost\.log \| 0 \[error\] lines$/m);
	assert.match(r.stdout, /^logs\/9222-console\.log \| 1 \[error\] lines$/m);
	assert.match(r.stdout, /^logs\/all\/9222\/ \| full tree$/m);
});

test('two kernels for one language keep their versions', () => {
	const { r, logs } = fixture({ kernels: ['R 4.4.1 Kernel.log', 'R 4.5.0 Kernel.log', 'Python 3.12.1 Kernel.log'] });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(logs, '9222-r-4.4.1-kernel.log')));
	assert.ok(existsSync(join(logs, '9222-r-4.5.0-kernel.log')));
	assert.ok(existsSync(join(logs, '9222-python-kernel.log')));
});

test('a Positron Web run copies the server\'s logs, from its newest extension host', () => {
	const dir = mkdtempSync(join(tmpdir(), 'collect-logs-'));
	const logs = join(dir, 'logs');
	// One extension host per connection: exthost10, not exthost1, is the newest, which sorting by name would miss.
	mkdirSync(join(logs, 'exthost1'), { recursive: true });
	mkdirSync(join(logs, 'exthost10/positron.positron-supervisor'), { recursive: true });
	// At --log debug the server logs each terminal's environment, license key included.
	writeFileSync(join(logs, 'remoteagent.log'), '[error] a\n{"env":{"POSITRON_LICENSE_KEY":"{\\"connection_token\\":\\"abc123\\",\\"signature\\":\\"SIG\\"}","X":"1"}}\n');
	writeFileSync(join(logs, 'exthost1/remoteexthost.log'), 'old\n');
	writeFileSync(join(logs, 'exthost10/remoteexthost.log'), 'new\n[error] b\n');
	writeFileSync(join(logs, 'exthost10/positron.positron-supervisor/R 4.5.0 Kernel.log'), 'r\n');
	// The server prints its connection token, and the copies are published.
	writeFileSync(join(dir, 'server.log'), 'Starting server: --port 1 --connection-token abc123 --x\nWeb UI available at http://localhost:1/?tkn=abc123&folder=/w\n    POSITRON_LICENSE_KEY: \'{"connection_token":"abc123","signature":"SIG"}\',\n');
	// On the web, code.log is the browser's output, with no logsPath: line.
	const logFile = join(dir, 'code.log');
	writeFileSync(logFile, 'chromium\n');
	const cli = join(dir, 'cli');
	writeFileSync(cli, '#!/usr/bin/env bash\necho ok\n');
	chmodSync(cli, 0o755);
	const run = join(dir, 'run');
	const r = spawnSync('bash', [script, logFile, '9222', 's1', run], { env: { ...process.env, PLAYWRIGHT_CLI: cli }, encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	const out = join(run, 'logs');
	assert.deepEqual(['9222-exthost.log', '9222-server.log', '9222-server-output.log', '9222-r-kernel.log', '9222-browser.log'].map(f => readFileSync(join(out, f), 'utf8')), ['new\n[error] b\n', '[error] a\n{"env":{"POSITRON_LICENSE_KEY":"[REDACTED]","X":"1"}}\n', 'Starting server: --port 1 --connection-token [REDACTED] --x\nWeb UI available at http://localhost:1/?tkn=[REDACTED]&folder=/w\n    POSITRON_LICENSE_KEY: "[REDACTED]",\n', 'r\n', 'chromium\n']);
	assert.equal(readFileSync(join(out, 'all/9222/remoteagent.log'), 'utf8'), readFileSync(join(out, '9222-server.log'), 'utf8'), 'the full tree is blanked too');
	assert.ok(!existsSync(join(out, '9222-code.log')), 'the browser output is not named as the main process log');
	assert.match(r.stdout, /^logs\/9222-exthost\.log \| 1 \[error\] lines$/m);
});

test('a Positron Web run blanks the license key, each of its lines and the token in every file, binary ones too, and in the browser console', () => {
	const dir = mkdtempSync(join(tmpdir(), 'collect-logs-'));
	const logs = join(dir, 'logs');
	mkdirSync(join(logs, 'exthost1'), { recursive: true });
	writeFileSync(join(logs, 'remoteagent.log'), 'started\n');
	writeFileSync(join(logs, 'exthost1/remoteexthost.log'), 'ok\n');
	// No token or key name in it: only a line of the key's value.
	writeFileSync(join(logs, 'exthost1/license-check.log'), 'checked SECONDLINE-abcdefgh\n');
	// A NUL byte makes grep read a file as binary; the token as a bare value.
	writeFileSync(join(logs, 'exthost1/pty.log'), 'raw\0out FIRSTLINE-12345678 {"connectionToken":"tok-0123456789"}\n');
	const logFile = join(dir, 'code.log');
	writeFileSync(logFile, 'chromium\n');
	const cli = join(dir, 'cli');
	// The browser console: a terminal or kernel that printed its environment.
	writeFileSync(cli, '#!/usr/bin/env bash\necho "env FIRSTLINE-12345678"\n');
	chmodSync(cli, 0o755);
	const run = join(dir, 'run');
	const key = 'FIRSTLINE-12345678\nSECONDLINE-abcdefgh';
	const r = spawnSync('bash', [script, logFile, '9222', 's1', run], { env: { ...process.env, PLAYWRIGHT_CLI: cli, POSITRON_LICENSE_KEY: key, DRIVE_POSITRON_WEB_TOKEN: 'tok-0123456789' }, encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	const out = join(run, 'logs');
	assert.deepEqual(['all/9222/exthost1/license-check.log', 'all/9222/exthost1/pty.log', '9222-console.log'].map(f => readFileSync(join(out, f), 'utf8')), ['checked [REDACTED]\n', 'raw\0out [REDACTED] {"connectionToken":"[REDACTED]"}\n', 'env [REDACTED]\n']);
});

test('fails loudly without a logsPath: line', () => {
	const { r } = fixture({ logsPath: false });
	assert.equal(r.status, 1);
	assert.match(r.stderr, /relaunch with --log debug/);
});

test('redact.sh blanks a secret that holds another is blanked whole, whichever comes first by name', () => {
	const dir = mkdtempSync(join(tmpdir(), 'redact-'));
	const key = '{"connection_token":"tok12345","signature":"SIGsig12345"}';
	writeFileSync(join(dir, 'server.log'), `env ${key}\n`);
	// A_TOKEN sorts before Z_LICENSE_KEY, so by name the token would go first and break the key.
	const r = spawnSync('bash', [join(import.meta.dirname, 'redact.sh'), dir], { env: { PATH: process.env.PATH, A_TOKEN: 'tok12345', Z_LICENSE_KEY: key }, encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(readFileSync(join(dir, 'server.log'), 'utf8'), 'env [REDACTED]\n');
});
