/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retryRead, statusState } from './github.ts';
import type { LaneOutput } from './render.ts';

test('statusState maps lane outputs to the four status states', () => {
	const out = (status: LaneOutput['status'], conclusion?: LaneOutput['conclusion']): LaneOutput => ({ status, conclusion, title: 't', summary: 's' });
	assert.deepStrictEqual([
		out('in_progress'), out('completed', 'success'), out('completed', 'failure'),
		out('completed', 'cancelled'), out('completed', 'timed_out'), out('completed', 'neutral'),
	].map(statusState), ['pending', 'success', 'failure', 'error', 'error', 'error']);
});

test('retryRead sends a failed read again, and gives the last error when each read fails', async () => {
	let calls = 0;
	const failTwice = async () => {
		if (++calls < 3) {
			throw new Error('GitHub API GET failed with status 502');
		}
		return 'jobs';
	};
	assert.strictEqual(await retryRead(failTwice, [0, 0]), 'jobs');
	assert.strictEqual(calls, 3);
	await assert.rejects(retryRead(async () => { throw new Error(`read ${++calls}`); }, [0, 0]), /read 6/);
});
