/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// env-modules.sh up to where it changes the machine: its arguments, the checks
// that refuse, and write_modulefile run alone in bash. The install itself needs
// root on Linux, so no test here reaches it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../scripts/env-modules.sh');
const fn = readFileSync(script, 'utf8').replace(/\r\n/g, '\n').match(/^write_modulefile\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];

// As a CI job runs it, unless `ci` says otherwise.
function run(args: string[], ci = 'true') {
	// No action log: a usage error would write to the developer's own.
	const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, DRIVE_POSITRON_LOG: '', CI: ci } });
	return { status: r.status, json: JSON.parse(r.stdout.trim().split('\n').pop()!) };
}

test('a module that is not NAME/VERSION=BINDIR is a usage error', () => {
	for (const bad of ['python', 'python/3.13', 'python/3.13=bin', 'a b/1=/usr/bin', 'python/3.13=/opt/{x}', '../x=/usr/bin', 'python/.3=/usr/bin', 'x/1=/opt/odd\\']) {
		const r = run([bad]);
		assert.equal(r.status, 2, bad);
		assert.match(r.json.error, /NAME\/VERSION=BINDIR/, bad);
	}
	assert.equal(run(['--purge']).status, 2);
});

test('it refuses outside CI, whatever the machine', () => {
	for (const ci of ['', 'false', '1']) {
		const r = run(['python/3.13=/usr/bin'], ci);
		assert.equal(r.status, 1, ci);
		assert.match(r.json.error, /^CI only/, ci);
	}
});

// Never as root on Linux: with CI set, nothing else stops the install.
const wouldInstall = process.platform === 'linux' && process.getuid?.() === 0;
test('it refuses before it changes the machine', { skip: (wouldInstall && 'root on Linux: it would install') || (existsSync('/etc/profile.d/modules.sh') && 'Environment Modules is installed here') }, () => {
	const r = run([]);
	assert.equal(r.status, 1);
	assert.match(r.json.error, process.platform === 'linux' ? /needs root|no apt-get/ : /Linux only/);
});

test('a BINDIR that is not a directory fails by name', { skip: process.platform !== 'linux' && 'the Linux check comes first' }, () => {
	const r = run(['r/9.9=/no/such/dir']);
	assert.equal(r.status, 1);
	assert.equal(r.json.error, 'no directory /no/such/dir for r/9.9');
});

test('write_modulefile puts BINDIR on PATH and sets the marker', () => {
	assert.ok(fn, 'no write_modulefile() { ... } in env-modules.sh');
	const root = mkdtempSync(join(tmpdir(), 'env-modules-'));
	const r = spawnSync('bash', ['-c', `set -u\n${fn}write_modulefile "$@"`, 'bash', root, 'python/3.13.0', '/opt/py thon/bin'], { encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(readFileSync(join(root, 'python/3.13.0'), 'utf8'), '#%Module1.0\nprepend-path PATH {/opt/py thon/bin}\nsetenv DP_MODULE {python/3.13.0}\n');
});
