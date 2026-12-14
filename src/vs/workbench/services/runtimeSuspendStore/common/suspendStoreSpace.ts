/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IRuntimeSuspendStoreInfo } from './runtimeSuspendStoreService.js';

/** Formats a size with at most one decimal, and none from 10 up: "5 GB", "2.5 GB", "12 MB". */
export function formatSize(bytes: number): string {
	return ByteSize.formatSize(bytes).replace(/\d+(\.\d+)?/, n => {
		const value = Number(n);
		return String(Number(value.toFixed(value >= 10 ? 0 : 1)));
	});
}

/**
 * How much more the store can hold, and what limits it: its own limit, the
 * free space on its disk, or the user's disk quota.
 */
export interface ISuspendStoreSpace {
	readonly bytes: number;
	readonly limit: 'cache' | 'disk' | 'quota';
}

/**
 * How much more the store can hold: the lesser of what is left of its limit
 * and of its disk. Undefined when neither is limited or known.
 */
export function suspendStoreSpace(info: IRuntimeSuspendStoreInfo): ISuspendStoreSpace | undefined {
	const cache: ISuspendStoreSpace | undefined = info.maxBytes > 0 ?
		{ bytes: Math.max(0, info.maxBytes - info.usedBytes), limit: 'cache' } : undefined;
	const disk: ISuspendStoreSpace | undefined = info.freeDiskBytes !== undefined ?
		{ bytes: info.freeDiskBytes, limit: info.diskQuota ? 'quota' : 'disk' } : undefined;
	if (!cache || !disk) {
		return cache ?? disk;
	}
	return disk.bytes < cache.bytes ? disk : cache;
}

/** Describes the space left and where it is: "3 GB free on /dev/sda1". */
export function describeSuspendStoreSpace(info: IRuntimeSuspendStoreInfo, space: ISuspendStoreSpace): string {
	const size = formatSize(space.bytes);
	const source = info.diskSource ?? localize('positron.suspendStore.disk', "the disk");
	switch (space.limit) {
		case 'cache':
			return localize('positron.suspendStore.cacheLeft', "{0} left in the suspend cache ({1} limit)", size, formatSize(info.maxBytes));
		case 'disk':
			return localize('positron.suspendStore.diskFree', "{0} free on {1}", size, source);
		case 'quota':
			return localize('positron.suspendStore.quotaLeft', "{0} left in your disk quota on {1}", size, source);
	}
}

/**
 * The space that saving `estimateBytes` takes from `space`. The supervisor
 * keeps a margin of 5% on the disk.
 */
export function suspendBytesNeeded(estimateBytes: number, space: ISuspendStoreSpace): number {
	return space.limit === 'cache' ? estimateBytes : Math.ceil(estimateBytes * 1.05);
}
