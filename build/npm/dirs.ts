/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync } from 'fs';
import path from 'path';

/**
 * Complete list of directories where npm should be executed to install node modules
 */
// --- Start Positron ---
// change to let to allow modification below
export let dirs = [
	// --- End Positron ---
	'',
	'build',
	'build/rspack',
	'build/vite',
	'extensions',
	// --- Start Positron ---
	// The ai-lib packages are npm workspace members of the root package.json
	// (file: deps), so the root install manages their node_modules. Running npm
	// in those dirs would walk up to the ai-lib workspace root and reify a
	// second, conflicting tree at ai-lib/node_modules (see #15065).
	'extensions/authentication',
	'extensions/next-edit-suggestions',
	'extensions/open-remote-ssh',
	'extensions/positron-code-cells',
	'extensions/positron-connections',
	'extensions/positron-dev-containers',
	'extensions/positron-duckdb',
	'extensions/positron-environment',
	'extensions/positron-data-explorer-protocol',
	'extensions/positron-data-explorer-formatting',
	'extensions/positron-data-explorer-window',
	'extensions/positron-data-explorer-duckdb',
	'extensions/positron-data-driver-databricks',
	'extensions/positron-data-driver-duckdb',
	'extensions/positron-data-driver-odbc',
	'extensions/positron-data-driver-pins',
	'extensions/positron-data-driver-postgresql',
	'extensions/positron-data-driver-redshift',
	'extensions/positron-data-driver-snowflake',
	'extensions/positron-data-driver-sqlite',
	'extensions/positron-environment-modules',
	'extensions/positron-file-transfer',
	'extensions/positron-ipywidgets',
	'extensions/positron-javascript',
	'extensions/positron-notebooks',
	'extensions/positron-notebook-export',
	'extensions/positron-pdf-server',
	'extensions/positron-r',
	'extensions/positron-reticulate',
	'extensions/positron-run-app',
	'extensions/positron-runtime-debugger',
	'extensions/positron-supervisor',
	'extensions/positron-python',
	'extensions/positron-proxy',
	'extensions/positron-viewer',
	'extensions/positron-zed',
	// --- End Positron ---
	'extensions/configuration-editing',
	'extensions/copilot',
	'extensions/css-language-features',
	'extensions/css-language-features/server',
	'extensions/debug-auto-launch',
	'extensions/debug-server-ready',
	'extensions/emmet',
	'extensions/extension-editing',
	'extensions/git',
	'extensions/git-base',
	'extensions/github',
	'extensions/github-authentication',
	'extensions/grunt',
	'extensions/gulp',
	'extensions/html-language-features',
	'extensions/html-language-features/server',
	'extensions/ipynb',
	'extensions/jake',
	'extensions/json-language-features',
	'extensions/json-language-features/server',
	'extensions/markdown-language-features',
	'extensions/markdown-math',
	'extensions/media-preview',
	'extensions/merge-conflict',
	'extensions/mermaid-markdown-features',
	'extensions/microsoft-authentication',
	'extensions/notebook-renderers',
	'extensions/npm',
	'extensions/php-language-features',
	'extensions/references-view',
	'extensions/search-result',
	'extensions/simple-browser',
	'extensions/tunnel-forwarding',
	'extensions/terminal-suggest',
	'extensions/typescript-language-features',
	'extensions/vscode-api-tests',
	'extensions/vscode-colorize-tests',
	'extensions/vscode-colorize-perf-tests',
	'extensions/vscode-test-resolver',
	'remote',
	'remote/web',
	// --- Start Positron ---
	// Note: 'remote/reh-web' must be declared AFTER 'build' for the postinstall script to work.
	'remote/reh-web',
	'test/integration/browser',
	'test/monaco',
	'test/mcp', // TODO 1.104.0 do we remove this?
	// We've removed these test folders
	// 'test/automation',
	// 'test/smoke',

	// no need to compile e2e tests during release builds
	// 'test/e2e',
	// --- End Positron ---
	'.vscode/extensions/vscode-selfhost-import-aid',
	'.vscode/extensions/vscode-selfhost-test-provider',
	'.vscode/extensions/vscode-extras',
	'.vscode/extensions/vscode-pr-pinger',
];

// --- Start Positron ---
// Add the open-remote-wsl extension on Windows
if (process.platform === 'win32') {
	dirs.push('extensions/open-remote-wsl');
}
// --- End Positron ---

if (existsSync(`${import.meta.dirname}/../../.build/distro/npm`)) {
	dirs.push('.build/distro/npm');
	dirs.push('.build/distro/npm/remote');
	dirs.push('.build/distro/npm/remote/web');
}

// --- Start Positron ---
// CI Cache optimization: Support filtered installation based on change frequency
// This enables split caching strategy where volatile extensions (that change frequently)
// can be cached separately from stable extensions (that change rarely).
//
// DEPENDENCY ISOLATION:
// Each extension has its own package.json and node_modules/ directory.
// Volatile and stable extensions have zero shared dependencies (except parent-level
// devDependencies like esbuild). This means:
//   - Caching volatile separately does NOT affect stable extensions
//   - npm ci in one extension cannot corrupt another
//   - Cache invalidation is fully independent
//
// Volatile extensions: Change frequently (71% of extension commits over 6 months)
// THIS IS THE SINGLE SOURCE OF TRUTH for volatile extension list
export const volatileExtensions = [
	'extensions/positron-python',
	'extensions/positron-r'
];

// Usage: Set POSITRON_EXTENSIONS_FILTER=volatile|stable|core to install subset
//   - volatile: Install only frequently-changed extensions (python, assistant, r)
//   - stable: Install all other extensions
//   - core: Install only the root, build/, and its rspack/vite subfolders (used by the @claude workflow).
//     The subfolders are kept to match the npm-core cache; they add ~3s on a cache miss.
//   - unset/empty: Install all extensions (default behavior)
const POSITRON_EXTENSIONS_FILTER = process.env.POSITRON_EXTENSIONS_FILTER;

if (POSITRON_EXTENSIONS_FILTER) {

	if (POSITRON_EXTENSIONS_FILTER === 'volatile') {
		// allow-any-unicode-next-line
		console.log('🔥 Installing volatile extensions only (python, assistant, r)');
		// Keep base dirs + volatile extensions
		//
		// OPTIMIZATION: Skip reinstalling extensions/node_modules if it already exists
		//
		// This branch only executes when the stable extensions cache had an EXACT key match
		// (cache-hit = 'true' in GitHub Actions). An exact match guarantees that:
		//   1. extensions/package.json hasn't changed (it's part of the cache key hash)
		//   2. extensions/node_modules is valid for the current extensions/package.json
		//   3. Safe to skip reinstalling to avoid wasteful delete/recreate cycle
		//
		// SAFETY: Partial cache hits via restore-keys return cache-hit = 'false', which
		// sets POSITRON_EXTENSIONS_FILTER = '' (empty), causing full reinstall of all
		// directories including extensions/. No stale dependencies can occur.
		const extensionsNodeModulesPath = path.join(import.meta.dirname, '../../extensions/node_modules');
		const extensionsNodeModulesExists = existsSync(extensionsNodeModulesPath);

		if (extensionsNodeModulesExists) {
			console.log('  → Skipping extensions/ directory (node_modules already exists)');
			const baseDirs = dirs.filter(d => !d.startsWith('extensions/') && d !== 'extensions');
			dirs = [...baseDirs, ...volatileExtensions];
		} else {
			const baseDirs = dirs.filter(d => !d.startsWith('extensions/') || d === 'extensions');
			dirs = [...baseDirs, ...volatileExtensions];
		}
	} else if (POSITRON_EXTENSIONS_FILTER === 'stable') {
		// allow-any-unicode-next-line
		console.log('🧊 Installing stable extensions only (all except python, assistant, r)');
		// Keep base dirs + parent 'extensions' + stable extensions
		const allExtensions = dirs.filter(d => d.startsWith('extensions/') && d !== 'extensions');
		const stableExtensions = allExtensions.filter(d => !volatileExtensions.includes(d));
		const baseDirs = dirs.filter(d => !d.startsWith('extensions/') || d === 'extensions');
		dirs = [...baseDirs, ...stableExtensions];
	} else if (POSITRON_EXTENSIONS_FILTER === 'core') {
		console.log('Installing core dependencies only (root, build/, build/rspack, build/vite)');
		dirs = dirs.filter(d => d === '' || d === 'build' || d.startsWith('build/'));
	}
}

// Set POSITRON_SKIP_CORE_INSTALL=1 when the npm-core cache was an exact hit, so only the
// extensions are installed. The core dirs' node_modules are in that cache, except
// build/rspack and build/vite, which nothing on the extensions install needs.
// build/npm/gyp is installed by preinstall, which still runs in this mode.
export const skipCoreInstall = process.env.POSITRON_SKIP_CORE_INSTALL === '1';
if (skipCoreInstall) {
	// .vscode/extensions are in the stable cache, so the volatile filter doesn't need them either.
	const keepVscodeExtensions = POSITRON_EXTENSIONS_FILTER !== 'volatile';
	dirs = dirs.filter(d => d === 'extensions' || d.startsWith('extensions/') || (keepVscodeExtensions && d.startsWith('.vscode/extensions/')));
}
// --- End Positron ---
