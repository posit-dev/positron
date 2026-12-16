/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { computeCgroupFreeMemory, parseCgroupMemoryStat } from '../../node/positronMemoryUsageUtils.js';

// memory.stat excerpt from the container in issue #17414 (cgroup v2).
const V2_MEMORY_STAT = [
	'anon 694161408',
	'file 1788030976',
	'kernel 125603840',
	'active_file 154517504',
	'inactive_file 1633513472',
	'',
].join('\n');

const V1_MEMORY_STAT = [
	'cache 1788030976',
	'inactive_file 1000',
	'total_active_file 154517504',
	'total_inactive_file 1633513472',
	'',
].join('\n');

describe('parseCgroupMemoryStat', () => {
	it('reads a cgroup v2 key', () => {
		expect(parseCgroupMemoryStat(V2_MEMORY_STAT, 'inactive_file')).toBe(1633513472);
	});

	it('matches the whole key, not a suffix', () => {
		// "inactive_file" must not match "total_inactive_file" in cgroup v1.
		expect(parseCgroupMemoryStat(V1_MEMORY_STAT, 'total_inactive_file')).toBe(1633513472);
		expect(parseCgroupMemoryStat(V1_MEMORY_STAT, 'inactive_file')).toBe(1000);
	});

	it('returns undefined for a missing key or bad value', () => {
		expect(parseCgroupMemoryStat(V2_MEMORY_STAT, 'nope')).toBeUndefined();
		expect(parseCgroupMemoryStat('inactive_file abc', 'inactive_file')).toBeUndefined();
	});
});

describe('computeCgroupFreeMemory', () => {
	it('treats inactive file cache as free (issue #17414 numbers)', () => {
		const limit = 2684354560;
		const current = 2613657600;
		const free = computeCgroupFreeMemory(limit, current, 1633513472);
		// Working set is current - inactive_file = 980144128 bytes (~37% of limit).
		expect(free).toBe(limit - (current - 1633513472));
	});

	it('falls back to usage when inactive_file is unavailable', () => {
		expect(computeCgroupFreeMemory(1000, 900, undefined)).toBe(100);
	});

	it('never reports negative free memory or negative working set', () => {
		expect(computeCgroupFreeMemory(1000, 1200, undefined)).toBe(0);
		expect(computeCgroupFreeMemory(1000, 100, 500)).toBe(1000);
	});
});
