/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Repairs the pnpm links in node_modules folders restored from the CI cache on Windows.
//
// pnpm links each package folder with a relative directory symlink. When tar unpacks a
// link before the folder it points to, it creates a file symlink, which Windows will not
// open as a folder ("Access is denied"), so the package can't be loaded. This recreates
// each such link as a directory symlink. If any link can't be fixed, it removes the
// restored node_modules folders so the install starts clean.
//
// Usage: node .github/cache-scripts/repair-pnpm-links.ts [node_modules folder ...]
// With no arguments it checks the node_modules folder of every install root and member
// in build/npm/dirs.ts. Writes ok=true to $GITHUB_OUTPUT when every link opens,
// and ok=false when the install has to run.

import * as fs from 'fs';
import * as path from 'path';
import { dirs } from '../../build/npm/dirs.ts';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

const roots = process.argv.length > 2
	? process.argv.slice(2).map(p => path.resolve(p))
	: dirs.map(d => path.join(repoRoot, d, 'node_modules'));

const counts = { links: 0, repaired: 0, missing: 0, broken: 0 };
const problems: string[] = [];

function report(kind: 'missing' | 'broken', message: string): void {
	counts[kind]++;
	problems.push(message);
}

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
	let target = '';
	try {
		target = fs.readlinkSync(link);
		let targetIsFolder: boolean;
		try {
			targetIsFolder = fs.statSync(path.resolve(path.dirname(link), target)).isDirectory();
		} catch {
			// The cache that holds the target missed (e.g. an extension cache hit, a core miss).
			report('missing', `No target: ${link} -> ${target}`);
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
			report('broken', `Still broken after repair: ${link} -> ${target}`);
		}
	} catch (error) {
		report('broken', `Repair failed: ${link} -> ${target}: ${error}`);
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
	try {
		if (fs.existsSync(root)) {
			checkFolder(root);
		}
	} catch (error) {
		report('broken', `Could not check ${root}: ${error}`);
	}
}

const ok = counts.missing === 0 && counts.broken === 0;
console.log(`Checked ${counts.links} links: repaired ${counts.repaired}, no target ${counts.missing}, broken ${counts.broken}.`);
for (const problem of problems.slice(0, 20)) {
	console.log(problem);
}
if (problems.length > 20) {
	console.log(`...and ${problems.length - 20} more.`);
}

// pnpm install doesn't replace links that exist, and may not relink a package it considers
// installed, so remove the restored node_modules folders and let the install start clean.
// Files the caches hold outside node_modules (e.g. extension binaries) stay.
if (!ok) {
	for (const root of roots) {
		fs.rmSync(root, { recursive: true, force: true });
	}
	console.log(`Removed ${roots.length} node_modules folders so the install starts clean.`);
}
if (process.env.GITHUB_OUTPUT) {
	fs.appendFileSync(process.env.GITHUB_OUTPUT, `ok=${ok}\n`);
}
