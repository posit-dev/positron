/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Repairs pnpm's folder links in node_modules folders restored from the CI cache on Windows,
// where tar restores some of them as file links that Windows can't open. If anything can't be
// repaired, removes the node_modules folders so the install starts clean, and writes ok=false
// to $GITHUB_OUTPUT.
//
// Usage: node .github/cache-scripts/repair-pnpm-links.ts [node_modules folder ...]
// Defaults to the node_modules folder of each folder in build/npm/dirs.ts.

import * as fs from 'fs';
import * as path from 'path';
import { dirs } from '../../build/npm/dirs.ts';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const roots = process.argv.length > 2
	? process.argv.slice(2).map(p => path.resolve(p))
	: dirs.map(d => path.join(repoRoot, d, 'node_modules'));

let links = 0;
let repaired = 0;
const problems: string[] = [];

function opensAsFolder(link: string): boolean {
	try {
		fs.readdirSync(link);
		return true;
	} catch {
		return false;
	}
}

function checkLink(link: string): void {
	links++;
	const target = fs.readlinkSync(link);
	const resolved = path.resolve(path.dirname(link), target);
	if (!fs.existsSync(resolved)) {
		problems.push(`No target: ${link} -> ${target}`);
	} else if (fs.statSync(resolved).isDirectory() && !opensAsFolder(link)) {
		fs.unlinkSync(link);
		fs.symlinkSync(target, link, 'dir');
		if (opensAsFolder(link)) {
			repaired++;
		} else {
			problems.push(`Still broken: ${link} -> ${target}`);
		}
	}
}

// Walks a node_modules folder: packages, @scope/packages, and pnpm's .pnpm/*/node_modules.
function checkFolder(folder: string): void {
	for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
		const entryPath = path.join(folder, entry.name);
		if (entry.isSymbolicLink()) {
			checkLink(entryPath);
		} else if (entry.isDirectory() && entry.name.startsWith('@')) {
			checkFolder(entryPath);
		} else if (entry.isDirectory() && entry.name === '.pnpm') {
			for (const pkg of fs.readdirSync(entryPath)) {
				const nested = pkg === 'node_modules' ? path.join(entryPath, pkg) : path.join(entryPath, pkg, 'node_modules');
				if (fs.existsSync(nested)) {
					checkFolder(nested);
				}
			}
		}
	}
}

try {
	for (const root of roots.filter(r => fs.existsSync(r))) {
		checkFolder(root);
	}
} catch (error) {
	problems.push(`Repair failed: ${error}`);
}

console.log(`Checked ${links} links, repaired ${repaired}, ${problems.length} problems.`);
problems.slice(0, 20).forEach(p => console.log(p));

// pnpm install neither replaces existing links nor relinks packages it thinks are installed.
if (problems.length > 0) {
	console.log(`::warning::Could not repair the pnpm links restored from the cache (${problems.length} problems), so the full install runs.`);
	roots.forEach(r => fs.rmSync(r, { recursive: true, force: true }));
	console.log('Removed the node_modules folders so the install starts clean.');
}
if (process.env.GITHUB_OUTPUT) {
	fs.appendFileSync(process.env.GITHUB_OUTPUT, `ok=${problems.length === 0}\n`);
}
