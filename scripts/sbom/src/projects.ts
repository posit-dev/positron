/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, readdirSync } from 'fs';
import { resolve as resolvePath } from 'path';
import { Project } from './types';
import { getRepoRoot } from './utils';

/**
 * Projects that are not extensions. Paths are relative to the repository root.
 *
 * Note: extensions/positron-r/ark is a git submodule and must be initialized
 * before SBOM generation.
 */
const CORE_PROJECTS: Project[] = [
	{ name: 'Positron Core', path: '.', type: 'npm' },
	{ name: 'Positron Server', path: './remote', type: 'npm' },
	{ name: 'Positron Web', path: './remote/web', type: 'npm' },
	{ name: 'Positron Server Web', path: './remote/reh-web', type: 'npm' },
	{ name: 'Extensions (shared)', path: './extensions', type: 'npm' },
	{ name: 'Positron CLI', path: './cli', type: 'rust' },
	{ name: 'Ark (R Kernel)', path: './extensions/positron-r/ark/crates/ark', type: 'rust' }
];

// Extensions that no release has: the test-only entries of excludedExtensions
// in build/lib/extensions.ts. The other entries there are in a release by a
// different route (the build bundles or packages them), so they are scanned.
const NOT_SHIPPED_EXTENSIONS = new Set([
	'vscode-api-tests',
	'vscode-colorize-tests',
	'vscode-colorize-perf-tests',
	'vscode-test-resolver',
	'positron-zed',
	'positron-javascript'
]);

// Folders inside an extension that have a lock file but are not part of the build.
const NOT_SHIPPED_SUBFOLDERS = new Set([
	'node_modules',
	'chat-lib',
	'pythonExtensionApi'
]);

function hasLock(repoRelativePath: string): boolean {
	return existsSync(resolvePath(getRepoRoot(), repoRelativePath, 'package-lock.json'));
}

function subfolders(repoRelativePath: string): string[] {
	return readdirSync(resolvePath(getRepoRoot(), repoRelativePath), { withFileTypes: true })
		.filter(entry => entry.isDirectory())
		.map(entry => entry.name)
		.sort();
}

/**
 * Each extension folder that has a package-lock.json, and each folder one level
 * below it that has one (for example a language server or a renderer).
 */
function getExtensionProjects(): Project[] {
	const projects: Project[] = [];
	for (const extension of subfolders('extensions')) {
		if (extension === 'node_modules' || NOT_SHIPPED_EXTENSIONS.has(extension)) {
			continue;
		}
		const extensionPath = `./extensions/${extension}`;
		if (hasLock(extensionPath)) {
			projects.push({ name: `Extension: ${extension}`, path: extensionPath, type: 'npm' });
		}
		for (const subfolder of subfolders(extensionPath)) {
			if (!NOT_SHIPPED_SUBFOLDERS.has(subfolder) && hasLock(`${extensionPath}/${subfolder}`)) {
				projects.push({ name: `Extension: ${extension}/${subfolder}`, path: `${extensionPath}/${subfolder}`, type: 'npm' });
			}
		}
	}
	return projects;
}

/**
 * List of projects in the repository to include in the SBOM.
 */
export function getProjects(): Project[] {
	return [...CORE_PROJECTS, ...getExtensionProjects()];
}
