/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IInstantiationService, ServiceIdentifier, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { TestProductService } from '../../../../test/common/workbenchTestServices.js';
import { ShowReleaseNotesAction } from '../../browser/update.contribution.js';

describe('ShowReleaseNotesAction', () => {
	// update.ts caches the release notes manager in a module-level variable, so
	// every test must share this one `show` mock.
	const show = vi.fn<(version: string, useCurrentFile: boolean, source: string) => Promise<boolean>>();

	function createAccessor(): ServicesAccessor {
		const productService: IProductService = {
			...TestProductService,
			positronVersion: '2026.12.0',
		};
		const instantiationService = stubInterface<IInstantiationService>({
			createInstance: (() => ({ show })) as IInstantiationService['createInstance'],
		});
		return stubInterface<ServicesAccessor>({
			get: <T>(id: ServiceIdentifier<T>): T => {
				switch (id) {
					case IInstantiationService:
						return instantiationService as T;
					case IProductService:
						return productService as T;
					default:
						throw new Error(`Unexpected service: ${id.toString()}`);
				}
			},
		});
	}

	beforeEach(() => {
		show.mockReset().mockResolvedValue(true);
	});

	it('shows the current version when run from the native menu', async () => {
		// The native menu bar appends `{ from: 'menu' }` to the command's
		// arguments, which the action receives in its `version` parameter.
		const menuArgument: unknown = { from: 'menu' };
		await new ShowReleaseNotesAction().run(createAccessor(), menuArgument as string);

		expect(show).toHaveBeenCalledWith('2026.12.0', false, 'command');
	});

	it('shows the version passed by a caller', async () => {
		await new ShowReleaseNotesAction().run(createAccessor(), '2026.11.1');

		expect(show).toHaveBeenCalledWith('2026.11.1', false, 'command');
	});
});
