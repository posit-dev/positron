/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import cp from 'child_process';
import { Readable } from 'stream';
import { through, merge, mapStream } from './lib/streams.ts';
import fs from 'fs';
import { filter } from './lib/gulp/facade.ts';
import pall from 'p-all';
import path from 'path';
import VinylFile from 'vinyl';
import vfs from 'vinyl-fs';
import { all, copyrightFilter, indentationFilter, lintFilter, stylelintFilter, tsFormattingFilter, unicodeFilter } from './filters.ts';
import { Formatter } from './lib/formatter.ts';
import { oxlint } from './oxlint.ts';
import gulpstylelint from './stylelint.ts';

// --- Start Positron ---
import 'colors';
import detectDotOnlyHook from './detect-dot-only-hook.ts';
// --- End Positron ---

const copyrightHeaderLines = [
	'/*---------------------------------------------------------------------------------------------',
	' *  Copyright (c) Microsoft Corporation. All rights reserved.',
	' *  Licensed under the MIT License. See License.txt in the project root for license information.',
	' *--------------------------------------------------------------------------------------------*/',
];

interface VinylFileWithLines extends VinylFile {
	__lines: string[];
}

// --- Start Positron ---
const positCopyrightHeaderLines = [
	/\/\*---------------------------------------------------------------------------------------------\s*/g,
	/ \*  Copyright \([cC]{1}\)\s?(20\d{2})?(-20\d{2})? Posit Software, PBC\.( All rights reserved\.)?\s*/g,
	/ \*  Licensed under the Elastic License 2\.0\. See LICENSE\.txt for license information\.\s*/g,
	/ \*--------------------------------------------------------------------------------------------\*\/\s*/g,
];
const positCopyrightHeaderLinesHash = [
	/# ---------------------------------------------------------------------------------------------\s*/g,
	/# Copyright \([cC]{1}\)\s?(20\d{2})?(-20\d{2})? Posit Software, PBC\.( All rights reserved\.)?\s*/g,
	/# Licensed under the Elastic License 2\.0\. See LICENSE\.txt for license information\.\s*/g,
	/# ---------------------------------------------------------------------------------------------\s*/g,
];
// --- End Positron ---

/**
 * Checks that engines.vscode in extensions/copilot/package.json matches ^{version} from the root package.json.
 * Returns an error message if mismatched, or undefined if OK.
 */
export function checkCopilotEnginesVersion(repoRoot: string): string | undefined {
	// --- Start Positron ---
	// Positron removed extensions/copilot, so there is nothing to check.
	if (!fs.existsSync(path.join(repoRoot, 'extensions/copilot/package.json'))) {
		return undefined;
	}
	// --- End Positron ---
	const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
	const copilotPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'extensions/copilot/package.json'), 'utf8'));
	const expected = `^${rootPkg.version}`;
	const actual = copilotPkg?.engines?.vscode;
	if (actual !== expected) {
		return `engines.vscode in 'extensions/copilot/package.json' must be "${expected}" (the version from the root package.json), but found "${actual ?? '<missing>'}"`;
	}
	return undefined;
}

/**
 * Checks that every tracked .js/.cjs/.mjs file in the repo is listed in
 * `.eslint-allowed-javascript-files`. This complements the
 * `local/code-no-new-javascript-files` lint rule by also covering files
 * that are excluded via `.eslint-ignore`.
 *
 * Returns an error message if there are unknown JS files, or undefined if OK.
 */
export function checkNoNewJavaScriptFiles(repoRoot: string): string | undefined {
	const allowlistPath = path.join(repoRoot, '.eslint-allowed-javascript-files');
	const allowed = new Set(
		fs.readFileSync(allowlistPath, 'utf8')
			.split(/\r\n|\n/)
			.map(line => line.trim())
			.filter(line => line && !line.startsWith('#'))
	);

	// `git ls-files` lists tracked files relative to repo root using forward slashes.
	const out = cp.execSync('git ls-files "*.js" "*.cjs" "*.mjs"', {
		cwd: repoRoot,
		encoding: 'utf8',
		maxBuffer: 10 * 1024 * 1024,
	});
	const tracked = out.split(/\r?\n/).filter(line => !!line);

	const unknown = tracked.filter(file => !allowed.has(file));
	if (unknown.length > 0) {
		return [
			'New JavaScript files are not allowed. Use TypeScript (.ts) instead.',
			'If a file genuinely must be JavaScript, add it to .eslint-allowed-javascript-files',
			'(this requires CODEOWNERS review). Offending files:',
			...unknown.map(f => `  ${f}`),
		].join('\n');
	}
	return undefined;
}

// --- Start Positron ---
/**
 * Checks that no dependency listed in `.removed-upstream-dependencies` has
 * reappeared in the root package.json. Upstream VS Code still declares these,
 * so every upstream merge tries to restore them, and a restored entry is easy
 * to miss in a merge diff.
 *
 * Returns an error message if any have reappeared, or undefined if OK.
 */
export function checkNoReintroducedDependencies(repoRoot: string): string | undefined {
	const listPath = path.join(repoRoot, '.removed-upstream-dependencies');
	const removed = fs.readFileSync(listPath, 'utf8')
		.split(/\r\n|\n/)
		.map(line => line.trim())
		.filter(line => line && !line.startsWith('#'));

	const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
	const reintroduced = removed.filter(
		name => pkg.dependencies?.[name] !== undefined || pkg.devDependencies?.[name] !== undefined
	);

	if (reintroduced.length > 0) {
		return [
			'The root package.json declares dependencies that Positron deliberately removed.',
			'These are almost always restored by an upstream merge; keep Positron\'s removal',
			'when resolving the package.json conflict. To reintroduce one on purpose, delete',
			'its line from .removed-upstream-dependencies in the same commit. Offending',
			'dependencies:',
			...reintroduced.map(name => `  ${name}`),
		].join('\n');
	}
	return undefined;
}
// --- End Positron ---

/**
 * Main hygiene function that runs checks on files
 */
export function hygiene(some: NodeJS.ReadableStream | string[] | undefined, runOxlint = true): NodeJS.ReadWriteStream {
	const started = Date.now();
	const requestedPaths = Array.isArray(some) ? some : undefined;
	const scope = requestedPaths ? `${requestedPaths.length} requested path${requestedPaths.length === 1 ? '' : 's'}` : some ? 'provided file stream' : 'full repository';
	console.log(`Starting hygiene (${scope})...`);
	let errorCount = 0;

	// --- Start PWB: This fork's product.json intentionally points extensionsGallery at open-vsx.org, so the upstream check for an accidentally-embedded gallery config doesn't apply ---
	const productJson = through(function (file: VinylFile) {
		this.emit('data', file);
	});
	// --- End PWB ---

	const unicode = through(function (file: VinylFileWithLines) {
		const lines = file.contents!.toString('utf8').split(/\r\n|\r|\n/);
		file.__lines = lines;
		const allowInComments = lines.some(line => /allow-any-unicode-comment-file/.test(line));
		let skipNext = false;
		lines.forEach((line, i) => {
			if (/allow-any-unicode-next-line/.test(line)) {
				skipNext = true;
				return;
			}
			if (skipNext) {
				skipNext = false;
				return;
			}
			// If unicode is allowed in comments, trim the comment from the line
			if (allowInComments) {
				if (line.match(/\s+(\*)/)) { // Naive multi-line comment check
					line = '';
				} else {
					const index = line.indexOf('//');
					line = index === -1 ? line : line.substring(0, index);
				}
			}
			// Please do not add symbols that resemble ASCII letters!
			// eslint-disable-next-line no-misleading-character-class
			const m = /([^\t\n\r\x20-\x7E⊃⊇✔︎✓🎯🧪✍️⚠️🛑🔴🚗🚙🚕🎉✨❗⇧⌥⌘×÷¦⋯…↑↓￫→←↔⟷—·•●◆▼⟪⟫┌└├⏎↩√φ]+)/g.exec(line);
			if (m) {
				console.error(
					file.relative + `(${i + 1},${m.index + 1}): Unexpected unicode character: "${m[0]}" (charCode: ${m[0].charCodeAt(0)}). To suppress, use // allow-any-unicode-next-line`
				);
				errorCount++;
			}
		});

		this.emit('data', file);
	});

	const indentation = through(function (file: VinylFileWithLines) {
		const lines = file.__lines || file.contents!.toString('utf8').split(/\r\n|\r|\n/);
		file.__lines = lines;

		// --- Start Positron ---
		// Vitest's `toMatchInlineSnapshot()` emits multi-line snapshot content via
		// @vitest/pretty-format, which is architecturally space-indented (2 spaces,
		// not configurable). That produces tab-indented outer code with 2-space
		// inner snapshot lines, which trips the tabs-only rule below. Skip the
		// indentation check for .vitest.{ts,tsx} files only -- every other check
		// (copyright, formatting, unicode, eslint) still runs on these files.
		if (/\.vitest\.tsx?$/.test(file.relative)) {
			this.emit('data', file);
			return;
		}
		// --- End Positron ---

		lines.forEach((line, i) => {
			if (/^\s*$/.test(line)) {
				// empty or whitespace lines are OK
			} else if (/^[\t]*[^\s]/.test(line)) {
				// good indent
			} else if (/^[\t]* \*/.test(line)) {
				// block comment using an extra space
			} else {
				// --- Start Positron ---
				console.error(
					file.relative + '(' + (i + 1) + ',1): ' + 'Bad whitespace indentation'.magenta
				);
				// --- End Positron ---
				errorCount++;
			}
		});

		this.emit('data', file);
	});


	const copyrights = through(function (file: VinylFileWithLines) {
		const lines = file.__lines;

		// --- Start Positron ---
		// Accept the upstream Microsoft header or a Posit copyright header (block or hash
		// comment). Skip a leading shebang and/or `/* eslint-disable header/header */` line
		// (some wholly-Posit files carry one) before matching.
		let headerOffset = 0;
		if (lines[headerOffset]?.startsWith('#!')) {
			headerOffset++;
		}
		if (lines[headerOffset] === '/* eslint-disable header/header */') {
			headerOffset++;
		}
		const headerLines = headerOffset > 0 ? lines.slice(headerOffset) : lines;

		const matchHeaderLines = (expected: readonly string[]) => expected.every((line, i) => headerLines[i] === line);
		const regexMatchHeaderLines = (expected: readonly RegExp[]) => expected.every((re, i) => !!headerLines[i]?.match(re));

		if (!(matchHeaderLines(copyrightHeaderLines) ||
			regexMatchHeaderLines(positCopyrightHeaderLines) ||
			regexMatchHeaderLines(positCopyrightHeaderLinesHash))) {
			console.error(file.relative + ': ' + 'Missing or bad copyright statement'.magenta);
			// --- End Positron ---
			errorCount++;
		}

		this.emit('data', file);
	});

	// --- Start Positron ---
	const testDataFiles = filter(['**/*', '!**/*.csv', '!**/*.parquet'], { restore: true });
	// --- End Positron ---

	// Started for the first file that the formatting check covers.
	let formatter: Promise<Formatter> | undefined;
	const formatting = mapStream(function (file: VinylFile, cb) {
		formatter ??= Formatter.start();
		formatter
			.then(f => f.verifyFormatting(file.path, file.contents!.toString('utf8')))
			.then(formatted => {
				if (!formatted) {
					// --- Start Positron ---
					console.error(
						file.relative + ': ' +
						`File not formatted. Run the 'Format Document' command to fix it`.magenta
					);
					// --- End Positron ---
					errorCount++;
				}
				cb(undefined, file);
			}, err => cb(err));
	});

	let input: NodeJS.ReadableStream;
	if (Array.isArray(some) || typeof some === 'string' || !some) {
		const options = { base: '.', follow: true, allowEmpty: true };
		if (some) {
			input = vfs.src(some, options).pipe(filter(Array.from(all))); // split this up to not unnecessarily filter all a second time
		} else {
			input = vfs.src(Array.from(all), options);
		}
	} else {
		input = some;
	}

	const productJsonFilter = filter('product.json', { restore: true });
	const snapshotFilter = filter(['**', '!**/*.snap', '!**/*.snap.actual']);
	const yarnLockFilter = filter(['**', '!**/yarn.lock']);
	const unicodeFilterStream = filter(Array.from(unicodeFilter), { restore: true });
	const checkedFiles = new Set<string>();
	const trackCheckedFile = () => through(function (file: VinylFile) {
		checkedFiles.add(file.relative);
		this.emit('data', file);
	});

	const result = input
		.pipe(filter((f) => Boolean(f.stat && !f.stat.isDirectory())))
		.pipe(snapshotFilter)
		// --- Start Positron ---
		.pipe(testDataFiles)
		// --- End Positron ---
		.pipe(yarnLockFilter)
		.pipe(productJsonFilter)
		.pipe(process.env['BUILD_SOURCEVERSION'] ? through() : trackCheckedFile().pipe(productJson))
		.pipe(productJsonFilter.restore)
		.pipe(unicodeFilterStream)
		.pipe(trackCheckedFile())
		.pipe(unicode)
		.pipe(unicodeFilterStream.restore)
		.pipe(filter(Array.from(indentationFilter)))
		.pipe(trackCheckedFile())
		.pipe(indentation)
		.pipe(filter(Array.from(copyrightFilter)))
		.pipe(trackCheckedFile())
		.pipe(copyrights);

	const streams: NodeJS.ReadWriteStream[] = [
		result.pipe(filter(Array.from(tsFormattingFilter))).pipe(trackCheckedFile()).pipe(formatting)
	];

	if (runOxlint) {
		// oxlint lints files on disk, so it runs once on all of their paths
		const lintPaths: string[] = [];
		streams.push(
			result
				.pipe(filter(Array.from(lintFilter)))
				.pipe(trackCheckedFile())
				.pipe(through(function (file: VinylFile) {
					lintPaths.push(file.relative.replace(/\\/g, '/'));
					this.emit('data', file);
				}, async function () {
					try {
						if (lintPaths.length) {
							errorCount += await oxlint(lintPaths);
						}
						this.emit('end');
					} catch (error) {
						this.emit('error', error);
					}
				}))
		);
		// --- Start Positron ---
		streams.push(
			detectDotOnlyHook(((message, isError) => {
				if (isError) {
					console.error(message);
					errorCount++;
				} else {
					console.warn(message);
				}
			}) as (message: string, isError: boolean) => void)
		);
		// --- End Positron ---
	}

	streams.push(
		result.pipe(filter(Array.from(stylelintFilter))).pipe(trackCheckedFile()).pipe(gulpstylelint(((message: string, isError: boolean) => {
			if (isError) {
				console.error(message);
				errorCount++;
			} else {
				console.warn(message);
			}
		}), false, false))
	);

	let count = 0;
	return merge(...streams).pipe(
		through(
			function (data: unknown) {
				count++;
				if (process.env['TRAVIS'] && count % 10 === 0) {
					process.stdout.write('.');
				}
				this.emit('data', data);

				// --- Start Positron ---
				if (errorCount > 0) {
					this.emit('error', `Hygiene failed with ${errorCount} errors`.red);
				}
				// --- End Positron ---
			},
			async function () {
				await formatter?.then(f => f.dispose(), () => undefined);
				process.stdout.write('\n');
				console.log(`Hygiene checked ${checkedFiles.size} file${checkedFiles.size === 1 ? '' : 's'} in ${Date.now() - started}ms.`);
				if (requestedPaths && checkedFiles.size === 0) {
					this.emit('error', `No hygiene-eligible files matched the requested paths: ${requestedPaths.join(', ')}`);
				} else if (errorCount > 0) {
					this.emit(
						'error',
						'Hygiene failed with ' +
						errorCount +
						` errors. Check 'build / gulpfile.hygiene.js'.`
					);
				} else {
					this.emit('end');
				}
			}
		)
	);
}

function createGitIndexVinyls(paths: string[]): Promise<VinylFile[]> {
	const repositoryPath = process.cwd();

	const fns = paths.map((relativePath) => () =>
		new Promise<VinylFile | null>((c, e) => {
			const fullPath = path.join(repositoryPath, relativePath);

			fs.stat(fullPath, (err, stat) => {
				if (err && err.code === 'ENOENT') {
					// ignore deletions
					return c(null);
				} else if (err) {
					return e(err);
				}

				cp.exec(
					process.platform === 'win32' ? `git show :${relativePath}` : `git show ':${relativePath}'`,
					{ maxBuffer: Math.max(stat.size * 2, 1024 * 1024), encoding: 'buffer' },
					(err, out) => {
						if (err) {
							return e(err);
						}

						c(new VinylFile({
							path: fullPath,
							base: repositoryPath,
							contents: out,
							stat: stat,
						}));
					}
				);
			});
		})
	);

	return pall(fns, { concurrency: 4 }).then((r) => r.filter((p): p is VinylFile => !!p));
}

// this allows us to run hygiene as a git pre-commit hook
if (import.meta.main) {
	process.on('unhandledRejection', (reason: unknown, p: Promise<any>) => {
		console.log('Unhandled Rejection at: Promise', p, 'reason:', reason);
		process.exit(1);
	});

	if (process.argv.length > 2) {
		hygiene(process.argv.slice(2)).on('error', (err: Error) => {
			console.error();
			console.error(err);
			process.exit(1);
		});
	} else {
		cp.exec(
			// --- Start Positron ---
			'git diff --cached --name-only --ignore-submodules',
			// --- End Positron ---
			{ maxBuffer: 2000 * 1024 },
			(err, out) => {
				if (err) {
					console.error();
					console.error(err);
					process.exit(1);
				}

				const some = out.split(/\r?\n/).filter((l) => !!l);

				// --- Start Positron ---
				// Check if any assistant-eval test cases changed and regenerate catalog
				const evalTestCasePattern = /^test\/e2e\/tests\/assistant-eval\/(?!_)[^/]+\/[^/]+\.ts$/;
				const hasEvalChanges = some.some(f => evalTestCasePattern.test(f) && !f.includes('.test.'));
				if (hasEvalChanges) {
					console.log('Regenerating assistant-eval catalog...');
					try {
						cp.execSync('npx tsx test/e2e/tests/assistant-eval/_helpers/generate-catalog.ts', {
							stdio: 'inherit',
							timeout: 30000
						});
						// Stage the catalog if it changed
						cp.execSync('git add test/e2e/tests/assistant-eval/README.md', { stdio: 'pipe' });
					} catch (e) {
						console.warn('Failed to regenerate eval catalog:', e);
					}
				}
				// --- End Positron ---

				if (some.length > 0) {
					// Check copilot engines.vscode version if relevant files are staged
					if (some.some(f => f === 'package.json' || f.startsWith('extensions/copilot/'))) {
						const copilotError = checkCopilotEnginesVersion(process.cwd());
						if (copilotError) {
							console.error(copilotError);
							process.exit(1);
						}
					}

					// Check that no deliberately removed dependency has come back
					if (some.some(f => f === 'package.json' || f === '.removed-upstream-dependencies')) {
						const removedDepsError = checkNoReintroducedDependencies(process.cwd());
						if (removedDepsError) {
							console.error(removedDepsError);
							process.exit(1);
						}
					}

					// Check that no new .js/.cjs/.mjs files are being added outside of the allowlist
					if (some.some(f => /\.(js|cjs|mjs)$/.test(f) || f === '.eslint-allowed-javascript-files')) {
						const jsAllowlistError = checkNoNewJavaScriptFiles(process.cwd());
						if (jsAllowlistError) {
							console.error(jsAllowlistError);
							process.exit(1);
						}
					}

					console.log(`Reading ${some.length} git index version${some.length === 1 ? '' : 's'}...`);

					// oxlint lints the files on disk rather than their staged versions
					const unstaged = new Set(cp.execSync('git diff --name-only', { encoding: 'utf8', maxBuffer: 2000 * 1024 }).split(/\r?\n/));
					const partiallyStaged = some.filter(file => unstaged.has(file) && /\.[cm]?[jt]sx?$/.test(file));
					if (partiallyStaged.length > 0) {
						console.warn(`oxlint checks the unstaged changes of these files too: ${partiallyStaged.join(', ')}`);
					}

					createGitIndexVinyls(some)
						.then(
							(vinyls) => {
								return new Promise<void>((c, e) =>
									hygiene(Readable.from(vinyls).pipe(filter(Array.from(all))))
										.on('end', () => c())
										.on('error', e)
								);
							}
						)
						.catch((err: Error) => {
							console.error();
							console.error(err);
							process.exit(1);
						});
				} else {
					console.error('No staged files found. Pass file paths to check unstaged files.');
					process.exit(1);
				}
			}
		);
	}
}
