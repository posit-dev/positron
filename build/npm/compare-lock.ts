/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Shared by verify-core-cache.ts and verify-stable-cache.ts.

import fs from 'fs';
import path from 'path';

interface LockEntry {
	version?: string;
	resolved?: string;
	link?: boolean;
	optional?: boolean;
	devOptional?: boolean;
}

interface Lockfile {
	packages?: Record<string, LockEntry>;
}

function readLock(file: string): Lockfile {
	return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Compares a dir's package-lock.json with the hidden lockfile npm wrote into node_modules
 * at install time. Returns the problems found, or an empty list.
 */
export function compareLock(dir: string): string[] {
	const wanted = readLock(path.join(dir, 'package-lock.json')).packages ?? {};
	const hiddenFile = path.join(dir, 'node_modules', '.package-lock.json');
	if (!fs.existsSync(hiddenFile)) {
		// npm writes no node_modules for a package with no dependencies.
		const hasDeps = Object.keys(wanted).some(key => key !== '');
		return hasDeps ? [`${hiddenFile} is missing`] : [];
	}
	const installed = readLock(hiddenFile).packages ?? {};
	const problems: string[] = [];
	for (const [key, entry] of Object.entries(wanted)) {
		if (key === '') {
			continue;
		}
		const got = installed[key];
		if (!got) {
			// npm leaves out optional packages for other platforms.
			if (!entry.optional && !entry.devOptional) {
				problems.push(`${dir}: ${key} is not installed`);
			}
		} else if (got.version !== entry.version || (entry.link && got.resolved !== entry.resolved)) {
			problems.push(`${dir}: ${key} is ${got.version ?? got.resolved}, lock wants ${entry.version ?? entry.resolved}`);
		}
	}
	for (const key of Object.keys(installed)) {
		if (!Object.hasOwn(wanted, key)) {
			problems.push(`${dir}: ${key} is installed but not in the lock file`);
		}
	}
	return problems;
}
