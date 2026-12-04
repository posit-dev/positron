/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import path from 'path';
import * as fs from 'fs';
import * as child_process from 'child_process';
import * as os from 'os';
import { isUpToDate, forceInstallMessage } from './installStateHash.ts';
import { isCloudSandbox } from './cloudSandbox.ts';
// --- Start Positron ---
import { skipCoreInstall } from './dirs.ts';
import { clearBuildInstallMarker, writeBuildInstallMarker } from './buildInstallMarker.ts';
// --- End Positron ---

if (!process.env['VSCODE_SKIP_NODE_VERSION_CHECK']) {
	// Get the running Node.js version
	const nodeVersion = /^(\d+)\.(\d+)\.(\d+)/.exec(process.versions.node);
	const majorNodeVersion = parseInt(nodeVersion![1]);
	const minorNodeVersion = parseInt(nodeVersion![2]);
	const patchNodeVersion = parseInt(nodeVersion![3]);

	// Get the required Node.js version from .nvmrc
	const nvmrcPath = path.join(import.meta.dirname, '..', '..', '.nvmrc');
	const requiredVersion = fs.readFileSync(nvmrcPath, 'utf8').trim();
	const requiredVersionMatch = /^(\d+)\.(\d+)\.(\d+)/.exec(requiredVersion);

	if (!requiredVersionMatch) {
		console.error('\x1b[1;31m*** Unable to parse required Node.js version from .nvmrc\x1b[0;0m');
		throw new Error();
	}

	const requiredMajor = parseInt(requiredVersionMatch[1]);
	const requiredMinor = parseInt(requiredVersionMatch[2]);
	const requiredPatch = parseInt(requiredVersionMatch[3]);

	if (majorNodeVersion !== requiredMajor ||
		minorNodeVersion < requiredMinor ||
		(minorNodeVersion === requiredMinor && patchNodeVersion < requiredPatch)) {
		console.error(`\x1b[1;31m*** Please use Node.js v${requiredVersion} or newer with the same major version (${requiredMajor}) as specified in .nvmrc. Currently using v${process.versions.node}.\x1b[0;0m`);
		throw new Error();
	}
}

if (process.env.npm_execpath?.includes('yarn')) {
	console.error('\x1b[1;31m*** Seems like you are using `yarn` which is not supported in this repo any more, please use `npm i` instead. ***\x1b[0;0m');
	throw new Error();
}

const npmUserAgent = process.env.npm_config_user_agent;
const npmVersionMatch = npmUserAgent?.match(/npm\/(\d+)\.(\d+)\.(\d+)/);
if (npmVersionMatch) {
	const npmMajor = parseInt(npmVersionMatch[1]);
	if (npmMajor >= 13) {
		console.error(`\x1b[1;31m*** Please use npm version < 13.0.0. Currently using v${npmUserAgent}.\x1b[0;0m`);
		throw new Error();
	}
}

// --- Start Positron ---
// A marker left by an earlier run must not tell this run's postinstall that build/ is installed.
clearBuildInstallMarker();
// --- End Positron ---

// Fast path: if nothing changed since last successful install, skip everything.
// This makes `npm i` near-instant when dependencies haven't changed.
if (!process.env['VSCODE_FORCE_INSTALL'] && isUpToDate()) {
	console.log(`\x1b[32mAll dependencies up to date.\x1b[0m ${forceInstallMessage}`);
	process.exit(0);
}

if (process.platform === 'win32') {
	if (!hasSupportedVisualStudioVersion()) {
		console.error('\x1b[1;31m*** Invalid C/C++ Compiler Toolchain. Please check https://github.com/microsoft/vscode/wiki/How-to-Contribute#prerequisites.\x1b[0;0m');
		console.error('\x1b[1;31m*** If you have Visual Studio installed in a custom location, you can specify it via the environment variable:\x1b[0;0m');
		console.error('\x1b[1;31m*** set vs2026_install=<path> (or vs2022_install / vs2019_install for older versions)\x1b[0;0m');
		throw new Error();
	}
}

installHeaders();
// --- Start Positron ---
// build/node_modules is restored from the npm-core cache when the core install is skipped.
// installBuildDependencies();
if (!skipCoreInstall) {
	installBuildDependencies();
	writeBuildInstallMarker();
}
// --- End Positron ---

if (process.arch !== os.arch()) {
	console.error(`\x1b[1;31m*** ARCHITECTURE MISMATCH: The node.js process is ${process.arch}, but your OS architecture is ${os.arch()}. ***\x1b[0;0m`);
	console.error(`\x1b[1;31m*** This can greatly increase the build time of vs code. ***\x1b[0;0m`);
}

function hasSupportedVisualStudioVersion() {
	// Translated over from
	// https://source.chromium.org/chromium/chromium/src/+/master:build/vs_toolchain.py;l=140-175
	// Visual Studio 2026 installs into a folder named after its major version instead of its year.
	const supportedVersions = [
		{ year: '2026', folder: '18' },
		{ year: '2022', folder: '2022' },
		{ year: '2019', folder: '2019' },
	];

	const availableVersions = [];
	for (const { year, folder } of supportedVersions) {
		// Check environment variable first (explicit override)
		let vsPath = process.env[`vs${year}_install`];
		if (vsPath && fs.existsSync(vsPath)) {
			availableVersions.push(year);
			break;
		}

		// Check default installation paths
		const programFiles86Path = process.env['ProgramFiles(x86)'];
		const programFiles64Path = process.env['ProgramFiles'];

		const vsTypes = ['Enterprise', 'Professional', 'Community', 'Preview', 'BuildTools', 'IntPreview'];
		if (programFiles64Path) {
			vsPath = `${programFiles64Path}/Microsoft Visual Studio/${folder}`;
			if (vsTypes.some(vsType => fs.existsSync(path.join(vsPath!, vsType)))) {
				availableVersions.push(year);
				break;
			}
		}

		if (programFiles86Path) {
			vsPath = `${programFiles86Path}/Microsoft Visual Studio/${folder}`;
			if (vsTypes.some(vsType => fs.existsSync(path.join(vsPath!, vsType)))) {
				availableVersions.push(year);
				break;
			}
		}
	}

	return availableVersions.length;
}

function installHeaders() {
	const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
	child_process.execSync(`${npm} ${process.env.npm_command || 'ci'}`, {
		env: process.env,
		cwd: path.join(import.meta.dirname, 'gyp'),
		stdio: 'inherit'
	});

	// The node gyp package got installed using the above npm command using the gyp/package.json
	// file checked into our repository. So from that point it is safe to construct the path
	// to that executable
	const node_gyp = process.platform === 'win32'
		? path.join(import.meta.dirname, 'gyp', 'node_modules', '.bin', 'node-gyp.cmd')
		: path.join(import.meta.dirname, 'gyp', 'node_modules', '.bin', 'node-gyp');

	const local = getHeaderInfo(path.join(import.meta.dirname, '..', '..', '.npmrc'));
	const remote = getHeaderInfo(path.join(import.meta.dirname, '..', '..', 'remote', '.npmrc'));

	if (local !== undefined) {
		// Both disturl and target come from a file checked into our repository
		child_process.execFileSync(node_gyp, ['install', '--dist-url', local.disturl, local.target], { shell: true });
	}

	if (remote !== undefined) {
		// Both disturl and target come from a file checked into our repository
		child_process.execFileSync(node_gyp, ['install', '--dist-url', remote.disturl, remote.target], { shell: true });
	}

	// Overlay any custom headers shipped in build/npm/gyp/custom-headers on top of
	// the downloaded Electron headers. This is used to work around upstream issues:
	//   - v8-source-location.h: remove dependency on std::source_location (GCC 11+ requirement)
	//     Refs https://chromium-review.googlesource.com/c/v8/v8/+/6879784
	//   - v8config.h: use compatible deprecation attribute syntax with GCC < 13
	//     Refs https://gcc.gnu.org/bugzilla/show_bug.cgi?id=69585
	if (local !== undefined) {
		const localHeaderPath = getLocalHeaderPath(local.target);
		if (localHeaderPath && fs.existsSync(localHeaderPath)) {
			copyCustomHeaders(path.join(import.meta.dirname, 'gyp', 'custom-headers'), localHeaderPath);
		}
	}
}

function copyCustomHeaders(sourceDir: string, targetDir: string): void {
	for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
		const sourcePath = path.join(sourceDir, entry.name);
		const targetPath = path.join(targetDir, entry.name);
		if (entry.isDirectory()) {
			fs.mkdirSync(targetPath, { recursive: true });
			copyCustomHeaders(sourcePath, targetPath);
		} else if (entry.isFile()) {
			console.log('Overlaying custom header', targetPath);
			fs.copyFileSync(sourcePath, targetPath);
		}
	}
}

function getLocalHeaderPath(target: string): string | undefined {
	if (process.platform === 'win32') {
		const localAppData = process.env.LOCALAPPDATA;
		if (!localAppData) {
			return undefined;
		}
		return path.join(localAppData, 'node-gyp', 'Cache', target, 'include', 'node');
	}
	if (process.platform === 'darwin') {
		return path.join(os.homedir(), 'Library', 'Caches', 'node-gyp', target, 'include', 'node');
	}
	const homedir = os.homedir();
	const cachePath = process.env.XDG_CACHE_HOME || path.join(homedir, '.cache');
	return path.join(cachePath, 'node-gyp', target, 'include', 'node');
}

function installBuildDependencies() {
	const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
	const buildDir = path.join(import.meta.dirname, '..', '..', 'build');

	const env: NodeJS.ProcessEnv = { ...process.env };


	// --- Start Positron ---
	// Build native modules against the Node version pinned in build/.npmrc rather than the
	// running Node. Node 24's V8 headers require C++20, but tree-sitter hard-pins "c++17" in
	// its binding.gyp; the pinned Node 22 headers avoid that requirement. Resolving the target
	// from build/.npmrc (instead of forcing process.versions.node) makes the pin take effect
	// even though an Electron npm_config_target is inherited from the root .npmrc env.
	// postinstall.ts builds build/ the same way when it runs without preinstall; keep the two in sync.
	// refs https://github.com/tree-sitter/node-tree-sitter/issues/268
	const buildTarget = getHeaderInfo(path.join(buildDir, '.npmrc'))?.target;
	if (buildTarget) {
		env['npm_config_target'] = buildTarget;
	} else {
		delete env['npm_config_target'];
	}
	// --- End Positron ---
	env['npm_config_arch'] = process.arch;

	// --- Start Positron ---
	// Override electron-specific npm config inherited from root .npmrc env vars.
	// The root .npmrc sets disturl/runtime for Electron, but build/ targets Node.js.
	// Without this, node-gyp requests Node.js headers from the Electron URL → 404.
	env['npm_config_disturl'] = 'https://nodejs.org/dist';
	env['npm_config_runtime'] = 'node';
	// --- End Positron ---

	// Force node-gyp to use process.config on macOS
	if (process.platform === 'darwin') {
		env['npm_config_force_process_config'] = 'true';
	}

	// --- Start Positron ---
	// postinstall.ts skips build/ after this install, so build it with the same compiler
	// settings and pinned node-gyp that postinstall's install of build/ uses.
	if (process.env['CC']) { env['CC'] = 'gcc'; }
	if (process.env['CXX']) { env['CXX'] = 'g++'; }
	if (process.env['CXXFLAGS']) { env['CXXFLAGS'] = ''; }
	if (process.env['LDFLAGS']) { env['LDFLAGS'] = ''; }
	const nodeGyp = path.join(import.meta.dirname, 'gyp', 'node_modules', '.bin', process.platform === 'win32' ? 'node-gyp.cmd' : 'node-gyp');
	if (fs.existsSync(nodeGyp)) {
		env['npm_config_node_gyp'] = nodeGyp;
	}
	// --- End Positron ---

	console.log('Installing build dependencies...');
	child_process.execSync(`${npm} ${process.env.npm_command || 'ci'}`, {
		env,
		cwd: buildDir,
		stdio: 'inherit'
	});
}

function getHeaderInfo(rcFile: string): { disturl: string; target: string } | undefined {
	const lines = fs.readFileSync(rcFile, 'utf8').split(/\r\n|\n/g);
	let disturl: string | undefined;
	let target: string | undefined;
	for (const line of lines) {
		let match = line.match(/\s*disturl=*\"(.*)\"\s*$/);
		if (match !== null && match.length >= 1) {
			disturl = match[1];
			if (isCloudSandbox() && disturl === 'https://electronjs.org/headers') {
				disturl = 'https://artifacts.electronjs.org/headers/dist';
			}
		}
		match = line.match(/\s*target=*\"(.*)\"\s*$/);
		if (match !== null && match.length >= 1) {
			target = match[1];
		}
	}
	return disturl !== undefined && target !== undefined
		? { disturl, target }
		: undefined;
}
