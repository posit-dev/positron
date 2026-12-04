/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// preinstall.ts installs build/ and leaves this marker; postinstall.ts reads and removes it,
// so build/ is installed once per `npm install` instead of twice.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const buildDir = path.join(import.meta.dirname, '..');
const markerFile = path.join(buildDir, 'node_modules', '.installed-by-preinstall');

function buildLockHash(): string {
	return crypto.createHash('sha256').update(fs.readFileSync(path.join(buildDir, 'package-lock.json'))).digest('hex');
}

export function clearBuildInstallMarker(): void {
	fs.rmSync(markerFile, { force: true });
}

export function writeBuildInstallMarker(): void {
	fs.writeFileSync(markerFile, buildLockHash());
}

/** True when preinstall installed build/ from the current lock file. Removes the marker either way. */
export function consumeBuildInstallMarker(): boolean {
	if (!fs.existsSync(markerFile)) {
		return false;
	}
	const hash = fs.readFileSync(markerFile, 'utf8');
	clearBuildInstallMarker();
	return hash === buildLockHash();
}
