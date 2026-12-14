/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IRuntimeSuspendStoreInfo } from '../../common/runtimeSuspendStoreService.js';
import { describeSuspendStoreSpace, suspendBytesNeeded, suspendStoreSpace } from '../../common/suspendStoreSpace.js';

const GB = 1024 ** 3;

describe('suspendStoreSpace', () => {
	const text = (info: IRuntimeSuspendStoreInfo) => {
		const space = suspendStoreSpace(info);
		return space && describeSuspendStoreSpace(info, space);
	};

	it('is what is left of the cache when the disk has more room', () => {
		expect(text({ usedBytes: 1 * GB, maxBytes: 5 * GB, freeDiskBytes: 100 * GB, diskSource: '/dev/sda1' }))
			.toBe('4GB left in the suspend cache (5GB limit)');
	});

	it('is the free disk space when it is less than what is left of the cache', () => {
		expect(text({ usedBytes: 1 * GB, maxBytes: 5 * GB, freeDiskBytes: 3 * GB, diskSource: '/dev/sda1' }))
			.toBe('3GB free on /dev/sda1');
	});

	it('names the quota when the quota limits it', () => {
		expect(text({ usedBytes: 0, maxBytes: 5 * GB, freeDiskBytes: 1 * GB, diskSource: '/dev/sda1', diskQuota: true }))
			.toBe('1GB left in your disk quota on /dev/sda1');
	});

	it('is the free disk space when the cache has no limit', () => {
		expect(text({ usedBytes: 1 * GB, maxBytes: 0, freeDiskBytes: 30 * GB, diskSource: '/dev/sda1' }))
			.toBe('30GB free on /dev/sda1');
	});

	it('is unlimited when the cache has no limit and the disk space is unknown', () => {
		expect(suspendStoreSpace({ usedBytes: 1 * GB, maxBytes: 0 })).toBeUndefined();
	});

	it('is what is left of the cache when the disk space is unknown', () => {
		expect(suspendStoreSpace({ usedBytes: 1 * GB, maxBytes: 5 * GB })).toEqual({ bytes: 4 * GB, limit: 'cache' });
	});

	it('needs a 5% margin on the disk, but not in the cache', () => {
		expect([
			suspendBytesNeeded(1000, { bytes: 0, limit: 'cache' }),
			suspendBytesNeeded(1000, { bytes: 0, limit: 'disk' }),
		]).toEqual([1000, 1050]);
	});
});
