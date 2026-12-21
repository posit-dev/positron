/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import path from 'path';
import * as os from 'os';
import * as child_process from 'child_process';
// --- Start Positron ---
import { createRequire } from 'module';
// --- End Positron ---
import { separateRoots, distroRoots } from './dirs.ts';
import { ensureElectronTypes } from './electronTypes.ts';
// --- Start Positron ---
import { initAiLibSubmodule } from './initAiLibSubmodule.ts';
// --- End Positron ---
import { finishCloudSandbox } from './cloudSandbox.ts';
// --- Start Positron ---
// import { getNativeBuildEnv, nativeBuildKeys } from './pnpm/nativeBuildEnv.ts';
import { getNativeBuildEnv, nativeBuildKeys, readNativeBuildConfig } from './pnpm/nativeBuildEnv.ts';
// --- End Positron ---
import { getPinnedPnpmVersion, getPnpmCommand } from '../lib/pnpm.ts';

const root = fs.realpathSync.native(path.dirname(path.dirname(import.meta.dirname)));
const pnpm = getPnpmCommand();

function log(dir: string, message: string) {
	if (process.stdout.isTTY) {
		console.log(`\x1b[34m[${dir}]\x1b[0m`, message);
	} else {
		console.log(`[${dir}]`, message);
	}
}

/**
 * Runs `command` and throws if it fails. It throws instead of exiting, so that the postinstall
 * waits for the installs that run next to it (see `main`) before it reports the failure.
 */
function run(command: string, args: string[], opts: child_process.SpawnSyncOptions) {
	log(opts.cwd as string || '.', '$ ' + command + ' ' + args.join(' '));

	const result = child_process.spawnSync(command, args, opts);

	if (result.error) {
		throw new Error(`Failed to spawn ${command}: ${result.error}`);
	} else if (result.status !== 0) {
		throw new Error(`${command} exited with ${result.status !== null ? `code ${result.status}` : `signal ${result.signal}`}`);
	}
}

function spawnAsync(command: string, args: string[], opts: child_process.SpawnOptions): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = child_process.spawn(command, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
		let output = '';
		child.stdout?.on('data', (data: Buffer) => { output += data.toString(); });
		child.stderr?.on('data', (data: Buffer) => { output += data.toString(); });
		child.on('error', reject);
		child.on('close', (code) => {
			if (code !== 0) {
				reject(new Error(`Process exited with code: ${code}\n${output}`));
			} else {
				resolve(output);
			}
		});
	});
}

/**
 * Installs a separate pnpm install root. The install is frozen when the install that runs this
 * script is: in CI (pnpm's default), `pnpm ci` (passed on by the root `.pnpmfile.mjs`), or with
 * `pnpm_config_frozen_lockfile=true` or `PNPM_CONFIG_FROZEN_LOCKFILE=true`. Otherwise it updates an
 * outdated lockfile, also when the outer install is a local `pnpm install --frozen-lockfile`: pnpm
 * doesn't pass that option on to scripts.
 */
async function pnpmInstallAsync(dir: string, env: NodeJS.ProcessEnv): Promise<void> {
	if (process.env['VSCODE_REMOTE_DEPENDENCIES_CONTAINER_NAME'] && /^(.build\/distro\/npm\/)?remote$/.test(dir)) {
		const syncOpts: child_process.SpawnSyncOptions = {
			env,
			cwd: root,
			stdio: 'inherit',
			shell: true,
		};
		const userinfo = os.userInfo();
		const pnpmVersion = getPinnedPnpmVersion(root);
		if (!pnpmVersion) {
			throw new Error('The root package.json must pin pnpm in its packageManager field.');
		}
		// The container gets the pinned pnpm in the mounted musl Node.js and keeps its own store
		// inside the mounted repository, so it never writes to the host's pnpm store.
		const storeDir = '/root/vscode/.build/pnpm-store-container';
		const containerPlatform = process.env['VSCODE_REMOTE_DEPENDENCIES_CONTAINER_PLATFORM'];
		log(dir, `Installing dependencies inside container ${process.env['VSCODE_REMOTE_DEPENDENCIES_CONTAINER_NAME']}...`);

		run('sudo', [
			'docker', 'run',
			...(containerPlatform ? ['--platform', containerPlatform] : []),
			'-e', 'GITHUB_TOKEN',
			'-v', `${process.env['VSCODE_HOST_MOUNT']}:/root/vscode`,
			'-v', `${process.env['VSCODE_HOST_MOUNT']}/.build/.gitconfig-distro:/root/.gitconfig`,
			'-v', `${process.env['VSCODE_NPMRC_PATH']}:/root/.npmrc`,
			'-w', path.resolve('/root/vscode', dir),
			process.env['VSCODE_REMOTE_DEPENDENCIES_CONTAINER_NAME'],
			'sh', '-c', `\"chown -R root:root ${path.resolve('/root/vscode', dir)} && export PATH="/root/vscode/.build/nodejs-musl/usr/local/bin:$PATH" && npm i -g node-gyp-build pnpm@${pnpmVersion} && pnpm install --frozen-lockfile --store-dir ${storeDir}\"`
		], syncOpts);
		run('sudo', ['chown', '-R', `${userinfo.uid}:${userinfo.gid}`, `${path.resolve(root, dir)}`], syncOpts);
		if (fs.existsSync(path.join(root, '.build', 'pnpm-store-container'))) {
			run('sudo', ['chown', '-R', `${userinfo.uid}:${userinfo.gid}`, path.join(root, '.build', 'pnpm-store-container')], syncOpts);
		}
	} else {
		log(dir, 'Installing dependencies...');
		const output = await spawnAsync(pnpm.command, [...pnpm.args, 'install'], { env, cwd: path.join(root, dir), shell: pnpm.shell });
		if (output.trim()) {
			for (const line of output.trim().split('\n')) {
				log(dir, line);
			}
		}
	}
}

/**
 * Applies native module build variables (`undefined` removes a variable).
 */
function applyEnv(env: NodeJS.ProcessEnv, values: Record<string, string | undefined>): NodeJS.ProcessEnv {
	for (const [key, value] of Object.entries(values)) {
		if (value === undefined) {
			delete env[key];
		} else {
			env[key] = value;
		}
	}
	return env;
}

/**
 * Removes the native build variables that the workspace's `.pnpmfile.mjs` passed to this script,
 * for roots without a pnpmfile that don't build for Electron.
 */
function clearNativeBuildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	for (const key of nativeBuildKeys) {
		delete env[`npm_config_${key}`];
	}
	return env;
}

function getRemoteEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	if (process.env['VSCODE_REMOTE_CC']) {
		env['CC'] = process.env['VSCODE_REMOTE_CC'];
	} else {
		delete env['CC'];
	}
	if (process.env['VSCODE_REMOTE_CXX']) {
		env['CXX'] = process.env['VSCODE_REMOTE_CXX'];
	} else {
		delete env['CXX'];
	}
	if (process.env['CXXFLAGS']) { delete env['CXXFLAGS']; }
	if (process.env['CFLAGS']) { delete env['CFLAGS']; }
	if (process.env['LDFLAGS']) { delete env['LDFLAGS']; }
	if (process.env['VSCODE_REMOTE_CXXFLAGS']) { env['CXXFLAGS'] = process.env['VSCODE_REMOTE_CXXFLAGS']; }
	if (process.env['VSCODE_REMOTE_LDFLAGS']) { env['LDFLAGS'] = process.env['VSCODE_REMOTE_LDFLAGS']; }
	return env;
}

// --- Start Positron ---
/**
 * positron-data-driver-sqlite depends on the native module better-sqlite3, which the workspace
 * install builds for Electron's ABI (the desktop extension host runs under Electron's Node; see the
 * `nativeBuild` field of the root package.json). The same SQLite worker also runs in the
 * server/remote extension host, which is plain Node.js with a different ABI, so the Electron binary
 * fails to load there with a NODE_MODULE_VERSION mismatch.
 *
 * Fetch a Node-ABI build of the addon and stash it next to the default Electron one as
 * `better_sqlite3-node.node`. The worker (sqliteWorker.ts) loads this variant when it is not running
 * under Electron. The Node target is the `nativeBuild` target of remote/package.json, so it stays
 * in sync with the version the server build uses.
 */
async function buildSqliteServerBinding(): Promise<void> {
	const dir = 'extensions/positron-data-driver-sqlite';
	const linkedModuleDir = path.join(root, dir, 'node_modules', 'better-sqlite3');
	if (!fs.existsSync(linkedModuleDir)) {
		return;
	}
	// pnpm links the package from its virtual store; resolve its dependencies (prebuild-install)
	// from there.
	const moduleDir = fs.realpathSync(linkedModuleDir);
	const releaseDir = path.join(moduleDir, 'build', 'Release');
	const defaultBinary = path.join(releaseDir, 'better_sqlite3.node');
	const serverBinary = path.join(releaseDir, 'better_sqlite3-node.node');

	if (!fs.existsSync(defaultBinary)) {
		return;
	}

	// The default binary is the Electron-ABI build. A correct server binding is a *distinct*
	// (Node-ABI) build, so if a server binary already exists and differs from the default, it is
	// already good -- skip the (network-bound) rebuild. A server binary byte-identical to the
	// default is the failure we must repair: a previous run copied the Electron binary without
	// rebuilding it.
	const electronBinary = fs.readFileSync(defaultBinary);
	if (fs.existsSync(serverBinary) && !fs.readFileSync(serverBinary).equals(electronBinary)) {
		return;
	}

	const nodeTarget = readNativeBuildConfig(path.join(root, 'remote'))?.target ?? process.versions.node;
	log(dir, `Building Node-ABI (node ${nodeTarget}) better-sqlite3 binary for the server extension host...`);

	// The postinstall runs under the workspace install, whose pnpmfile passes the root
	// `nativeBuild` (Electron) as npm_config_* variables. node-gyp and prebuild-install read those
	// and they OVERRIDE the --target/--dist-url passed below. Strip them so the rebuild targets
	// plain Node via the explicit flags.
	const childEnv: NodeJS.ProcessEnv = { ...process.env };
	for (const key of [...nativeBuildKeys, 'nodedir', 'devdir']) {
		delete childEnv[`npm_config_${key}`];
	}

	// prebuild-install / node-gyp both write to build/Release/better_sqlite3.node, so preserve the
	// Electron binary, produce the Node binary, copy it aside, then restore the Electron binary as
	// the default.
	const requireFromModule = createRequire(path.join(moduleDir, 'package.json'));
	try {
		try {
			const prebuildInstall = requireFromModule.resolve('prebuild-install/bin.js');
			await spawnAsync(process.execPath, [prebuildInstall, '-r', 'node', '-t', nodeTarget, '--tag-prefix', 'v', '--arch', process.arch], { cwd: moduleDir, env: childEnv });
		} catch (prebuildErr) {
			// No prebuilt Node-ABI binary for this platform (e.g. musl): build from source against
			// the Node headers for the target version, with the node-gyp that pnpm passes to scripts.
			log(dir, `prebuild-install unavailable (${prebuildErr instanceof Error ? prebuildErr.message.split('\n')[0] : prebuildErr}); building from source...`);
			const nodeGyp = process.env['npm_config_node_gyp'];
			if (!nodeGyp) {
				throw new Error('Run the postinstall with pnpm: it passes the node-gyp to build better-sqlite3 with in npm_config_node_gyp.');
			}
			await spawnAsync(process.execPath, [nodeGyp, 'rebuild', '--release', `--target=${nodeTarget}`, `--arch=${process.arch}`, '--dist-url=https://nodejs.org/dist'], { cwd: moduleDir, env: childEnv });
		}
		// Verify the rebuild actually produced a Node-ABI binary before copying it. If the default
		// is still byte-identical to the Electron binary, the rebuild silently no-op'd; fail loudly
		// rather than ship an Electron-ABI binary that the server extension host cannot load.
		if (fs.readFileSync(defaultBinary).equals(electronBinary)) {
			throw new Error(`better-sqlite3 Node-ABI rebuild (node ${nodeTarget}) did not replace the Electron binary; refusing to write an Electron-ABI server binding.`);
		}
		fs.copyFileSync(defaultBinary, serverBinary);
		log(dir, `Wrote ${path.relative(root, serverBinary)}`);
	} finally {
		fs.writeFileSync(defaultBinary, electronBinary);
	}
}

/**
 * positron-data-driver-odbc depends on the native module odbc. Its install script (node-pre-gyp)
 * downloads a prebuilt binary, but the root `nativeBuild` sets `npm_config_build_from_source`,
 * which makes it compile from source instead. That needs the unixODBC headers (sql.h), which the
 * macOS build machines don't have, and an x64 build on an arm64 Mac can't link against the
 * host's unixODBC anyway. pnpm-workspace.yaml therefore skips odbc's install script, and this
 * runs it without `npm_config_build_from_source`.
 *
 * The binary is N-API, so the same one loads in Electron and in the server's Node.js. Where no
 * prebuilt binary exists (e.g. Linux arm64, Windows arm64), node-pre-gyp falls back to building
 * from source. node-pre-gyp reads the architecture from `target_arch`, not `npm_config_arch`, so
 * pass the target architecture of cross builds explicitly. It does nothing when the binary is
 * already installed.
 */
async function installOdbcBinding(): Promise<void> {
	const dir = 'extensions/positron-data-driver-odbc';
	const linkedModuleDir = path.join(root, dir, 'node_modules', 'odbc');
	if (!fs.existsSync(linkedModuleDir)) {
		return;
	}
	const moduleDir = fs.realpathSync(linkedModuleDir);
	const nodePreGyp = createRequire(path.join(moduleDir, 'package.json')).resolve('@mapbox/node-pre-gyp/bin/node-pre-gyp');
	const childEnv: NodeJS.ProcessEnv = { ...process.env };
	delete childEnv['npm_config_build_from_source'];
	const targetArch = process.env['npm_config_arch'] || process.arch;

	log(dir, `Installing the odbc binary (${process.platform}-${targetArch})...`);
	await spawnAsync(process.execPath, [nodePreGyp, 'install', '--fallback-to-build', `--target_arch=${targetArch}`], { cwd: moduleDir, env: childEnv });
}

/**
 * Merges remote/package.json and remote/web/package.json into remote/reh-web/package.json, the
 * dependencies of the server build for the web. If both declare the same dependency, remote/web's
 * wins. Runs before the install of remote, whose workspace has remote/reh-web as a member.
 */
function generateRehWebPackageJson(): void {
	const remoteDir = path.join(root, 'remote');
	const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
	const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
	const merge = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
		for (const [key, value] of Object.entries(source)) {
			const existing = target[key];
			target[key] = isObject(existing) && isObject(value) ? merge({ ...existing }, value) : value;
		}
		return target;
	};

	const merged = merge(merge({}, readJson(path.join(remoteDir, 'package.json'))), readJson(path.join(remoteDir, 'web', 'package.json')));
	// remote/reh-web is a member of the remote workspace: the root of that workspace pins pnpm and
	// configures its native module builds.
	delete merged['packageManager'];
	delete merged['nativeBuild'];
	// Rename to positron-reh-web and add the "product-label" used by Workbench's nginx static URL
	// routing.
	merged['name'] = 'positron-reh-web';
	merged['product-label'] = 'positron';
	if (isObject(merged['dependencies'])) {
		const dependencies = merged['dependencies'];
		merged['dependencies'] = Object.fromEntries(Object.keys(dependencies).sort().map(key => [key, dependencies[key]]));
	}

	const packageJsonPath = path.join(remoteDir, 'reh-web', 'package.json');
	const contents = JSON.stringify(merged, null, '\t');
	// Git checks the file out with CRLF on Windows. Compare without the CRs, or every install rewrites
	// it with LF and Git lists it as modified.
	if (!fs.existsSync(packageJsonPath) || fs.readFileSync(packageJsonPath, 'utf8').replaceAll('\r\n', '\n') !== contents) {
		fs.writeFileSync(packageJsonPath, contents);
		log('remote/reh-web', 'Generated package.json from remote/package.json and remote/web/package.json');
	}
}

/**
 * If the submodule pointer recorded in this commit differs from what's
 * currently checked out, sync it — but only when it's safe to do so. "Safe"
 * means: the current submodule HEAD is detached and is an ancestor of the
 * submodule's `origin/main` (i.e., no in-progress dev work would be lost).
 * Anything else (named branch, unmerged commits, offline, CI) is left alone.
 *
 * Runs before the dirs loop so the subsequent extensions install (which
 * triggers install-kernel and the authentication extension's postinstall)
 * sees the synced submodule contents.
 */
async function syncSubmoduleIfSafe(submodulePath: string): Promise<void> {
	// Skip in CI — checkouts there already pin the submodule via `submodules: true`.
	if (process.env['CI']) {
		log(submodulePath, 'Skipping submodule sync in CI environment');
		return;
	}

	const submoduleAbs = path.join(root, submodulePath);

	// Not initialized yet — install-kernel's ensureSubmoduleReady handles that path.
	if (!fs.existsSync(path.join(submoduleAbs, '.git'))) {
		return;
	}

	const exec = (cmd: string, cwd: string) =>
		child_process.execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

	// Compare recorded pointer vs. checked-out HEAD.
	let recordedSha: string;
	let currentSha: string;
	try {
		const lsTree = exec(`git ls-tree HEAD ${submodulePath}`, root);
		recordedSha = lsTree.split(/\s+/)[2];
		currentSha = exec('git rev-parse HEAD', submoduleAbs);
	} catch {
		return;
	}
	if (!recordedSha || recordedSha === currentSha) {
		return;
	}

	// Don't detach from a named branch — even if reachable from main, the dev is
	// likely actively using it.
	try {
		const branch = exec('git symbolic-ref --quiet --short HEAD', submoduleAbs);
		if (branch) {
			log(submodulePath,
				`Pointer differs (${currentSha.slice(0, 7)} → ${recordedSha.slice(0, 7)}), ` +
				`but the submodule is on branch '${branch}'. Skipping auto-sync.`);
			return;
		}
	} catch {
		// Detached HEAD — symbolic-ref exits non-zero, which is what we want.
	}

	// Refresh origin/main inside the submodule so the ancestor check is meaningful.
	// Offline → skip silently; the dev can sync manually when they're back online.
	try {
		exec('git fetch --quiet origin main', submoduleAbs);
	} catch {
		return;
	}

	// Safety gate: only sync if current HEAD has no commits beyond ark's origin/main.
	try {
		exec('git merge-base --is-ancestor HEAD origin/main', submoduleAbs);
	} catch {
		log(submodulePath,
			`Pointer differs (${currentSha.slice(0, 7)} → ${recordedSha.slice(0, 7)}), ` +
			`but HEAD is not reachable from the submodule's origin/main — looks like ` +
			`in-progress work. Skipping. Run \`git submodule update -- ${submodulePath}\` to sync manually.`);
		return;
	}

	log(submodulePath, `Syncing submodule ${currentSha.slice(0, 7)} → ${recordedSha.slice(0, 7)}...`);
	run('git', ['submodule', 'update', '--', submodulePath], { cwd: root, stdio: 'inherit' });
}

/**
 * Build the ai-lib workspace packages (from the ai-lib submodule), in dependency order:
 * ai-config -> ai-credentials -> ai-provider-bridge.
 *
 * The `build:ai-lib` script runs one `pnpm --filter` per package, chained with `&&`. A single
 * `pnpm --filter a --filter b --filter c run build` does not keep that order: ai-provider-bridge
 * declares its ai-lib dependencies as `*`, not `workspace:*`, so pnpm sees no edge between the
 * packages and builds all three in parallel, and the bridge bundle fails to resolve ai-config's
 * missing dist/ on a clean checkout.
 *
 * These emit dist/ via tsc, and Positron imports them at COMPILE time (the authentication extension
 * imports `ai-config/node`; core imports `ai-provider-bridge/headless`), resolved by each package's
 * exports map to dist/. They are members of the pnpm workspace, which links them and installs their
 * dependencies, but nothing else builds them.
 */
async function buildAiLib(): Promise<void> {
	if (!fs.existsSync(path.join(root, 'ai-lib', 'packages'))) {
		// ai-lib submodule not checked out (e.g. a shallow/partial checkout that doesn't need it).
		return;
	}
	log('ai-lib/packages', 'Building ai-lib packages (ai-config -> ai-credentials -> ai-provider-bridge)...');
	await spawnAsync(pnpm.command, [...pnpm.args, 'run', 'build:ai-lib'], { cwd: root, shell: pnpm.shell });
}

/**
 * Replace the SQL analyzer's Git LFS pointer with the module, when the checkout was made without
 * git-lfs. A no-op when the module is already there. positron-sql has no npm install of its own to
 * hang this on, and an extension's postinstall is skipped on a cache hit anyway, so it runs here
 * on every install, like the steps above. See extensions/positron-sql/scripts/fetch-analyzer.mts.
 */
async function fetchSqlAnalyzer(): Promise<void> {
	// A warning rather than a failure: only the SQL extension needs the module, and it says what is
	// missing when it loads, so an install without network access still completes.
	try {
		const output = await spawnAsync(process.execPath, [path.join(root, 'extensions', 'positron-sql', 'scripts', 'fetch-analyzer.mts')], { cwd: root });
		if (output.trim()) {
			log('extensions/positron-sql', output.trim());
		}
	} catch (error) {
		console.warn(`[positron-sql] Warning: the SQL analyzer was not fetched. ${error instanceof Error ? error.message : error}`);
	}
}
// --- End Positron ---

function ensureAgentHarnessLink(sourceRelativePath: string, linkPath: string): 'existing' | 'junction' | 'symlink' | 'hard link' {
	if (fs.existsSync(linkPath)) {
		return 'existing';
	}

	const sourcePath = path.resolve(path.dirname(linkPath), sourceRelativePath);
	const isDirectory = fs.statSync(sourcePath).isDirectory();

	try {
		if (process.platform === 'win32' && isDirectory) {
			fs.symlinkSync(sourcePath, linkPath, 'junction');
			return 'junction';
		}

		fs.symlinkSync(sourceRelativePath, linkPath, isDirectory ? 'dir' : 'file');
		return 'symlink';
	} catch (error) {
		if (process.platform === 'win32' && !isDirectory && (error as NodeJS.ErrnoException).code === 'EPERM') {
			fs.linkSync(sourcePath, linkPath);
			return 'hard link';
		}

		throw error;
	}
}

async function runWithConcurrency(tasks: (() => Promise<void>)[], concurrency: number): Promise<void> {
	const errors: Error[] = [];
	let index = 0;

	async function worker() {
		while (index < tasks.length) {
			const i = index++;
			try {
				await tasks[i]();
			} catch (err) {
				errors.push(err as Error);
			}
		}
	}

	await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));

	if (errors.length > 0) {
		for (const err of errors) {
			console.error(err.message);
		}
		process.exit(1);
	}
}

async function main() {
	// --- Start Positron ---
	// Sync the submodules before anything else: install-kernel reads the ark submodule's working
	// tree, and the ai-lib packages are workspace members. The root .pnpmfile.mjs initializes a
	// missing ai-lib checkout before pnpm reads the workspace; this covers a postinstall run on its
	// own.
	initAiLibSubmodule(root, message => log('ai-lib', message));
	await syncSubmoduleIfSafe('extensions/positron-r/ark');
	await syncSubmoduleIfSafe('ai-lib');
	// --- End Positron ---
	await ensureElectronTypes();

	// Older branches, such as release branches, skip their install scripts when
	// node_modules/.postinstall-state matches their inputs. Remove it on every install here, so
	// that switching back to such a branch doesn't skip an install that it needs.
	for (const file of ['.postinstall-state', '.postinstall-state-contents']) {
		fs.rmSync(path.join(root, 'node_modules', file), { force: true });
	}

	const nativeTasks: (() => Promise<void>)[] = [];
	const parallelTasks: (() => Promise<void>)[] = [];

	for (const dir of [...separateRoots, ...distroRoots]) {
		const install = (env: NodeJS.ProcessEnv) => () => pnpmInstallAsync(dir, env);

		if (dir === 'build') {
			// build/.pnpmfile.mjs sets the native module build variables: the `nativeBuild` field of
			// build/package.json, the running Node.js version and the host architecture.
			const env: NodeJS.ProcessEnv = { ...process.env };
			if (process.env['CC']) { env['CC'] = 'gcc'; }
			if (process.env['CXX']) { env['CXX'] = 'g++'; }
			if (process.env['CXXFLAGS']) { env['CXXFLAGS'] = ''; }
			if (process.env['LDFLAGS']) { env['LDFLAGS'] = ''; }
			nativeTasks.push(install(env));
		} else if (dir === 'remote') {
			// --- Start Positron ---
			generateRehWebPackageJson();
			// --- End Positron ---
			// remote/.pnpmfile.mjs sets the native module build variables of remote/package.json.
			nativeTasks.push(install(getRemoteEnv()));
		// --- Start Positron ---
		} else if (dir === 'test/e2e') {
			// Not installed here: release builds don't need the e2e tests' dependencies, so the
			// places that run the e2e tests install test/e2e themselves (`pnpm --dir test/e2e
			// install`), as before the move to pnpm. See separateRoots in dirs.ts.
			log(dir, 'Not installed by the root install; to run the e2e tests: pnpm --dir test/e2e install');
			continue;
			// --- End Positron ---
		} else if (dir === '.build/distro/npm/remote') {
			// Distro roots have no `nativeBuild` field or pnpmfile: build for the remote server like remote/.
			nativeTasks.push(install(applyEnv(getRemoteEnv(), getNativeBuildEnv(path.join(root, 'remote')))));
		} else {
			parallelTasks.push(install(clearNativeBuildEnv({ ...process.env })));
		}
	}

	// The native roots install in parallel: each has its own node_modules, and their native modules
	// build with the headers that the preinstall installed before any of them, so their builds don't
	// download headers into node-gyp's shared cache at the same time. Set
	// VSCODE_SEQUENTIAL_NATIVE_INSTALLS to install them one at a time instead. Every install
	// finishes before a failure is reported.
	let nativeResults: PromiseSettledResult<void>[];
	if (process.env['VSCODE_SEQUENTIAL_NATIVE_INSTALLS']) {
		log('.', `Running ${nativeTasks.length} native pnpm installs one at a time (VSCODE_SEQUENTIAL_NATIVE_INSTALLS)...`);
		nativeResults = [];
		for (const task of nativeTasks) {
			nativeResults.push(...await Promise.allSettled([task()]));
		}
	} else {
		log('.', `Running ${nativeTasks.length} native pnpm installs in parallel...`);
		nativeResults = await Promise.allSettled(nativeTasks.map(task => task()));
	}
	const nativeFailures = nativeResults.filter(result => result.status === 'rejected');
	for (const failure of nativeFailures.slice(1)) {
		console.error(failure.reason);
	}
	if (nativeFailures.length > 0) {
		throw nativeFailures[0].reason;
	}

	// JS-only roots run in parallel
	const concurrency = Math.min(os.cpus().length, 8);
	log('.', `Running ${parallelTasks.length} pnpm installs with concurrency ${concurrency}...`);
	await runWithConcurrency(parallelTasks, concurrency);

	// --- Start Positron ---
	// The SQLite data driver's native binding must also load in the server/remote extension host
	// (plain Node, a different ABI than the desktop Electron host).
	await buildSqliteServerBinding();
	// The ODBC data driver's native binding, without building it from source where a prebuilt
	// binary exists.
	await installOdbcBinding();
	// Build the ai-lib packages' dist/ (imported by Positron at compile time, and by the ESM package
	// bundling below via ai-credentials/types).
	await buildAiLib();
	await fetchSqlAnalyzer();
	// --- End Positron ---

	child_process.execSync('git config pull.rebase merges');
	child_process.execSync('git config blame.ignoreRevsFile .git-blame-ignore-revs');

	// --- Start Positron ---
	// Build ESM package dependencies once during postinstall for reuse across all build pipelines.
	// Dynamic import to avoid loading esbuild before the build directory's install completes.
	try {
		console.log('Building ESM package dependencies...');
		const { buildESMPackageDependencies } = await import('./build-esm-package-dependencies.ts');
		buildESMPackageDependencies('.build/esm-package-dependencies');
		console.log('ESM package dependencies built successfully.');
	} catch (err) {
		console.error('Error building ESM package dependencies:', err);
		throw err;
	}
	// --- End Positron ---

	finishCloudSandbox();

	// Symlink .claude/ files to their canonical locations to test Claude agent harness
	const claudeDir = path.join(root, '.claude');
	fs.mkdirSync(claudeDir, { recursive: true });

	const claudeMdLink = path.join(claudeDir, 'CLAUDE.md');
	const claudeMdLinkType = ensureAgentHarnessLink(path.join('..', '.github', 'copilot-instructions.md'), claudeMdLink);
	if (claudeMdLinkType !== 'existing') {
		log('.', `Created ${claudeMdLinkType} .claude/CLAUDE.md -> .github/copilot-instructions.md`);
	}

	const claudeSkillsLink = path.join(claudeDir, 'skills');
	const claudeSkillsLinkType = ensureAgentHarnessLink(path.join('..', '.agents', 'skills'), claudeSkillsLink);
	if (claudeSkillsLinkType !== 'existing') {
		log('.', `Created ${claudeSkillsLinkType} .claude/skills -> .agents/skills`);
	}
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
