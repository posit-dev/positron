/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { buildCopyPlotActions } from '../../browser/components/copyPlotActions.js';

describe('buildCopyPlotActions', () => {
	it('has only the one-click copy when custom size is unavailable', () => {
		const actions = buildCopyPlotActions(() => { }, undefined);
		expect(actions).toHaveLength(1);
	});

	it('runs the matching callback for each action', async () => {
		const copy = vi.fn();
		const custom = vi.fn();
		const actions = buildCopyPlotActions(copy, custom);
		expect(actions).toHaveLength(2);
		await actions[0].run();
		expect(copy).toHaveBeenCalledOnce();
		expect(custom).not.toHaveBeenCalled();
		await actions[1].run();
		expect(custom).toHaveBeenCalledOnce();
		expect(copy).toHaveBeenCalledOnce();
	});
});
