/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { Plugin } from 'esbuild';
import { run } from '../esbuild-extension-common.mts';

const srcDir = path.join(import.meta.dirname, 'src');
const outDir = path.join(import.meta.dirname, 'dist', 'client');

/**
 * Bundles tas-client as CommonJS. Its package.json says `"type": "module"`, but the file is a UMD
 * wrapper that assigns `module.exports`. As an ES module, that assignment replaces the exports of
 * the whole bundle, and the extension loses `activate`. esbuild only reads the package.json of
 * files in its default namespace, so in this one it detects the format from the code.
 */
const tasClientPlugin: Plugin = {
	name: 'tas-client-commonjs',
	setup(build) {
		build.onResolve({ filter: /^tas-client$/ }, args => ({
			path: createRequire(args.importer).resolve(args.path),
			namespace: 'tas-client-commonjs',
		}));
		build.onLoad({ filter: /.*/, namespace: 'tas-client-commonjs' }, async args => ({
			contents: await fs.readFile(args.path, 'utf8'),
			loader: 'js',
		}));
	},
};

run({
	platform: 'node',
	entryPoints: {
		'extension': path.join(srcDir, 'client', 'extension.ts'),
	},
	srcDir,
	outdir: outDir,
	additionalOptions: {
		// esbuild hoists imports, so extension.ts's own `require('reflect-metadata')` runs after the
		// decorators that need it.
		inject: ['reflect-metadata'],
		plugins: [tasClientPlugin],
		logOverride: {
			'import-is-undefined': 'error',
			// Another package with tas-client's problem would also remove `activate` from the bundle.
			// esbuild hides this message for node_modules unless it is an error.
			'commonjs-variable-in-esm': 'error',
		},
		external: [
			'vscode',
			'positron',
			// Optional dependencies of Application Insights, which handles their absence.
			'applicationinsights-native-metrics',
			'@opentelemetry/tracing',
			'@opentelemetry/instrumentation',
			'@azure/opentelemetry-instrumentation-azure-sdk',
			'@azure/functions-core',
		],
	},
}, process.argv);
