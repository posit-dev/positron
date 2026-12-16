/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { appendFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * The Python versions that have only base installs on this machine, as an
 * interpreter rescan showed. Each test file runs in its own worker, so the
 * record is a file that the workers of one run share: only the first worker
 * pays for the rescan (#17656).
 */
export class BasePythonVersions {
	// The workers of one run have the same parent, so a later run starts empty.
	constructor(private readonly file = join(tmpdir(), `positron-e2e-base-python-${process.ppid}.txt`)) { }

	has(version: string): boolean {
		try {
			return readFileSync(this.file, 'utf8').split('\n').includes(version);
		} catch {
			return false;
		}
	}

	add(version: string): void {
		try {
			appendFileSync(this.file, `${version}\n`);
		} catch {
			// Without the record, the next worker does its own rescan.
		}
	}
}
