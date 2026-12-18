/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IRuntimeRestoreProgress, IRuntimeSuspendProgress, RuntimeState } from '../../languageRuntime/common/languageRuntimeService.js';

/**
 * Formats a size, or a loaded size and a total in the total's unit, e.g.
 * "409MB" or "200/409MB".
 */
export function formatBytes(total: number, loaded?: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	const exponent = Math.min(Math.floor(Math.log(Math.max(total, 1)) / Math.log(ByteSize.KB)), units.length - 1);
	const format = (bytes: number) => {
		const value = bytes / ByteSize.KB ** exponent;
		return String(Number(value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)));
	};
	const amount = loaded === undefined ? format(total) : `${format(loaded)}/${format(total)}`;
	return `${amount}${units[exponent]}`;
}

/**
 * Whether a resumed session's saved state is still loading.
 */
export function isRestoring(progress: IRuntimeRestoreProgress | undefined): progress is IRuntimeRestoreProgress {
	return progress?.state === 'preparing' || progress?.state === 'loading';
}

/**
 * The progress of a suspend or resume, as a label and the fraction done.
 */
export interface ISuspendProgressDisplay {
	readonly label: string;
	readonly fraction: number;
}

/**
 * Describes the progress of a session's suspend or resume, or returns
 * undefined when it is doing neither.
 *
 * @param state The session's runtime state.
 * @param resuming Whether the session left the Suspended state to start.
 */
export function describeSuspendProgress(
	state: RuntimeState | undefined,
	resuming: boolean,
	suspend: IRuntimeSuspendProgress | undefined,
	restore: IRuntimeRestoreProgress | undefined,
): ISuspendProgressDisplay | undefined {
	if (state === RuntimeState.Suspending) {
		if (!suspend?.objects_total) {
			return { label: localize('positron.suspendProgress.suspending', "Suspending..."), fraction: 0 };
		}
		const done = suspend.objects_done ?? 0;
		if (done >= suspend.objects_total) {
			// The objects are saved; the kernel finishes writing and then exits.
			return { label: localize('positron.suspendProgress.stopping', "Stopping session..."), fraction: 1 };
		}
		return {
			label: localize('positron.suspendProgress.suspendingObjects', "Suspending ({0}/{1} objects, {2})",
				done, suspend.objects_total, formatBytes(suspend.bytes_done ?? 0)),
			fraction: done / suspend.objects_total,
		};
	}
	if (isRestoring(restore) && restore.total_bytes > 0) {
		return {
			label: localize('positron.suspendProgress.resumingBytes', "Resuming ({0})", formatBytes(restore.total_bytes, restore.loaded_bytes)),
			fraction: restore.loaded_bytes / restore.total_bytes,
		};
	}
	if (resuming || isRestoring(restore)) {
		return { label: localize('positron.suspendProgress.resuming', "Resuming..."), fraction: 0 };
	}
	return undefined;
}
