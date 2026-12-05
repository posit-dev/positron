/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IWorkbenchLayoutService } from '../../../layout/browser/layoutService.js';
import { setWorkModesEnabled } from '../../../positronWorkModes/common/workModesStartup.js';
import { positronCustomLayoutOptions } from '../../browser/positronCustomViews.js';
import { PositronLayoutService } from '../../browser/positronLayoutService.js';
import { positronTwoPaneLayout } from '../../browser/layouts/positronTwoPaneLayout.js';

/** A context where every key is unset except the ones given. */
function contextWith(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

describe('Positron layouts with work modes', () => {
	const loadCustomViewDescriptor = vi.fn();
	const enterCustomLayout = vi.fn();
	const ctx = createLightTestContainer()
		.stub(IViewDescriptorService, { loadCustomViewDescriptor })
		.stub(IWorkbenchLayoutService, { enterCustomLayout })
		.build();

	afterEach(() => {
		setWorkModesEnabled(false);
	});

	it('applies a layout while work modes are off', () => {
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronLayoutService));
		service.setLayout(positronTwoPaneLayout.layoutDescriptor);
		expect(loadCustomViewDescriptor).toHaveBeenCalledTimes(1);
		expect(enterCustomLayout).toHaveBeenCalledTimes(1);
	});

	it('moves no view while work modes are on, whoever runs the layout', () => {
		setWorkModesEnabled(true);
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronLayoutService));
		service.setLayout(positronTwoPaneLayout.layoutDescriptor);
		expect(loadCustomViewDescriptor).not.toHaveBeenCalled();
		expect(enterCustomLayout).not.toHaveBeenCalled();
	});

	it('leaves the layout presets out of Customize Layout while work modes are on', () => {
		const aiOn = { 'config.ai.enabled': true, 'config.assistant.enabled': true };
		const shown = (values: Record<string, unknown>) => positronCustomLayoutOptions
			.filter(layout => layout.precondition.evaluate(contextWith(values)))
			.map(layout => layout.id);

		expect(shown(aiOn)).toHaveLength(positronCustomLayoutOptions.length);
		expect(shown({ ...aiOn, 'positronWorkModes.enabled': true })).toEqual([]);
	});
});
