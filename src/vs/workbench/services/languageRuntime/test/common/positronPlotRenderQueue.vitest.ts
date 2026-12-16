/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeSession } from '../../../runtimeSession/common/runtimeSessionService.js';
import { RuntimeState } from '../../common/languageRuntimeService.js';
import { PlotRenderFormat, PlotResult, PlotUnit, PositronPlotComm, RenderSize } from '../../common/positronPlotComm.js';
import { DeferredRender, PositronPlotRenderQueue, RenderRequest } from '../../common/positronPlotRenderQueue.js';

describe('Positron - PositronPlotRenderQueue', () => {
	const disposables = ensureNoLeakedDisposables();

	let runtimeState: RuntimeState;
	let stateEmitter: Emitter<RuntimeState>;
	let closeEmitter: Emitter<void>;
	let renderResults: DeferredPromise<PlotResult>[];
	let commRender: ReturnType<typeof vi.fn<(size: RenderSize | undefined, pixelRatio: number, format: PlotRenderFormat, preview: boolean | undefined) => Promise<PlotResult>>>;
	let comm: PositronPlotComm;
	let queue: PositronPlotRenderQueue;

	const result: PlotResult = { mime_type: 'image/png', data: 'AA' };

	function request(width: number): RenderRequest {
		return { size: { width, height: 100 }, pixel_ratio: 1, format: PlotRenderFormat.Png };
	}

	function setState(state: RuntimeState): void {
		runtimeState = state;
		stateEmitter.fire(state);
	}

	/** Resolve every comm render issued so far, letting the queue move on to the next one. */
	async function drain(): Promise<void> {
		// Each round lets the queue start one more render; 10 is more than any test queues.
		for (let i = 0; i < 10; i++) {
			renderResults.forEach(r => r.complete(result));
			await timeout(0);
		}
	}

	beforeEach(() => {
		runtimeState = RuntimeState.Idle;
		stateEmitter = disposables.add(new Emitter<RuntimeState>());
		closeEmitter = disposables.add(new Emitter<void>());
		renderResults = [];
		commRender = vi.fn(() => {
			const deferred = new DeferredPromise<PlotResult>();
			renderResults.push(deferred);
			return deferred.p;
		});
		comm = stubInterface<PositronPlotComm>({
			clientId: 'plot-1',
			onDidClose: closeEmitter.event,
			render: commRender,
		});
		const session = stubInterface<ILanguageRuntimeSession>({
			sessionId: 'session-1',
			getRuntimeState: () => runtimeState,
			onDidChangeRuntimeState: stateEmitter.event,
		});
		queue = disposables.add(new PositronPlotRenderQueue(session, new NullLogService()));
	});

	it('cancelling one one-time render leaves the others queued', async () => {
		runtimeState = RuntimeState.Busy;
		const first = queue.queueOneTimeRender(request(200), comm);
		const second = queue.queueOneTimeRender(request(300), comm);

		first.cancel();
		await expect(first.promise).rejects.toSatisfy(isCancellationError);

		setState(RuntimeState.Idle);
		await drain();

		expect(commRender.mock.calls.map(call => call[0])).toEqual([{ width: 300, height: 100, unit: PlotUnit.Pixels }]);
		await expect(second.promise).resolves.toBeDefined();
	});

	it('queueing a pane render leaves one-time renders queued', async () => {
		runtimeState = RuntimeState.Busy;
		const oneTime = queue.queueOneTimeRender(request(300), comm);
		const paneRender = queue.queue(new DeferredRender(request(400)), comm);

		setState(RuntimeState.Idle);
		await drain();

		expect(commRender.mock.calls.map(call => call[0])).toEqual([
			{ width: 300, height: 100, unit: PlotUnit.Pixels },
			{ width: 400, height: 100, unit: PlotUnit.Pixels },
		]);
		await expect(oneTime.promise).resolves.toBeDefined();
		await expect(paneRender.promise).resolves.toBeDefined();
	});

	it('sends a one-time render\'s size in its unit', async () => {
		const render = queue.queueOneTimeRender({ size: { width: 11, height: 8.5 }, unit: PlotUnit.Inches, pixel_ratio: 1, format: PlotRenderFormat.Pdf }, comm);
		await drain();

		await render.promise;
		expect(commRender).toHaveBeenCalledExactlyOnceWith({ width: 11, height: 8.5, unit: PlotUnit.Inches }, 1, PlotRenderFormat.Pdf, true);
	});

	it('carries the kernel\'s pixels per inch onto the rendered plot', async () => {
		const render = queue.queueOneTimeRender(request(300), comm);
		await timeout(0);
		renderResults[0].complete({ ...result, pixels_per_inch: 150 });

		expect((await render.promise).pixelsPerInch).toBe(150);
	});

	it('leaves pixels per inch unset when the kernel sends none', async () => {
		const render = queue.queueOneTimeRender(request(300), comm);
		await drain();

		expect((await render.promise).pixelsPerInch).toBeUndefined();
	});

	it('tells the runtime which renders are previews', async () => {
		const renders = [
			queue.queueOneTimeRender(request(100), comm).promise,
			queue.queue(new DeferredRender(request(200), true), comm).promise,
		];
		await drain();
		renders.push(queue.queue(new DeferredRender(request(300)), comm).promise);
		await drain();

		await Promise.all(renders);
		expect(commRender.mock.calls.map(call => [call[0]?.width, call[3]])).toEqual([
			[100, true],
			[200, true],
			[300, false],
		]);
	});

	it('started resolves only when processing begins', async () => {
		runtimeState = RuntimeState.Busy;
		const render = queue.queueOneTimeRender(request(200), comm);
		let started = false;
		render.started.then(() => started = true);

		await timeout(0);
		expect(started).toBe(false);

		setState(RuntimeState.Idle);
		await timeout(0);
		expect(started).toBe(true);
		await drain();
	});

	it('cancel settles the promise even after start', async () => {
		const render = queue.queueOneTimeRender(request(200), comm);
		expect(commRender).toHaveBeenCalledTimes(1);

		render.cancel();
		await expect(render.promise).rejects.toSatisfy(isCancellationError);

		await drain();
	});

	it('cancels a queued one-time render when its comm closes', async () => {
		runtimeState = RuntimeState.Busy;
		const render = queue.queueOneTimeRender(request(200), comm);

		closeEmitter.fire();

		await expect(render.promise).rejects.toSatisfy(isCancellationError);
		setState(RuntimeState.Idle);
		expect(commRender).not.toHaveBeenCalled();
	});
});
