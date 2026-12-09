/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IWorkbenchLayoutService } from '../../../layout/browser/layoutService.js';
import { setNewUIEnabled } from '../../../positronNewUI/common/newUIStartup.js';
import { positronCustomLayoutOptions } from '../../browser/positronCustomViews.js';
import { PositronLayoutService } from '../../browser/positronLayoutService.js';
import { positronTwoPaneLayout } from '../../browser/layouts/positronTwoPaneLayout.js';

/** A context where every key is unset except the ones given. */
function contextWith(values: Record<string, unknown>): IContext {
	return { getValue: <T>(key: string) => values[key] as T };
}

describe('Positron layouts with the New UI', () => {
	const loadCustomViewDescriptor = vi.fn();
	const enterCustomLayout = vi.fn();
	const ctx = createLightTestContainer()
		.stub(IViewDescriptorService, { loadCustomViewDescriptor })
		.stub(IWorkbenchLayoutService, { enterCustomLayout })
		.build();

	afterEach(() => {
		setNewUIEnabled(false);
	});

	it('applies a layout while the New UI is off', () => {
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronLayoutService));
		service.setLayout(positronTwoPaneLayout.layoutDescriptor);
		expect(loadCustomViewDescriptor).toHaveBeenCalledTimes(1);
		expect(enterCustomLayout).toHaveBeenCalledTimes(1);
	});

	it('setLayout does nothing with the setting on', () => {
		setNewUIEnabled(true);
		const service = ctx.disposables.add(ctx.instantiationService.createInstance(PositronLayoutService));
		service.setLayout(positronTwoPaneLayout.layoutDescriptor);
		expect(loadCustomViewDescriptor).not.toHaveBeenCalled();
		expect(enterCustomLayout).not.toHaveBeenCalled();
	});

	it('leaves the layout presets out of Customize Layout while the New UI is on', () => {
		const aiOn = { 'config.ai.enabled': true, 'config.assistant.enabled': true };
		const shown = (values: Record<string, unknown>) => positronCustomLayoutOptions
			.filter(layout => layout.precondition.evaluate(contextWith(values)))
			.map(layout => layout.id);

		expect(shown(aiOn)).toHaveLength(positronCustomLayoutOptions.length);
		expect(shown({ ...aiOn, 'positronNewUI.enabled': true })).toEqual([]);
	});
});
