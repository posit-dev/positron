/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { cleanup, render, screen } from '@testing-library/react';
import { Emitter } from '../../../../../../base/common/event.js';
import { PositronModalReactRenderer } from '../../../../../../base/browser/positronModalReactRenderer.js';
import { ensureNoLeakedDisposables } from '../../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../../test/vitest/stubInterface.js';
import { PositronModalDialog } from '../../positronModalDialog.js';

describe('PositronModalDialog centering', () => {
	const disposables = ensureNoLeakedDisposables();

	let renderer: PositronModalReactRenderer;

	afterEach(() => {
		cleanup();
	});

	beforeEach(() => {
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
		const onResize = disposables.add(new Emitter<UIEvent>());
		renderer = stubInterface<PositronModalReactRenderer>({
			onResize: onResize.event,
			onKeyDown: disposables.add(new Emitter<KeyboardEvent>()).event
		});
	});

	const dialog = (width: number, keepPosition?: boolean) => (
		<PositronModalDialog height={200} keepPosition={keepPosition} renderer={renderer} title='Test' width={width} />
	);

	// The dialog box is the only child of the role=dialog backdrop.
	const boxLeft = () => (screen.getByRole('dialog').firstElementChild as HTMLElement).style.left;

	it('recenters on a width change by default', () => {
		const { rerender } = render(dialog(400));
		expect(boxLeft()).toBe('300px');
		rerender(dialog(600));
		expect(boxLeft()).toBe('200px');
	});

	it('with keepPosition, keeps its position until it would leave the screen', () => {
		const { rerender } = render(dialog(400, true));
		expect(boxLeft()).toBe('300px');
		rerender(dialog(600, true));
		expect(boxLeft()).toBe('300px');
		rerender(dialog(800, true));
		// 1000 container - 800 width - 40 gutter.
		expect(boxLeft()).toBe('160px');
	});
});
