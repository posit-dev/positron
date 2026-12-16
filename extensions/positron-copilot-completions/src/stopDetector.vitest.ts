/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { createStopDetector } from './stopDetector.js';

describe('createStopDetector', () => {
	let stopped: boolean;
	let onStoppedForGood: ReturnType<typeof vi.fn<() => void>>;
	let reportStopped: () => void;

	beforeEach(() => {
		vi.useFakeTimers();
		stopped = false;
		onStoppedForGood = vi.fn<() => void>();
		reportStopped = createStopDetector(() => stopped, onStoppedForGood);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('ignores a Stopped report when the client starts again in the same tick (a restart)', () => {
		stopped = true;
		reportStopped();
		stopped = false;
		vi.runAllTimers();

		expect(onStoppedForGood).not.toHaveBeenCalled();
	});

	it('reports a client that stays stopped (it gave up)', () => {
		stopped = true;
		reportStopped();
		vi.runAllTimers();

		expect(onStoppedForGood).toHaveBeenCalledTimes(1);
	});

	it('reports a restart that then fails', () => {
		// Crash: Stopped, then Starting in the same tick.
		stopped = true;
		reportStopped();
		stopped = false;
		vi.runAllTimers();
		// The restart fails later: Stopped again, for good.
		stopped = true;
		reportStopped();
		vi.runAllTimers();

		expect(onStoppedForGood).toHaveBeenCalledTimes(1);
	});

	it('reports once for several Stopped reports in one tick', () => {
		stopped = true;
		reportStopped();
		reportStopped();
		vi.runAllTimers();

		expect(onStoppedForGood).toHaveBeenCalledTimes(1);
	});
});
