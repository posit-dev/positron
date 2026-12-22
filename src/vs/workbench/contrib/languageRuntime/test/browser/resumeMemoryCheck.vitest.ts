/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IMemoryUsageSnapshot, IPositronMemoryUsageService } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { confirmResumeMemory } from '../../browser/suspendedSessions/resumeMemoryCheck.js';

const MB = 1024 ** 2;

describe('confirmResumeMemory', () => {
	function setup(neededMB: number, promptResult?: boolean) {
		const services = {
			dialogService: stubInterface<IDialogService>({
				confirm: vi.fn(async () => ({ confirmed: false })),
				prompt: vi.fn(async () => ({ result: promptResult })),
			}),
			memoryUsageService: stubInterface<IPositronMemoryUsageService>({
				// 1000MB total, 200MB free.
				currentSnapshot: stubInterface<IMemoryUsageSnapshot>({ totalSystemMemory: 1000 * MB, freeSystemMemory: 200 * MB }),
				lowMemoryThresholds: { percent: 10, megabytes: 0 },
			}),
			preferencesService: stubInterface<IPreferencesService>({}),
			suspendStoreService: stubInterface<IRuntimeSuspendStoreService>({
				listSuspendedSessions: async () => [stubInterface<IRuntimeSuspendedSessionInfo>({ sessionId: 's', memoryBytes: neededMB * MB })],
			}),
		};
		return services;
	}

	it('resumes without asking when enough memory remains', async () => {
		const services = setup(50);
		expect(await confirmResumeMemory(services, 's', 'R')).toBe(true);
		expect(services.dialogService.prompt).not.toHaveBeenCalled();
		expect(services.dialogService.confirm).not.toHaveBeenCalled();
	});

	it('asks when resuming would leave memory below the threshold', async () => {
		const services = setup(150, true);
		expect(await confirmResumeMemory(services, 's', 'R')).toBe(true);
		expect(vi.mocked(services.dialogService.prompt).mock.calls[0][0].message)
			.toBe('After resuming R, less than 10% memory will remain. Proceed?');
	});

	it('asks when the session may not fit, and stops on cancel', async () => {
		const services = setup(300);
		expect(await confirmResumeMemory(services, 's', 'R')).toBe(false);
		expect(vi.mocked(services.dialogService.confirm).mock.calls[0][0].message)
			.toBe('R may not fit in the memory available (have 200MB, need 300MB). Do you want to try to resume it anyway?');
	});
});
