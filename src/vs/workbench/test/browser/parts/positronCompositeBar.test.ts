/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CompositeBar, ICompositeBarItem, ICompositeBarOptions } from '../../../browser/parts/compositeBar.js';
import { workbenchInstantiationService } from '../workbenchTestServices.js';

suite('CompositeBar.setOrder', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createBar(items: ICompositeBarItem[]): CompositeBar {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		// The bar is never drawn, so it reads no other option.
		const options: Partial<ICompositeBarOptions> = { compositeSize: 10 };
		return disposables.add(instantiationService.createInstance(CompositeBar, items, options as ICompositeBarOptions));
	}

	test('reorders the items and keeps each one\'s pinned and visible state', () => {
		const bar = createBar([
			{ id: 'a', name: 'A', pinned: true, visible: true, order: 0 },
			{ id: 'b', name: 'B', pinned: false, visible: true, order: 1 },
			{ id: 'c', name: 'C', pinned: true, visible: false, order: 2 },
			{ id: 'd', name: 'D', pinned: false, visible: true, order: 3 },
		]);

		bar.setOrder(['c', 'b']);

		assert.deepStrictEqual(
			bar.getCompositeBarItems().map(({ id, pinned, visible }) => ({ id, pinned, visible })),
			[
				{ id: 'c', pinned: true, visible: false },
				{ id: 'b', pinned: false, visible: true },
				{ id: 'a', pinned: true, visible: true },
				{ id: 'd', pinned: false, visible: true },
			]
		);
	});
});
