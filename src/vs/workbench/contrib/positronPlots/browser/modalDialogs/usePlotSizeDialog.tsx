/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

// Other dependencies.
import * as DOM from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { IHoverManager } from '../../../../../platform/hover/browser/hoverManager.js';
import { usePositronHoverManager } from '../../../../../platform/positronActionBar/browser/usePositronHoverManager.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { IOneTimeRender } from '../../../../services/languageRuntime/common/positronPlotRenderQueue.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { intrinsicSizeInPixels } from './aspectRatioLock.js';
import { fitWithin, PlotPreviewStatus, PlotSizeEditorHandle, PlotSizeEditorProps } from './plotSizeEditor.js';
import { BASE_DPI, MAX_PLOT_SIZE, MIN_PLOT_SIZE, maxDragSize } from './plotSizeLimits.js';
import { IPlotPreview, usePlotPreview } from './usePlotPreview.js';

export interface PlotSizeDialogOptions {
	plotClient: PlotClientInstance;
	renderer: PositronModalReactRenderer;
	/** The multiplier for previews and the final draw. */
	resolution: number;
	/** The resolution of the preview; defaults to `resolution`. */
	previewResolution?: number;
	/** When true, previews and the final draw send no size. */
	intrinsic?: boolean;
	/** The height of the dialog's rows outside the size editor, kept free of the frame's drag room. */
	extraHeight?: number;
	/** Names the action in the log, e.g. "Copy Plot". */
	logLabel: string;
	/** Wraps the error message for the toast, e.g. "Error copying plot: {0}". */
	errorMessage: (message: string) => string;
	/** Called on Enter outside the size boxes and other buttons. */
	onAccept: () => void;
}

export interface PlotSizeDialog {
	initialSize: IPlotSize;
	maxSize: number;
	maxDrag: IPlotSize;
	preview: IPlotPreview;
	status: PlotPreviewStatus;
	/** True while the action runs. */
	busy: boolean;
	/** The size boxes are valid, or `intrinsic` is on and its draw did not fail. */
	valid: boolean;
	/** The action can't run: the size is not valid or the plot closed. Excludes `busy`. */
	blocked: boolean;
	/** The action can't run: `blocked`, or the action is running. */
	disabled: boolean;
	dialogWidth: number;
	dialogHeight: number;
	contentRef: React.RefObject<HTMLDivElement | null>;
	editorRef: React.RefObject<PlotSizeEditorHandle | null>;
	/** Undefined until the dialog's own hover manager is created after mount. */
	hoverManager: IHoverManager | undefined;
	/** Props to spread on PlotSizeEditor. */
	editorProps: Omit<PlotSizeEditorProps, 'keepRatio' | 'onKeepRatioChange' | 'previewAlt' | 'resolution' | 'children' | 'fixed' | 'scaledNote'>;
	/**
	 * Commits typed text, draws at the committed size (or no size) in `format`, passes the
	 * image to `onDrawn`, then closes the dialog. Errors go to a toast through `errorMessage`.
	 */
	run: (format: PlotRenderFormat, onDrawn: (uri: string) => Promise<void>) => Promise<void>;
}

/** The size used when the plot has no known size. */
const FALLBACK_SIZE: IPlotSize = { width: 640, height: 480 };
/** The dialog space around the preview frame: title bar, size boxes, status, action bar. */
const CHROME_WIDTH = 36;
/** An estimate for the first layout; the measured content height replaces it. */
const CHROME_HEIGHT = 255;
/** The dialog around its content: title bar, content padding, action bar. */
const DIALOG_FRAME_HEIGHT = 128;
const MIN_DIALOG_WIDTH = 480;
/** Room beyond what maxDragSize leaves, so the dialog and its gutters fit in the window. */
const EXTRA_ROOM: IPlotSize = { width: 20, height: 160 };

/** A readable message for a failed draw; the runtime rejects with a plain object that has a message. */
const describeError = (error: unknown): string => {
	if (error instanceof Error) {
		return error.message;
	}
	const message = (error as { message?: unknown } | undefined)?.message;
	return typeof message === 'string' ? message : String(error);
};

const sameSize = (a: IPlotSize | undefined, b: IPlotSize) => !!a && a.width === b.width && a.height === b.height;

/** Whether a requested size (undefined is intrinsic, null is none) matches the wanted one. */
const sameRequest = (requested: IPlotSize | undefined | null, wanted: IPlotSize | undefined) =>
	wanted === undefined ? requested === undefined : !!requested && sameSize(requested, wanted);

/**
 * Holds the sizing, preview and drawing logic shared by the plot size dialogs (Copy Plot, Save Plot).
 */
export function usePlotSizeDialog(options: PlotSizeDialogOptions): PlotSizeDialog {
	const { plotClient, renderer, resolution, intrinsic = false, extraHeight = 0 } = options;
	const previewResolution = options.previewResolution ?? resolution;

	// Cap the size where the drawn image stays within MAX_PLOT_SIZE.
	const maxSize = Math.min(MAX_PLOT_SIZE, Math.floor(MAX_PLOT_SIZE / resolution));
	const withinLimits = (value: number) => value >= MIN_PLOT_SIZE && value <= maxSize;
	const [initialSize] = useState<IPlotSize>(() => {
		const size = plotClient.lastRender?.size
			?? (plotClient.intrinsicSize ? intrinsicSizeInPixels(plotClient.intrinsicSize, BASE_DPI) : undefined);
		// A size over the limit opens scaled down to fit, keeping its shape; one still outside the limits falls back.
		const fitted = size && fitWithin(size, { width: maxSize, height: maxSize });
		return fitted && withinLimits(fitted.width) && withinLimits(fitted.height) ? fitted : FALLBACK_SIZE;
	});
	const [room] = useState(() => ({
		width: renderer.container.clientWidth - EXTRA_ROOM.width,
		height: renderer.container.clientHeight - EXTRA_ROOM.height - extraHeight,
	}));
	const maxDrag = useMemo(() => maxDragSize(room, maxSize), [room, maxSize]);
	const [frameSize, setFrameSize] = useState(() => fitWithin(initialSize, maxDrag));
	const [boxesValid, setBoxesValid] = useState(true);
	const [busy, setBusy] = useState(false);
	// The status of a draw started by run, which shows in place of the preview status.
	const [runStatus, setRunStatus] = useState<PlotPreviewStatus | undefined>(undefined);

	// The committed size, in a ref so run sees a commit made by the same click (on blur).
	const sizeRef = useRef(initialSize);
	const busyRef = useRef(false);
	const runRenderRef = useRef<IOneTimeRender | undefined>(undefined);
	const mountedRef = useRef(true);
	const closedRef = useRef(false);
	const editorRef = useRef<PlotSizeEditorHandle>(null);
	const hoverManager = usePositronHoverManager();
	const contentRef = useRef<HTMLDivElement>(null);
	const [contentHeight, setContentHeight] = useState<number>();

	// Size the dialog to its content, which changes with the frame, notes and errors.
	useLayoutEffect(() => {
		const content = contentRef.current;
		const targetWindow = DOM.getWindow(renderer.container);
		if (!content || !targetWindow.ResizeObserver) {
			return;
		}
		const measure = () => setContentHeight(content.offsetHeight || undefined);
		measure();
		const observer = new targetWindow.ResizeObserver(measure);
		observer.observe(content);
		return () => observer.disconnect();
	}, [renderer]);

	const preview = usePlotPreview(plotClient, previewResolution);
	const status: PlotPreviewStatus = preview.status === 'unavailable' ? 'unavailable' : (runStatus ?? preview.status);
	// Like a typed size that failed, an intrinsic size that failed would fail again on Save.
	const valid = intrinsic ? status !== 'failed' : boxesValid;
	// Busy is kept apart so the action button can stay focusable while a run is in flight.
	const blocked = !valid || status === 'unavailable';
	const disabled = blocked || busy;

	useEffect(() => {
		const disposable = plotClient.onDidClose(() => closedRef.current = true);
		return () => disposable.dispose();
	}, [plotClient]);

	// The size to request: none for an intrinsic draw, else the committed size.
	const intrinsicRef = useRef(intrinsic);
	const requestedSize = () => intrinsicRef.current ? undefined : sizeRef.current;

	// The last render is the preview only when it is the opening size; otherwise draw one.
	const openedRef = useRef(false);
	const requestPreview = preview.request;
	useEffect(() => {
		if (!openedRef.current) {
			openedRef.current = true;
			if (intrinsic) {
				requestPreview(undefined);
			} else if (!sameSize(plotClient.lastRender?.size, initialSize)) {
				requestPreview(initialSize);
			}
		}
	}, [plotClient, initialSize, intrinsic, requestPreview]);

	// A new preview resolution redraws the preview, which also clears a failure at the old one.
	// Turning intrinsic on draws with no size; turning it off draws the committed size again.
	const lastPreviewRef = useRef({ previewResolution, intrinsic });
	useEffect(() => {
		const last = lastPreviewRef.current;
		if (last.previewResolution === previewResolution && last.intrinsic === intrinsic) {
			return;
		}
		lastPreviewRef.current = { previewResolution, intrinsic };
		intrinsicRef.current = intrinsic;
		if (busyRef.current) {
			return;
		}
		if (intrinsic) {
			requestPreview(undefined);
			return;
		}
		// The limit may have dropped while the size was not in use; the editor shows that error.
		const size = sizeRef.current;
		if (size.width <= maxSize && size.height <= maxSize) {
			requestPreview(size);
		}
	}, [previewResolution, intrinsic, maxSize, requestPreview]);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			runRenderRef.current?.cancel();
		};
	}, []);

	const commitHandler = (size: IPlotSize) => {
		sizeRef.current = size;
		// A commit made by run itself is drawn by run, not as a preview too.
		if (!busyRef.current && !intrinsicRef.current) {
			preview.request(size);
		}
	};

	const reusedPendingRef = useRef(false);
	/** Draws the plot at the requested size, reusing a preview or a pending preview draw when it matches. */
	const draw = async (size: IPlotSize | undefined, format: PlotRenderFormat): Promise<string> => {
		if (format === PlotRenderFormat.Png) {
			if (preview.preview && sameRequest(preview.shownSize, size) && preview.preview.pixel_ratio === resolution) {
				return preview.preview.uri;
			}
			if (preview.pending && sameRequest(preview.pending.size, size) && preview.pending.pixelRatio === resolution) {
				// The preview hook already shows this draw's failure.
				reusedPendingRef.current = true;
				return (await preview.pending.render.promise).uri;
			}
		}
		const render = plotClient.renderOnce(size, resolution, format);
		runRenderRef.current = render;
		setRunStatus('waiting');
		try {
			// `started` never resolves for a cancelled render, so race it with `promise`.
			await Promise.race([render.started, render.promise]);
			if (mountedRef.current) {
				setRunStatus('drawing');
			}
			return (await render.promise).uri;
		} finally {
			runRenderRef.current = undefined;
			if (mountedRef.current) {
				setRunStatus(undefined);
			}
		}
	};

	const run = async (format: PlotRenderFormat, onDrawn: (uri: string) => Promise<void>) => {
		if (disabled || busyRef.current) {
			return;
		}
		busyRef.current = true;
		setBusy(true);
		// The action button keeps focus in a size box, so commit what was typed there.
		editorRef.current?.commitPending();
		reusedPendingRef.current = false;
		const size = requestedSize();
		let drawn = false;
		try {
			const uri = await draw(size, format);
			drawn = true;
			await onDrawn(uri);
			renderer.dispose();
		} catch (error) {
			// A draw cancelled because the plot closed needs no error; the dialog shows it as unavailable.
			if (mountedRef.current && !(isCancellationError(error) && closedRef.current)) {
				let message: string;
				if (isCancellationError(error)) {
					message = localize('positron.plotSizeDialog.drawCancelled', "The plot was not drawn because the draw was cancelled.");
				} else if (!drawn) {
					// The runtime's error is a backtrace, so it goes to the log, not the toast.
					const sizeLabel = size ? `${size.width} x ${size.height}` : 'its intrinsic size';
					renderer.services.logService.error(`${options.logLabel}: drawing at ${sizeLabel} failed: ${describeError(error)}`);
					message = size
						? localize('positron.plotSizeDialog.drawFailed', "The plot could not be drawn at {0} x {1}.", size.width, size.height)
						: localize('positron.plotSizeDialog.drawFailedIntrinsic', "The plot could not be drawn at its intrinsic size.");
				} else {
					message = describeError(error);
				}
				renderer.services.notificationService.error(options.errorMessage(message));
				if (!drawn && !reusedPendingRef.current) {
					preview.request(requestedSize());
				}
			}
		} finally {
			busyRef.current = false;
			if (mountedRef.current) {
				setBusy(false);
			}
		}
	};

	// Enter in the size boxes redraws (the editor handles it), Enter on a button activates it, and Enter anywhere else accepts.
	const onAcceptRef = useRef(options.onAccept);
	onAcceptRef.current = options.onAccept;
	useEffect(() => {
		const targetWindow = DOM.getWindow(renderer.container);
		let timer: number | undefined;
		const disposable = renderer.onKeyDown(e => {
			if (e.key !== 'Enter') {
				return;
			}
			// The size boxes and other buttons handle their own Enter.
			if (DOM.isHTMLElement(e.target) && e.target.closest('.plot-size-pair, .quick-input-widget, .drop-down-list-box, button:not(.plot-size-handle)')) {
				return;
			}
			e.preventDefault();
			if (DOM.isHTMLElement(e.target) && e.target.closest('.plot-size-handle')) {
				// Let the handle commit a pending arrow-key resize first, then accept that size.
				timer = targetWindow.setTimeout(() => onAcceptRef.current());
				return;
			}
			e.stopPropagation();
			onAcceptRef.current();
		});
		return () => {
			disposable.dispose();
			targetWindow.clearTimeout(timer);
		};
	}, [renderer]);

	const areaSizeChangeHandler = useCallback((size: IPlotSize) => setFrameSize(size), []);
	const validityChangeHandler = useCallback((isValid: boolean) => setBoxesValid(isValid), []);

	return {
		initialSize,
		maxSize,
		maxDrag,
		preview,
		status,
		busy,
		valid,
		blocked,
		disabled,
		dialogWidth: Math.max(MIN_DIALOG_WIDTH, frameSize.width + CHROME_WIDTH),
		dialogHeight: contentHeight !== undefined ? contentHeight + DIALOG_FRAME_HEIGHT : frameSize.height + CHROME_HEIGHT + extraHeight,
		contentRef,
		editorRef,
		hoverManager,
		editorProps: {
			ref: editorRef,
			initialSize,
			maxDragSize: maxDrag,
			maxSize,
			status,
			drawFailed: preview.failed,
			previewUri: preview.preview?.uri ?? plotClient.lastRender?.uri,
			hoverManager,
			locked: busy,
			onCommit: commitHandler,
			onValidityChange: validityChangeHandler,
			onAreaSizeChange: areaSizeChangeHandler,
		},
		run,
	};
}
