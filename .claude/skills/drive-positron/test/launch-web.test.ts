/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// launch.sh --web and stop.sh on it. A stub checkout's code-server.sh serves
// HTTP and a stub browser answers CDP's /json/version; each records its
// arguments, so no server or browser is needed.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const scripts = join(dirname(fileURLToPath(import.meta.url)), '../scripts');
const skip = process.platform === 'win32' ? '--web runs on macOS and Linux only' : false;

interface Launched { pid: number; cdpPort: number; runDir: string; userDataDir: string; extensionsDir: string; web: boolean; url: string; serverPid: number; serverPort: number; serverLog: string; server: string | null; extHostPort: number | null }
let tmp = '';
let repo = '';
let browser = '';
let ws = '';
let json: Launched | undefined;
let run: ReturnType<typeof spawnSync> | undefined;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const argsOf = (file: string) => readFileSync(join(tmp, file), 'utf8').split('\0');

function launch(launcherArgs: string[], appArgs: string[] = [], env: Record<string, string> = {}) {
	return spawnSync('bash', [join(scripts, 'launch.sh'), '--web', '--repo', repo, '--browser', browser, '--source-user-data-dir', join(tmp, 'seed'), ...launcherArgs, '--', ...appArgs], {
		encoding: 'utf8',
		// A key holds for the token it was issued for, which launch.sh then uses.
		env: { ...process.env, POSITRON_LICENSE_KEY: 'test-key', DRIVE_POSITRON_WEB_TOKEN: '0123456789abcdef0123456789abcdef', ...env, POSITRON_LAUNCH_TMP: join(tmp, 'runs'), STUB_DIR: tmp },
	});
}

/** A stub that records its arguments to $STUB_DIR/<name> and serves HTTP on the port the named flag gives. */
function stub(path: string, name: string, portFlag: string, body: string): void {
	writeFileSync(path, [
		'#!/usr/bin/env bash',
		`printf '%s\\0' "$@" > "$STUB_DIR/${name}"`,
		`env > "$STUB_DIR/${name}.env"`,
		`port=; prev=; for a in "$@"; do case $a in ${portFlag}=*) port=\${a#*=};; esac; [[ $prev == ${portFlag} ]] && port=$a; prev=$a; done`,
		// "$@" stays on the command line, as a real server's does: stop.sh checks the port there.
		`exec node -e 'require("http").createServer((q, r) => r.end(process.argv[2])).listen(+process.argv[1], "127.0.0.1")' "$port" '${body}' "$@"`,
		'',
	].join('\n'));
	chmodSync(path, 0o755);
}

before(() => {
	if (skip) { return; }
	tmp = realpathSync(mkdtempSync(join(tmpdir(), 'launch-web-')));
	mkdirSync(join(tmp, 'seed', 'User'), { recursive: true });
	writeFileSync(join(tmp, 'seed', 'User', 'settings.json'), '{ "editor.fontSize": 15 }\n');
	repo = join(tmp, 'repo');
	mkdirSync(join(repo, 'scripts'), { recursive: true });
	mkdirSync(join(repo, 'build', 'lib'), { recursive: true });
	writeFileSync(join(repo, 'build', 'lib', 'preLaunch.ts'), '');
	stub(join(repo, 'scripts', 'code-server.sh'), 'server', '--port', 'ok');
	browser = join(tmp, 'chromium');
	stub(browser, 'browser', '--remote-debugging-port', '{"webSocketDebuggerUrl":"ws://127.0.0.1/devtools/browser/x"}');
	ws = join(tmp, 'ws');
	mkdirSync(ws);
	run = launch([], ['--folder-uri', pathToFileURL(ws).href, '--log', 'debug', '--no-sandbox']);
	json = run.status === 0 ? JSON.parse(String(run.stdout).trim().split('\n').pop()!) : undefined;
});

after(() => {
	for (const pid of [json?.pid, json?.serverPid]) {
		if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
	}
	if (tmp) { rmSync(tmp, { recursive: true, force: true }); }
});

test('--web starts the server and a browser on its URL, and says so', { skip }, () => {
	assert.equal(run?.status, 0, String(run?.stderr));
	assert.ok(json);
	assert.equal(json.web, true);
	assert.equal(json.extHostPort, null);
	assert.match(json.url, new RegExp(`^http://127\\.0\\.0\\.1:${json.serverPort}/\\?tkn=[0-9a-f]{32}&folder=`));
	assert.ok(alive(json.pid) && alive(json.serverPid));
	assert.equal(readFileSync(join(json.runDir, 'web-server'), 'utf8').trim(), `${json.serverPid} ${json.serverPort}`);
});

test('--web gives the server the profile copy and --log, and the window the folder in its URL', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	const args = argsOf('server');
	const after = (flag: string) => args[args.indexOf(flag) + 1];
	assert.equal(after('--user-data-dir'), json.userDataDir);
	assert.equal(after('--extensions-dir'), json.extensionsDir);
	assert.equal(after('--logsPath'), `${json.runDir}/logs`);
	assert.ok(!args.includes('--default-folder'), args.join(' '));
	assert.equal(new URL(json.url).searchParams.get('folder'), ws);
	assert.equal(after('--log'), 'debug');
	assert.equal(after('--connection-token'), new URL(json.url).searchParams.get('tkn'));
	assert.ok(args.includes('--disable-workspace-trust'), args.join(' '));
	assert.match(readFileSync(join(json.userDataDir, 'User', 'settings.json'), 'utf8'), /"editor.fontSize": 15/);
});

test('--web keeps the license in the server environment', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	assert.match(readFileSync(join(tmp, 'server.env'), 'utf8'), /^POSITRON_LICENSE_KEY=test-key$/m);
});

test('--web gives the browser the CDP port, its own profile, the other app arguments and the URL last', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	const args = argsOf('browser').filter(a => a !== '');
	assert.ok(args.includes(`--remote-debugging-port=${json.cdpPort}`), args.join(' '));
	assert.ok(args.includes(`--user-data-dir=${json.runDir}/browser`), args.join(' '));
	assert.ok(args.includes('--no-sandbox'), args.join(' '));
	assert.ok(!args.includes('--log') && !args.some(a => a.startsWith('--folder-uri')), args.join(' '));
	assert.equal(args.at(-1), json.url);
});

test('--web runs the browser headless on macOS only, and --show-window shows it', { skip }, () => {
	const headless = () => argsOf('browser').includes('--headless=new');
	assert.equal(headless(), process.platform === 'darwin');
	const r = launch(['--show-window']);
	const out: Launched | undefined = r.status === 0 ? JSON.parse(String(r.stdout).trim().split('\n').pop()!) : undefined;
	try {
		assert.ok(out, String(r.stderr));
		assert.ok(!headless());
	} finally {
		for (const pid of [out?.pid, out?.serverPid]) { if (pid) { try { process.kill(pid); } catch { /* already gone */ } } }
	}
});

test('stop.sh stops the browser and the server, and removes the run directory', { skip }, () => {
	assert.ok(json, String(run?.stderr));
	const s = spawnSync('bash', [join(scripts, 'stop.sh'), '--cdp-port', String(json.cdpPort), '--run-dir', json.runDir, '--timeout', '5'], { encoding: 'utf8', env: { ...process.env, POSITRON_LAUNCH_TMP: join(tmp, 'runs') } });
	assert.equal(s.status, 0, s.stderr);
	assert.match(s.stderr, /web server stopped/);
	assert.ok(!alive(json.serverPid), 'server still running');
	assert.ok(!existsSync(json.runDir));
});

test('stop.sh leaves alone a process that took the dead server\'s PID', { skip }, async () => {
	const other = spawn('sleep', ['30'], { stdio: 'ignore' });
	try {
		const dir = join(tmp, 'stale');
		mkdirSync(dir);
		writeFileSync(join(dir, 'web-server'), `${other.pid} 1\n`);
		spawnSync('bash', [join(scripts, 'stop.sh'), '--cdp-port', '1', '--run-dir', dir, '--timeout', '1'], { encoding: 'utf8' });
		// A signaled child is a zombie until the event loop reaps it, so ask how it ended, not whether its PID answers.
		await new Promise(r => setTimeout(r, 300));
		assert.equal(other.signalCode, null, 'stop.sh signaled a process that is not the web server');
	} finally {
		other.kill('SIGKILL');
	}
});

test('--web refuses --app and --file-uri, and --browser needs --web', { skip }, () => {
	const app = launch(['--app', browser]);
	assert.equal(app.status, 2, String(app.stderr));
	assert.match(String(app.stderr), /packaged --app/);
	const file = launch([], ['--file-uri', pathToFileURL(join(ws, 'x.R')).href]);
	assert.equal(file.status, 2, String(file.stderr));
	assert.match(String(file.stderr), /--file-uri/);
	const desktop = spawnSync('bash', [join(scripts, 'launch.sh'), '--browser', browser], { encoding: 'utf8' });
	assert.equal(desktop.status, 2, String(desktop.stderr));
	assert.match(String(desktop.stderr), /--browser is for --web/);
});

test('--web refuses a license key with no token to match it, when there is no issuer', { skip }, () => {
	const r = launch([], [], { DRIVE_POSITRON_WEB_TOKEN: '' });
	assert.equal(r.status, 2, String(r.stderr));
	assert.match(String(r.stderr), /valid only for the connection token it was issued for/);
});

test('--web without a license fails before it copies the profile', { skip }, () => {
	const r = launch([], [], { POSITRON_LICENSE_KEY: '', POSITRON_LICENSE_KEY_FILE: '' });
	assert.equal(r.status, 2, String(r.stderr));
	assert.match(String(r.stderr), /needs a license/);
	assert.doesNotMatch(String(r.stderr), /slim copy/);
});

test('--web --workspace-trust leaves trust on in the server, and the profile gets the Reload Window rule', { skip }, () => {
	const r = launch(['--workspace-trust']);
	const out = r.status === 0 ? JSON.parse(String(r.stdout).trim().split('\n').pop()!) : undefined;
	try {
		assert.ok(out, String(r.stderr));
		assert.ok(!argsOf('server').includes('--disable-workspace-trust'), argsOf('server').join(' '));
		assert.match(readFileSync(join(out.userDataDir, 'User', 'settings.json'), 'utf8'), /"security\.workspace\.trust\.enabled": true/);
		assert.match(readFileSync(join(out.userDataDir, 'User', 'keybindings.json'), 'utf8'), /"-workbench\.action\.reloadWindow"/);
		assert.match(String(r.stderr), /removed the source build's Reload Window key/);
	} finally {
		for (const pid of [out?.pid, out?.serverPid]) {
			if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
		}
	}
});

test('--web takes its connection token from DRIVE_POSITRON_WEB_TOKEN, so a key issued ahead serves it, and refuses a bad one', { skip }, () => {
	const bad = launch([], [], { DRIVE_POSITRON_WEB_TOKEN: 'x y' });
	assert.equal(bad.status, 2, String(bad.stderr));
	assert.match(String(bad.stderr), /DRIVE_POSITRON_WEB_TOKEN must be/);
	const r = launch([], [], { DRIVE_POSITRON_WEB_TOKEN: 'issued-ahead-0123' });
	const out = r.status === 0 ? JSON.parse(String(r.stdout).trim().split('\n').pop()!) : undefined;
	try {
		assert.ok(out, String(r.stderr));
		assert.equal(new URL(out.url).searchParams.get('tkn'), 'issued-ahead-0123');
		const args = argsOf('server');
		assert.equal(args[args.indexOf('--connection-token') + 1], 'issued-ahead-0123');
	} finally {
		for (const pid of [out?.pid, out?.serverPid]) {
			if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
		}
	}
});

test('--web --server starts a packaged server, issues its key when only the issuer is at hand, and is refused without --web', { skip }, () => {
	const server = join(tmp, 'pkg', 'bin', 'positron-server');
	mkdirSync(dirname(server), { recursive: true });
	stub(server, 'pkgserver', '--port', 'ok');
	const issuer = join(tmp, 'positron-license', 'pdol', 'target', 'debug', 'pdol');
	mkdirSync(dirname(issuer), { recursive: true });
	writeFileSync(issuer, '#!/usr/bin/env bash\necho "issued-for-$2"\n');
	chmodSync(issuer, 0o755);
	const r = launch(['--server', server], [], { POSITRON_LICENSE_KEY: '', DRIVE_POSITRON_WEB_TOKEN: 'replay-token-0123' });
	const out = r.status === 0 ? JSON.parse(String(r.stdout).trim().split('\n').pop()!) : undefined;
	try {
		assert.ok(out, String(r.stderr));
		assert.equal(out.server, server);
		const args = argsOf('pkgserver');
		assert.equal(args[args.indexOf('--connection-token') + 1], 'replay-token-0123');
		assert.match(readFileSync(join(tmp, 'pkgserver.env'), 'utf8'), /^POSITRON_LICENSE_KEY=issued-for-replay-token-0123$/m);
		// No license.lic beside the build, so a release build would reject the dev key: say so.
		assert.match(String(r.stderr), /issued a dev-signed key/);
	} finally {
		for (const pid of [out?.pid, out?.serverPid]) {
			if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
		}
		rmSync(join(tmp, 'positron-license'), { recursive: true, force: true });
	}
	const desktop = spawnSync('bash', [join(scripts, 'launch.sh'), '--server', server], { encoding: 'utf8' });
	assert.equal(desktop.status, 2, String(desktop.stderr));
	assert.match(String(desktop.stderr), /--server is for --web/);
	const missing = launch(['--server', join(tmp, 'nope')]);
	assert.equal(missing.status, 2, String(missing.stderr));
	assert.match(String(missing.stderr), /--server: no executable/);
});
