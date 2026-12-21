/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IHoverWidget } from '../../../../base/browser/ui/hover/hover.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../hover/browser/hover.js';
import { PositronActionBarHoverManager } from '../../browser/positronActionBarHoverManager.js';
import { stubInterface } from '../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../test/vitest/vitestUtils.js';

const HOVER_DELAY = 500;

describe('PositronActionBarHoverManager', () => {
	const disposables = ensureNoLeakedDisposables();
	let showInstantHover: ReturnType<typeof vi.fn<() => IHoverWidget>>;
	let manager: PositronActionBarHoverManager;
	let a: HTMLElement;
	let b: HTMLElement;

	const widget = (index: number) => showInstantHover.mock.results[index].value as IHoverWidget;

	beforeEach(() => {
		vi.useFakeTimers();
		showInstantHover = vi.fn(() => stubInterface<IHoverWidget>({ dispose: vi.fn(), isDisposed: false }));
		manager = disposables.add(new PositronActionBarHoverManager(
			true,
			new TestConfigurationService({ 'workbench.hover.delay': HOVER_DELAY }),
			stubInterface<IHoverService>({ showInstantHover, hideHover: vi.fn() })
		));
		a = document.body.appendChild(document.createElement('button'));
		b = document.body.appendChild(document.createElement('button'));
	});

	afterEach(() => {
		a.remove();
		b.remove();
		vi.useRealTimers();
	});

	it('does not show a pending hover whose target left the document', () => {
		manager.showHover(a, 'A');
		a.remove();
		vi.advanceTimersByTime(HOVER_DELAY);
		expect(showInstantHover).not.toHaveBeenCalled();
	});

	it('hideHover(target) hides the hover of that target', () => {
		manager.showHover(a, 'A');
		vi.advanceTimersByTime(HOVER_DELAY);
		manager.hideHover(a);
		expect(widget(0).dispose).toHaveBeenCalled();
	});

	it('hideHover(target) leaves another target\'s hover in place', () => {
		manager.showHover(a, 'A');
		vi.advanceTimersByTime(HOVER_DELAY);
		// Shown instantly, because A's hover was just hidden.
		manager.showHover(b, 'B');
		manager.hideHover(a);
		expect(widget(1).dispose).not.toHaveBeenCalled();
	});

	it('hideHover(target) cancels that target\'s pending hover', () => {
		manager.showHover(a, 'A');
		manager.hideHover(a);
		vi.advanceTimersByTime(HOVER_DELAY);
		expect(showInstantHover).not.toHaveBeenCalled();
	});

	it('hideHover() with no target hides any hover', () => {
		manager.showHover(a, 'A');
		vi.advanceTimersByTime(HOVER_DELAY);
		manager.hideHover();
		expect(widget(0).dispose).toHaveBeenCalled();
	});
});
