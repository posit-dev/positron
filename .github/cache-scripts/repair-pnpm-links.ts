/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Repairs the pnpm links in node_modules folders restored from the CI cache on Windows.
//
// pnpm links each package folder with a relative directory symlink. When tar unpacks a
// link before the folder it points to, it creates a file symlink, which Windows will not
// open as a folder ("Access is denied"), so the package can't be loaded. This recreates
// each such link as a directory symlink, and removes links whose target was not restored.
//
// Usage: node .github/cache-scripts/repair-pnpm-links.ts [node_modules folder ...]
// With no arguments it checks the node_modules folder of every install root and member
// in build/npm/dirs.ts. Writes ok=true to $GITHUB_OUTPUT when every link opens,
// and ok=false when the install has to run to put links back.

import * as fs from 'fs';
import * as path from 'path';
import { dirs } from '../../build/npm/dirs.ts';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

const roots = process.argv.length > 2
	? process.argv.slice(2).map(p => path.resolve(p))
	: dirs.map(d => path.join(repoRoot, d, 'node_modules'));

const counts = { links: 0, repaired: 0, removed: 0, broken: 0 };

function opensAsFolder(link: string): boolean {
	try {
		fs.readdirSync(link);
		return true;
	} catch {
		return false;
	}
}

function checkLink(link: string): void {
	counts.links++;
	const target = fs.readlinkSync(link);
	let targetIsFolder: boolean;
	try {
		targetIsFolder = fs.statSync(path.resolve(path.dirname(link), target)).isDirectory();
	} catch {
		// The cache that holds the target missed (an extension cache hit, a core miss).
		// tar made a file link, which pnpm install won't replace, so remove it for the
		// install to recreate.
		fs.unlinkSync(link);
		counts.removed++;
		return;
	}
	if (!targetIsFolder || opensAsFolder(link)) {
		return;
	}
	fs.unlinkSync(link);
	fs.symlinkSync(target, link, 'dir');
	if (opensAsFolder(link)) {
		counts.repaired++;
	} else {
		console.log(`Link is still broken after repair, removing it: ${link} -> ${target}`);
		fs.unlinkSync(link);
		counts.broken++;
	}
}

// Checks the links of a node_modules folder: its packages and @scope/packages.
function checkFolder(folder: string): void {
	for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
		const entryPath = path.join(folder, entry.name);
		if (entry.isSymbolicLink()) {
			checkLink(entryPath);
		} else if (entry.isDirectory() && entry.name.startsWith('@')) {
			checkFolder(entryPath);
		} else if (entry.isDirectory() && entry.name === '.pnpm') {
			checkStore(entryPath);
		}
	}
}

// Checks pnpm's virtual store: .pnpm/node_modules and each .pnpm/<package>/node_modules.
function checkStore(store: string): void {
	for (const entry of fs.readdirSync(store, { withFileTypes: true })) {
		if (!entry.isDirectory()) {
			continue;
		}
		const folder = entry.name === 'node_modules'
			? path.join(store, entry.name)
			: path.join(store, entry.name, 'node_modules');
		if (fs.existsSync(folder)) {
			checkFolder(folder);
		}
	}
}

for (const root of roots) {
	if (fs.existsSync(root)) {
		checkFolder(root);
	}
}

const ok = counts.broken === 0 && counts.removed === 0;
console.log(`Checked ${counts.links} links: repaired ${counts.repaired}, removed ${counts.removed} with no target, still broken ${counts.broken}.`);
if (process.env.GITHUB_OUTPUT) {
	fs.appendFileSync(process.env.GITHUB_OUTPUT, `ok=${ok}\n`);
}
