/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useRef, useState } from 'react';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { IOneTimeRender, IRenderedPlot } from '../../../../services/languageRuntime/common/positronPlotRenderQueue.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { PlotPreviewStatus } from './plotSizeEditor.js';

export interface IPendingPreview {
	/** Undefined draws at the plot's intrinsic size. */
	size: IPlotSize | undefined;
	pixelRatio: number;
	scale: number;
	render: IOneTimeRender;
}

export interface IPlotPreview {
	preview?: IRenderedPlot;
	status: PlotPreviewStatus;
	/** Whether the last draw failed; stays set while the next one runs, until one succeeds. */
	failed: boolean;
	pending?: IPendingPreview;
	/** The size requested for the shown preview: undefined is intrinsic, null is nothing shown yet. */
	shownSize: IPlotSize | undefined | null;
	request: (size: IPlotSize | undefined) => void;
}

/**
 * Draws the plot at requested sizes for the size dialog's preview. Only the latest
 * request is kept: a new request cancels the one before it.
 */
export function usePlotPreview(plotClient: PlotClientInstance, pixelRatio: number, scale: number): IPlotPreview {
	const [preview, setPreview] = useState<IRenderedPlot | undefined>();
	const [status, setStatus] = useState<PlotPreviewStatus>('idle');
	const [pending, setPending] = useState<IPendingPreview | undefined>();
	const [failed, setFailed] = useState(false);
	const [shownSize, setShownSize] = useState<IPlotSize | undefined | null>(null);

	// Refs mirror the state so request() and the async work see current values.
	const shownRef = useRef<{ size: IPlotSize | undefined; pixelRatio: number; scale: number } | undefined>(undefined);
	const pendingRef = useRef<IPendingPreview | undefined>(undefined);
	const closedRef = useRef(false);

	const setPendingBoth = (value: IPendingPreview | undefined) => {
		pendingRef.current = value;
		setPending(value);
	};

	const cancelPending = useCallback(() => {
		pendingRef.current?.render.cancel();
		pendingRef.current = undefined;
	}, []);

	useEffect(() => {
		closedRef.current = false;
		const disposable = plotClient.onDidClose(() => {
			closedRef.current = true;
			cancelPending();
			setPending(undefined);
			setStatus('unavailable');
			setFailed(false);
		});
		return () => {
			disposable.dispose();
			cancelPending();
		};
	}, [plotClient, cancelPending]);

	const request = useCallback((size: IPlotSize | undefined) => {
		if (closedRef.current) {
			return;
		}
		// Compares requested sizes: an intrinsic draw reports its real size, not undefined.
		const same = (other: { size: IPlotSize | undefined; pixelRatio: number; scale: number } | undefined) =>
			!!other && other.pixelRatio === pixelRatio && other.scale === scale &&
			(size === undefined ? other.size === undefined :
				other.size?.width === size.width && other.size?.height === size.height);
		if (same(pendingRef.current)) {
			return;
		}
		if (same(shownRef.current)) {
			// The wanted size is already shown: drop any other pending draw or failure.
			if (pendingRef.current) {
				cancelPending();
				setPending(undefined);
			}
			setStatus('idle');
			setFailed(false);
			return;
		}
		cancelPending();

		const render = plotClient.renderOnce(size, pixelRatio, PlotRenderFormat.Png, { scale });
		const entry: IPendingPreview = { size, pixelRatio, scale, render };
		setPendingBoth(entry);
		setStatus('waiting');

		const run = async () => {
			try {
				// `started` never resolves for a cancelled render, so race it with `promise`.
				await Promise.race([render.started, render.promise]);
				if (pendingRef.current === entry) {
					setStatus('drawing');
				}
				const result = await render.promise;
				if (pendingRef.current !== entry) {
					return;
				}
				shownRef.current = { size, pixelRatio, scale };
				setPreview(result);
				setShownSize(size);
				setPendingBoth(undefined);
				setStatus('idle');
				setFailed(false);
			} catch (error) {
				// A replaced or closed render is ignored. Another cancel (e.g. the console exited) is not a size failure.
				if (pendingRef.current === entry) {
					setPendingBoth(undefined);
					if (isCancellationError(error)) {
						setStatus('idle');
					} else {
						setStatus('failed');
						setFailed(true);
					}
				}
			}
		};
		void run();
	}, [plotClient, pixelRatio, scale, cancelPending]);

	return { preview, status, failed, pending, shownSize, request };
}
