/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Checks a restored npm-extensions-stable cache: each stable install dir's node_modules must
// match its package-lock.json, and each file that install scripts write outside node_modules
// (listed in .github/cache-scripts/stable-install-outputs.txt) must exist.
// Exits non-zero on any problem; the caller decides whether that is a warning or a fallback.

import fs from 'fs';
import path from 'path';
import { compareLock } from './compare-lock.ts';

const OUTPUTS_FILE = path.join(import.meta.dirname, '../../.github/cache-scripts/stable-install-outputs.txt');

const PLATFORMS = ['darwin', 'linux', 'win32'];

// A line may start with a platform prefix ("darwin: path") to check that path on that platform only.
// An unknown prefix throws, so a typo can't turn a check off without anyone noticing.
function readOutputsList(file: string): string[] {
	const outputs: string[] = [];
	for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) {
			continue;
		}
		const match = /^(\w+):\s*(.+)$/.exec(line);
		if (!match) {
			outputs.push(line);
		} else if (!PLATFORMS.includes(match[1])) {
			throw new Error(`unknown platform prefix in ${path.basename(file)}: ${line}`);
		} else if (match[1] === process.platform) {
			outputs.push(match[2]);
		}
	}
	return outputs;
}

function stableInstallDirs(dirs: string[], volatile: string[]): string[] {
	return dirs.filter(d =>
		d === 'extensions' ||
		(d.startsWith('extensions/') && !volatile.includes(d)) ||
		d.startsWith('.vscode/extensions/'));
}

function verifyStable(installDirs: string[], outputs: string[]): string[] {
	const problems: string[] = [];
	for (const dir of installDirs) {
		problems.push(...compareLock(dir));
	}
	for (const p of outputs) {
		// A node_modules folder that an install script creates (with its own lock) is checked like an install dir.
		if (path.basename(p) === 'node_modules' && fs.existsSync(path.join(path.dirname(p), 'package-lock.json'))) {
			problems.push(...compareLock(path.dirname(p)));
		} else if (!fs.existsSync(p)) {
			problems.push(`${p} is missing`);
		} else if (fs.statSync(p).isDirectory() && fs.readdirSync(p).length === 0) {
			problems.push(`${p} is empty`);
		}
	}
	return problems;
}

let problems: string[];
let dirCount = 0;
try {
	// dirs.ts filters its list while these are set; clear them to get the full install list.
	delete process.env.POSITRON_SKIP_CORE_INSTALL;
	delete process.env.POSITRON_EXTENSIONS_FILTER;
	const { dirs, volatileExtensions } = await import('./dirs.ts');
	const installDirs = stableInstallDirs(dirs, volatileExtensions);
	dirCount = installDirs.length;
	const outputs = readOutputsList(OUTPUTS_FILE);
	if (installDirs.length === 0 || outputs.length === 0) {
		problems = [`nothing to check (${installDirs.length} install dirs, ${outputs.length} outputs)`];
	} else {
		problems = verifyStable(installDirs, outputs);
	}
} catch (err) {
	problems = [`check failed: ${err}`];
}
if (problems.length > 0) {
	console.log(`Stable cache check found ${problems.length} problem(s):`);
	for (const p of problems.slice(0, 50)) {
		console.log(`  ${p}`);
	}
	process.exit(1);
}
console.log(`Stable cache check passed (${dirCount} install dirs and the outputs in stable-install-outputs.txt).`);
