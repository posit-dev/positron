/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { through, merge, mapStreamSync } from './streams.ts';
import fs from 'fs';
// --- Start Positron ---
// child_process is no longer imported directly; child processes are spawned via
// spawnWithRetry (imported below), which retries transient macOS `spawn EBADF`
// failures under a file-descriptor spike. Upstream: `import cp from 'child_process';`.
// --- End Positron ---
import glob from 'glob';
import { gulp, filter, rename, buffer, vinylZip, jsonEditor } from './gulp/facade.ts';
import path from 'path';
import crypto from 'crypto';
import { Readable, Stream } from 'stream';
import File from 'vinyl';
import { createStatsStream } from './stats.ts';
import * as util2 from './util.ts';
import fancyLog from 'fancy-log';
import ansiColors from 'ansi-colors';
import * as jsoncParser from 'jsonc-parser';
import { getProductionDependencies, type IProductionDependency } from './dependencies.ts';
import { type IExtensionDefinition, getExtensionStream } from './builtInExtensions.ts';
import { fetchUrls, fetchGithub } from './fetch.ts';
import minimatch from 'minimatch';
import { createTsgoStream, spawnTsgo } from './tsgo.ts';
// --- Start Positron ---
// Spawn child processes via spawnWithRetry so transient macOS `spawn EBADF`
// failures under a file-descriptor spike are retried. See spawnRetry.ts.
import { spawnWithRetry } from './spawnRetry.ts';
// --- End Positron ---
import watcher from './watch/index.ts';
// --- Start Positron ---
import os from 'os';
import { getBootstrapExtensionStream } from './bootstrapExtensions.ts';
import { isPrunedExtensionDependencyFile } from './positron-path-budget.ts';
import { DUCKDB_EXTENSIONS, DUCKDB_SOURCE_EXTENSION, assertDuckdbVersionsMatch, isDuckdbRuntimeFile } from './positron-duckdb-runtime.ts';
// --- End Positron ---

import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const root = path.dirname(path.dirname(import.meta.dirname));
// const commit = getVersion(root);
// const sourceMappingURLBase = `https://main.vscode-cdn.net/sourcemaps/${commit}`;

function minifyExtensionResources(input: Stream, patterns: string[] = ['**/*.json', '**/*.code-snippets']): Stream {
	const jsonFilter = filter(patterns, { restore: true });
	return input
		.pipe(jsonFilter)
		.pipe(buffer())
		.pipe(mapStreamSync((f: File) => {
			const errors: jsoncParser.ParseError[] = [];
			const value = jsoncParser.parse(f.contents!.toString('utf8'), errors, { allowTrailingComma: true });
			if (errors.length === 0) {
				// file parsed OK => just stringify to drop whitespace and comments
				f.contents = Buffer.from(JSON.stringify(value));
			}
			return f;
		}))
		.pipe(jsonFilter.restore);
}

function updateExtensionPackageJSON(input: Stream, update: (data: any) => any): Stream {
	const packageJsonFilter = filter('extensions/*/package.json', { restore: true });
	return input
		.pipe(packageJsonFilter)
		.pipe(buffer())
		.pipe(mapStreamSync((f: File) => {
			const data = JSON.parse(f.contents!.toString('utf8'));
			f.contents = Buffer.from(JSON.stringify(update(data)));
			return f;
		}))
		.pipe(packageJsonFilter.restore);
}

// --- Start Positron ---
// Extensions that are still bundled with webpack instead of esbuild. Upstream
// removed the webpack pathway from this file during their esbuild migration,
// but positron-python still relies on it: its webpack config rewrites module
// requests so dependencies like reflect-metadata are inlined into the bundle,
// and its .vscodeignore excludes node_modules so those dependencies are not
// otherwise shipped. Without webpack, release builds fail to activate the
// extension at runtime ("Cannot find module 'reflect-metadata'").
//
// This is intentionally a hard-coded allowlist (not a generic file-existence
// check) so that new extensions cannot accidentally adopt webpack. Remove this
// list, the webpack branch in fromLocal, and fromLocalWebpack below once
// positron-python is migrated to esbuild.
const positronWebpackExtensions = new Set([
	'positron-python',
]);

/**
 * Stages one copy of the DuckDB runtime in `extensions/node_modules`. Applies the
 * same `.moduleignore` filters as the shared production dependencies. See
 * positron-duckdb-runtime.ts.
 *
 * With pnpm, the runtime packages are not all in the source extension's
 * node_modules (`@duckdb/node-bindings` and its platform package are next to
 * `@duckdb/node-api` in pnpm's store), so they are taken from the production
 * dependencies of the source extension, laid out as a separate install of it.
 */
function sharedDuckdbRuntimeStream(): Stream {
	assertDuckdbVersionsMatch(path.join(root, 'extensions'));
	const sourceRoot = path.join(root, 'extensions', DUCKDB_SOURCE_EXTENSION);
	const runtimeDependencies = getProductionDependencies(sourceRoot)
		.map(dependency => ({ dependency, relative: path.relative(sourceRoot, dependency.folder).split(path.sep).join('/') }))
		.filter(({ relative }) => isDuckdbRuntimeFile(`${relative}/`));
	return merge(
		...runtimeDependencies.map(({ dependency, relative }) =>
			getSharedExtensionDependencyStream(path.relative(root, dependency.source).split(path.sep).join('/'), `extensions/${relative}`))
	)
		.pipe(util2.cleanNodeModules(path.join(root, 'build', '.moduleignore')))
		.pipe(util2.cleanNodeModules(path.join(root, 'build', `.moduleignore.${process.platform}`)));
}
// --- End Positron ---
/**
 * The esbuild scripts of the extensions whose build doesn't use `esbuild.mts`, with their arguments.
 * With `typeCheckAfterBuild`, the type check runs after the script instead of alongside it.
 */
const esbuildScriptsByExtension: Record<string, { readonly script: string; readonly args: readonly string[]; readonly typeCheckAfterBuild?: boolean }> = {
	// Builds the bundles that ship, without the test bundles that would make the integration tests run
	// the extension tests too. The source maps go to `dist-sourcemaps`, which the product build uploads
	// (see `build/azure-pipelines/copilot/upload-sourcemaps-steps.yml`). The script ends with Copilot's
	// postinstall, which deletes and copies again `node_modules/@github/copilot/sdk`, whose declarations
	// the type check reads.
	'copilot': { script: '.esbuild.mts', args: ['--sourcemaps', '--shipped-bundles-only'], typeCheckAfterBuild: true },
};

function fromLocal(extensionPath: string, forWeb: boolean): Stream {

	const esbuildScript = !forWeb ? esbuildScriptsByExtension[path.basename(extensionPath)] : undefined;
	const esbuildConfigFileName = esbuildScript?.script ?? (forWeb
		? 'esbuild.browser.mts'
		: 'esbuild.mts');

	const hasEsbuild = fs.existsSync(path.join(extensionPath, esbuildConfigFileName));

	// --- Start Positron ---
	const webpackConfigFileName = forWeb
		? 'extension-browser.webpack.config.js'
		: 'extension.webpack.config.js';
	const hasWebpack = !hasEsbuild
		&& positronWebpackExtensions.has(path.basename(extensionPath))
		&& fs.existsSync(path.join(extensionPath, webpackConfigFileName));
	// --- End Positron ---

	let input: Stream;
	let isBundled = false;

	if (hasEsbuild) {
		const typeCheckRoots = getBuildRootsForExtension(extensionPath);
		input = esbuildScript?.typeCheckAfterBuild
			? fromLocalEsbuild(extensionPath, esbuildConfigFileName, esbuildScript.args, () => Promise.all(typeCheckRoots.map(root => typeCheckExtension(root, forWeb))))
			: merge(
				fromLocalEsbuild(extensionPath, esbuildConfigFileName, esbuildScript?.args ?? []),
				// Esbuild extensions need a separate type check step
				...typeCheckRoots.map(root => typeCheckExtensionStream(root, forWeb)),
			);
		isBundled = true;
		// --- Start Positron ---
	} else if (hasWebpack) {
		input = fromLocalWebpack(extensionPath, webpackConfigFileName);
		isBundled = true;
		// --- End Positron ---
	} else {
		input = fromLocalNormal(extensionPath);
	}

	if (isBundled) {
		input = updateExtensionPackageJSON(input, (data: any) => {
			delete data.scripts;
			delete data.dependencies;
			delete data.devDependencies;
			if (data.main) {
				data.main = data.main.replace('/out/', '/dist/');
			}
			return data;
		});
	}

	return input;
}

export function typeCheckExtension(extensionPath: string, forWeb: boolean): Promise<void> {
	const tsconfigFileName = forWeb ? 'tsconfig.browser.json' : 'tsconfig.json';
	const tsconfigPath = path.join(extensionPath, tsconfigFileName);
	return spawnTsgo(tsconfigPath, { taskName: 'typechecking extension (tsgo)', noEmit: true });
}

export function typeCheckExtensionStream(extensionPath: string, forWeb: boolean): Stream {
	const tsconfigFileName = forWeb ? 'tsconfig.browser.json' : 'tsconfig.json';
	const tsconfigPath = path.join(extensionPath, tsconfigFileName);
	return createTsgoStream(tsconfigPath, { taskName: 'typechecking extension (tsgo)', noEmit: true });
}


/**
 * A file of a packaged extension: `path` inside the extension and `localPath`, the file on disk
 * (different for a dependency that pnpm hoisted out of the extension's `node_modules`).
 */
interface IExtensionFile {
	readonly path: string;
	readonly localPath: string;
}

// --- Start Positron ---
// Positron streams the files sequentially with createSequentialFileStream instead (see
// posit-dev/positron#14998), so this is unused.
// function toVinylFiles(extensionPath: string, entries: readonly IExtensionFile[]): File[] {
// 	return entries.map(entry => new File({
// 		path: path.join(extensionPath, entry.path),
// 		stat: fs.statSync(entry.localPath),
// 		base: extensionPath,
// 		contents: fs.createReadStream(entry.localPath)
// 	}));
// }
// --- End Positron ---

/**
 * Finds the folder of an installed package the way Node.js resolves it from `fromFolder`. With
 * pnpm's hoisted layout a package can be in the folder's own node_modules or in a parent's.
 */
function findPackageFolder(fromFolder: string, packageName: string): string {
	for (let current = path.resolve(fromFolder); ; current = path.dirname(current)) {
		const candidate = path.join(current, 'node_modules', packageName);
		if (fs.existsSync(path.join(candidate, 'package.json'))) {
			return candidate;
		}
		if (path.dirname(current) === current) {
			throw new Error(`Cannot find package ${packageName} from ${fromFolder}`);
		}
	}
}

function fromLocalNormal(extensionPath: string): Stream {
	const vsce = require('@vscode/vsce') as typeof import('@vscode/vsce');
	const result = through();

	// The extension is packaged as is, without its dependencies: pnpm can hoist them out of the
	// extension's folder, where vsce doesn't look for them.
	const packageJson = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf8'));
	const dependencies = [...Object.keys(packageJson.dependencies ?? {}), ...Object.keys(packageJson.optionalDependencies ?? {})];
	if (dependencies.length > 0) {
		throw new Error(`Extension ${path.basename(extensionPath)} has production dependencies (${dependencies.join(', ')}) but is packaged without bundling, so they would be missing. Bundle it with esbuild.mts (and esbuild.browser.mts for the web), or package its dependencies explicitly (packagedDependenciesByExtension in build/lib/extensions.ts).`);
	}

	// --- Start PWB: from Positron ---
	// Replace vsce.listFiles with listExtensionFiles to queue the work
	// --- Start Positron ---
	// Stream the files sequentially (createSequentialFileStream) instead of opening a read stream
	// for every file up front, to avoid exhausting the open-file limit. See posit-dev/positron#14998.
	listExtensionFiles({ cwd: extensionPath, packageManager: vsce.PackageManager.None })
		.then(fileNames => {
			createSequentialFileStream(extensionPath, fileNames.map(fileName => ({ path: fileName, localPath: path.join(extensionPath, fileName) }))).pipe(result);
		})
	// --- End Positron ---
		.catch(err => result.emit('error', err));
	// --- End PWB: from Positron ---

	return result.pipe(createStatsStream(path.basename(extensionPath)));
}

// --- Start Positron ---
// TEMPORARY: kept solely so positron-python can be bundled with webpack until
// it is migrated to esbuild. See positronWebpackExtensions above. Delete this
// function (and its caller) once that migration lands.
//
// Implementation notes: we deliberately spawn the extension's own webpack
// install as a child process rather than require()-ing webpack from the repo
// root. The root install ends up with an ajv-keywords/ajv version mismatch
// (eslint pins ajv@6 at the root; webpack's schema-utils chain wants ajv@8)
// that npm's hoister cannot resolve under the repo's legacy-peer-deps=true
// setting. positron-python ships its own webpack 5 install where the tree is
// internally consistent, so shelling out there sidesteps the problem entirely.
function fromLocalWebpack(extensionPath: string, webpackConfigFileName: string): Stream {
	const vsce = require('@vscode/vsce') as typeof import('@vscode/vsce');
	const result = through();
	const extensionName = path.basename(extensionPath);

	// Invoke webpack's JS entry directly with the current Node binary rather
	// than the .bin shim. Node >= 20.12 rejects spawning .cmd / .bat files
	// without shell: true (CVE-2024-27980), which broke the Windows build when
	// we shelled out to webpack.cmd. Running the .js file is cross-platform
	// and avoids needing a shell.
	const webpackJs = path.join(extensionPath, 'node_modules', 'webpack', 'bin', 'webpack.js');

	if (!fs.existsSync(webpackJs)) {
		setImmediate(() => result.emit('error', new Error(
			`fromLocalWebpack: ${webpackJs} not found. Did you run 'pnpm install'?`
		)));
		return result.pipe(createStatsStream(extensionName));
	}

	// Spawn via spawnWithRetry (instead of cp.execFile) so a transient macOS
	// `spawn EBADF` under a descriptor spike is retried rather than failing the
	// build. See spawnRetry.ts.
	spawnWithRetry(
		process.execPath,
		[webpackJs, '--config', webpackConfigFileName, '--mode', 'production', '--devtool', 'source-map'],
		{ cwd: extensionPath, stdio: ['ignore', 'pipe', 'pipe'] }
	).then(proc => new Promise<void>((resolve, reject) => {
		let stderr = '';
		proc.stdout?.on('data', data => {
			fancyLog(`${ansiColors.green('webpacking')} ${extensionName}: ${data.toString('utf8').trimEnd()}`);
		});
		proc.stderr?.on('data', (data: Buffer) => {
			stderr += data.toString('utf8');
		});
		proc.on('error', reject);
		proc.on('close', code => {
			if (code !== 0) {
				fancyLog.error(stderr);
				return reject(new Error(`webpack exited with code ${code} for ${extensionName}`));
			}
			fancyLog(`Bundled extension: ${ansiColors.yellow(path.join(extensionName, webpackConfigFileName))}`);
			resolve();
		});
	})).then(() => {
		// Webpack inlines runtime dependencies, so PackageManager.None keeps
		// node_modules out of the packaged extension.
		return listExtensionFiles({ cwd: extensionPath, packageManager: vsce.PackageManager.None });
	}).then(fileNames => {
		// Stream the files sequentially rather than eagerly opening a read
		// stream for every file up front, matching fromLocalEsbuild and
		// fromLocalNormal. Avoids exhausting the open-file limit (EMFILE/EBADF)
		// when packaging extensions with many files. See posit-dev/positron#14998.
		createSequentialFileStream(extensionPath, fileNames.map(fileName => ({ path: fileName, localPath: path.join(extensionPath, fileName) }))).pipe(result);
	}).catch(err => {
		console.error(extensionPath);
		result.emit('error', err);
	});

	return result.pipe(createStatsStream(extensionName));
}
// --- End Positron ---

/**
 * Returns whether the `.vscodeignore` of an extension packages the file at `filePath` (a path with
 * `/` separators, relative to the extension folder), like `vsce` does: a file is packaged unless a
 * pattern ignores it, and a negated pattern (`!`) packages it again. A pattern without a wildcard in
 * its last segment also matches the files in a folder of that name.
 */
export function createVscodeignoreFilter(extensionPath: string): (filePath: string) => boolean {
	const ignoreFilePath = path.join(extensionPath, '.vscodeignore');
	const patterns = fs.existsSync(ignoreFilePath)
		? fs.readFileSync(ignoreFilePath, 'utf8').split(/[\r\n]/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
		: [];
	const allPatterns = [
		...patterns,
		...patterns.filter(pattern => !/(^|\/)[^/]*\*[^/]*$/.test(pattern)).map(pattern => pattern.endsWith('/') ? `${pattern}**` : `${pattern}/**`),
	];
	const ignored = allPatterns.filter(pattern => !pattern.startsWith('!'));
	const negated = allPatterns.filter(pattern => pattern.startsWith('!')).map(pattern => pattern.slice(1));
	const matches = (filePath: string, pattern: string) => minimatch(filePath, pattern, { dot: true });
	return filePath => !ignored.some(pattern => matches(filePath, pattern)) || negated.some(pattern => matches(filePath, pattern));
}

function fromLocalEsbuild(extensionPath: string, esbuildConfigFileName: string, esbuildArgs: readonly string[], afterBuild?: () => Promise<unknown>): Stream {
	const vsce = require('@vscode/vsce') as typeof import('@vscode/vsce');
	const result = through();
	const extensionName = path.basename(extensionPath);

	// Extensions built with esbuild can still externalize runtime dependencies.
	// Ensure those externals are included in the packaged built-in extension.
	const packagedDependenciesByExtension: Record<string, string[]> = {
		'git': ['@vscode/fs-copyfile'],
		'copilot': ['@github/copilot', '@vscode/copilot-typescript-server-plugin'],
	};
	const packagedDependencies = packagedDependenciesByExtension[extensionName] ?? [];

	const esbuildScript = path.join(extensionPath, esbuildConfigFileName);
	// --- Start Positron ---
	// The production dependencies that the extension ships in node_modules (see extensionsWithNpmDeps).
	let npmDependencies: IProductionDependency[] = [];
	// --- End Positron ---

	// Run esbuild, then collect the files
	// --- Start Positron ---
	// Spawn via spawnWithRetry (instead of cp.execFile) so a transient
	// macOS `spawn EBADF` under a descriptor spike is retried rather than
	// failing the build. See spawnRetry.ts. stderr is accumulated manually
	// to preserve the original error-count reporting.
	spawnWithRetry(process.argv[0], [esbuildScript, ...esbuildArgs], { cwd: extensionPath, stdio: ['ignore', 'pipe', 'pipe'] }).then(proc => new Promise<void>((resolve, reject) => {
		let stderr = '';
		proc.stdout?.on('data', (data: Buffer) => {
			fancyLog(`${ansiColors.green('esbuilding')}: ${data.toString('utf8')}`);
		});
		proc.stderr?.on('data', (data: Buffer) => {
			stderr += data.toString('utf8');
		});
		proc.on('error', reject);
		proc.on('close', code => {
			if (code !== 0) {
				return reject(new Error(`esbuild exited with code ${code} for ${extensionName}\n${stderr}`));
			}

			const matches = stderr.match(/\> (.+): error: (.+)?/g);
			fancyLog(`Bundled extension: ${ansiColors.yellow(path.join(path.basename(extensionPath), esbuildConfigFileName))} with ${matches ? matches.length : 0} errors.`);
			for (const match of matches || []) {
				fancyLog.error(match);
			}
			return resolve();
		});
	})).then(() => afterBuild?.()).then(() => {
		// After esbuild completes, collect all files using vsce

		// The upstream strategy is currently to ignore external
		// dependencies. However, several Positron extensions have npm
		// dependencies that need to be packaged. This list is used to
		// determine which extensions ship their production dependencies in
		// node_modules. vsce's Npm strategy (`npm list --production`) can't read
		// pnpm's layout, so the files are listed without dependencies and the
		// dependencies are added below. Each of these extensions is a layout
		// root in build/npm/dirs.ts, so that its dependencies are laid out as a
		// separate install of the extension, as they were with npm.
		const extensionsWithNpmDeps = [
			'positron-duckdb',
			'positron-data-driver-databricks',
			'positron-data-driver-pins'
		];
		const packageJsonConfig = require(path.join(extensionPath, 'package.json'));
		npmDependencies = extensionsWithNpmDeps.includes(packageJsonConfig.name) ? getProductionDependencies(extensionPath) : [];
		const packageManager = vsce.PackageManager.None;
		// --- End Positron ---
		// --- Start PWB ---
		// Replace vsce.listFiles with listExtensionFiles to queue the work
		return listExtensionFiles({ cwd: extensionPath, packageManager: packageManager });
		// --- End PWB ---
	}).then(fileNames => {
		const entries = new Map<string, IExtensionFile>(fileNames.map(fileName => [fileName, { path: fileName, localPath: path.join(extensionPath, fileName) }]));
		// Like `vsce package`, which packages the files of the dependencies that the `.vscodeignore` selects.
		const isPackaged = createVscodeignoreFilter(extensionPath);
		for (const dependency of packagedDependencies) {
			// The package can be hoisted out of the extension's node_modules; it is packaged at
			// node_modules/<dependency> inside the extension. Only the package's own files are
			// packaged: its dependencies (e.g. build-time node-addon-api) can be nested in it.
			const dependencyFolder = findPackageFolder(extensionPath, dependency);
			for (const localPath of glob.sync(path.join(dependencyFolder, '**'), { nodir: true, dot: true, ignore: path.join(dependencyFolder, 'node_modules', '**') })) {
				const filePath = path.join('node_modules', dependency, path.relative(dependencyFolder, localPath));
				// Exclude non-.node files from build directories to avoid timestamp-sensitive
				// artifacts (e.g. Makefile) that break macOS universal builds due to SHA mismatches.
				const parts = filePath.split(path.sep);
				if (parts.indexOf('build') !== -1 && !filePath.endsWith('.node')) {
					continue;
				}
				if (!isPackaged(parts.join('/'))) {
					continue;
				}
				entries.set(filePath, { path: filePath, localPath });
			}
		}

		// --- Start Positron ---
		// esbuild writes the bundle to dist/, so nothing loads out/. It exists
		// only when a local build daemon compiles the extension with tsc.
		for (const filePath of [...entries.keys()]) {
			if (filePath.startsWith('out/')) {
				entries.delete(filePath);
			}
		}

		// The extensions that ship their production dependencies in node_modules
		// (see extensionsWithNpmDeps above). They are laid out as a separate
		// install of the extension (it is a layout root in build/npm/dirs.ts), and
		// read from pnpm's store. The .vscodeignore applies to them, as it did
		// with vsce's Npm strategy.
		for (const dependency of npmDependencies) {
			const folder = path.relative(extensionPath, dependency.folder);
			for (const localPath of glob.sync(path.join(dependency.source, '**'), { nodir: true, dot: true, ignore: path.join(dependency.source, 'node_modules', '**') })) {
				const filePath = path.join(folder, path.relative(dependency.source, localPath));
				if (isPackaged(filePath.split(path.sep).join('/'))) {
					entries.set(filePath, { path: filePath, localPath });
				}
			}
		}

		// Remove the files in the production dependencies of the extension that
		// no code loads at runtime. These extensions ship node_modules without
		// change, and most of them have no .vscodeignore. As a result, the
		// longest paths in the shipped tree were TypeScript declarations. See
		// positron-path-budget.ts and posit-dev/positron#14702.
		let pruned = 0;
		for (const filePath of [...entries.keys()]) {
			if (isPrunedExtensionDependencyFile(filePath)) {
				entries.delete(filePath);
				pruned++;
			}
		}
		if (pruned > 0) {
			fancyLog(`Pruned ${ansiColors.yellow(String(pruned))} unused dependency files from ${ansiColors.cyan(extensionName)}`);
		}

		// DuckDB ships once in the shared node_modules. See positron-duckdb-runtime.ts.
		if (DUCKDB_EXTENSIONS.has(extensionName)) {
			for (const filePath of [...entries.keys()]) {
				if (isDuckdbRuntimeFile(filePath)) {
					entries.delete(filePath);
				}
			}
		}

		// Stream the files sequentially rather than eagerly opening a read
		// stream for every file up front. Extensions with npm dependencies
		// enumerate many node_modules files here; opening a descriptor for all
		// of them at once exhausts the open-file limit and fails the Windows
		// build with EMFILE. createSequentialFileStream opens one file at a
		// time, matching fromLocalNormal. See posit-dev/positron#14998.
		// Readable.from(toVinylFiles(extensionPath, [...entries.values()])).pipe(result);
		createSequentialFileStream(extensionPath, [...entries.values()]).pipe(result);
		// --- End Positron ---
	}).catch(err => {
		console.error(extensionPath);
		console.error(packagedDependencies);
		result.emit('error', err);
	});

	return result.pipe(createStatsStream(path.basename(extensionPath)));
}

const userAgent = 'VSCode Build';
const baseHeaders = {
	'X-Market-Client-Id': 'VSCode Build',
	'User-Agent': userAgent,
	'X-Market-User-Id': '291C1CD0-051A-4123-9B4B-30D60EF52EE2',
};

// --- Start Positron ---

function getPlatformDownloads(): string[] {
	// Respect npm_config_arch when cross-building (e.g. building x64 on arm64 macOS).
	const targetArch = process.env['npm_config_arch'] || os.arch();
	switch (targetArch) {
		case 'arm64':
			return [`${process.platform}-arm64`];
		case 'x64':
		case 'x86_64':
			return [`${process.platform}-x64`];
		default:
			throw new Error(`Unsupported architecture: ${targetArch}`);
	}
}

function createPlatformSpecificUrl(resourceUrlTemplate: string, publisher: string, name: string, version: string, platformDownload: string): string {
	// Construct the platform-specific VSIX URL from the resource URL template, replacing the web resource
	// path suffix with the VSIX package asset type and appending the target platform query parameter.
	return resourceUrlTemplate
		.replace('{publisher}', publisher)
		.replace('{name}', name)
		.replace('{version}', version)
		.replace(/Microsoft\.VisualStudio\.Code\.WebResources\/\{path\}$/, `Microsoft.VisualStudio.Services.VSIXPackage?targetPlatform=${platformDownload}`);
}

export function fromMarketplace(resourceUrlTemplate: string, { name: extensionName, version, sha256, metadata }: IExtensionDefinition, bootstrap: boolean = false): Stream {
	// --- End Positron ---
	const [publisher, name] = extensionName.split('.');
	// --- Start Positron ---
	let urls: string[];
	let platformDownloads: string[] = [];

	if (metadata.multiPlatformServiceUrl) {
		// Download a platform-specific VSIX for each target platform.
		platformDownloads = getPlatformDownloads();
		urls = platformDownloads.map(platformDownload => createPlatformSpecificUrl(resourceUrlTemplate, publisher, name, version, platformDownload));
		fancyLog('Downloading multi-platform extension:', ansiColors.yellow(`${extensionName}@${version}`),
			`for ${platformDownloads.join(', ')}...`);
	} else {
		// Construct the single-platform VSIX URL from the resource URL template.
		urls = [resourceUrlTemplate
			.replace('{publisher}', publisher)
			.replace('{name}', name)
			.replace('{version}', version)
			.replace(/Microsoft\.VisualStudio\.Code\.WebResources\/\{path\}$/, 'Microsoft.VisualStudio.Services.VSIXPackage')
		];
		fancyLog('Downloading extension:', ansiColors.yellow(`${extensionName}@${version}`), '...');
	}
	// --- End Positron ---


	const packageJsonFilter = filter('package.json', { restore: true });

	// --- Start Positron ---
	if (bootstrap) {
		return fetchUrls('', {
			base: urls[0],
			nodeFetchOptions: {
				headers: baseHeaders
			},
			checksumSha256: sha256,
			expectZip: true
		})
			.pipe(buffer());
	} else {
		if (urls.length > 1) {
			fancyLog(`Developer error: Unexpected number of URLS for built-in extension.`);
		}
		return fetchUrls('', {
			base: urls[0],
			nodeFetchOptions: {
				headers: baseHeaders
			},
			checksumSha256: sha256,
			expectZip: true
		})
			.pipe(vinylZip.src())
			.pipe(filter('extension/**'))
			.pipe(rename(p => p.dirname = p.dirname!.replace(/^extension\/?/, '')))
			.pipe(packageJsonFilter)
			.pipe(buffer())
			.pipe(jsonEditor({ __metadata: metadata }))
			.pipe(packageJsonFilter.restore);
	}
	// --- End Positron ---
}

// --- Start PWB: Bundle PWB extension ---
export function fromPositUrl({ name: extensionName, version, sha256, positUrl, metadata }: IExtensionDefinition): Stream {
	const [, name] = extensionName.split('.');
	const url = `${positUrl}/${name}-${version}.vsix`;

	fancyLog('Downloading extension from Posit CDN:', ansiColors.yellow(`${extensionName}@${version}`), '...');

	const packageJsonFilter = filter('package.json', { restore: true });

	return fetchUrls('', {
		base: url,
		nodeFetchOptions: {
			headers: baseHeaders
		},
		checksumSha256: sha256
	})
		.pipe(vinylZip.src())
		.pipe(filter('extension/**'))
		.pipe(rename(p => p.dirname = p.dirname!.replace(/^extension\/?/, '')))
		.pipe(packageJsonFilter)
		.pipe(buffer())
		.pipe(jsonEditor({ __metadata: metadata }))
		.pipe(packageJsonFilter.restore);
}
// --- End PWB: Bundle PWB extension ---

export function fromVsix(vsixPath: string, { name: extensionName, version, sha256, metadata }: IExtensionDefinition): Stream {
	fancyLog('Using local VSIX for extension:', ansiColors.yellow(`${extensionName}@${version}`), '...');

	const packageJsonFilter = filter('package.json', { restore: true });

	return gulp.src(vsixPath)
		.pipe(buffer())
		.pipe(mapStreamSync((f: File) => {
			const hash = crypto.createHash('sha256');
			hash.update(f.contents as Buffer);
			const checksum = hash.digest('hex');
			if (checksum !== sha256) {
				throw new Error(`Checksum mismatch for ${vsixPath} (expected ${sha256}, actual ${checksum}))`);
			}
			return f;
		}))
		.pipe(vinylZip.src())
		.pipe(filter('extension/**'))
		.pipe(rename(p => p.dirname = p.dirname!.replace(/^extension\/?/, '')))
		.pipe(packageJsonFilter)
		.pipe(buffer())
		.pipe(jsonEditor({ __metadata: metadata }))
		.pipe(packageJsonFilter.restore);
}

export function fromGithub({ name, version, repo, sha256, metadata }: IExtensionDefinition, options?: { asset?: { assetName: string; sha256: string }; latest?: boolean }): Stream {
	const asset = options?.asset;
	const latest = options?.latest ?? false;
	fancyLog('Downloading extension from GH:', ansiColors.yellow(`${name}@${latest ? 'latest' : version}`), asset ? ansiColors.gray(`(${asset.assetName})`) : '', '...');
	if (latest) {
		fancyLog(ansiColors.yellow(`Warning: skipping checksum validation for ${name} (downloading latest release, no pinned checksum available)`));
	}

	const packageJsonFilter = filter('package.json', { restore: true });

	return fetchGithub(new URL(repo).pathname, {
		version,
		name: asset ? asset.assetName : name => name.endsWith('.vsix'),
		// The checksum is tied to a specific version; when resolving the latest release the
		// downloaded asset differs, so it cannot be validated against the pinned checksum.
		checksumSha256: latest ? undefined : (asset ? asset.sha256 : sha256),
		latest
	})
		.pipe(buffer())
		.pipe(vinylZip.src())
		.pipe(filter('extension/**'))
		.pipe(rename(p => p.dirname = p.dirname!.replace(/^extension\/?/, '')))
		.pipe(packageJsonFilter)
		.pipe(buffer())
		.pipe(jsonEditor({ __metadata: metadata }))
		.pipe(packageJsonFilter.restore);
}

/**
 * All extensions that are known to have some native component and thus must be built on the
 * platform that is being built.
 */
const nativeExtensions = [
	'git',
	'microsoft-authentication',
];

const excludedExtensions = [
	'copilot',
	'vscode-api-tests',
	'vscode-colorize-tests',
	'vscode-colorize-perf-tests',
	'vscode-test-resolver',
	'ms-vscode.node-debug',
	'ms-vscode.node-debug2',
	// --- Start Positron ---
	'positron-zed',
	'positron-javascript',
	// Build-time-only package: generated Data Explorer protocol types/enums that
	// the data driver extensions bundle via esbuild. It is not an extension and
	// must not be packaged or activated at runtime.
	'positron-data-explorer-protocol',
	// Build-time-only package: shared Data Explorer value formatting that the data
	// driver extensions bundle via esbuild. It is not an extension and must not be
	// packaged or activated at runtime.
	'positron-data-explorer-formatting',
	// Build-time-only package: shared Data Explorer result window that the server
	// data driver extensions bundle via esbuild. It is not an extension and must
	// not be packaged or activated at runtime.
	'positron-data-explorer-window',
	// Build-time-only package: shared DuckDB-backed Data Explorer backend that the
	// DuckDB (and later pins) data driver extensions bundle via esbuild. It is not
	// an extension and must not be packaged or activated at runtime.
	'positron-data-explorer-duckdb',
	// Upstream color theme extensions whose themes Positron hides from the
	// theme picker (see positronColorThemeFilter.ts). Shipping them would only
	// list them under @builtin with no way to select their themes (#8162).
	'theme-abyss',
	'theme-kimbie-dark',
	'theme-monokai',
	'theme-monokai-dimmed',
	'theme-quietlight',
	'theme-red',
	'theme-solarized-dark',
	'theme-solarized-light',
	// --- End Positron ---
];

// --- Start Positron ---
// Conditionally exclude open-remote-wsl on non-Windows platforms
if (os.platform() !== 'win32') {
	excludedExtensions.push('open-remote-wsl');
}
// --- End Positron ---

const marketplaceWebExtensionsExclude = new Set([
	'ms-vscode.node-debug',
	'ms-vscode.node-debug2',
	'ms-vscode.js-debug-companion',
	'ms-vscode.js-debug',
	'ms-vscode.vscode-js-profile-table'
]);

const productJson = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../product.json'), 'utf8'));
const builtInExtensions: IExtensionDefinition[] = productJson.builtInExtensions || [];
const webBuiltInExtensions: IExtensionDefinition[] = productJson.webBuiltInExtensions || [];
// --- Start Positron ---
const bootstrapExtensions: IExtensionDefinition[] = productJson.bootstrapExtensions || [];
// --- End Positron ---

type ExtensionKind = 'ui' | 'workspace' | 'web';
interface IExtensionManifest {
	main?: string;
	browser?: string;
	extensionKind?: ExtensionKind | ExtensionKind[];
	extensionPack?: string[];
	extensionDependencies?: string[];
	contributes?: { [id: string]: any };
}
/**
 * Loosely based on `getExtensionKind` from `src/vs/workbench/services/extensions/common/extensionManifestPropertiesService.ts`
 */
export function isWebExtension(manifest: IExtensionManifest): boolean {
	if (Boolean(manifest.browser)) {
		return true;
	}
	if (Boolean(manifest.main)) {
		return false;
	}
	// neither browser nor main
	if (typeof manifest.extensionKind !== 'undefined') {
		const extensionKind = Array.isArray(manifest.extensionKind) ? manifest.extensionKind : [manifest.extensionKind];
		if (extensionKind.indexOf('web') >= 0) {
			return true;
		}
	}
	if (typeof manifest.contributes !== 'undefined') {
		for (const id of ['debuggers', 'terminal', 'typescriptServerPlugins']) {
			if (manifest.contributes.hasOwnProperty(id)) {
				return false;
			}
		}
	}
	return true;
}

/**
 * Package local extensions that are known to not have native dependencies. Mutually exclusive to {@link packageNativeLocalExtensionsStream}.
 * @param forWeb build the extensions that have web targets
 * @returns a stream
 */
export function packageNonNativeLocalExtensionsStream(forWeb: boolean): Stream {
	return doPackageLocalExtensionsStream(forWeb, false);
}

/**
 * Package local extensions that are known to have native dependencies. Mutually exclusive to {@link packageNonNativeLocalExtensionsStream}.
 * @note it's possible that the extension does not have native dependencies for the current platform, especially if building for the web,
 * but we simplify the logic here by having a flat list of extensions (See {@link nativeExtensions}) that are known to have native
 * dependencies on some platform and thus should be packaged on the platform that they are building for.
 * @param forWeb build the extensions that have web targets
 * @returns a stream
 */
export function packageNativeLocalExtensionsStream(forWeb: boolean): Stream {
	return doPackageLocalExtensionsStream(forWeb, true);
}

/**
 * Package all the local extensions... both those that are known to have native dependencies and those that are not.
 * @param forWeb build the extensions that have web targets
 * @returns a stream
 */
export function packageAllLocalExtensionsStream(forWeb: boolean): Stream {
	return merge([
		packageNonNativeLocalExtensionsStream(forWeb),
		packageNativeLocalExtensionsStream(forWeb)
	]);
}

/**
 * @param forWeb build the extensions that have web targets
 * @param native build the extensions that are marked as having native dependencies
 */
function doPackageLocalExtensionsStream(forWeb: boolean, native: boolean): Stream {
	const nativeExtensionsSet = new Set(nativeExtensions);
	const localExtensionsDescriptions = (
		(glob.sync('extensions/*/package.json') as string[])
			.map(manifestPath => {
				const absoluteManifestPath = path.join(root, manifestPath);
				const extensionPath = path.dirname(path.join(root, manifestPath));
				const extensionName = path.basename(extensionPath);
				return { name: extensionName, path: extensionPath, manifestPath: absoluteManifestPath };
			})
			.filter(({ name }) => native ? nativeExtensionsSet.has(name) : !nativeExtensionsSet.has(name))
			.filter(({ name }) => excludedExtensions.indexOf(name) === -1)
			.filter(({ name }) => builtInExtensions.every(b => b.name !== name))
			.filter(({ manifestPath }) => (forWeb ? isWebExtension(require(manifestPath)) : true))
	);

	// --- Start Positron ---

	// Process the local extensions serially to avoid running out of file
	// descriptors (EMFILE) when building.

	const serialStream = through();
	const queue = [...localExtensionsDescriptions];

	function processNext() {
		if (queue.length === 0) {
			serialStream.end();
			return;
		}

		const extension = queue.shift();
		if (!extension) {
			return;
		}
		const stream = fromLocal(extension.path, forWeb)
			.pipe(rename(p => p.dirname = `extensions/${extension.name}/${p.dirname}`))
			.pipe(through(undefined, processNext));

		stream.pipe(serialStream, { end: false });
	}

	processNext();

	const localExtensionsStream = minifyExtensionResources(serialStream);
	// --- End Positron ---

	let result: Stream;
	if (forWeb) {
		result = localExtensionsStream;
	} else {
		// also include shared production node modules
		const dependenciesStreams = getSharedExtensionDependencyFolders().map(({ folder, destination }) => getSharedExtensionDependencyStream(folder, destination));

		if (dependenciesStreams.length) {
			result = merge(
				localExtensionsStream,
				merge(...dependenciesStreams)
					.pipe(util2.cleanNodeModules(path.join(root, 'build', '.moduleignore')))
					.pipe(util2.cleanNodeModules(path.join(root, 'build', `.moduleignore.${process.platform}`))));
		} else {
			result = localExtensionsStream;
		}

		// --- Start Positron ---
		// The DuckDB extensions are all non-native, so stage their shared
		// runtime in the same pass that leaves out their own copies.
		if (!native) {
			result = merge(result, sharedDuckdbRuntimeStream());
		}
		// --- End Positron ---
	}

	return (
		result
			.pipe(util2.setExecutableBit(['**/*.sh']))
	);
}

const sharedTypeScriptDestination = 'extensions/node_modules/typescript';
const unusedTypeScriptLibFiles = new Set([
	'tsc.js',
	'_tsc.js',
	'tsc6.js',
	'_tsc6.js',
	'typescriptServices.js',
	'_typescriptServices.js',
]);

/**
 * Whether the built-in extensions need the file at `relativePath` (a path with `/` separators,
 * relative to the package folder) of the TypeScript that they share. They use only `package.json`
 * and the files in `lib`, and of those neither the compiler (`tsc`), nor the `typescriptServices`
 * bundle, nor the type declarations other than the standard library's, `typescript.d.ts` and
 * `protocol.d.ts`. `.moduleignore` leaves out more of them when the product is packaged.
 */
export function isPackagedTypeScriptFile(relativePath: string): boolean {
	const [first, second, ...rest] = relativePath.split('/');
	if (relativePath === '' || (first === 'package.json' && second === undefined)) {
		return true;
	}
	if (first !== 'lib') {
		return false;
	}
	if (second === undefined || rest.length > 0) {
		return true;
	}
	if (unusedTypeScriptLibFiles.has(second)) {
		return false;
	}
	return !second.endsWith('.d.ts') || second === 'lib.d.ts' || /^lib\..*\.d\.ts$/.test(second) || second === 'protocol.d.ts' || second === 'typescript.d.ts';
}

/**
 * Returns the production dependencies of `extensions/package.json` (shared by the built-in
 * extensions) with their destination in the build: their folder in the layout of `extensions`
 * (`extensions/node_modules/...`, see `layoutRoots` in `build/npm/dirs.ts`). `folder` holds the
 * files of the package (in pnpm's virtual store with the isolated linker).
 */
function getSharedExtensionDependencyFolders(): { folder: string; destination: string }[] {
	const extensionsNodeModules = path.join(root, 'extensions', 'node_modules');
	const result = new Map<string, string>();
	for (const { folder, source } of getProductionDependencies('extensions/')) {
		const relative = path.relative(extensionsNodeModules, folder);
		if (relative.startsWith('..')) {
			throw new Error(`Unexpected location of a shared extension dependency: ${folder}`);
		}
		const destination = path.posix.join('extensions', 'node_modules', relative.split(path.sep).join('/'));
		const existing = result.get(destination);
		if (existing && existing !== source) {
			throw new Error(`Shared extension dependencies ${existing} and ${source} would both be packaged at ${destination}`);
		}
		result.set(destination, source);
	}
	return [...result].map(([destination, folder]) => ({ folder: path.relative(root, folder).split(path.sep).join('/'), destination }));
}

/**
 * Returns the files of a shared extension dependency, read from `folder` and placed at
 * `destination`. The files are moved rather than renamed, so that the filters that follow match
 * their packaged path, and not the folder of the package in pnpm's virtual store (`.pnpm`).
 */
export function getSharedExtensionDependencyStream(folder: string, destination: string): Stream {
	return gulp.src([`${folder}/**`, `!${folder}/**/{test,tests}/**`], { base: folder })
		.pipe(filter(file => destination !== sharedTypeScriptDestination || isPackagedTypeScriptFile(file.relative.split(path.sep).join('/'))))
		.pipe(mapStreamSync((file: File) => {
			const relative = file.relative;
			file.base = file.cwd;
			file.path = path.join(file.cwd, destination, relative);
			return file;
		}));
}

/**
 * Packages the built-in Copilot extension like the other local extensions (see
 * {@link doPackageLocalExtensionsStream}), on its own because the platform Compile jobs build it
 * after preparing it (see `build/azure-pipelines/copilot/builtin-steps.yml`). Its packaged
 * dependencies hold the parts of `node_modules` that Copilot loads at runtime, with the native files
 * of the build machine, which packaging the product replaces with those of the target platform (see
 * `prepareBuiltInCopilotRipgrepShim` in `copilot.ts`).
 */
export function packageCopilotExtensionStream(): Stream {
	const extensionPath = path.join(root, 'extensions', 'copilot');
	if (!fs.existsSync(extensionPath)) {
		return Readable.from([]);
	}

	return minifyExtensionResources(
		// --- Start Positron ---
		// Stamp `buildType: 'prod'` in the packaged manifest. Upstream's
		// extensions/copilot/.esbuild.mts has an applyPackageJsonPatch() that does
		// this, but it is gated on VSCODE_QUALITY (their marketplace publishing
		// flow) and Positron's release builders do not set that env var. Without
		// the flip the shipped package.json keeps `buildType: 'dev'` from source,
		// and the extension's runtime check
		// `isProduction = (buildType !== 'dev')` (in
		// src/platform/env/common/packagejson.ts) is false. That routes
		// activation through configureDevPackages(), which require()s
		// `source-map-support` and `dotenv` -- both devDependencies that are not
		// present in the production node_modules of the packaged extension.
		// fromLocal(extensionPath, false)
		updateExtensionPackageJSON(fromLocal(extensionPath, false), (data: any) => {
			data.buildType = 'prod';
			return data;
		})
			// --- End Positron ---
			.pipe(rename(p => p.dirname = `extensions/copilot/${p.dirname}`))
	).pipe(util2.setExecutableBit(['**/*.sh']));
}

export function packageMarketplaceExtensionsStream(forWeb: boolean): Stream {
	const marketplaceExtensionsDescriptions = [
		...builtInExtensions.filter(({ name }) => (forWeb ? !marketplaceWebExtensionsExclude.has(name) : true)),
		...(forWeb ? webBuiltInExtensions : [])
	];
	const marketplaceExtensionsStream = minifyExtensionResources(
		merge(
			...marketplaceExtensionsDescriptions
				.map(extension => {
					const src = getExtensionStream(extension).pipe(rename(p => p.dirname = `extensions/${p.dirname}`));
					return updateExtensionPackageJSON(src, (data: any) => {
						delete data.scripts;
						delete data.dependencies;
						delete data.devDependencies;
						return data;
					});
				})
		)
	);

	return (
		marketplaceExtensionsStream
			.pipe(util2.setExecutableBit(['**/*.sh']))
	);
}

// --- Start Positron ---
export function packageBootstrapExtensionsStream(): Stream {
	return merge(
		...bootstrapExtensions
			.map(extension => {
				const src = getBootstrapExtensionStream(extension).pipe(rename(p => {
					p.dirname = `extensions/bootstrap/${p.dirname}`;
				}));
				return src;
			})
	);
}
// --- End Positron ---

export interface IScannedBuiltinExtension {
	readonly extensionPath: string;
	readonly packageJSON: unknown;
	readonly packageNLS: unknown | undefined;
	readonly readmePath: string | undefined;
	readonly changelogPath: string | undefined;
}

export function scanBuiltinExtensions(extensionsRoot: string, exclude: string[] = []): IScannedBuiltinExtension[] {
	const scannedExtensions: IScannedBuiltinExtension[] = [];

	try {
		const extensionsFolders = fs.readdirSync(extensionsRoot);
		for (const extensionFolder of extensionsFolders) {
			if (exclude.indexOf(extensionFolder) >= 0) {
				continue;
			}
			const packageJSONPath = path.join(extensionsRoot, extensionFolder, 'package.json');
			if (!fs.existsSync(packageJSONPath)) {
				continue;
			}
			const packageJSON = JSON.parse(fs.readFileSync(packageJSONPath).toString('utf8'));
			if (!isWebExtension(packageJSON)) {
				continue;
			}
			const children = fs.readdirSync(path.join(extensionsRoot, extensionFolder));
			const packageNLSPath = children.filter(child => child === 'package.nls.json')[0];
			const packageNLS = packageNLSPath ? JSON.parse(fs.readFileSync(path.join(extensionsRoot, extensionFolder, packageNLSPath)).toString()) : undefined;
			const readme = children.filter(child => /^readme(\.txt|\.md|)$/i.test(child))[0];
			const changelog = children.filter(child => /^changelog(\.txt|\.md|)$/i.test(child))[0];

			scannedExtensions.push({
				extensionPath: extensionFolder,
				packageJSON,
				packageNLS,
				readmePath: readme ? path.join(extensionFolder, readme) : undefined,
				changelogPath: changelog ? path.join(extensionFolder, changelog) : undefined,
			});
		}
		return scannedExtensions;
	} catch (ex) {
		return scannedExtensions;
	}
}

export function translatePackageJSON(packageJSON: string, packageNLSPath: string) {
	interface NLSFormat {
		[key: string]: string | { message: string; comment: string[] };
	}
	const CharCode_PC = '%'.charCodeAt(0);
	const packageNls: NLSFormat = JSON.parse(fs.readFileSync(packageNLSPath).toString());
	const translate = (obj: any) => {
		for (const key in obj) {
			const val = obj[key];
			if (Array.isArray(val)) {
				val.forEach(translate);
			} else if (val && typeof val === 'object') {
				translate(val);
			} else if (typeof val === 'string' && val.charCodeAt(0) === CharCode_PC && val.charCodeAt(val.length - 1) === CharCode_PC) {
				const translated = packageNls[val.substr(1, val.length - 2)];
				if (translated) {
					obj[key] = typeof translated === 'string' ? translated : (typeof translated.message === 'string' ? translated.message : val);
				}
			}
		}
	};
	translate(packageJSON);
	return packageJSON;
}

const extensionsPath = path.join(root, 'extensions');

export async function esbuildExtensions(taskName: string, isWatch: boolean, scripts: { script: string; outputRoot?: string }[]): Promise<void> {
	function reporter(stdError: string, script: string) {
		const matches = (stdError || '').match(/\> (.+): error: (.+)?/g);
		fancyLog(`Finished ${ansiColors.green(taskName)} ${script} with ${matches ? matches.length : 0} errors.`);
		for (const match of matches || []) {
			fancyLog.error(match);
		}
	}

	const tasks = scripts.map(({ script, outputRoot }) => {
		const args = [script];
		if (isWatch) {
			args.push('--watch');
		}
		if (outputRoot) {
			args.push('--outputRoot', outputRoot);
		}
		// --- Start Positron ---
		// Spawn via spawnWithRetry (instead of cp.execFile) so a transient macOS
		// `spawn EBADF` under a descriptor spike is retried rather than failing
		// the build. These media builds run concurrently (Promise.all below), so
		// they are especially prone to the spike. See spawnRetry.ts.
		return spawnWithRetry(process.argv[0], args, { stdio: ['ignore', 'pipe', 'pipe'] }).then(proc => new Promise<void>((resolve, reject) => {
			let stderr = '';
			proc.stdout?.on('data', (data: Buffer) => {
				fancyLog(`${ansiColors.green(taskName)}: ${data.toString('utf8')}`);
			});
			proc.stderr?.on('data', (data: Buffer) => {
				stderr += data.toString('utf8');
			});
			proc.on('error', reject);
			proc.on('close', code => {
				if (code !== 0) {
					return reject(new Error(`${taskName} exited with code ${code} for ${script}\n${stderr}`));
				}
				reporter(stderr, script);
				return resolve();
			});
		}));
		// --- End Positron ---
	});

	await Promise.all(tasks);
}


// Additional projects to run esbuild on. These typically build code for webviews
const esbuildMediaScripts: { script: string; tsconfig: string }[] = [
	{ script: 'ipynb/esbuild.notebook.mts', tsconfig: 'ipynb/notebook-src/tsconfig.json' },
	{ script: 'markdown-language-features/esbuild.notebook.mts', tsconfig: 'markdown-language-features/notebook/tsconfig.json' },
	{ script: 'markdown-language-features/esbuild.webview.mts', tsconfig: 'markdown-language-features/preview-src/tsconfig.json' },
	{ script: 'markdown-language-features/esbuild.markdownEditor.mts', tsconfig: 'markdown-language-features/markdown-editor-src/tsconfig.json' },
	{ script: 'markdown-math/esbuild.notebook.mts', tsconfig: 'markdown-math/notebook/tsconfig.json' },
	{ script: 'mermaid-markdown-features/esbuild.webview.mts', tsconfig: 'mermaid-markdown-features/preview-src/tsconfig.json' },
	{ script: 'notebook-renderers/esbuild.notebook.mts', tsconfig: 'notebook-renderers/tsconfig.json' },
	{ script: 'pdf-preview/esbuild.webview.mts', tsconfig: 'pdf-preview/preview-src/tsconfig.json' },
	{ script: 'simple-browser/esbuild.webview.mts', tsconfig: 'simple-browser/preview-src/tsconfig.json' },
	// --- Start Positron ---
	{ script: 'positron-ipywidgets/renderer/esbuild.js', tsconfig: 'positron-ipywidgets/renderer/tsconfig.json' },
	// --- End Positron ---
];

// --- Start Positron ---
/**
 * The output directories of `esbuildMediaScripts` that hold only generated
 * files, relative to `extensions/`. A media script that writes into a directory
 * with tracked files (such as `media/`) is not in this list.
 *
 * Every build that packages the local extensions also runs
 * `buildExtensionMedia` into the same output root, so the copies of these
 * directories in the source tree are never needed. In a dev checkout they hold
 * the output of the watch tasks. That output can be stale, and the scripts that
 * use hashed chunk names never remove old chunks, so a local release build
 * shipped the old and new chunks together. See posit-dev/positron#16695.
 */
const generatedMediaOutputDirectories = [
	'ipynb/notebook-out',
	'markdown-language-features/markdown-editor-out',
	'markdown-language-features/notebook-out',
	'markdown-math/notebook-out',
	// Upstream 1.149 merged the three mermaid outputs into webview-out (see its esbuild.webview.mts).
	'mermaid-markdown-features/webview-out',
	'notebook-renderers/renderer-out',
];

/**
 * Removes the files in `generatedMediaOutputDirectories` from the file list of
 * a local extension. The list must be filtered before streaming:
 * `createSequentialFileStream` opens the next file only after something reads
 * the current one, so a filter later in the stream would stall the build.
 */
function withoutGeneratedMediaFiles(extensionPath: string, entries: readonly IExtensionFile[]): IExtensionFile[] {
	const extensionName = path.basename(extensionPath);
	const prefixes = generatedMediaOutputDirectories
		.filter(dir => dir.startsWith(`${extensionName}/`))
		.map(dir => `${dir.slice(extensionName.length + 1)}/`);
	if (prefixes.length === 0) {
		return [...entries];
	}
	return entries.filter(entry => {
		const posixFileName = entry.path.split(path.sep).join('/');
		return !prefixes.some(prefix => posixFileName.startsWith(prefix));
	});
}
// --- End Positron ---

export function buildExtensionMedia(isWatch: boolean, outputRoot?: string): Promise<void> {
	const esbuildTask = esbuildExtensions('esbuilding extension media', isWatch, esbuildMediaScripts.map(({ script }) => ({
		script: path.join(extensionsPath, script),
		outputRoot: outputRoot ? path.join(root, outputRoot, path.dirname(script)) : undefined
	})));

	const typeCheckTasks = esbuildMediaScripts.map(({ tsconfig }) => {
		const tsconfigPath = path.join(extensionsPath, tsconfig);
		const config = { taskName: 'typechecking extension media (tsgo)', noEmit: true };
		if (!isWatch) {
			return spawnTsgo(tsconfigPath, config);
		} else {
			return watchTypeCheckExtensionMedia(tsconfigPath, config);
		}
	});

	return Promise.all([esbuildTask, ...typeCheckTasks]).then(() => undefined);
}

function watchTypeCheckExtensionMedia(tsconfigPath: string, config: { taskName: string; noEmit?: boolean }): Promise<void> {
	const srcDir = path.dirname(tsconfigPath);
	const watchInput = watcher([
		path.join(srcDir, '**', '*.{ts,tsx,d.ts}'),
		tsconfigPath,
		'!' + path.join(srcDir, '**', 'node_modules', '**'),
		'!' + path.join(srcDir, '**', 'out', '**'),
		'!' + path.join(srcDir, '**', 'dist', '**'),
	], { cwd: root, base: srcDir, dot: true, readDelay: 200 });
	const stream = watchInput
		.pipe(util2.debounce(() => {
			const tsgoStream = createTsgoStream(tsconfigPath, config);
			// Always emit 'end' (even on tsgo error) so the debounce resets to idle
			// and can process future file changes. Errors are already logged by
			// spawnTsgo's runReporter, so swallowing the stream error is safe.
			const result = through();
			tsgoStream.on('end', () => result.emit('end'));
			tsgoStream.on('error', () => result.emit('end'));
			return result;
		}, 200));

	return new Promise<void>((_resolve, reject) => {
		stream.on('error', reject);
	});
}

export function getBuildRootsForExtension(extensionPath: string): string[] {
	// These extensions split their code between a client and server folder. We should treat each as build roots
	if (extensionPath.endsWith('css-language-features') || extensionPath.endsWith('html-language-features') || extensionPath.endsWith('json-language-features')) {
		return [
			path.join(extensionPath, 'client'),
			path.join(extensionPath, 'server'),
		];
	}

	return [extensionPath];
}

// --- Start PWB: from Positron ---

/**
 * Create a stream that emits files in the order of `fileNames`, one at a time,
 * reading each file from disk before emitting it.
 *
 * This is used to serialize file reads when packaging extensions, to avoid
 * running out of file descriptors (EMFILE) when building.
 *
 * @param extensionPath The root path of the extension
 * @param entries The files to emit: each one's path relative to `extensionPath`, and the file on
 *   disk to read it from (outside the extension for a dependency in pnpm's store)
 * @returns A stream that emits the files in order
 */
function createSequentialFileStream(extensionPath: string, entries: readonly IExtensionFile[]): Stream {
	const stream = through();
	const queue = withoutGeneratedMediaFiles(extensionPath, entries);
	let ended = false;

	const finish = () => {
		if (!ended) {
			ended = true;
			stream.emit('end');
		}
	};

	stream.on('close', () => {
		ended = true;
		queue.length = 0;
	});

	stream.on('error', () => {
		ended = true;
		queue.length = 0;
	});

	const pump = () => {
		if (ended) {
			return;
		}
		if (queue.length === 0) {
			finish();
			return;
		}

		const entry = queue.shift()!;
		const absolutePath = path.join(extensionPath, entry.path);
		let stats: fs.Stats;
		try {
			stats = fs.statSync(entry.localPath);
		} catch (error) {
			ended = true;
			queue.length = 0;
			stream.emit('error', error);
			return;
		}

		let fileStream: fs.ReadStream;
		try {
			fileStream = fs.createReadStream(entry.localPath);
		} catch (error) {
			ended = true;
			queue.length = 0;
			stream.emit('error', error);
			return;
		}

		let settled = false;
		const cleanup = () => {
			if (settled) {
				return;
			}
			settled = true;
			fileStream.removeListener('end', cleanup);
			fileStream.removeListener('close', cleanup);
			fileStream.removeListener('error', onError);
			setImmediate(pump);
		};

		const onError = (err: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			fileStream.removeListener('end', cleanup);
			fileStream.removeListener('close', cleanup);
			fileStream.removeListener('error', onError);
			ended = true;
			queue.length = 0;
			stream.emit('error', err);
		};

		fileStream.on('end', cleanup);
		fileStream.on('close', cleanup);
		fileStream.on('error', onError);

		const file = new File({
			path: absolutePath,
			stat: stats,
			base: extensionPath,
			contents: fileStream as any
		});

		stream.emit('data', file);
	};

	setImmediate(pump);

	return stream;
}


// Node 20 consistently crashes when there are too many `vsce.listFiles`
// operations in flight at once; these operations are expensive as they recurse
// back into `yarn`. The code below serializes these operations when building
// Positron to avoid these crashes.

/**
 * A class representing a promise to list the files in an extension
 */
class ListPromise extends util2.PromiseHandles<string[]> {
	readonly opts: any;

	constructor(opts: any) {
		super();
		this.opts = opts;
	}
}

/** A queue of pending list promises */
const listQueue: Array<ListPromise> = [];

/** Whether we are currently processing a list promise */
let listBusy = false;

/**
 * Lists the files in an extension.
 *
 * @param opts The list options
 * @returns A promise that resolves with the list of files
 */
function listExtensionFiles(opts: any): Promise<string[]> {
	// Create a promise to represent the deferred work
	const promise = new ListPromise(opts);
	listQueue.push(promise);

	// Tickle processing of the work queue
	processListQueue();

	// Return the deferred promise
	return promise.promise;
}

/**
 * Processes the queue of pending work
 */
function processListQueue() {
	const vsce = require('@vscode/vsce') as typeof import('@vscode/vsce');

	// Ignore if we are currently doing work
	if (listBusy) {
		return;
	}

	// Ignore if there's no work to do
	if (listQueue.length === 0) {
		return;
	}

	// Splice off the next piece of work from the front of the array; since new
	// work is pushed to the end, this gives us a FIFO queue
	const next = listQueue.splice(0, 1)[0];

	// Mark as busy so we don't try to do more work
	listBusy = true;

	// Do the work!
	vsce.listFiles(next.opts).then((fileNames) => {
		next.resolve(fileNames);
	}).catch((e) => {
		next.reject(e);
	}).finally(() => {
		// When work is complete, mark no longer busy and move to the next
		// element in the queue, if any
		listBusy = false;
		processListQueue();
	});
}

// This Gulp task is used to copy binaries verbatim from built-in extensions to
// the output folder. VS Code's built-in extensions are webpacked, and weback
// doesn't support copying binaries in any useful way (even with
// CopyWebpackPlugin, binaries are UTF corrupted and lose executable
// permissions), so we need to do it in a separate task.
export async function copyExtensionBinaries(outputRoot: string) {
	return new Promise<void>((resolve) => {
		// Collect all the Positron extension metadata for binaries that need to
		// be copied.  The Positron extension metadata lives in the
		// `positron.json` file in the extension's root directory.
		const binaryMetadata = (
			(glob.sync('extensions/*/positron.json') as string[])
				.filter(metadataPath => {
					// Don't copy binaries for excluded extensions.
					const extension = path.basename(path.dirname(metadataPath));
					return excludedExtensions.indexOf(extension) === -1;
				})
				.map(metadataPath => {
					// Read the metadata file.
					const metadata = JSON.parse(fs.readFileSync(metadataPath).toString('utf8'));

					// Resolve the paths to the binaries.
					if (metadata.binaries) {
						return metadata.binaries.reduce((result: any[], bin: any) => {
							// Filter out binaries that aren't for this platform.
							if (bin.platforms && !bin.platforms.includes(process.platform)) {
								return result;
							}

							result.push({
								...bin,
								base: path.basename(path.dirname(metadataPath)),
							});

							return result;
						}, []);
					}
					return null;
				})
		).flat();

		fancyLog(`Copying ${binaryMetadata.length} binary sets for built-in Positron extensions`);

		// Copy each set of binaries from the source to the destination. The
		// destination keeps the source's file mode, including the executable bit.
		merge(
			...binaryMetadata.map((bin: any) => {
				const srcLoc = path.resolve('extensions', bin.base, bin.from);
				const destLoc = path.resolve(outputRoot, bin.base, bin.to);
				return gulp.src(srcLoc).pipe(
					gulp.dest(destLoc)
				);
			})
		).on('end', () => resolve());
	});
}
// --- End PWB: from Positron ---
