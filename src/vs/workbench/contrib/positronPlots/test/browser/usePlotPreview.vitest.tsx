/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, renderHook } from '@testing-library/react';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { usePlotPreview } from '../../browser/modalDialogs/usePlotPreview.js';
import { FakeRender, plot } from '../vitest/plotDialogTestUtils.js';

describe('usePlotPreview', () => {
	let closeEmitter: Emitter<void>;
	let renders: FakeRender[];
	let client: PlotClientInstance;

	beforeEach(() => {
		closeEmitter = new Emitter<void>();
		renders = [];
		client = stubInterface<PlotClientInstance>({
			onDidClose: closeEmitter.event,
			renderOnce: vi.fn(() => {
				const r = new FakeRender();
				renders.push(r);
				return r;
			}),
		});
	});

	afterEach(() => closeEmitter.dispose());

	const finish = (i: number, width: number, height: number) => act(async () => {
		renders[i].startedDeferred.complete();
		renders[i].result.complete(plot(width, height));
	});

	it('starts waiting then drawing then idle', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		expect(result.current.status).toBe('waiting');
		await act(async () => { renders[0].startedDeferred.complete(); });
		expect(result.current.status).toBe('drawing');
		await act(async () => { renders[0].result.complete(plot(200, 100)); });
		expect(result.current.status).toBe('idle');
		expect(result.current.preview?.uri).toBe('u200');
		expect(result.current.pending).toBeUndefined();
	});

	it('ignores a replaced draw that fails', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		act(() => result.current.request({ width: 300, height: 100 }));
		await act(async () => { void renders[0].result.error(new Error('boom')); });
		expect(result.current.failed).toBe(false);
		expect(result.current.status).toBe('waiting');
		expect(result.current.pending?.size).toEqual({ width: 300, height: 100 });
	});

	it('replaces a pending draw of the same size at a new pixel ratio', () => {
		const { result, rerender } = renderHook(({ ratio }) => usePlotPreview(client, ratio, 1), { initialProps: { ratio: 1 } });
		act(() => result.current.request({ width: 200, height: 100 }));
		rerender({ ratio: 2 });
		act(() => result.current.request({ width: 200, height: 100 }));
		expect(renders[0].cancel).toHaveBeenCalledOnce();
		expect(renders).toHaveLength(2);
		expect(result.current.pending?.pixelRatio).toBe(2);
	});

	it('cancels the previous draw on a new request and ignores its result', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		act(() => result.current.request({ width: 300, height: 100 }));
		expect(renders[0].cancel).toHaveBeenCalledOnce();
		expect(result.current.pending?.size).toEqual({ width: 300, height: 100 });
		await act(async () => { renders[0].result.complete(plot(200, 100)); });
		expect(result.current.preview).toBeUndefined();
		expect(result.current.status).toBe('waiting');
		await finish(1, 300, 100);
		expect(result.current.preview?.uri).toBe('u300');
		expect(result.current.status).toBe('idle');
	});

	it('cancels a pending draw when the shown size is requested again', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		await finish(0, 200, 100);
		act(() => result.current.request({ width: 300, height: 100 }));
		act(() => result.current.request({ width: 200, height: 100 }));
		expect(renders).toHaveLength(2);
		expect(renders[1].cancel).toHaveBeenCalledOnce();
		expect(result.current.status).toBe('idle');
		expect(result.current.pending).toBeUndefined();
		await act(async () => { renders[1].result.complete(plot(300, 100)); });
		expect(result.current.preview?.uri).toBe('u200');
	});

	it('does not redraw the same size', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		act(() => result.current.request({ width: 200, height: 100 }));
		expect(renders).toHaveLength(1);
		await finish(0, 200, 100);
		act(() => result.current.request({ width: 200, height: 100 }));
		expect(renders).toHaveLength(1);
	});

	it('becomes unavailable and clears a failure when the plot closes', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		await act(async () => { void renders[0].result.error(new Error('boom')); });
		act(() => result.current.request({ width: 300, height: 100 }));
		expect(result.current.failed).toBe(true);

		act(() => closeEmitter.fire());
		expect(renders[1].cancel).toHaveBeenCalled();
		expect(result.current.status).toBe('unavailable');
		expect(result.current.failed).toBe(false);

		await act(async () => { renders[1].result.complete(plot(300, 100)); });
		expect(result.current.status).toBe('unavailable');
		expect(result.current.preview).toBeUndefined();
		act(() => result.current.request({ width: 400, height: 100 }));
		expect(renders).toHaveLength(2);
	});

	it('cancels the waiting draw on unmount', () => {
		const { result, unmount } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		unmount();
		expect(renders[0].cancel).toHaveBeenCalled();
	});

	it('does not report a cancelled render as a failure', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		await act(async () => { void renders[0].result.error(new CancellationError()); });
		expect(result.current.status).toBe('idle');
		expect(result.current.failed).toBe(false);
		expect(result.current.pending).toBeUndefined();
	});

	it('reports a failed render and clears it on the next request', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		await finish(0, 200, 100);
		act(() => result.current.request({ width: 300, height: 100 }));
		await act(async () => {
			renders[1].startedDeferred.complete();
			void renders[1].result.error(new Error('boom'));
		});
		expect(result.current.status).toBe('failed');
		expect(result.current.failed).toBe(true);
		expect(result.current.preview?.uri).toBe('u200');

		// A redraw at another size keeps the failure until it succeeds.
		act(() => result.current.request({ width: 400, height: 100 }));
		expect(result.current.status).toBe('waiting');
		expect(result.current.failed).toBe(true);

		act(() => result.current.request({ width: 200, height: 100 }));
		expect(result.current.status).toBe('idle');
		expect(result.current.failed).toBe(false);
	});

	it('draws at the intrinsic size for a request with no size', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 2, 1));
		act(() => result.current.request(undefined));
		expect(client.renderOnce).toHaveBeenCalledWith(undefined, 2, PlotRenderFormat.Png, { scale: 1 });
		await finish(0, 640, 480);
		expect(result.current.shownSize).toBeUndefined();
	});

	it('does not redraw a repeated no-size request', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		expect(result.current.shownSize).toBeNull();
		act(() => result.current.request(undefined));
		await finish(0, 640, 480);
		act(() => result.current.request(undefined));
		expect(renders).toHaveLength(1);
		expect(result.current.status).toBe('idle');

		// The same pixels at a typed size are a different request.
		act(() => result.current.request({ width: 640, height: 480 }));
		expect(renders).toHaveLength(2);
	});

	it('replaces a pending no-size draw with a sized one', () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request(undefined));
		act(() => result.current.request({ width: 200, height: 100 }));
		expect(renders[0].cancel).toHaveBeenCalledOnce();
		expect(renders).toHaveLength(2);
	});

	it('reports the requested size of the shown preview', async () => {
		const { result } = renderHook(() => usePlotPreview(client, 1, 1));
		act(() => result.current.request({ width: 200, height: 100 }));
		await finish(0, 200, 100);
		expect(result.current.shownSize).toEqual({ width: 200, height: 100 });
	});
});
