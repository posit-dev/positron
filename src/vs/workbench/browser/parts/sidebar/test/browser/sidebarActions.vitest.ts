/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { createLightTestContainer } from '../../../../../../test/vitest/lightTestContainer.js';
import { ViewContainerLocation } from '../../../../../common/views.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../../../services/panecomposite/browser/panecomposite.js';
import { setNewUIEnabled } from '../../../../../services/positronNewUI/common/newUIStartup.js';
import { FocusSideBarAction } from '../../sidebarActions.js';

describe('Focus into Primary Side Bar', () => {
	const calls: string[] = [];
	const ctx = createLightTestContainer()
		.stub(IWorkbenchLayoutService, {
			isVisible: () => false,
			setPartHidden: (hidden: boolean, part: Parts) => { calls.push(`setPartHidden ${hidden} ${part}`); },
			focusPart: (part: Parts) => { calls.push(`focusPart ${part}`); },
		} as Partial<IWorkbenchLayoutService>)
		.stub(IPaneCompositePartService, {
			getActivePaneComposite: (location: ViewContainerLocation) => {
				calls.push(`getActivePaneComposite ${location}`);
				return { focus: () => calls.push('focus view group') } as unknown as ReturnType<IPaneCompositePartService['getActivePaneComposite']>;
			},
		} as Partial<IPaneCompositePartService>)
		.build();

	beforeEach(() => {
		calls.length = 0;
	});

	afterEach(() => {
		setNewUIEnabled(false);
	});

	async function run(newUI: boolean): Promise<string[]> {
		setNewUIEnabled(newUI);
		calls.length = 0;
		await ctx.instantiationService.invokeFunction(accessor => new FocusSideBarAction().run(accessor));
		return [...calls];
	}

	it('shows the side bar and focuses its view group with the New UI off, and focuses the folder list with it on', async () => {
		expect({ off: await run(false), on: await run(true) }).toEqual({
			off: [`setPartHidden false ${Parts.SIDEBAR_PART}`, `getActivePaneComposite ${ViewContainerLocation.Sidebar}`, 'focus view group'],
			on: [`setPartHidden false ${Parts.SIDEBAR_PART}`, `focusPart ${Parts.SIDEBAR_PART}`],
		});
	});
});
