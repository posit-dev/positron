/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IQuickInputService, IQuickPick, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimePackage } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { environmentPackageCandidates, hoistExactMatch, updatePackage } from '../../browser/positronPackagesQuickPick.js';

describe('hoistExactMatch', () => {
	const results = [
		{ name: 'dplyrutils' },
		{ name: 'dplyr' },
		{ name: 'dplyrExtra' },
	];

	it('moves an exact match to the front, preserving the order of the rest', () => {
		expect(hoistExactMatch(results, 'dplyr').map((r) => r.name)).toEqual([
			'dplyr',
			'dplyrutils',
			'dplyrExtra',
		]);
	});

	it('matches case-insensitively and ignores surrounding whitespace', () => {
		expect(hoistExactMatch(results, '  DPLYR  ').map((r) => r.name)).toEqual([
			'dplyr',
			'dplyrutils',
			'dplyrExtra',
		]);
	});

	it('returns results unchanged when there is no exact match', () => {
		expect(hoistExactMatch(results, 'plyr')).toBe(results);
	});

	it('returns results unchanged when the exact match is already first', () => {
		const alreadyFirst = [{ name: 'tibble' }, { name: 'tibbletime' }];
		expect(hoistExactMatch(alreadyFirst, 'tibble')).toBe(alreadyFirst);
	});

	it('handles an empty result set', () => {
		expect(hoistExactMatch([], 'dplyr')).toEqual([]);
	});
});

describe('environmentPackageCandidates', () => {
	const pkg = (name: string, overrides: Partial<ILanguageRuntimePackage> = {}): ILanguageRuntimePackage =>
		({ id: name, name, displayName: name, version: '1.0.0', ...overrides });

	it('offers every package except the ones only the bundle provides', () => {
		expect(environmentPackageCandidates([
			pkg('numpy'),
			pkg('tornado', { bundled: true }),
			pkg('six', { bundled: true, environmentVersion: '1.16.0' }),
		])).toEqual([{ name: 'numpy' }, { name: 'six' }]);
	});
});

describe('version step', () => {
	const dispose = vi.fn();
	const ctx = createLightTestContainer()
		.stub(IQuickInputService, {
			createQuickPick: (() => stubInterface<IQuickPick<IQuickPickItem, { useSeparators: false }>>({
				onDidTriggerButton: Event.None,
				onDidChangeSelection: Event.None,
				onDidHide: Event.None,
				show: () => { },
				dispose,
			})) as IQuickInputService['createQuickPick'],
		})
		.build();

	it('closes the picker and reports the error when loading versions fails', async () => {
		const performUpdate = vi.fn();

		await expect(ctx.instantiationService.invokeFunction(accessor => updatePackage(
			accessor,
			async () => [],
			async () => { throw new Error('connection failed'); },
			performUpdate,
			'polars',
		))).rejects.toThrow('connection failed');

		expect(dispose).toHaveBeenCalledOnce();
		expect(performUpdate).not.toHaveBeenCalled();
	});
});
