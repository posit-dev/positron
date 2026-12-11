/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Increase max listeners for event emitters
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 100;

import duplexer from 'duplexer';
import { through, merge } from './lib/streams.ts';
import fancyLog from 'fancy-log';
import * as fs from 'fs';
import glob from 'glob';
import { gulp, filter, plumber, sourcemaps } from './lib/gulp/facade.ts';
import * as path from 'path';
import * as nodeUtil from 'util';
import * as ext from './lib/extensions.ts';
import { getVersion } from './lib/getVersion.ts';
import { createReporter } from './lib/reporter.ts';
import * as task from './lib/gulp/task.ts';
import * as tsb from './lib/tsb/index.ts';
import { createTsgoStream, spawnTsgo } from './lib/tsgo.ts';
import { getCompilerOptionsFromTsConfig } from './lib/tsconfigUtils.ts';
import * as util from './lib/util.ts';
import watcher from './lib/watch/index.ts';
import { BuildLifecycle } from './lib/buildEvents.ts';

const root = path.dirname(import.meta.dirname);
const commit = getVersion(root);

// Tracks active extension compilations to emit aggregate
// "Starting compilation" / "Finished compilation" messages
// that the problem matcher in tasks.json relies on.
const extensionCompilation = new BuildLifecycle(
	() => fancyLog('Starting compilation'),
	() => fancyLog('Finished compilation'),
);

// To save 250ms for each gulp startup, we are caching the result here
// const compilations = glob.sync('**/tsconfig.json', {
// 	cwd: extensionsPath,
// 	ignore: ['**/out/**', '**/node_modules/**']
// });
const compilations = [
	// --- Start Positron ---
	// Shared, generated Data Explorer protocol types consumed by the data driver extensions.
	// Compiled here so the data driver extensions can resolve its out/ (.js + .d.ts).
	'extensions/positron-data-explorer-protocol/tsconfig.json',
	// Shared Data Explorer value formatting consumed by the data driver extensions. Depends on the
	// protocol package above; compiled before its consumers.
	'extensions/positron-data-explorer-formatting/tsconfig.json',
	// Shared Data Explorer result window consumed by the server data driver extensions. Depends on the
	// protocol package above; compiled before its consumers.
	'extensions/positron-data-explorer-window/tsconfig.json',
	// Shared DuckDB-backed Data Explorer backend consumed by the DuckDB (and later pins) data
	// driver extensions. Depends on the two packages above; compiled before its consumers.
	'extensions/positron-data-explorer-duckdb/tsconfig.json',
	'extensions/authentication/tsconfig.json',
	'extensions/open-remote-ssh/tsconfig.json',
	'extensions/next-edit-suggestions/tsconfig.json',
	'extensions/positron-claude-code/tsconfig.json',
	'extensions/positron-code-cells/tsconfig.json',
	'extensions/positron-connections/tsconfig.json',
	'extensions/positron-copilot-completions/tsconfig.json',
	'extensions/positron-dev-containers/tsconfig.json',
	'extensions/positron-duckdb/tsconfig.json',
	'extensions/positron-environment/tsconfig.json',
	'extensions/positron-data-driver-databricks/tsconfig.json',
	'extensions/positron-data-driver-duckdb/tsconfig.json',
	'extensions/positron-data-driver-odbc/tsconfig.json',
	'extensions/positron-data-driver-pins/tsconfig.json',
	'extensions/positron-data-driver-postgresql/tsconfig.json',
	'extensions/positron-data-driver-redshift/tsconfig.json',
	'extensions/positron-data-driver-snowflake/tsconfig.json',
	'extensions/positron-data-driver-sqlite/tsconfig.json',
	'extensions/positron-environment-modules/tsconfig.json',
	'extensions/positron-file-transfer/tsconfig.json',
	'extensions/positron-ipywidgets/renderer/tsconfig.json',
	'extensions/positron-javascript/tsconfig.json',
	'extensions/positron-notebooks/tsconfig.json',
	'extensions/positron-notebook-export/tsconfig.json',
	'extensions/positron-pdf-server/tsconfig.json',
	'extensions/positron-proxy/tsconfig.json',
	'extensions/positron-python/tsconfig.json',
	'extensions/positron-r/tsconfig.json',
	'extensions/positron-reticulate/tsconfig.json',
	'extensions/positron-run-app/tsconfig.json',
	'extensions/positron-runtime-debugger/tsconfig.json',
	'extensions/positron-skills/tsconfig.json',
	'extensions/positron-sql/tsconfig.json',
	'extensions/positron-supervisor/tsconfig.json',
	'extensions/positron-viewer/tsconfig.json',
	'extensions/positron-zed/tsconfig.json',
	// --- End Positron ---
	'extensions/configuration-editing/tsconfig.json',
	'extensions/css-language-features/client/tsconfig.json',
	'extensions/css-language-features/server/tsconfig.json',
	'extensions/debug-auto-launch/tsconfig.json',
	'extensions/debug-server-ready/tsconfig.json',
	'extensions/emmet/tsconfig.json',
	'extensions/extension-editing/tsconfig.json',
	'extensions/git/tsconfig.json',
	'extensions/git-base/tsconfig.json',
	'extensions/github/tsconfig.json',
	'extensions/github-authentication/tsconfig.json',
	'extensions/grunt/tsconfig.json',
	'extensions/gulp/tsconfig.json',
	'extensions/html-language-features/client/tsconfig.json',
	'extensions/html-language-features/server/tsconfig.json',
	'extensions/ipynb/tsconfig.json',
	'extensions/jake/tsconfig.json',
	'extensions/json-language-features/client/tsconfig.json',
	'extensions/json-language-features/server/tsconfig.json',
	'extensions/markdown-language-features/tsconfig.json',
	'extensions/markdown-math/tsconfig.json',
	'extensions/merge-conflict/tsconfig.json',
	'extensions/mermaid-markdown-features/tsconfig.json',
	'extensions/terminal-suggest/tsconfig.json',
	'extensions/microsoft-authentication/tsconfig.json',
	'extensions/notebook-renderers/tsconfig.json',
	'extensions/npm/tsconfig.json',
	'extensions/pdf-preview/tsconfig.json',
	'extensions/php-language-features/tsconfig.json',
	'extensions/references-view/tsconfig.json',
	'extensions/search-result/tsconfig.json',
	'extensions/simple-browser/tsconfig.json',
	'extensions/tunnel-forwarding/tsconfig.json',
	'extensions/typescript-language-features/web/tsconfig.json',
	'extensions/typescript-language-features/tsconfig.json',
	'extensions/vscode-api-tests/tsconfig.json',
	'extensions/vscode-colorize-tests/tsconfig.json',
	'extensions/vscode-colorize-perf-tests/tsconfig.json',
	'extensions/vscode-test-resolver/tsconfig.json',

	'.vscode/extensions/vscode-selfhost-test-provider/tsconfig.json',
	'.vscode/extensions/vscode-selfhost-import-aid/tsconfig.json',
	'.vscode/extensions/vscode-pr-pinger/tsconfig.json',
];

// --- Start Positron ---
// Add the open-remote-wsl extension on Windows
if (process.platform === 'win32') {
	compilations.push('extensions/open-remote-wsl/tsconfig.json');
}
// --- End Positron ---

const getBaseUrl = (out: string) => `https://main.vscode-cdn.net/sourcemaps/${commit}/${out}`;

function rewriteTsgoSourceMappingUrlsIfNeeded(build: boolean, out: string, baseUrl: string): Promise<void> {
	if (!build) {
		return Promise.resolve();
	}

	return util.streamToPromise(
		gulp.src(path.join(out, '**', '*.js'), { base: out })
			.pipe(util.rewriteSourceMappingURL(baseUrl))
			.pipe(gulp.dest(out))
	);
}

export function createExtensionTasks(tsconfigFile: string, repoRoot = root) {
	const absolutePath = path.join(repoRoot, tsconfigFile);
	const relativeDirname = path.dirname(tsconfigFile.replace(/^(.*\/)?extensions\//i, ''));

	const overrideOptions: { sourceMap?: boolean; inlineSources?: boolean; base?: string } = {};
	overrideOptions.sourceMap = true;

	const name = relativeDirname.replace(/\//g, '-');

	const srcRoot = path.dirname(tsconfigFile);
	const srcBase = path.join(repoRoot, srcRoot, 'src');
	const src = path.join(srcBase, '**');
	const srcOpts = { cwd: repoRoot, base: srcBase, dot: true };

	const out = getCompilerOptionsFromTsConfig(absolutePath).outDir ?? path.join(repoRoot, srcRoot, 'out');
	const baseUrl = getBaseUrl(path.relative(repoRoot, out));

	function createPipeline(build: boolean, emitError?: boolean, transpileOnly?: boolean) {
		const reporter = createReporter('extensions');

		overrideOptions.inlineSources = Boolean(build);
		overrideOptions.base = path.dirname(absolutePath);

		const compilation = tsb.create(absolutePath, overrideOptions, { verbose: false, transpileOnly, transpileWithEsbuild: true }, err => reporter(err.toString()));

		const pipeline = function () {
			const input = through();
			// --- Start Positron ---
			// Add tsx to the TypeScript filter.
			const tsFilter = filter(['**/*.{ts,tsx,mts,cts}', '!**/lib/lib*.d.{ts,mts,cts}', '!**/node_modules/**'], { restore: true, dot: true });
			// --- End Positron ---
			const output = input
				.pipe(plumber({
					errorHandler: function (err) {
						if (err && !err.__reporter__) {
							reporter(err);
						}
					}
				}))
				.pipe(tsFilter)
				.pipe(util.loadSourcemaps())
				.pipe(compilation())
				.pipe(build ? util.stripSourceMappingURL() : through())
				.pipe(sourcemaps.write('.', {
					sourceMappingURL: !build ? undefined : f => `${baseUrl}/${f.relative}.map`,
					addComment: !!build,
					includeContent: !!build,
					// note: trailing slash is important, else the source URLs in V8's file coverage are incorrect
					sourceRoot: '../src/',
				}))
				.pipe(tsFilter.restore)
				.pipe(reporter.end(!!emitError));

			return duplexer(input, output);
		};

		// add src-stream for project files
		pipeline.tsProjectSrc = () => {
			return compilation.src(srcOpts);
		};
		return pipeline;
	}

	const tsBuildInfoFile = path.join(path.dirname(absolutePath), path.basename(absolutePath, '.json') + '.tsbuildinfo');

	const cleanTask = task.define(`clean-extension-${name}`, async () => {
		await util.rimraf(out)();
		fs.rmSync(tsBuildInfoFile, { force: true });
	});

	const transpileTask = task.define(`transpile-extension:${name}`, task.series(cleanTask, () => {
		const pipeline = createPipeline(false, true, true);
		// --- Start Positron ---
		// Add tsx to the excluded TypeScript files.
		const nonts = gulp.src(src, srcOpts).pipe(filter(['**', '!**/*.{ts,tsx,mts,cts}'], { dot: true }));
		// --- End Positron ---
		const input = merge(nonts, pipeline.tsProjectSrc());

		return input
			.pipe(pipeline())
			.pipe(gulp.dest(out));
	}));

	const compileTask = task.define(`compile-extension:${name}`, task.series(cleanTask, async () => {
		// --- Start Positron ---
		// Add tsx to the excluded TypeScript files.
		const nonts = gulp.src(src, srcOpts).pipe(filter(['**', '!**/*.{ts,tsx,mts,cts}'], { dot: true }));
		// --- End Positron ---
		const copyNonTs = util.streamToPromise(nonts.pipe(gulp.dest(out)));
		const tsgo = spawnTsgo(absolutePath, { taskName: 'extensions' }, () => rewriteTsgoSourceMappingUrlsIfNeeded(false, out, baseUrl));

		await Promise.all([copyNonTs, tsgo]);
	}));

	// --- Start Positron ---
	// The watch stream is extracted from `watchTask` so it can also run without the upstream clean
	// step. `watch-extensions` compiles a few in-repo packages up front (see `watchExtensionsImpl`
	// below); cleaning out/ in those packages' watchers would delete the .d.ts files their dependent
	// extensions are about to resolve.
	const createWatchStream = () => {
		const nonts = gulp.src(src, srcOpts).pipe(filter(['**', '!**/*.{ts,tsx,mts,cts}'], { dot: true }));

		// The Python extension's integration tests create and delete directories in a way that
		// crashes the watcher. For the positron-python task, ignore these known directories.
		// (Note that these need to be ignored at `watcher` -- `gulp.src` is not enough.)
		let ignored: string[];
		if (relativeDirname === 'positron-python') {
			ignored = [
				path.join(srcBase, 'test/1/**'),
				path.join(srcBase, 'test/should-not-exist/**'),
				path.join(srcBase, 'testMultiRootWkspc/**'),
				path.join(srcBase, 'testTestingRootWkspc/**'),
			];
		} else {
			ignored = [];
		}

		// Upstream passes the source glob relative to the repository root (srcOpts.cwd).
		const watchInput = watcher(path.relative(repoRoot, src).split(path.sep).join('/'), { ...srcOpts, ...{ ignored, readDelay: 200 } });
		const watchNonTs = watchInput.pipe(filter(['**', '!**/*.{ts,tsx,mts,cts}'], { dot: true })).pipe(gulp.dest(out));
		const tsgoStream = watchInput.pipe(util.debounce(() => {
			const onExtensionCompilationEnd = extensionCompilation.start();
			const stream = createTsgoStream(absolutePath, { taskName: 'extensions' }, () => rewriteTsgoSourceMappingUrlsIfNeeded(false, out, baseUrl));
			// Wrap in a result stream that always emits 'end' (even on
			// error) so the debounce resets to idle and can process future
			// file changes. Errors from tsgo (e.g. type errors causing a
			// non-zero exit code) are already reported by spawnTsgo's
			// runReporter, so swallowing the stream error is safe.
			const result = through();
			stream.on('end', () => {
				onExtensionCompilationEnd();
				result.emit('end');
			});
			stream.on('error', () => {
				onExtensionCompilationEnd(true);
				result.emit('end');
			});
			return result;
		}, 200));
		const watchStream = merge(nonts.pipe(gulp.dest(out)), watchNonTs, tsgoStream);

		return watchStream;
	};

	const watchTask = task.define(`watch-extension:${name}`, task.series(cleanTask, createWatchStream));
	const watchTaskNoClean = task.define(`watch-extension-no-clean:${name}`, createWatchStream);
	// --- End Positron ---

	// Tasks
	task.task(transpileTask);
	task.task(compileTask);
	task.task(watchTask);

	// --- Start Positron ---
	return { transpileTask, compileTask, watchTask, watchTaskNoClean };
	// --- End Positron ---
}

const tasks = compilations.map(tsconfigFile => createExtensionTasks(tsconfigFile));

// --- Start Positron ---
// positron-python can't be transpiled file by file with esbuild: esbuild hoists the imports in
// extension.ts above its `require('reflect-metadata')` call and doesn't emit decorator metadata,
// so the extension fails to activate. Compile it with tsgo instead.
// const transpileExtensionsTask = task.define('transpile-extensions', task.parallel(...tasks.map(t => t.transpileTask)));
const positronPythonTsconfig = 'extensions/positron-python/tsconfig.json';
const transpileExtensionsTask = task.define('transpile-extensions', task.parallel(...tasks.map((t, index) =>
	compilations[index] === positronPythonTsconfig ? t.compileTask : t.transpileTask
)));
// --- End Positron ---
task.task(transpileExtensionsTask);

// --- Start Positron ---
// Some in-repo packages are consumed by other extensions via their compiled out/ directory, so they
// must compile before their dependents. Running every compile task in parallel causes a race: the
// clean step deletes out/, and a dependent that starts compiling before its prerequisite rebuilds
// fails to resolve the import. Compile these prerequisites first, in order (the DuckDB backend itself
// imports the protocol types and the shared formatting), then the rest in parallel.
const orderedPrerequisites = [
	'extensions/positron-data-explorer-protocol/tsconfig.json',
	'extensions/positron-data-explorer-formatting/tsconfig.json',
	'extensions/positron-data-explorer-window/tsconfig.json',
	'extensions/positron-data-explorer-duckdb/tsconfig.json',
]
	.map(tsconfig => compilations.indexOf(tsconfig))
	.filter(index => index >= 0);
const prerequisiteIndexSet = new Set(orderedPrerequisites);
const compileExtensionsImpl = orderedPrerequisites.length > 0
	? task.series(
		...orderedPrerequisites.map(index => tasks[index].compileTask),
		task.parallel(...tasks.filter((_, index) => !prerequisiteIndexSet.has(index)).map(t => t.compileTask))
	)
	: task.parallel(...tasks.map(t => t.compileTask));
export const compileExtensionsTask = task.define('compile-extensions', compileExtensionsImpl);
// --- End Positron ---
task.task(compileExtensionsTask);

// --- Start Positron ---
// The same prerequisite ordering as `compile-extensions` above, adapted for watch mode. Watchers are
// long-lived, so they cannot be sequenced with each other; instead compile the prerequisites to
// completion first, then start every watcher in parallel, with the prerequisites' watchers skipping
// the clean step so they do not delete the out/ that was just produced for their dependents.
// export const watchExtensionsTask = task.define('watch-extensions', task.parallel(...tasks.map(t => t.watchTask)));
const watchExtensionsImpl = orderedPrerequisites.length > 0
	? task.series(
		...orderedPrerequisites.map(index => tasks[index].compileTask),
		task.parallel(...tasks.map((t, index) => prerequisiteIndexSet.has(index) ? t.watchTaskNoClean : t.watchTask))
	)
	: task.parallel(...tasks.map(t => t.watchTask));
export const watchExtensionsTask = task.define('watch-extensions', watchExtensionsImpl);
// --- End Positron ---
task.task(watchExtensionsTask);

//#region Extension media

export const compileExtensionMediaTask = task.define('compile-extension-media', () => ext.buildExtensionMedia(false));
task.task(compileExtensionMediaTask);

export const watchExtensionMedia = task.define('watch-extension-media', () => ext.buildExtensionMedia(true));
task.task(watchExtensionMedia);

export const compileExtensionMediaBuildTask = task.define('compile-extension-media-build', () => ext.buildExtensionMedia(false, '.build/extensions'));
task.task(compileExtensionMediaBuildTask);

//#endregion

// --- Start Positron ---

export const copyExtensionBinariesTask = task.define('copy-extension-binaries', () => ext.copyExtensionBinaries('.build/extensions'));
task.task(copyExtensionBinariesTask);

// --- End Positron ---

//#region Azure Pipelines

/**
 * Cleans the build directory for extensions
 */
export const cleanExtensionsBuildTask = task.define('clean-extensions-build', util.rimraf('.build/extensions'));

/**
 * brings in the marketplace extensions for the build
 */
const bundleMarketplaceExtensionsBuildTask = task.define('bundle-marketplace-extensions-build', () => ext.packageMarketplaceExtensionsStream(false).pipe(gulp.dest('.build')));

// --- Start Positron ---
const bundleBootstrapExtensionsBuildTask = task.define('bundle-bootstrap-extensions-build', () => ext.packageBootstrapExtensionsStream().pipe(gulp.dest('.build')));
// --- End Positron ---

/**
 * Compiles the non-native extensions for the build
 * @note this does not clean the directory ahead of it. See {@link cleanExtensionsBuildTask} for that.
 */
export const compileNonNativeExtensionsBuildTask = task.define('compile-non-native-extensions-build', task.series(
	bundleMarketplaceExtensionsBuildTask,
	// --- Start Positron ---
	bundleBootstrapExtensionsBuildTask,
	// --- End Positron ---
	task.define('bundle-non-native-extensions-build', () => ext.packageNonNativeLocalExtensionsStream(false).pipe(gulp.dest('.build')))
));
task.task(compileNonNativeExtensionsBuildTask);

/**
 * Compiles the native extensions for the build
 * @note this does not clean the directory ahead of it. See {@link cleanExtensionsBuildTask} for that.
 */
export const compileNativeExtensionsBuildTask = task.define('compile-native-extensions-build', () => ext.packageNativeLocalExtensionsStream(false).pipe(gulp.dest('.build')));
task.task(compileNativeExtensionsBuildTask);

/**
 * Compiles the built-in Copilot extension for the build, with the files that its `.vscodeignore`
 * selects (see {@link ext.packageCopilotExtensionStream}). The platform Compile jobs run it on its own (see
 * `build/azure-pipelines/copilot/builtin-steps.yml`), and the local builds with the other built-in
 * extensions.
 */
// --- Start Positron ---
// Positron does not ship the Copilot Chat extension. Keep the task name defined
// because release workflows (here and in positron-builds) call it by name, but
// emit nothing so that the extension is never packaged.
// export const compileCopilotExtensionBuildTask = task.define('compile-copilot-extension-build', task.series(
// 	util.rimraf('.build/extensions/copilot'),
// 	task.define('bundle-copilot-extension-build', () => ext.packageCopilotExtensionStream().pipe(gulp.dest('.build')))
// ));
export const compileCopilotExtensionBuildTask = task.define('compile-copilot-extension-build', async () => { });
// --- End Positron ---
task.task(compileCopilotExtensionBuildTask);

/**
 * Compiles the extensions for the build.
 * This is essentially a helper task that combines {@link cleanExtensionsBuildTask}, {@link compileNonNativeExtensionsBuildTask} and {@link compileNativeExtensionsBuildTask}
 */
export const compileAllExtensionsBuildTask = task.define('compile-extensions-build', task.series(
	cleanExtensionsBuildTask,
	bundleMarketplaceExtensionsBuildTask,
	// --- Start Positron ---
	bundleBootstrapExtensionsBuildTask,
	// --- End Positron ---
	task.define('bundle-extensions-build', () => ext.packageAllLocalExtensionsStream(false).pipe(gulp.dest('.build'))),
	// --- Start Positron ---
	copyExtensionBinariesTask
	// --- End Positron ---
));
task.task(compileAllExtensionsBuildTask);



//#endregion

export const compileWebExtensionsTask = task.define('compile-web', () => buildWebExtensions(false));
task.task(compileWebExtensionsTask);

export const watchWebExtensionsTask = task.define('watch-web', () => buildWebExtensions(true));
task.task(watchWebExtensionsTask);

async function buildWebExtensions(isWatch: boolean): Promise<void> {
	const extensionsPath = path.join(root, 'extensions');

	// Find all esbuild.browser.mts files
	const esbuildConfigLocations = await nodeUtil.promisify(glob)(
		path.join(extensionsPath, '**', 'esbuild.browser.mts'),
		{ ignore: ['**/node_modules'] }
	);

	const promises: Promise<unknown>[] = [];

	// Esbuild for extensions
	if (esbuildConfigLocations.length > 0) {
		promises.push(
			ext.esbuildExtensions('packaging web extension (esbuild)', isWatch, esbuildConfigLocations.map(script => ({ script }))),
			// Also run type check on extensions
			...esbuildConfigLocations.flatMap(script => {
				const roots = ext.getBuildRootsForExtension(path.dirname(script));
				return roots.map(root => ext.typeCheckExtension(root, true));
			})
		);
	}

	await Promise.all(promises);
}
