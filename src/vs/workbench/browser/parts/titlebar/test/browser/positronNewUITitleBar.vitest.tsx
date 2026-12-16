/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { CommandCenter } from '../../../../../../platform/commandCenter/common/commandCenter.js';
import { createTestContainer } from '../../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../../test/vitest/reactTestingLibrary.js';
import { NavigateBackwardsAction, NavigateForwardAction } from '../../../editor/editorActions.js';
import { positronCreateTitleBarControls, TitleBarNavigation } from '../../positronNewUITitleBar.js';

describe('New UI title bar controls', () => {
	beforeAll(() => {
		CommandCenter.addCommandInfo({ id: NavigateBackwardsAction.ID, title: 'Go Back' });
		CommandCenter.addCommandInfo({ id: NavigateForwardAction.ID, title: 'Go Forward' });
	});

	const ctx = createTestContainer()
		.withReactServices()
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	it('the title bar has Back and Forward', () => {
		rtl.render(<TitleBarNavigation />);

		expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Go Back', 'Go Forward']);
	});

	it('setting on: the title bar gets Back and Forward on the left and the Views button on the right, with no interpreter picker', () => {
		const left = document.createElement('div');
		const right = document.createElement('div');

		ctx.disposables.add(positronCreateTitleBarControls(left, right, false, true));

		expect({
			left: [...left.children].map(child => child.className),
			right: [...right.children].map(child => child.className),
		}).toEqual({ left: ['positron-title-bar-navigation'], right: ['positron-title-bar-views'] });
	});

	it('setting off: nothing is added to the title bar', () => {
		const left = document.createElement('div');
		const right = document.createElement('div');

		const controls = positronCreateTitleBarControls(left, right, false, false);

		expect({ none: controls === Disposable.None, left: left.childElementCount, right: right.childElementCount }).toEqual({ none: true, left: 0, right: 0 });
	});

	it('a floating window gets no controls', () => {
		const left = document.createElement('div');
		const right = document.createElement('div');

		const controls = positronCreateTitleBarControls(left, right, true, true);

		expect({ none: controls === Disposable.None, left: left.childElementCount, right: right.childElementCount }).toEqual({ none: true, left: 0, right: 0 });
	});
});
