/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Prints, as one JSON line, whether the dispatcher reruns a failed
// positron-builds explore run once (retryDecision). Reads the files
// read-builds-run.sh wrote to the directory given as the only argument, and
// ELAPSED_MINUTES and MAX_ELAPSED_MINUTES from the environment.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { retryDecision } from './lib.mjs';

const dir = process.argv[2];
const read = (name, fallback) => {
	try {
		return JSON.parse(readFileSync(join(dir, name), 'utf8'));
	} catch {
		return fallback;
	}
};

console.log(JSON.stringify(retryDecision({
	conclusion: read('run.json', {})?.conclusion ?? '',
	jobs: read('jobs.json', []),
	annotations: read('annotations.json', {}),
	elapsedMinutes: Number(process.env.ELAPSED_MINUTES),
	maxElapsedMinutes: Number(process.env.MAX_ELAPSED_MINUTES),
})));
