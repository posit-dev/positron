/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// remote-ssh.sh up to where it changes the machine: its arguments, the checks
// that refuse, and make_root and plant_server run alone in bash. The rest needs
// root on Linux, so no test here reaches it. The last tests pin the product
// behavior the helper relies on, so a change there fails here, not in a run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../scripts/remote-ssh.sh');
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const source = readFileSync(script, 'utf8').replace(/\r\n/g, '\n');
const fn = (name: string) => source.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm'))?.[0];
const marker = source.match(/^MARKER="(.*)"$/m)?.[1];

// As a CI job runs it, unless `ci` says otherwise.
function run(args: string[], ci = 'true') {
	// No action log: a usage error would write to the developer's own.
	const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, DRIVE_POSITRON_LOG: '', CI: ci } });
	return { status: r.status, json: JSON.parse(r.stdout.trim().split('\n').pop()!) };
}

function bash(body: string, ...args: string[]) {
	return spawnSync('bash', ['-c', `set -u\nMARKER=${JSON.stringify(marker)}\n${body}`, 'bash', ...args], { encoding: 'utf8' });
}

test('an unknown argument is a usage error', () => {
	for (const bad of [['--purge'], ['remote'], ['--repo']]) {
		assert.equal(run(bad).status, 2, bad.join(' '));
	}
});

test('it refuses outside CI, whatever the machine', () => {
	for (const ci of ['', 'false', '1']) {
		const r = run([], ci);
		assert.equal(r.status, 1, ci);
		assert.match(r.json.error, /^CI only/, ci);
	}
});

// Never as root on Linux: with CI set, nothing else stops the setup.
const wouldSetUp = process.platform === 'linux' && process.getuid?.() === 0;
test('it refuses before it changes the machine', { skip: wouldSetUp && 'root on Linux: it would set up' }, () => {
	const r = run(['--repo', repo]);
	assert.equal(r.status, 1);
	assert.match(r.json.error, process.platform === 'linux' ? /needs root/ : /Linux only/);
});

test('a refusal leaves a FAILED line in the action log', () => {
	const log = join(mkdtempSync(join(tmpdir(), 'remote-ssh-')), 'actions.log');
	const r = spawnSync('bash', [script], { encoding: 'utf8', env: { ...process.env, DRIVE_POSITRON_LOG: log, CI: '' } });
	assert.equal(r.status, 1);
	assert.match(readFileSync(log, 'utf8'), /remote-ssh\.sh.*FAILED.*CI only/);
});

test('make_root links the checkout and leaves out the web UI page', () => {
	const f = fn('make_root');
	assert.ok(f, 'no make_root() { ... } in remote-ssh.sh');
	const dir = mkdtempSync(join(tmpdir(), 'remote-ssh-'));
	const src = join(dir, 'repo');
	mkdirSync(join(src, 'out/vs/code/browser/workbench'), { recursive: true });
	writeFileSync(join(src, 'out/vs/code/browser/workbench/workbench.html'), '');
	writeFileSync(join(src, 'out/server-main.js'), '');
	mkdirSync(join(src, '.build/builtInExtensions'), { recursive: true });
	const r = bash(`${f}make_root "$@"`, src, join(dir, 'root'));
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(dir, 'root/out/server-main.js')));
	assert.ok(!existsSync(join(dir, 'root/out/vs/code/browser/workbench/workbench.html')));
	assert.ok(existsSync(join(src, 'out/vs/code/browser/workbench/workbench.html')), 'it removed the checkout\'s own page');
	assert.ok(lstatSync(join(dir, 'root/remote')).isSymbolicLink());
	// A dev server reads its built-in extensions from .build/ beside out/.
	assert.ok(lstatSync(join(dir, 'root/.build/builtInExtensions')).isSymbolicLink());
	assert.ok(!existsSync(join(dir, 'root/.build/bootstrapExtensions')), 'it linked a folder the checkout has not got');
});

test('make_root copies over a partial out/ when hard links fail', () => {
	const f = fn('make_root');
	assert.ok(f);
	const dir = mkdtempSync(join(tmpdir(), 'remote-ssh-'));
	const src = join(dir, 'repo');
	mkdirSync(join(src, 'out'), { recursive: true });
	writeFileSync(join(src, 'out/server-main.js'), '');
	// A cp whose -al makes out/ and then fails, as link() does across file systems.
	const r = bash(`cp() { if [[ $1 == -al ]]; then mkdir -p "$3"; return 1; fi; command cp "$@"; }\n${f}make_root "$@"`, src, join(dir, 'root'));
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(dir, 'root/out/server-main.js')));
	assert.ok(!existsSync(join(dir, 'root/out/out')));
});

test('plant_server runs node as a child with the arguments it was given', () => {
	const f = fn('plant_server');
	assert.ok(f, 'no plant_server() { ... } in remote-ssh.sh');
	const dir = mkdtempSync(join(tmpdir(), 'remote-ssh-'));
	const node = join(dir, 'node');
	// A stand-in node that says what it was run with, and by whom.
	writeFileSync(node, '#!/usr/bin/env bash\necho "$VSCODE_DEV $*"\nps -o args= -p $PPID\n', { mode: 0o755 });
	const r = bash(`${f}plant_server "$@"`, join(dir, 'bin/abc'), node, join(dir, 'root dir'), 'some-server');
	assert.equal(r.status, 0, r.stderr);
	const wrapper = join(dir, 'bin/abc/bin/some-server');
	assert.ok(readFileSync(wrapper, 'utf8').includes(marker!));
	assert.equal(lstatSync(join(dir, 'bin/abc/product.json')).isSymbolicLink(), true);
	const out = spawnSync(wrapper, ['--start-server', '--port=0'], { encoding: 'utf8' }).stdout.split('\n');
	assert.equal(out[0], `1 ${join(dir, 'root dir/out/server-main.js')} --start-server --port=0 --disable-extension=vscode.vscode-api-tests`);
	// The install script finds a running server by the wrapper's path in `ps`.
	assert.match(out[1], new RegExp(wrapper.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('add_host puts the Host block first, with or without a config file', () => {
	const f = fn('add_host');
	assert.ok(f, 'no add_host() { ... } in remote-ssh.sh');
	const dir = mkdtempSync(join(tmpdir(), 'remote-ssh-'));
	const config = join(dir, 'config');
	const add = () => bash(`HOST=remote PORT=2222\n${f}add_host "$@"`, config, '/k');
	let r = add();
	assert.equal(r.status, 0, r.stderr);
	assert.match(readFileSync(config, 'utf8'), /^# Written by .*\nHost remote\n  HostName 127\.0\.0\.1\n  Port 2222\n  User root\n  IdentityFile \/k\n/);
	writeFileSync(config, 'Host *\n  User ubuntu\n');
	r = add();
	assert.equal(r.status, 0, r.stderr);
	const text = readFileSync(config, 'utf8');
	assert.ok(text.indexOf('Host remote') < text.indexOf('Host *'), text);
	assert.ok(text.endsWith('Host *\n  User ubuntu\n'), 'it dropped what was there');
});

test('stopping old servers spares a shell that only mentions their folder', () => {
	const line = source.match(/^\tpkill -f "(.*)" 2>\/dev\/null$/m)?.[1];
	assert.ok(line, 'no pkill -f "..." in remote-ssh.sh');
	const data = '/root/.positron-server';
	const re = new RegExp(line.replace(/\$DATA_DIR/g, data));
	for (const server of [
		`bash ${data}/bin/abc/bin/positron-server --start-server`,
		`sh ${data}/bin/abc/bin/positron-server --start-server`,
		`/usr/bin/bash ${data}/bin/abc/bin/positron-server --start-server`,
		`${data}/bin/abc/node ${data}/bin/abc/out/server-main.js`,
	]) {
		assert.match(server, re, server);
	}
	for (const shell of [`bash -c ls ${data}/bin/; remote-ssh.sh`, `cat ${data}/bin/abc/bin/positron-server`]) {
		assert.doesNotMatch(shell, re, shell);
	}
});

test('the client still names its server folder from the daily manifest', () => {
	const config = readFileSync(join(repo, 'extensions/open-remote-ssh/src/serverConfig.ts'), 'utf8');
	assert.match(config, /^const DAILY_RELEASES_URL = 'https:[^']*';$/m);
	const setup = readFileSync(join(repo, 'extensions/open-remote-ssh/src/serverSetup.ts'), 'utf8');
	assert.ok(setup.includes('SERVER_DIR="$SERVER_DATA_DIR/bin/$DISTRO_COMMIT"'));
	assert.ok(setup.includes('if [[ ! -f $SERVER_SCRIPT ]]; then'), 'the install script no longer skips the download when the server is there');
	assert.ok(setup.includes('grep $SERVER_SCRIPT'), 'the install script no longer finds a running server by its path');
});

test('the server still asks for a license only when it has the web UI page', () => {
	const server = readFileSync(join(repo, 'src/vs/server/node/remoteExtensionHostAgentServer.ts'), 'utf8');
	assert.match(server, /const hasWebUi = fs\.existsSync\(FileAccess\.asFileUri\('vs\/code\/browser\/workbench\/workbench\.html'\)\.fsPath\);/);
});
