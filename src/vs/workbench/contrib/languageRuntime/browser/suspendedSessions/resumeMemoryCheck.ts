/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { computeLowMemoryStatus, IPositronMemoryUsageService, LOW_MEMORY_MB_SETTING, LOW_MEMORY_PERCENT_SETTING, LowMemoryUnit } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { formatSize } from '../../../../services/runtimeSuspendStore/common/suspendStoreSpace.js';

/** The services the resume memory check uses. */
export interface IResumeMemoryServices {
	readonly dialogService: IDialogService;
	readonly memoryUsageService: IPositronMemoryUsageService;
	readonly preferencesService: IPreferencesService;
	readonly suspendStoreService: IRuntimeSuspendStoreService;
}

/**
 * Asks before resuming a session that would leave the system low on memory,
 * or that may not fit in the memory available. Resolves true to resume.
 *
 * @param services The services to use.
 * @param sessionId The ID of the suspended session.
 * @param name The name of the session.
 */
export async function confirmResumeMemory(services: IResumeMemoryServices, sessionId: string, name: string): Promise<boolean> {
	const { dialogService, memoryUsageService, preferencesService, suspendStoreService } = services;
	const snapshot = memoryUsageService.currentSnapshot;
	if (!snapshot) {
		return true;
	}
	const records = await suspendStoreService.listSuspendedSessions();
	const needed = records.find(record => record.sessionId === sessionId)?.memoryBytes;
	if (!needed) {
		return true;
	}

	const free = snapshot.freeSystemMemory;
	if (needed > free) {
		const { confirmed } = await dialogService.confirm({
			type: 'warning',
			message: localize('positron.suspend.resumeMayNotFit',
				"{0} may not fit in the memory available (have {1}, need {2}). Do you want to try to resume it anyway?",
				name, formatSize(free), formatSize(needed)),
			primaryButton: localize('positron.suspend.resumeConfirm', "&&Resume"),
		});
		return confirmed;
	}

	const low = computeLowMemoryStatus(free - needed, snapshot.totalSystemMemory, memoryUsageService.lowMemoryThresholds);
	if (!low) {
		return true;
	}
	const percent = low.unit === LowMemoryUnit.Percent;
	const { result } = await dialogService.prompt<boolean>({
		type: 'warning',
		message: percent ?
			localize('positron.suspend.resumeLowMemoryPercent', "After resuming {0}, less than {1}% memory will remain. Proceed?", name, low.threshold) :
			localize('positron.suspend.resumeLowMemoryMb', "After resuming {0}, less than {1}MB memory will remain. Proceed?", name, low.threshold),
		buttons: [
			{ label: localize('positron.suspend.resumeConfirm', "&&Resume"), run: () => true },
			{
				label: localize('positron.suspend.configureThreshold', "&&Configure Threshold"),
				run: () => {
					preferencesService.openSettings({ query: `@id:${percent ? LOW_MEMORY_PERCENT_SETTING : LOW_MEMORY_MB_SETTING}` });
					return false;
				},
			},
		],
		cancelButton: true,
	});
	return result === true;
}
