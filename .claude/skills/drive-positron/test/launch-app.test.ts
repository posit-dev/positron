/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// launch.sh --app: a packaged binary started without a checkout. A stub binary
// records its arguments and answers CDP's /json/version, so no app is needed.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const launch = join(dirname(fileURLToPath(import.meta.url)), '../scripts/launch.sh');
const skip = process.platform === 'win32' ? 'the stub binary is a shell script' : false;

let tmp = '';
let stub = '';
let argsFile = '';
let json: { pid: number; cdpPort: number; runDir: string; userDataDir: string; app: string | null } | undefined;
let run: ReturnType<typeof spawnSync> | undefined;

function launchApp(app: string, launcherArgs: string[] = [], seed = join(tmp, 'seed'), appArgs: string[] = []) {
	return spawnSync('bash', [launch, '--app', app, '--source-user-data-dir', seed, ...launcherArgs, '--', '--log', 'debug', ...appArgs], {
		cwd: join(tmp, 'not-a-checkout'),
		encoding: 'utf8',
		env: { ...process.env, STUB_ARGS: argsFile, POSITRON_LAUNCH_TMP: join(tmp, 'runs') },
	});
}

before(() => {
	if (skip) { return; }
	tmp = mkdtempSync(join(tmpdir(), 'launch-app-'));
	mkdirSync(join(tmp, 'seed', 'User'), { recursive: true });
	writeFileSync(join(tmp, 'seed', 'User', 'settings.json'), '{}\n');
	mkdirSync(join(tmp, 'not-a-checkout'));
	argsFile = join(tmp, 'args');
	stub = join(tmp, 'Positron');
	writeFileSync(stub, [
		'#!/usr/bin/env bash',
		'printf \'%s\\0\' "$@" > "$STUB_ARGS"',
		'for a in "$@"; do case $a in --remote-debugging-port=*) port=${a#*=};; esac; done',
		'exec node -e \'require("http").createServer((q, r) => r.end(JSON.stringify({ webSocketDebuggerUrl: "ws://127.0.0.1/devtools/browser/x" }))).listen(+process.argv[1], "127.0.0.1")\' "$port"',
		'',
	].join('\n'));
	chmodSync(stub, 0o755);
	run = launchApp(stub);
	json = run.status === 0 ? JSON.parse(String(run.stdout).trim().split('\n').pop()!) : undefined;
});

after(() => {
	if (json?.pid) {
		try { process.kill(json.pid); } catch { /* already gone */ }
	}
	if (tmp) { rmSync(tmp, { recursive: true, force: true }); }
});

test('--app runs the binary without a checkout', { skip }, () => {
	assert.equal(run?.status, 0, String(run?.stderr));
	assert.equal(json?.app, stub);
	assert.equal(typeof json?.cdpPort, 'number');
});

test('--app passes the profile, ports and logsPath', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	const args = readFileSync(argsFile, 'utf8').split('\0');
	assert.ok(args.includes(`--user-data-dir=${json.userDataDir}`), args.join(' '));
	assert.ok(args.includes(`--remote-debugging-port=${json.cdpPort}`), args.join(' '));
	assert.ok(args.includes(`--logsPath=${json.runDir}/logs`), args.join(' '));
	assert.ok(args.includes('--log') && args.includes('debug'), args.join(' '));
});

test('--app does not pass --hidden-window, which a packaged build ignores', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	assert.ok(!readFileSync(argsFile, 'utf8').split('\0').includes('--hidden-window'));
});

test('a source build is hidden on macOS only, and --show-window shows it', { skip }, () => {
	const repo = join(tmp, 'repo');
	mkdirSync(join(repo, 'scripts'), { recursive: true });
	mkdirSync(join(repo, 'build', 'lib'), { recursive: true });
	writeFileSync(join(repo, 'build', 'lib', 'preLaunch.ts'), '');
	copyFileSync(stub, join(repo, 'scripts', 'code.sh'));
	const hidden = (launcherArgs: string[]) => {
		const r = spawnSync('bash', [launch, '--repo', repo, '--source-user-data-dir', join(tmp, 'seed'), ...launcherArgs], {
			encoding: 'utf8',
			env: { ...process.env, STUB_ARGS: join(tmp, 'source-args'), POSITRON_LAUNCH_TMP: join(tmp, 'runs') },
		});
		assert.equal(r.status, 0, String(r.stderr));
		process.kill(JSON.parse(String(r.stdout).trim().split('\n').pop()!).pid);
		return readFileSync(join(tmp, 'source-args'), 'utf8').split('\0').includes('--hidden-window');
	};
	assert.deepEqual([hidden([]), hidden(['--show-window'])], [process.platform === 'darwin', false]);
});

test('--app skips pre-launch', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	assert.doesNotMatch(readFileSync(join(json.runDir, 'code.log'), 'utf8'), /pre-launch/i);
	assert.doesNotMatch(String(run?.stderr), /pre-launch/i);
});

test('--app turns workspace trust off, and adds no rule for a key a packaged build has not got', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	assert.ok(readFileSync(argsFile, 'utf8').split('\0').includes('--disable-workspace-trust'));
	assert.ok(!existsSync(join(json.userDataDir, 'User', 'keybindings.json')));
	assert.doesNotMatch(String(run?.stderr), /Reload Window key/);
});

test('--workspace-trust leaves trust on, in the arguments and in the settings; --keep-dev-reload-key takes the rule out', { skip }, () => {
	const seed = join(tmp, 'seed-trust');
	mkdirSync(join(seed, 'User'), { recursive: true });
	writeFileSync(join(seed, 'User', 'settings.json'), '{ "security.workspace.trust.enabled": false }\n');
	writeFileSync(join(seed, 'User', 'keybindings.json'), '[\n\t{ "command": "-workbench.action.reloadWindow", "when": "isDevelopment" }\n]\n');
	const r = launchApp(stub, ['--workspace-trust', '--keep-dev-reload-key'], seed);
	const out = r.status === 0 ? JSON.parse(String(r.stdout).trim().split('\n').pop()!) : undefined;
	try {
		assert.ok(out, String(r.stderr));
		const args = readFileSync(argsFile, 'utf8').split('\0');
		assert.ok(!args.includes('--disable-workspace-trust'), args.join(' '));
		assert.ok(args.includes('--use-mock-keychain') && args.includes('--skip-welcome'), args.join(' '));
		assert.match(readFileSync(join(out.userDataDir, 'User', 'settings.json'), 'utf8'), /"security\.workspace\.trust\.enabled": true/);
		assert.doesNotMatch(readFileSync(join(out.userDataDir, 'User', 'keybindings.json'), 'utf8'), /reloadWindow/);
		assert.match(String(r.stderr), /restored the source build's Reload Window key/);
	} finally {
		if (out?.pid) { try { process.kill(out.pid); } catch { /* already gone */ } }
	}
});

test('a forced scale factor opens the window maximized; without it the window size is left alone', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	assert.doesNotMatch(readFileSync(join(json.userDataDir, 'User', 'settings.json'), 'utf8'), /newWindowDimensions/);
	const r = launchApp(stub, [], join(tmp, 'seed'), ['--force-device-scale-factor=2']);
	const out = r.status === 0 ? JSON.parse(String(r.stdout).trim().split('\n').pop()!) : undefined;
	try {
		assert.ok(out, String(r.stderr));
		assert.ok(readFileSync(argsFile, 'utf8').split('\0').includes('--force-device-scale-factor=2'));
		assert.match(readFileSync(join(out.userDataDir, 'User', 'settings.json'), 'utf8'), /"window\.newWindowDimensions": "maximized"/);
	} finally {
		if (out?.pid) { try { process.kill(out.pid); } catch { /* already gone */ } }
	}
});

test('a profile a scaled launch wrote opens at its own size again without the flag', { skip }, () => {
	const seed = join(tmp, 'seed-size');
	mkdirSync(join(seed, 'User'), { recursive: true });
	for (const [settings, after] of [['{}\n', /"window\.newWindowDimensions": "default"/], ['{\n  "window.newWindowDimensions": "fullscreen",\n  "a": 1\n}\n', /"window\.newWindowDimensions": "fullscreen",/]] as const) {
		writeFileSync(join(seed, 'User', 'settings.json'), settings);
		const pids: number[] = [];
		try {
			const scaled = launchApp(stub, [], seed, ['--force-device-scale-factor=2']);
			const one = scaled.status === 0 ? JSON.parse(String(scaled.stdout).trim().split('\n').pop()!) : undefined;
			assert.ok(one, String(scaled.stderr));
			pids.push(one.pid);
			// Scaled again, it keeps the first value, not the maximized one.
			const again = launchApp(stub, [], one.userDataDir, ['--force-device-scale-factor=2']);
			const re = again.status === 0 ? JSON.parse(String(again.stdout).trim().split('\n').pop()!) : undefined;
			assert.ok(re, String(again.stderr));
			pids.push(re.pid);
			assert.equal(readFileSync(join(re.userDataDir, 'User', 'settings.json'), 'utf8').match(/maximized/g)?.length, 1);
			// Twice, as --reuse-profile and a reseed.sh seed carry the profile on.
			let from = one.userDataDir;
			for (let i = 0; i < 2; i++) {
				const plain = launchApp(stub, [], from);
				const two = plain.status === 0 ? JSON.parse(String(plain.stdout).trim().split('\n').pop()!) : undefined;
				assert.ok(two, String(plain.stderr));
				pids.push(two.pid);
				const text = readFileSync(join(two.userDataDir, 'User', 'settings.json'), 'utf8');
				assert.doesNotMatch(text, /maximized/);
				assert.match(text, after);
				from = two.userDataDir;
			}
		} finally {
			for (const pid of pids) { try { process.kill(pid); } catch { /* already gone */ } }
		}
	}
});

test('--app with a missing binary is a usage error', { skip }, () => {
	const missing = join(tmp, 'no-such-binary');
	const r = launchApp(missing);
	assert.equal(r.status, 2, String(r.stderr));
	assert.match(String(r.stderr), new RegExp(missing.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
