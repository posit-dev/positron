/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService, ServiceIdentifier, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { TestProductService } from '../../../../test/common/workbenchTestServices.js';
import { ShowReleaseNotesAction } from '../../browser/update.contribution.js';

describe('ShowReleaseNotesAction', () => {
	const RELEASE_NOTES_URL = 'https://positron.posit.co/release-notes.html';

	it('opens the hosted release notes when the in-editor fetch fails', async () => {
		const show = vi.fn<(version: string, useCurrentFile: boolean) => Promise<boolean>>()
			.mockRejectedValue(new Error('release notes fetch failed'));
		const open = vi.fn<(uri: URI) => Promise<boolean>>().mockResolvedValue(true);
		const productService: IProductService = {
			...TestProductService,
			positronVersion: '2026.12.0',
			releaseNotesUrl: RELEASE_NOTES_URL,
		};
		const instantiationService = stubInterface<IInstantiationService>({
			createInstance: (() => ({ show })) as IInstantiationService['createInstance'],
		});
		const openerService = stubInterface<IOpenerService>({ open });
		const accessor = stubInterface<ServicesAccessor>({
			get: <T>(id: ServiceIdentifier<T>): T => {
				switch (id) {
					case IInstantiationService:
						return instantiationService as T;
					case IOpenerService:
						return openerService as T;
					case IProductService:
						return productService as T;
					case ILogService:
						return new NullLogService() as T;
					default:
						throw new Error(`Unexpected service: ${id.toString()}`);
				}
			},
		});

		await new ShowReleaseNotesAction().run(accessor);

		expect(show).toHaveBeenCalledWith('2026.12.0', false);
		expect(open).toHaveBeenCalledOnce();
		expect(open.mock.calls[0][0].toString()).toBe(RELEASE_NOTES_URL);
	});
});
