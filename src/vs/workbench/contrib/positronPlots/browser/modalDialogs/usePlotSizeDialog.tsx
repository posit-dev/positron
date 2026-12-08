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
import { PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { DEFAULT_PLOT_SCALE } from '../../../../services/positronPlots/common/plotScale.js';
import { intrinsicSizeInPixels } from './aspectRatioLock.js';
import { fitWithin, PlotPreviewStatus, PlotSizeCommitSource, PlotSizeEditorHandle, PlotSizeEditorProps } from './plotSizeEditor.js';
import { MAX_PLOT_SIZE, MIN_PLOT_SIZE, maxDragSize, PlotSizeUnit } from './plotSizeLimits.js';
import { IPlotPreview, usePlotPreview } from './usePlotPreview.js';
import { plotPixelsPerInch } from './pdfPageSize.js';
import { canResizeRasterImage, resizeRasterImage } from './resizeRasterImage.js';
import { withUnscaledDensity } from './imageDensity.js';

export interface PlotSizeDialogOptions {
	plotClient: PlotClientInstance;
	renderer: PositronModalReactRenderer;
	/** The multiplier for previews and the final draw. */
	resolution: number;
	/** The scale for previews and the final draw; 1 where scale doesn't apply. See plotScale.ts. */
	scale: number;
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
	/**
	 * Sizes in a unit other than pixels, such as a PDF page in inches. Previews still draw in
	 * pixels. Giving or removing it switches the editor between pixels and the unit.
	 */
	unit?: PlotSizeDialogUnit;
	/** Called when the editor commits a size, with what made the change. */
	onCommit?: (size: IPlotSize, source: PlotSizeCommitSource) => void;
}

/** A unit other than pixels for the size dialog; see `PlotSizeDialogOptions.unit`. */
export interface PlotSizeDialogUnit {
	/** How the editor shows and limits the size. Sizes are in its steps. */
	editor: PlotSizeUnit;
	/** The preview's pixels per unit, e.g. the pixels per inch the plot's kernel draws at. */
	previewPixelsPerUnit: number;
	/** The unit the final draw asks the kernel for. */
	drawUnit: PlotUnit;
	/** The size to start at, in steps. Read when the unit is given, at open or on a switch from pixels. */
	initialSize: IPlotSize;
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
	const { plotClient, renderer, resolution, scale, intrinsic = false, extraHeight = 0, unit } = options;
	// The unit as of this render, for effects and callbacks that run later.
	const unitRef = useRef(unit);
	unitRef.current = unit;

	// Cap the size where the drawn image stays within MAX_PLOT_SIZE.
	const pixelMaxSize = Math.min(MAX_PLOT_SIZE, Math.floor(MAX_PLOT_SIZE / resolution));
	const maxSize = unit ? unit.editor.max : pixelMaxSize;
	const withinLimits = (value: number) => value >= MIN_PLOT_SIZE && value <= pixelMaxSize;
	const [pixelInitialSize] = useState<IPlotSize>(() => {
		const size = plotClient.lastRender?.size
			?? (plotClient.intrinsicSize
				? intrinsicSizeInPixels(plotClient.intrinsicSize, plotPixelsPerInch(plotClient.lastRender, plotClient.metadata.language))
				: undefined);
		// A size over the limit opens scaled down to fit, keeping its shape; one still outside the limits falls back.
		const fitted = size && fitWithin(size, { width: pixelMaxSize, height: pixelMaxSize });
		return fitted && withinLimits(fitted.width) && withinLimits(fitted.height) ? fitted : FALLBACK_SIZE;
	});
	// The last size committed in pixels, which the editor shows again on a switch back from a unit.
	const [pixelSize, setPixelSize] = useState(pixelInitialSize);
	// The size the editor starts at: the unit's when there is one. It is read when the editor mounts.
	const initialSize = unit ? unit.initialSize : pixelSize;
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

	// The committed size, in a ref so run sees a commit made by the same click (on blur). It is in the unit's steps when there is one.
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

	const preview = usePlotPreview(plotClient, resolution, scale);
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

	// The preview draws in pixels; a size in a unit's steps is converted at the unit's pixels per unit.
	const previewSize = (size: IPlotSize): IPlotSize => {
		const current = unitRef.current;
		if (!current) {
			return size;
		}
		const pixels = current.previewPixelsPerUnit / current.editor.stepsPerUnit;
		return { width: Math.max(1, Math.round(size.width * pixels)), height: Math.max(1, Math.round(size.height * pixels)) };
	};
	const requestPreview = preview.request;
	const requestSizedPreview = (size: IPlotSize) => requestPreview(previewSize(size));

	// The last render is the preview only when it is the opening size and scale; otherwise draw one.
	const openedRef = useRef(false);
	useEffect(() => {
		if (!openedRef.current) {
			openedRef.current = true;
			if (intrinsic) {
				requestPreview(undefined);
			} else if (!sameSize(plotClient.lastRender?.size, previewSize(initialSize)) ||
				(plotClient.lastRender?.scale ?? DEFAULT_PLOT_SCALE) !== scale) {
				requestPreview(previewSize(initialSize));
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, at open
	}, []);

	// Switching between pixels and a unit starts from that mode's size and draws it.
	const unitMode = !!unit;
	const unitModeRef = useRef(unitMode);
	useEffect(() => {
		if (unitModeRef.current === unitMode) {
			return;
		}
		unitModeRef.current = unitMode;
		sizeRef.current = unitRef.current ? unitRef.current.initialSize : pixelSize;
		if (!busyRef.current && !intrinsicRef.current) {
			requestSizedPreview(sizeRef.current);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when the mode changes
	}, [unitMode]);

	// A new resolution or scale redraws the preview, which also clears a failure at the old one.
	// Turning intrinsic on draws with no size; turning it off draws the committed size again.
	const lastPreviewRef = useRef({ resolution, scale, intrinsic });
	useEffect(() => {
		const last = lastPreviewRef.current;
		if (last.resolution === resolution && last.scale === scale && last.intrinsic === intrinsic) {
			return;
		}
		lastPreviewRef.current = { resolution, scale, intrinsic };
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
			requestSizedPreview(size);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- requestSizedPreview reads the unit through a ref
	}, [resolution, scale, intrinsic, maxSize, requestPreview]);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			runRenderRef.current?.cancel();
		};
	}, []);

	const commitHandler = (size: IPlotSize, source: PlotSizeCommitSource) => {
		sizeRef.current = size;
		if (!unitRef.current) {
			setPixelSize(size);
		}
		// A commit made by run itself is drawn by run, not as a preview too.
		if (!busyRef.current && !intrinsicRef.current) {
			requestSizedPreview(size);
		}
		options.onCommit?.(size, source);
	};

	const reusedPendingRef = useRef(false);
	/** Draws the plot at the requested size, reusing a preview or a pending preview draw when it matches. */
	const draw = async (size: IPlotSize | undefined, format: PlotRenderFormat): Promise<string> => {
		const current = unitRef.current;
		if (format === PlotRenderFormat.Png && !current) {
			if (preview.preview && sameRequest(preview.shownSize, size) && preview.preview.pixel_ratio === resolution &&
				(size === undefined || (preview.preview.scale ?? DEFAULT_PLOT_SCALE) === scale)) {
				return preview.preview.uri;
			}
			if (preview.pending && sameRequest(preview.pending.size, size) && preview.pending.pixelRatio === resolution &&
				preview.pending.scale === scale) {
				// The preview hook already shows this draw's failure.
				reusedPendingRef.current = true;
				return (await preview.pending.render.promise).uri;
			}
		}
		// A size in a unit's steps is drawn in that unit, e.g. a PDF page in inches, which scale
		// doesn't apply to.
		const render = size && current
			? plotClient.renderOnce({ width: size.width / current.editor.stepsPerUnit, height: size.height / current.editor.stepsPerUnit }, resolution, format, { unit: current.drawUnit })
			: plotClient.renderOnce(size, resolution, format, { scale });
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
			const drawnUri = await draw(size, format);
			drawn = true;
			// A scaled image can be a pixel off the typed size; make it exact where the browser can.
			const resizedUri = size && scale !== DEFAULT_PLOT_SCALE && canResizeRasterImage(format)
				? await resizeRasterImage(drawnUri, {
					width: Math.round(size.width * resolution),
					height: Math.round(size.height * resolution),
				}, DOM.getWindow(renderer.container))
				: drawnUri;
			// A scaled image records a DPI `scale` times too high; give it the DPI of scale 1.
			const uri = scale !== DEFAULT_PLOT_SCALE ? withUnscaledDensity(drawnUri, resizedUri, scale) : resizedUri;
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
					const current = unitRef.current?.editor;
					const shown = size && (current
						? { width: size.width / current.stepsPerUnit, height: size.height / current.stepsPerUnit }
						: size);
					const sizeLabel = shown ? `${shown.width} x ${shown.height}${current ? ` ${current.label}` : ''}` : 'its intrinsic size';
					renderer.services.logService.error(`${options.logLabel}: drawing at ${sizeLabel} failed: ${describeError(error)}`);
					if (!shown) {
						message = localize('positron.plotSizeDialog.drawFailedIntrinsic', "The plot could not be drawn at its intrinsic size.");
					} else if (current) {
						message = localize('positron.plotSizeDialog.drawFailedUnit', "The plot could not be drawn at {0} x {1} {2}.", shown.width, shown.height, current.label);
					} else {
						message = localize('positron.plotSizeDialog.drawFailed', "The plot could not be drawn at {0} x {1}.", shown.width, shown.height);
					}
				} else {
					message = describeError(error);
				}
				renderer.services.notificationService.error(options.errorMessage(message));
				if (!drawn && !reusedPendingRef.current) {
					const requested = requestedSize();
					preview.request(requested && previewSize(requested));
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
			// Editable size boxes and other buttons handle their own Enter.
			if (DOM.isHTMLElement(e.target) && e.target.closest('.plot-size-pair:not(.fixed), .quick-input-widget, .drop-down-list-box, button:not(.plot-size-handle)')) {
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
			unit: unit?.editor,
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
