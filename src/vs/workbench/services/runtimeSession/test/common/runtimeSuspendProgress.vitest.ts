/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IRuntimeRestoreProgress, RuntimeState } from '../../../languageRuntime/common/languageRuntimeService.js';
import { describeSuspendProgress } from '../../common/runtimeSuspendProgress.js';

const MB = 1024 ** 2;

function restore(state: IRuntimeRestoreProgress['state'], loaded: number, total: number): IRuntimeRestoreProgress {
	return { state, total_bytes: total, loaded_bytes: loaded, total_objects: 3, loaded_objects: 1, failed_objects: 0 };
}

describe('describeSuspendProgress', () => {
	it('shows objects saved while suspending', () => {
		expect(describeSuspendProgress(RuntimeState.Suspending, false, { objects_done: 10, objects_total: 40, bytes_done: 120 * MB }, undefined))
			.toEqual({ label: 'Suspending (10/40 objects, 120MB)', fraction: 0.25 });
	});

	it('shows the session stopping once every object is saved', () => {
		expect(describeSuspendProgress(RuntimeState.Suspending, false, { objects_done: 40, objects_total: 40 }, undefined))
			.toEqual({ label: 'Stopping session...', fraction: 1 });
	});

	it('shows an empty bar before the first suspend progress', () => {
		expect(describeSuspendProgress(RuntimeState.Suspending, false, undefined, undefined))
			.toEqual({ label: 'Suspending...', fraction: 0 });
	});

	it('shows bytes loaded while restoring, after the session is ready', () => {
		expect(describeSuspendProgress(RuntimeState.Idle, false, undefined, restore('loading', 30 * MB, 300 * MB)))
			.toEqual({ label: 'Resuming (30/300MB)', fraction: 0.1 });
	});

	it('shows an empty bar while resuming before restore progress', () => {
		expect(describeSuspendProgress(RuntimeState.Starting, true, undefined, undefined))
			.toEqual({ label: 'Resuming...', fraction: 0 });
	});

	it('shows nothing once the restore ends or for an ordinary session', () => {
		expect(describeSuspendProgress(RuntimeState.Idle, false, undefined, restore('complete', 300 * MB, 300 * MB))).toBeUndefined();
		expect(describeSuspendProgress(RuntimeState.Busy, false, { objects_done: 1, objects_total: 2 }, undefined)).toBeUndefined();
	});
});
